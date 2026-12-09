import 'server-only';
import type { DbClient } from '@dxt/db';
import { clientReportEmail, clientReportFilename, sendEmail } from '@dxt/notifier';
import { z } from 'zod';

/**
 * Delivers one client report send (S20b, D-083 item 7): the stored PDF attached, To the contacts
 * frozen on the send, Cc and Reply-To the AM, from the reports sender. Read here, not in `loadFacts`:
 * a client report has no incident, owner or thread. Never throws; an unreadable send fails that row.
 */

export interface ClientReportDeliveryDeps {
  db: DbClient;
  apiKey: string;
  /** `REPORT_EMAIL_FROM`; without it the row waits (retryable) rather than going from the alerts sender. */
  from: string | undefined;
  send?: typeof sendEmail;
}

type Outcome = { ok: true; providerId: string | null } | { ok: false; error: string; retryable: boolean };

const figuresSchema = z.object({
  uptime: z.number().nullable(),
  outages: z.number().int().nonnegative(),
  degraded: z.number().int().nonnegative(),
});

/** The bucket the drafts and sent PDFs live in (S20). */
const BUCKET = 'client-reports';

export async function deliverClientReport(
  deps: ClientReportDeliveryDeps,
  notification: { id: string; client_report_send_id: string | null; template: string; channel: string },
): Promise<Outcome> {
  if (notification.channel !== 'email' || notification.template !== 'client_report')
    return { ok: false, error: 'Client reports go by email only', retryable: false };
  if (!deps.from) return { ok: false, error: 'Report sender not set (REPORT_EMAIL_FROM)', retryable: true };
  const { db } = deps;
  const { data: s, error } = await db
    .from('client_report_sends')
    .select(
      'id, to_emails, storage_path, cc:profiles!client_report_sends_cc_user_id_fkey(display_name, email, is_active), report:client_reports!inner(month, figures, client:clients!inner(name, language, is_internal))',
    )
    .eq('id', notification.client_report_send_id ?? '')
    .maybeSingle();
  if (error)
    return { ok: false, error: `client_report_sends: ${error.code ?? 'read failed'}`, retryable: true };
  if (!s) return { ok: false, error: 'Client report send not found', retryable: false };
  const report = s.report;
  const client = report.client;
  if (client.is_internal) return { ok: false, error: 'Internal clients get no report', retryable: false };
  const figures = figuresSchema.safeParse(report.figures);
  if (!figures.success) return { ok: false, error: 'Report figures unreadable', retryable: false };

  const file = await db.storage.from(BUCKET).download(s.storage_path);
  if (file.error || !file.data)
    return { ok: false, error: `PDF unreadable: ${file.error?.message ?? 'empty'}`, retryable: true };
  const content = Buffer.from(await file.data.arrayBuffer()).toString('base64');

  const am = s.cc && s.cc.is_active && s.cc.email ? s.cc : null;
  const month = report.month.slice(0, 7);
  const message = clientReportEmail({
    language: client.language === 'th' ? 'th' : 'en',
    client: client.name,
    month,
    uptime: figures.data.uptime,
    outages: figures.data.outages,
    degraded: figures.data.degraded,
    am: am?.display_name ?? null,
  });
  const result = await (deps.send ?? sendEmail)(message, {
    apiKey: deps.apiKey,
    from: deps.from,
    to: s.to_emails,
    ...(am ? { cc: [am.email], replyTo: am.email } : {}),
    attachments: [{ filename: clientReportFilename(client.name, month), content }],
    idempotencyKey: `notification-${notification.id}`,
    // A PDF of a few hundred KB takes longer than a text email.
    timeoutMs: 10_000,
  });
  return result.ok ? { ok: true, providerId: result.id } : result;
}

/** After the row's last attempt: the send is delivered, or failed for good (the page offers Send again). */
export async function markClientReportSend(db: DbClient, sendId: string, delivered: boolean): Promise<void> {
  const { error } = await db.rpc('mark_client_report_send', { p_send_id: sendId, p_delivered: delivered });
  if (error) throw new Error(`mark_client_report_send: ${error.message}`);
}
