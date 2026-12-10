import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@dxt/db';
import { getAccess } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { serverEnv } from '@/lib/env';
import { serviceDb } from '@/server/db';
import { dispatchNotifications } from '@/server/notifier/dispatch';
import { notifierDeps } from '@/server/notifier/deps';
import { REPORTS_BUCKET } from './drafts';
import { reportMonthSchema } from './month';
import { SEND_WORDS } from './send-state';
import { takePreview } from './pdf-route';
import { renderReportPdf } from './pdf/render';
import { loadDrafts } from './queries';
import { loadScheduledReports } from './switches';
import { pdfModel } from './words';

/**
 * `POST /api/reports/[clientId]/[month]/send` — Send / Resend a client's monthly report (S20b, D-083).
 * A session route (not in PUBLIC_PATHS); `send_client_report` checks again who may (an Admin or the
 * client's AM), the closed month, the root-cause gate, the contacts and the draft the person looked
 * at, and writes the send, the freeze, the email row and the audit row in one transaction.
 *
 * A first Send with an AM note prints the PDF with the note (spec §16.12) under its own name first;
 * the SQL then points the report at it. The email goes at once (this request dispatches it); the
 * notifier's sweep retries it.
 */

const SEND_ROLES = new Set(['admin', 'responder', 'stakeholder']);
const paramsSchema = z.object({ clientId: z.uuid(), month: reportMonthSchema });
/** A body our own dialog never sends — one plain sentence, not the validator's words. */
const BAD_REQUEST = 'Check the request — reload the page and try again.';
const bodySchema = z.object(
  {
    kind: z.enum(['manual', 'resend'], { error: BAD_REQUEST }),
    note: z
      .string({ error: BAD_REQUEST })
      .trim()
      .max(1000, 'Keep the note to 1,000 characters or fewer.')
      .optional(),
    /** The draft the person reviewed (its generated_at). */
    version: z.iso.datetime({ offset: true, error: BAD_REQUEST }).optional(),
  },
  { error: BAD_REQUEST },
);

/** Hints whose message is already the sentence to show. */
const SQL_WORDS = new Set([
  'internal_client',
  'month_running',
  'needs_root_cause',
  'sending',
  'too_soon',
  'already_sent',
  'not_sent',
  'resend_same',
  'draft_changed',
  'note_too_long',
  'note_fixed',
  'no_contacts',
]);

export interface SendRouteDeps {
  access?: typeof getAccess;
  userDb?: () => Promise<DbClient>;
  service?: () => DbClient;
  render?: typeof renderReportPdf;
  clock?: () => Date;
  /** Sends the queued email now; the notifier sweep is the fallback. */
  dispatch?: (db: DbClient) => Promise<unknown>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
const refuse = (message: string, status: number) => json({ ok: false, message }, status);

export function reportSendHandler(deps: SendRouteDeps = {}) {
  const {
    access = getAccess,
    userDb = async () => (await createClient()) as unknown as DbClient,
    service = serviceDb,
    render = renderReportPdf,
    clock = () => new Date(),
    dispatch = (db: DbClient) =>
      dispatchNotifications(notifierDeps(db, serverEnv()), { deadline: Date.now() + 25_000 }),
  } = deps;
  return async function POST(
    req: Request,
    ctx: { params: Promise<{ clientId: string; month: string }> },
  ): Promise<Response> {
    const who = await access();
    if (who.status !== 'active') return refuse('Sign in first.', 401);
    if (!SEND_ROLES.has(who.profile.role))
      return refuse('Only an Admin or the client’s AM can send its report.', 403);
    const params = paramsSchema.safeParse(await ctx.params);
    if (!params.success) return refuse('No such report.', 404);
    const body = bodySchema.safeParse(await req.json().catch(() => null));
    if (!body.success) return refuse(body.error.issues[0]?.message ?? BAD_REQUEST, 400);
    const { clientId, month } = params.data;
    const { kind, version } = body.data;
    const note = kind === 'manual' && body.data.note ? body.data.note : null;

    const db = await userDb();
    // Who may send, before any print (code review): an Admin, or this client's AM. The SQL checks again.
    if (who.profile.role !== 'admin') {
      const am = await db.from('clients').select('am_user_id').eq('id', clientId).maybeSingle();
      if (am.data?.am_user_id !== who.profile.id)
        return refuse('Only an Admin or the client’s AM can send its report.', 403);
    }
    const draft = (await loadDrafts(db, month, clientId)).get(clientId);
    if (!draft?.figures)
      return refuse(
        (await loadScheduledReports(db)).monthly ? SEND_WORDS.noDraft : SEND_WORDS.monthlyOff,
        404,
      );
    // The draft the person looked at must be the one sent (db review M4); a frozen one can't move.
    if (
      kind === 'manual' &&
      !draft.frozenAt &&
      (!version || Date.parse(version) !== Date.parse(draft.generatedAt))
    )
      return refuse('The draft changed a moment ago — check it again.', 409);

    // A note is printed into its own file, this report's (the SQL checks the path and the file).
    let sentPath: string | null = null;
    if (note) {
      // A print is a Chromium launch: the same per-person limit as previews.
      if (!takePreview(who.profile.id, clock().getTime()))
        return refuse('Too many prints in a minute — try again shortly.', 429);
      sentPath = `${clientId}/${month}/sent-${clock().getTime()}.pdf`;
      const pdf = await render(pdfModel(draft.figures, { amNote: note, by: who.profile.displayName }));
      const up = await service()
        .storage.from(REPORTS_BUCKET)
        .upload(sentPath, pdf, { contentType: 'application/pdf', upsert: false });
      if (up.error) return refuse('Couldn’t print the report with the note. Try again.', 502);
    }

    const { data, error } = await db.rpc('send_client_report', {
      p_report_id: draft.id,
      p_kind: kind,
      p_note: note ?? undefined,
      p_version: draft.generatedAt,
      p_sent_path: sentPath ?? undefined,
    });
    if (error) {
      // The printed file is nobody's then.
      if (sentPath) await service().storage.from(REPORTS_BUCKET).remove([sentPath]);
      if (error.code === '42501') return refuse('Only an Admin or the client’s AM can send its report.', 403);
      if (error.code === 'P0002') return refuse('That report no longer exists — reload the page.', 404);
      if (error.hint && SQL_WORDS.has(error.hint)) return refuse(`${error.message}.`, 409);
      if (error.code === 'PGRST202')
        return refuse('Sending opens in a minute, once the update finishes.', 503);
      console.error(JSON.stringify({ event: 'send_client_report_failed', code: error.code ?? null }));
      return refuse('Couldn’t send. Check your connection and try again.', 500);
    }
    // Send now; a failure here is retried by the notifier's sweep (the row is queued).
    try {
      await dispatch(service());
    } catch (err) {
      console.error(JSON.stringify({ event: 'client_report_dispatch_failed', error: String(err) }));
    }
    const sent = await service()
      .from('client_report_sends')
      .select('delivered_at, failed_at')
      .eq('id', String(data))
      .maybeSingle();
    return json({
      ok: true,
      sendId: data,
      delivered: !!sent.data?.delivered_at,
      // the provider refused it for good on the first try (staging run, 10 Dec): say so, not "on its way"
      failed: !!sent.data?.failed_at,
    });
  };
}
