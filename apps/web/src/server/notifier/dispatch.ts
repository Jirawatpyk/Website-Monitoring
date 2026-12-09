import { deliverClientReport, markClientReportSend } from './client-report';
import 'server-only';
import type { DbClient } from '@dxt/db';
import { buildAccountEmail, incidentThreadId, postChatMessage, sendEmail } from '@dxt/notifier';
import { UNDO_WINDOW_SEC } from '@dxt/shared';
import type { CronJobResult } from '../cron-job';
import { pingHealthcheck } from '../healthchecks';
import { contextOf, loadFacts, type Facts, type Notification, type ReportRow } from './facts';
import { renderChat, renderEmail, renderSystemAlertEmail } from './render';
import { renderWindowChat, renderWindowEmail } from './render-window';
import { loadOncallFacts } from './oncall-facts';
import { renderSeriesChat, renderSeriesEmail } from './render-series';
import { loadSeriesFacts } from './series-facts';
import { loadAccountFacts } from './account-facts';
import { renderOncallChat, renderOncallEmail } from './render-oncall';

export interface EmailConfig {
  apiKey: string;
  /** "DxT Monitor <alerts@…>". */
  from: string;
}

export interface DispatchDeps {
  db: DbClient;
  /** Alerts space incoming webhook; without it Chat messages stay queued. */
  webhookUrl: string | undefined;
  /** Resend key + sender; without it emails stay queued. */
  email: EmailConfig | undefined;
  /** Public base URL of this app, for incident links. */
  appUrl: string;
  /** The DxT Website Reports Space (S14): the digest and the weekly summary post there, never in Alerts. */
  reportsWebhookUrl?: string;
  /**
   * The reports' Healthchecks check (D-056): pinged when the digest's Chat post is sent, `/fail` when a
   * report's post fails for good — a missing digest means the monitor needs checking.
   */
  reportsPingUrl?: string;
  /** The client reports' sender (S20b, D-083): "DxT Solutions <reports@…>". */
  reportEmailFrom?: string;
  now?: () => Date;
  post?: typeof postChatMessage;
  send?: typeof sendEmail;
  ping?: typeof pingHealthcheck;
}

export interface DispatchOptions {
  /** Epoch ms: start no send that could end after it; the rest goes back to the queue. */
  deadline?: number;
  /** Only this incident's messages (the ack's own flush). */
  incidentId?: string;
}

type Outcome = { ok: true; providerId: string | null } | { ok: false; error: string; retryable: boolean };

export interface ChannelSummary {
  sent: number;
  retrying: number;
  failed: number;
  superseded: number;
  released: number;
}

const CLAIM_LIMIT = 20;
/** Longest one send may take (Chat and Resend time out at 10 s), plus writing it down. */
export const ROW_BUDGET_MS = 12_000;
/**
 * PRD §9 / §11: a failed message is retried 30 s, 2 min and 8 min after it was first due, then
 * given up — a Chat message then falls back to email (D-016). Four attempts in all.
 */
export const BACKOFF_MS = [30_000, 120_000, 480_000] as const;
export const MAX_ATTEMPTS = BACKOFF_MS.length + 1;

const WAITING_FOR_ACK: readonly string[] = ['unacked', 'escalated'];

/**
 * What a row becomes after an attempt (`n.attempts` already counts it — the claim adds one).
 * Retries are timed from when the message was first due (`hold_until`, else `created_at`), so the
 * schedule doesn't drift with cron timing.
 */
export function afterAttempt(
  n: Pick<Notification, 'attempts' | 'hold_until' | 'created_at'>,
  outcome: Outcome,
  at: Date,
) {
  if (outcome.ok) {
    return {
      status: 'sent' as const,
      sent_at: at.toISOString(),
      provider_message_id: outcome.providerId,
      error: null,
      next_retry_at: null,
    };
  }
  const backoff = BACKOFF_MS[n.attempts - 1];
  if (outcome.retryable && backoff !== undefined) {
    const due = new Date(n.hold_until ?? n.created_at).getTime();
    return {
      status: 'queued' as const,
      error: outcome.error,
      next_retry_at: new Date(due + backoff).toISOString(),
    };
  }
  return { status: 'failed' as const, error: outcome.error, next_retry_at: null };
}

