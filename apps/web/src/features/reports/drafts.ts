import 'server-only';
import type { DbClient, Json } from '@dxt/db';
import { bangkokMonth } from '@dxt/engine';
import type { ReportFigures } from './figures';
import { previousMonth, monthKeyOf } from './month';
import { liveFigures, loadDrafts, loadReportClients } from './queries';
import { loadScheduledReports } from './switches';
import { pdfModel } from './words';

/**
 * The monthly drafts (S20, D-072 item 2, D-073 items 11, 13): every 10 minutes the cron works out the last
 * complete month for every client and stores the draft — figures and PDF — when there is none yet
 * (the first run on the 1st) or when its figures changed since (a root cause added, a false alarm
 * marked). So the page and the PDF of a closed month always read the stored draft. Service role.
 */

export const REPORTS_BUCKET = 'client-reports';

/** 06:00 on the 1st, Bangkok: six hours after the month ends. */
export const DRAFTS_FROM_MS = 6 * 3_600_000;

/** No print starts after this long into a run; the route's limit is 300 s. */
export const DRAFTS_BUDGET_MS = 240_000;

/** S20's one path per month, still written while the database is a step behind (S20b). */
export const draftPath = (clientId: string, monthKey: string) => `${clientId}/${monthKey}.pdf`;

/**
 * S20b (D-083): a file per print, so a sent (frozen) report points at a file no later run rewrites.
 * The name is the print's epoch milliseconds.
 */
export const printPath = (clientId: string, monthKey: string, at: number) =>
  `${clientId}/${monthKey}/${at}.pdf`;

/** 09:00 on the 1st, Bangkok: the automatic sends start (D-083 item 4). */
export const AUTO_SEND_FROM_MS = 9 * 3_600_000;

/** JSON with every object's keys sorted, so the stored copy (jsonb reorders keys) compares equal. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** The figures without the moment they were worked out: what decides whether a draft changed. */
const comparable = (f: ReportFigures) => stableJson({ ...f, generatedAt: null });

export type DraftsResult = {
  ok: boolean;
  month: string;
  clients: number;
  made: number;
  refreshed: number;
  unchanged: number;
  failed: number;
  /** Left for the next run: no print starts after `DRAFTS_BUDGET_MS`, so the run always reports. */
  deferred: number;
  /** The "Monthly client report" switch is off (D-083 item 8): no new drafts and no automatic sends. */
  off?: true;
  /** S20b: sent reports left as they are (their figures compared only). */
  frozen?: number;
  /** S20b: automatic sends queued this run, and reports held by the root-cause gate. */
  autoSent?: number;
  held?: number;
};

export async function runReportDrafts(
  db: DbClient,
  now: Date,
  render: (model: ReturnType<typeof pdfModel>) => Promise<Buffer>,
  clock: () => number = Date.now,
): Promise<DraftsResult> {
  const month = previousMonth(monthKeyOf(now));
  const { to } = bangkokMonth(month, now);
  // the drafts are made from 06:00 on the 1st (board Reports), once the last day's rollups are in
  if (now.getTime() - to.getTime() < DRAFTS_FROM_MS) {
    return { ok: true, month, clients: 0, made: 0, refreshed: 0, unchanged: 0, failed: 0, deferred: 0 };
  }
  // The switch off (D-083 item 8): no new drafts and no automatic sends; a draft already made still
  // follows its figures, so the AM can send it by hand once its root causes are in.
  const monthlyOn = (await loadScheduledReports(db)).monthly;
  const clients = await loadReportClients(db, to);
  const [figures, drafts] = await Promise.all([liveFigures(db, month, now, clients), loadDrafts(db, month)]);
  const out: DraftsResult = {
    ok: true,
    month,
    clients: clients.length,
    made: 0,
    refreshed: 0,
    unchanged: 0,
    failed: 0,
    deferred: 0,
    ...(monthlyOn ? {} : { off: true as const }),
  };
  const started = clock();
  // Clients whose changed figures weren't stored this run: their old draft must not go out (db review M3).
  const stale = new Set<string>();
  // …and only what this run confirmed is current goes out automatically (db re-review L2).
  const confirmed = new Set<string>();
  for (const c of clients) {
    const f = figures.get(c.id);
    if (!f) continue;
    const stored = drafts.get(c.id);
    // A sent report is frozen (D-083 item 6): never reprinted; the page says when its figures moved.
    if (stored?.frozenAt) {
      out.frozen = (out.frozen ?? 0) + 1;
      const changed = !stored.figures || comparable(stored.figures) !== comparable(f);
      if (changed !== (stored.figuresChangedAt !== null)) {
        const noted = await db.rpc('note_client_report_change', {
          p_report_id: stored.id,
          p_changed: changed,
        });
        if (noted.error)
          console.error(JSON.stringify({ job: 'report-drafts', client: c.id, error: noted.error.message }));
      }
      continue;
    }
    if (!monthlyOn && !stored) continue;
    if (stored?.figures && comparable(stored.figures) === comparable(f)) {
      out.unchanged++;
      confirmed.add(c.id);
      continue;
    }
    // the cron has 300 s: stop starting prints in time to answer (as the crawler stops at 95 s)
    if (clock() - started > DRAFTS_BUDGET_MS) {
      stale.add(c.id);
      out.deferred++;
      continue;
    }
    try {
      const pdf = await render(pdfModel(f));
      const saved = await saveDraft(db, c.id, month, f, pdf, clock());
      if (saved !== 'frozen') confirmed.add(c.id);
      if (saved === 'frozen') out.frozen = (out.frozen ?? 0) + 1;
      else if (stored) out.refreshed++;
      else out.made++;
    } catch (err) {
      // one client's failure never stops the others; the next run (10 min) tries again
      stale.add(c.id);
      out.failed++;
      out.ok = false;
      console.error(
        JSON.stringify({
          job: 'report-drafts',
          client: c.id,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  // From 09:00 on the 1st (D-083 item 4): each automatic client's report goes once its gate is
  // clear; SQL decides who is automatic, which months count and the root-cause gate.
  if (monthlyOn && now.getTime() - to.getTime() >= AUTO_SEND_FROM_MS) {
    for (const d of drafts.values()) {
      if (d.frozenAt || stale.has(d.clientId) || !confirmed.has(d.clientId)) continue;
      const sent = await db.rpc('engine_auto_send_client_report', {
        p_report_id: d.id,
        p_now: now.toISOString(),
      });
      if (sent.error) {
        // The deploy runs before `migrate-production`: nothing to send yet.
        if (sent.error.code === 'PGRST202') break;
        out.ok = false;
        console.error(JSON.stringify({ job: 'report-drafts', report: d.id, error: sent.error.message }));
        continue;
      }
      if (sent.data === 'queued') out.autoSent = (out.autoSent ?? 0) + 1;
      if (sent.data === 'held') out.held = (out.held ?? 0) + 1;
    }
  }
  return out;
}

/**
 * Stores one print: the PDF under its own name, then the row through `save_client_report_draft`,
 * which never touches a frozen row. The file the row pointed at before is removed (its row moved
 * off it); a print that lost to a send is removed too. A database a step behind gets S20's write.
 */
async function saveDraft(
  db: DbClient,
  clientId: string,
  month: string,
  f: ReportFigures,
  pdf: Buffer,
  at: number,
): Promise<'saved' | 'frozen'> {
  const bucket = db.storage.from(REPORTS_BUCKET);
  const path = printPath(clientId, month, at);
  const up = await bucket.upload(path, pdf, { contentType: 'application/pdf', upsert: false });
  if (up.error) throw new Error(`upload: ${up.error.message}`);
  const row = await db.rpc('save_client_report_draft', {
    p_client_id: clientId,
    p_month: `${month}-01`,
    p_figures: f as unknown as Json,
    p_path: path,
    p_generated_at: f.generatedAt,
  });
  if (row.error?.code === 'PGRST202') {
    await bucket.remove([path]);
    const legacy = draftPath(clientId, month);
    const old = await bucket.upload(legacy, pdf, { contentType: 'application/pdf', upsert: true });
    if (old.error) throw new Error(`upload: ${old.error.message}`);
    const upsert = await db.from('client_reports').upsert(
      {
        client_id: clientId,
        month: `${month}-01`,
        figures: f,
        storage_path: legacy,
        generated_at: f.generatedAt,
      },
      { onConflict: 'client_id,month' },
    );
    if (upsert.error) throw new Error(`client_reports: ${upsert.error.message}`);
    return 'saved';
  }
  if (row.error) {
    await bucket.remove([path]);
    throw new Error(`save_client_report_draft: ${row.error.message}`);
  }
  // null: a send froze the report while this printed — the sent file stays, this one goes.
  if (row.data === null) {
    await bucket.remove([path]);
    return 'frozen';
  }
  // Best effort: a file left behind is never read (its row points elsewhere).
  if (row.data && row.data !== path) await bucket.remove([row.data]);
  return 'saved';
}