/**
 * One notifier pass over Chat and email side by side, so a stuck Chat never holds back the email
 * record. Each claimed message is rendered from its incident and stored context, sent, and its
 * attempt recorded in `notification_attempts`. A Chat message that fails for good queues its
 * fallback emails, which the next pass sends.
 */
export async function dispatchNotifications(
  deps: DispatchDeps,
  options: DispatchOptions = {},
): Promise<CronJobResult> {
  if (
    options.deadline !== undefined &&
    (deps.now ?? (() => new Date()))().getTime() + ROW_BUDGET_MS > options.deadline
  ) {
    return { ok: true, chat: 'no_time', email: 'no_time' };
  }
  const claim = async (channel: 'google_chat' | 'email') => {
    const args = {
      p_channel: channel,
      p_limit: CLAIM_LIMIT,
      ...(options.incidentId ? { p_incident_id: options.incidentId } : {}),
      // On-call rows too (S10 B2b): this notifier renders them.
      p_oncall: true,
      // Report rows too (S14).
      p_reports: true,
      // And repeating series' rows (S14 PR 2b).
      p_series: true,
    };
    // And account emails (S16 PR 4). A deploy can go live before `migrate-production` adds the
    // parameter (PGRST202): claim without it then, so an outage alert never waits for the migration.
    // And client report sends (S20b), with the same fallback while the database is a step behind.
    let claimed = await deps.db.rpc('claim_notifications', {
      ...args,
      p_account: true,
      p_client_reports: true,
    });
    if (claimed.error?.code === 'PGRST202') {
      console.error(JSON.stringify({ event: 'claim_without_client_reports', error: claimed.error.message }));
      claimed = await deps.db.rpc('claim_notifications', { ...args, p_account: true });
    }
    if (claimed.error?.code === 'PGRST202') {
      console.error(JSON.stringify({ event: 'claim_without_account', error: claimed.error.message }));
      claimed = await deps.db.rpc('claim_notifications', args);
    }
    if (claimed.error) throw new Error(`claim_notifications: ${claimed.error.message}`);
    return claimed.data;
  };
  const [chatRows, emailRows] = await settled([
    deps.webhookUrl ? claim('google_chat') : null,
    deps.email ? claim('email') : null,
  ]);
  // One load of incidents, owners and recipients for both channels.
  const all = [...(chatRows ?? []), ...(emailRows ?? [])];
  const facts = all.length ? await loadFacts(deps.db, all) : null;
  // On-call facts (S10): a failed read never holds an outage alert back — those rows retry next pass.
  if (facts && all.some((n) => n.oncall_event_id)) {
    try {
      facts.oncall = await loadOncallFacts(deps.db, all);
    } catch (err) {
      console.error(JSON.stringify({ event: 'oncall_facts_unreadable', error: String(err) }));
    }
  }
  // Reports (S14): as for on-call, a failed read only retries those rows.
  if (facts && all.some((n) => n.report_id)) {
    try {
      facts.reports = await loadReports(deps.db, all);
    } catch (err) {
      console.error(JSON.stringify({ event: 'reports_unreadable', error: String(err) }));
    }
  }
  // Repeating series (S14): as for on-call, a failed read only retries those rows.
  if (facts && all.some((n) => n.maintenance_series_id)) {
    try {
      facts.series = await loadSeriesFacts(deps.db, all);
    } catch (err) {
      console.error(JSON.stringify({ event: 'series_facts_unreadable', error: String(err) }));
    }
  }
  // Account emails (S16): as for on-call, a failed read only retries those rows.
  if (facts && all.some((n) => n.account_event_id)) {
    try {
      facts.account = await loadAccountFacts(deps.db, all);
    } catch (err) {
      console.error(JSON.stringify({ event: 'account_facts_unreadable', error: String(err) }));
    }
  }
  const [chat, email] = await settled([
    chatRows && facts
      ? dispatchChannel(deps, 'google_chat', chatRows, facts, options)
      : chatRows && emptySummary(),
    emailRows && facts
      ? dispatchChannel(deps, 'email', emailRows, facts, options)
      : emailRows && emptySummary(),
  ]);
  return { ok: true, chat: chat ?? 'no_webhook', email: email ?? 'not_configured' };
}

/** Like Promise.all, but waits for every branch before rethrowing: nothing keeps running detached. */
async function settled<T extends readonly unknown[]>(
  work: T,
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const results = await Promise.allSettled(work);
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw (failed as PromiseRejectedResult).reason;
  return results.map((r) => (r as PromiseFulfilledResult<unknown>).value) as never;
}

const emptySummary = (): ChannelSummary => ({ sent: 0, retrying: 0, failed: 0, superseded: 0, released: 0 });

async function dispatchChannel(
  deps: DispatchDeps,
  channel: 'google_chat' | 'email',
  rows: readonly Notification[],
  facts: Facts,
  { deadline }: DispatchOptions,
): Promise<ChannelSummary> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const summary = emptySummary();

  for (const [index, n] of rows.entries()) {
    if (deadline !== undefined && now().getTime() + ROW_BUDGET_MS > deadline) {
      summary.released = await release(db, rows.slice(index));
      break;
    }

    // A Chat DOWN that hasn't left yet is old news once the incident moved on (acked, recovered):
    // the thread's latest reply must be the current status (ChatAlert), so it is dropped, not sent
    // late. The email still goes: it is each person's record of the incident (PRD §7).
    const incident = n.incident_id ? facts.incidents.get(n.incident_id) : undefined;
    const undoable =
      incident?.state === 'acknowledged' &&
      !!incident.acked_at &&
      now().getTime() < new Date(incident.acked_at).getTime() + UNDO_WINDOW_SEC * 1000;
    if (
      channel === 'google_chat' &&
      !undoable &&
      (n.template === 'down' || n.template === 'problem') &&
      incident &&
      !WAITING_FOR_ACK.includes(incident.state) &&
      // A PROBLEM raised to DOWN: acknowledging "blocked, not verified" isn't acknowledging an
      // outage, so its DOWN is posted even when the PROBLEM was acked (D-021).
      contextOf(n.context).escalated !== true
    ) {
      const dropped = await db
        .from('notifications')
        .update({
          status: 'cancelled',
          error: 'Superseded: the incident moved on first',
          next_retry_at: null,
          attempts: n.attempts - 1,
        })
        .eq('id', n.id)
        .eq('status', 'queued');
      if (dropped.error) throw new Error(`notifications: ${dropped.error.message}`);
      summary.superseded += 1;
      continue;
    }

    const outcome = await deliver(deps, n, facts, now());
    const at = now();
    const update = afterAttempt(n, outcome, at);

    const [saved, logged] = await Promise.all([
      // Only while the claim is still ours: a run that outlived its lease never overwrites a newer one.
      db
        .from('notifications')
        .update(update)
        .eq('id', n.id)
        .eq('status', 'queued')
        .eq('attempts', n.attempts)
        .select('id'),
      db.from('notification_attempts').insert({
        notification_id: n.id,
        attempt: n.attempts,
        ok: outcome.ok,
        error: outcome.ok ? null : outcome.error,
        provider_message_id: outcome.ok ? outcome.providerId : null,
        at: at.toISOString(),
      }),
    ]);
    if (saved.error) throw new Error(`notifications: ${saved.error.message}`);
    if (logged.error) throw new Error(`notification_attempts: ${logged.error.message}`);
    if (!saved.data?.length) {
      console.warn(JSON.stringify({ event: 'delivery_lease_lost', channel, notification: n.id }));
      continue;
    }
    summary[update.status === 'sent' ? 'sent' : update.status === 'queued' ? 'retrying' : 'failed'] += 1;

    // A client report send is delivered, or failed for good (S20b): the Reports page reads it.
    if (n.client_report_send_id && update.status !== 'queued')
      await markClientReportSend(db, n.client_report_send_id, update.status === 'sent');

    // The reports' dead man's switch (D-056): it hears only about a post that really went, or didn't.
    if (n.report_id && channel === 'google_chat' && update.status !== 'queued') {
      if (update.status === 'sent' && n.template === 'daily_digest')
        await (deps.ping ?? pingHealthcheck)(deps.reportsPingUrl, 'ok');
      if (update.status === 'failed') await (deps.ping ?? pingHealthcheck)(deps.reportsPingUrl, 'fail');
    }

    if (outcome.ok && n.incident_id) {
      const event = await db.from('incident_events').insert({
        incident_id: n.incident_id,
        type: 'alerted',
        payload: {
          channel: n.channel,
          template: n.template,
          ...(n.user_id ? { user_id: n.user_id } : {}),
          // D-067: a new cause rides problem_again; the page words it as its own message.
          ...(contextOf(n.context).newCause === true ? { newCause: true } : {}),
        },
      });
      if (event.error) throw new Error(`incident_events: ${event.error.message}`);
      continue;
    }
    if (outcome.ok) continue;
    console.warn(
      JSON.stringify({
        event: 'delivery_failed',
        channel,
        notification: n.id,
        attempt: n.attempts,
        error: outcome.error,
      }),
    );
    // A window's Chat line has no email fallback: the owner and backup already get its email (D-037).
    // Nor does an incident's MUTED line (mutes are Chat only, §24.5), nor CLIENT UPDATE DUE: the AM
    // (or the Admins) it names got its email already (S11).
    if (
      update.status === 'failed' &&
      channel === 'google_chat' &&
      n.incident_id &&
      n.template !== 'muted' &&
      n.template !== 'client_update_due'
    ) {
      const fallback = await db.rpc('queue_fallback_emails', { p_notification_id: n.id });
      if (fallback.error) throw new Error(`queue_fallback_emails: ${fallback.error.message}`);
      console.warn(
        JSON.stringify({ event: 'chat_fallback_email', notification: n.id, queued: fallback.data }),
      );
    }
  }
  return summary;
}

/** Hands claimed rows back untouched: the claim counted an attempt this run never made. */
async function release(db: DbClient, rows: readonly Notification[]): Promise<number> {
  const results = await Promise.all(
    rows.map((r) =>
      db
        .from('notifications')
        .update({ attempts: r.attempts - 1, next_retry_at: null })
        .eq('id', r.id)
        .eq('status', 'queued')
        .eq('attempts', r.attempts),
    ),
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) throw new Error(`notifications: ${failed.error.message}`);
  return rows.length;
}

async function deliver(deps: DispatchDeps, n: Notification, facts: Facts, now: Date): Promise<Outcome> {
  if (n.account_event_id) return deliverAccount(deps, n, facts, now);
  if (n.client_report_send_id)
    return deliverClientReport(
      { db: deps.db, apiKey: deps.email!.apiKey, from: deps.reportEmailFrom, send: deps.send },
      n,
    );
  if (n.system_alert_id) return deliverSystemAlert(deps, n, facts);
  if (n.maintenance_window_id) return deliverWindow(deps, n, facts, now);
  if (n.oncall_event_id) return deliverOncall(deps, n, facts);
  if (n.maintenance_series_id) return deliverSeries(deps, n, facts);
  if (n.report_id) return deliverReport(deps, n, facts);
  const incident = n.incident_id ? facts.incidents.get(n.incident_id) : undefined;
  if (!n.incident_id || !incident) return { ok: false, error: 'Incident not found', retryable: false };

  if (n.channel === 'google_chat') {
    const message = renderChat(n, incident, deps.appUrl, now);
    if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
    const post = deps.post ?? postChatMessage;
    // messageId makes a re-send of an already posted message a no-op (Chat answers 409).
    const result = await post(deps.webhookUrl!, message, {
      threadKey: n.thread_key ?? n.incident_id,
      messageId: `client-${n.id}`,
    });
    return result.ok
      ? { ok: true, providerId: result.messageName }
      : { ok: false, error: result.error, retryable: true };
  }

  // Inactive people are not in `recipients`: a deactivated account gets nothing.
  const to = n.user_id ? facts.recipients.get(n.user_id) : undefined;
  if (!to) return { ok: false, error: 'Recipient not found or inactive', retryable: false };
  const { apiKey, from } = deps.email!;
  // One thread per incident; this person's first email starts theirs (Resend/SES set Message-IDs).
  const first = facts.firstEmail.get(`${n.incident_id}:${to.id}`);
  const message = renderEmail(n, incident, to, deps.appUrl, {
    threadId: incidentThreadId(n.incident_id, from),
    startsThread: !first || first.id === n.id,
  });
  if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
  const send = deps.send ?? sendEmail;
  const result = await send(message, { apiKey, from, to: to.email, idempotencyKey: `notification-${n.id}` });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/**
 * A maintenance window's message (S09b, D-037): its line or a mention reply in the window's own Space
 * thread (`mw-<id>`), or an email in its own mail thread.
 */
async function deliverWindow(deps: DispatchDeps, n: Notification, facts: Facts, now: Date): Promise<Outcome> {
  const w = facts.windows.get(n.maintenance_window_id!);
  if (!w) return { ok: false, error: 'Maintenance window not found', retryable: false };
  if (n.channel === 'google_chat') {
    const message = renderWindowChat(n, w, facts, deps.appUrl, now);
    if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
    const post = deps.post ?? postChatMessage;
    const result = await post(deps.webhookUrl!, message, {
      threadKey: n.thread_key ?? `mw-${w.id}`,
      messageId: `client-${n.id}`,
    });
    return result.ok
      ? { ok: true, providerId: result.messageName }
      : { ok: false, error: result.error, retryable: true };
  }
  const to = n.user_id ? facts.recipients.get(n.user_id) : undefined;
  if (!to) return { ok: false, error: 'Recipient not found or inactive', retryable: false };
  const { apiKey, from } = deps.email!;
  const first = facts.firstEmail.get(`${w.id}:${to.id}`);
  const message = renderWindowEmail(n, w, facts, deps.appUrl, {
    from,
    startsThread: !first || first.id === n.id,
    now,
  });
  if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
  const send = deps.send ?? sendEmail;
  const result = await send(message, { apiKey, from, to: to.email, idempotencyKey: `notification-${n.id}` });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/**
 * A repeating series' message (S14, D-057): its line or a mention reply in the series' own Space thread
 * (`ms-<id>`), or an email in its own mail thread. No email fallback for a failed line, as for windows.
 */
async function deliverSeries(deps: DispatchDeps, n: Notification, facts: Facts): Promise<Outcome> {
  if (!facts.series) return { ok: false, error: 'Series facts unreadable', retryable: true };
  const s = facts.series.series.get(n.maintenance_series_id!);
  if (!s) return { ok: false, error: 'Maintenance series not found', retryable: false };
  const now = (deps.now ?? (() => new Date()))();
  if (n.channel === 'google_chat') {
    const message = renderSeriesChat(
      n,
      s,
      { series: facts.series, recipients: facts.recipients },
      deps.appUrl,
      now,
    );
    if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
    const post = deps.post ?? postChatMessage;
    const result = await post(deps.webhookUrl!, message, {
      threadKey: n.thread_key ?? `ms-${s.id}`,
      messageId: `client-${n.id}`,
    });
    return result.ok
      ? { ok: true, providerId: result.messageName }
      : { ok: false, error: result.error, retryable: true };
  }
  const to = n.user_id ? facts.recipients.get(n.user_id) : undefined;
  if (!to) return { ok: false, error: 'Recipient not found or inactive', retryable: false };
  const { apiKey, from } = deps.email!;
  const first = facts.series.firstEmail.get(`${s.id}:${to.id}`);
  const message = renderSeriesEmail(n, s, { series: facts.series }, deps.appUrl, {
    from,
    startsThread: !first || first.id === n.id,
    now,
  });
  if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
  const send = deps.send ?? sendEmail;
  const result = await send(message, { apiKey, from, to: to.email, idempotencyKey: `notification-${n.id}` });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/**
 * An on-call event's message (S10 B2b, D-048): its line in the subject's Space thread, or an email to
 * one person in the same subject's mail thread.
 */
async function deliverOncall(deps: DispatchDeps, n: Notification, facts: Facts): Promise<Outcome> {
  if (!facts.oncall) return { ok: false, error: 'On-call facts unreadable', retryable: true };
  const e = facts.oncall.get(n.oncall_event_id!);
  if (!e) return { ok: false, error: 'On-call event not found', retryable: false };
  if (n.channel === 'google_chat') {
    if (e.kind === 'test_alert' && !e.test?.token)
      return { ok: false, error: 'Test link no longer valid', retryable: false };
    const message = renderOncallChat(n, e, deps.appUrl);
    if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
    const post = deps.post ?? postChatMessage;
    const result = await post(deps.webhookUrl!, message, {
      threadKey: n.thread_key ?? `oncall-${e.id}`,
      messageId: `client-${n.id}`,
    });
    return result.ok
      ? { ok: true, providerId: result.messageName }
      : { ok: false, error: result.error, retryable: true };
  }
  const to = n.user_id ? facts.recipients.get(n.user_id) : undefined;
  if (!to) return { ok: false, error: 'Recipient not found or inactive', retryable: false };
  const { apiKey, from } = deps.email!;
  const startsThread = !e.emailed?.has(`${n.thread_key}:${to.id}`);
  const message = renderOncallEmail(n, e, to, deps.appUrl, { from, startsThread });
  if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
  const send = deps.send ?? sendEmail;
  const result = await send(message, { apiKey, from, to: to.email, idempotencyKey: `notification-${n.id}` });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/** The reports of these rows, as queued: the card and email rendered at 09:00 (S14). */
async function loadReports(db: DbClient, rows: readonly Notification[]): Promise<Map<string, ReportRow>> {
  const ids = [...new Set(rows.flatMap((n) => (n.report_id ? [n.report_id] : [])))];
  const { data, error } = await db.from('reports').select('id, kind, chat, email').in('id', ids);
  if (error) throw new Error(`reports: ${error.message}`);
  return new Map(
    (data ?? []).map((r) => [
      r.id,
      {
        id: r.id,
        kind: r.kind as ReportRow['kind'],
        chat: r.chat as unknown as ReportRow['chat'],
        email: r.email as unknown as ReportRow['email'],
      },
    ]),
  );
}

/**
 * A daily digest or weekly summary (S14, D-056): the card in the DxT Website Reports Space, its own
 * thread per report; the weekly summary's one email, To the added people and Cc the CEO (D-081).
 */
async function deliverReport(deps: DispatchDeps, n: Notification, facts: Facts): Promise<Outcome> {
  if (!facts.reports) return { ok: false, error: 'Reports unreadable', retryable: true };
  const r = facts.reports.get(n.report_id!);
  if (!r) return { ok: false, error: 'Report not found', retryable: false };
  if (n.channel === 'google_chat') {
    if (!deps.reportsWebhookUrl)
      return { ok: false, error: 'No Reports Space webhook configured', retryable: false };
    const post = deps.post ?? postChatMessage;
    const result = await post(deps.reportsWebhookUrl, r.chat, {
      threadKey: n.thread_key ?? `report-${r.id}`,
      messageId: `client-${n.id}`,
    });
    return result.ok
      ? { ok: true, providerId: result.messageName }
      : { ok: false, error: result.error, retryable: true };
  }
  if (!r.email) return { ok: false, error: 'Report has no email', retryable: false };
  const { apiKey, from } = deps.email!;
  const send = deps.send ?? sendEmail;
  const { addressing, ...message } = r.email;
  if (addressing) {
    // One email for everyone (D-081): TO the people an Admin added, CC the CEO, read at send time.
    const sendTo = await addressesOf(deps.db, addressing);
    if ('error' in sendTo) return { ok: false, error: sendTo.error, retryable: true };
    if (!sendTo.to.length) return { ok: false, error: 'Recipient not found or inactive', retryable: false };
    const result = await send(message, {
      apiKey,
      from,
      to: sendTo.to,
      cc: sendTo.cc,
      idempotencyKey: `notification-${n.id}`,
    });
    return result.ok ? { ok: true, providerId: result.id } : result;
  }
  const to = n.user_id ? facts.recipients.get(n.user_id) : undefined;
  if (!to) return { ok: false, error: 'Recipient not found or inactive', retryable: false };
  const result = await send(message, { apiKey, from, to: to.email, idempotencyKey: `notification-${n.id}` });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/**
 * The weekly summary's addresses (D-081): the active people among `to` and `cc`, in that order. With
 * nobody active left in TO, the CC moves up, so the email still goes to someone.
 */
async function addressesOf(
  db: DbClient,
  addressing: { to: string[]; cc: string[] },
): Promise<{ to: string[]; cc: string[] } | { error: string }> {
  const ids = [...new Set([...addressing.to, ...addressing.cc])];
  const { data, error } = await db.from('profiles').select('id, email, is_active, role').in('id', ids);
  if (error) return { error: 'Recipients unreadable' };
  // Staff only, as at 09:00: the summary covers every client (security review D-081, L-1).
  const email = new Map(
    (data ?? []).filter((p) => p.is_active && p.role !== 'client').map((p) => [p.id, p.email]),
  );
  const pick = (list: string[]) => list.flatMap((id) => (email.has(id) ? [email.get(id)!] : []));
  const to = pick(addressing.to);
  const cc = pick(addressing.cc).filter((a) => !to.includes(a));
  return to.length ? { to, cc } : { to: cc, cc: [] };
}

/** An account email still unsent this long after it was queued (email was off, D-013) isn't sent late. */
export const ACCOUNT_EMAIL_MAX_AGE_MS = 24 * 3_600_000;

/**
 * The role-change / access-removed email (S16 PR 4, spec §34, D-062 item 13): email only, to the
 * event's own person, never threaded. The one email that may reach an inactive person: a `deactivated`
 * event to the person it removed. Every other check stays as for any other email.
 */
async function deliverAccount(
  deps: DispatchDeps,
  n: Notification,
  facts: Facts,
  now: Date,
): Promise<Outcome> {
  if (!facts.account) return { ok: false, error: 'Account events unreadable', retryable: true };
  const e = facts.account.get(n.account_event_id!);
  if (!e) return { ok: false, error: 'Account event not found', retryable: false };
  if (n.channel !== 'email' || n.template !== 'account_email' || !n.user_id || n.user_id !== e.user_id)
    return { ok: false, error: 'Account emails go to their own person only', retryable: false };
  // Access removed only while the person is still out (invited back before it went: not sent);
  // every other account email only while they are active.
  const person = e.person;
  if (!person || person.is_active !== (e.kind !== 'deactivated'))
    return {
      ok: false,
      error:
        person && e.kind === 'deactivated'
          ? 'Access given back before it was sent'
          : 'Recipient not found or inactive',
      retryable: false,
    };
  if (now.getTime() - new Date(n.created_at).getTime() > ACCOUNT_EMAIL_MAX_AGE_MS)
    return { ok: false, error: 'Queued over 24 h ago — not sent late (D-062 item 13)', retryable: false };
  const { apiKey, from } = deps.email!;
  let message;
  try {
    message = buildAccountEmail({
      eventId: e.id,
      kind: e.kind,
      fromRole: e.from_role,
      toRole: e.to_role,
      at: new Date(e.created_at),
      facts: e.facts,
      from,
      appUrl: deps.appUrl,
    });
  } catch (err) {
    // A role pair without words (roleDiff) fails this row only, never the pass (code review).
    return { ok: false, error: `Can't render account email: ${String(err)}`, retryable: false };
  }
  const send = deps.send ?? sendEmail;
  const result = await send(message, {
    apiKey,
    from,
    to: person.email,
    idempotencyKey: `notification-${n.id}`,
  });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/** An Admin alert (D-019): email only, its own subject and thread, to an active Admin. */
async function deliverSystemAlert(deps: DispatchDeps, n: Notification, facts: Facts): Promise<Outcome> {
  const alert = facts.systemAlerts.get(n.system_alert_id!);
  if (!alert) return { ok: false, error: 'System alert not found', retryable: false };
  const to = n.channel === 'email' && n.user_id ? facts.recipients.get(n.user_id) : undefined;
  if (!to) return { ok: false, error: 'Recipient not found or inactive', retryable: false };
  const { apiKey, from } = deps.email!;
  const message = renderSystemAlertEmail(n, alert, from, deps.appUrl);
  if (!message) return { ok: false, error: `Can't render template ${n.template}`, retryable: false };
  const send = deps.send ?? sendEmail;
  const result = await send(message, { apiKey, from, to: to.email, idempotencyKey: `notification-${n.id}` });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/**
 * The notifier cron: two passes, the second 30 s after the run started, so a retry due 30 s after a
 * failure leaves on time (Vercel Cron fires once a minute). Each pass sends only what fits before
 * its deadline (the second ends inside the 60 s maxDuration); the rest goes back to the queue.
 */
export async function runNotifierSweep(
  deps: DispatchDeps,
  {
    gapMs = 30_000,
    budgetMs = 55_000,
    clock = Date.now,
    sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  } = {},
): Promise<CronJobResult> {
  const started = clock();
  const first = await dispatchNotifications(deps, { deadline: started + gapMs });
  await sleep(Math.max(0, started + gapMs - clock()));
  const second = await dispatchNotifications(deps, { deadline: started + budgetMs });
  return { ok: true, passes: [first, second] };
}
