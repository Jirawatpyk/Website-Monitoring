import 'server-only';
import type { DbClient } from '@dxt/db';
import { bangkokMonth, aggregateUptime } from '@dxt/engine';
import { formatDay, formatDuration, formatPercent, formatTime } from '@dxt/shared';
import { needsRootCause, type ReportFigures } from './figures';
import { monthLabel, reportMonths } from './month';
import {
  liveFigures,
  loadContacts,
  loadDeliveries,
  loadDrafts,
  loadReportClients,
  loadSends,
  type StoredDraft,
} from './queries';
import { sendView, sentTile, type SendView } from './send-state';
import { loadScheduledReports, type ScheduledReports } from './switches';
import { incidentNote, rowWords, type ReportRowWords, type ReportStatus } from './words';

/**
 * The Reports page's data (board Reports, spec §14.12, D-072, D-073 item 13): a closed month reads
 * each client's stored draft — the same figures its PDF printed — and the running month is worked out
 * now. RLS as the signed-in staff member.
 */

export type { ReportStatus } from './words';

export interface ReportRow extends ReportRowWords {
  clientId: string;
  tier1: boolean;
  status: ReportStatus;
  /** How its report goes (D-083); null until `migrate-production` adds the setting. */
  delivery: 'auto' | 'am' | null;
  /** S20b: the pill, Send / Resend and why not (D-083). */
  send: SendView;
  /** The report contacts, for the confirm's To (null: this person can't read them). */
  contacts: string[] | null;
  /** The stored draft's generated_at: the version the person confirms. */
  version: string | null;
  /** "Figures changed after it was sent on 1 Sep — …" (D-083 item 6). */
  changedNote: string | null;
  /** The AM note already printed on this report's file (a send that failed keeps it). */
  amNote: string | null;
}

/** Who is looking: an Admin, or a client's AM, may send (D-083 item 3). */
export interface ReportsViewer {
  id: string;
  role: string;
}

const SENDERS = new Set(['admin', 'responder', 'stakeholder']);

export interface ReportsPage {
  month: string;
  label: string;
  running: boolean;
  closed: string;
  runningMonth: string;
  rows: ReportRow[];
  tiles: { label: string; value: string; caption: string }[];
  /** The three scheduled-report switches (S20b, D-083 item 8). */
  switches: ScheduledReports;
}

export async function loadReportsPage(
  db: DbClient,
  month: string,
  now: Date,
  viewer: ReportsViewer = { id: '', role: 'viewer' },
): Promise<ReportsPage> {
  const months = reportMonths(now);
  const running = month === months.running;
  const { to } = bangkokMonth(month, now);
  const [clients, drafts, deliveries, switches, contacts] = await Promise.all([
    loadReportClients(db, to),
    running ? Promise.resolve(new Map<string, StoredDraft>()) : loadDrafts(db, month),
    loadDeliveries(db),
    loadScheduledReports(db),
    loadContacts(db),
  ]);
  const sends = await loadSends(
    db,
    [...drafts.values()].map((d) => d.id),
  );
  const missing = clients.filter((c) => running || !drafts.get(c.id)?.figures);
  const live = await liveFigures(db, month, now, missing);

  const figures: ReportFigures[] = [];
  const rows: ReportRow[] = [];
  for (const c of clients) {
    const draft = drafts.get(c.id);
    const f = draft?.figures ?? live.get(c.id);
    if (!f) continue;
    figures.push(f);
    const d = deliveries?.get(c.id);
    const canAct = SENDERS.has(viewer.role) && (viewer.role === 'admin' || d?.amUserId === viewer.id);
    const records = draft ? (sends.get(draft.id) ?? []) : [];
    const mine = canAct ? (contacts?.get(c.id) ?? (contacts ? [] : null)) : null;
    const firstSent = records.flatMap((r) => (r.deliveredAt ? [r.deliveredAt] : [])).sort()[0];
    rows.push({
      ...rowWords(f),
      clientId: c.id,
      tier1: c.sites.some((s) => s.tier === 1),
      delivery: d?.delivery ?? null,
      status: running ? 'running' : draft ? (draft.figures ? 'draft' : 'unreadable') : 'not_drafted',
      send: sendView({
        monthKey: month,
        running,
        now,
        delivery: d?.delivery ?? null,
        autoSince: d?.autoSince ?? null,
        draft: draft ? (draft.figures ? 'ok' : 'unreadable') : null,
        needsRootCause: needsRootCause(f),
        sends: records,
        canAct,
        contacts: mine,
        monthlyOn: switches.monthly,
      }),
      contacts: mine,
      version: draft?.generatedAt ?? null,
      amNote: draft?.amNote ?? null,
      changedNote:
        draft?.figuresChangedAt && firstSent
          ? `Figures changed after it was sent on ${formatDay(new Date(firstSent))} — the client has the copy sent then.`
          : null,
    });
  }
  return {
    month,
    label: running ? `${monthLabel(month)} (running)` : monthLabel(month),
    running,
    closed: months.closed,
    runningMonth: months.running,
    rows,
    // "Reports sent" once the delivery setting exists (S20b, §42 item 2)
    tiles: deliveries
      ? [
          ...tilesOf(figures, month, running, now),
          sentTile(
            rows.map((r) => ({ view: r.send, automatic: r.send.automatic })),
            month,
            running,
            switches.monthly,
          ),
        ]
      : tilesOf(figures, month, running, now),
    switches,
  };
}

/** Uptime (every client site, time-weighted), downtime (outages only) and incidents across clients. */
function tilesOf(
  all: readonly ReportFigures[],
  month: string,
  running: boolean,
  now: Date,
): ReportsPage['tiles'] {
  const sites = all.flatMap((f) => f.sites).filter((s) => s.uptime !== null);
  const uptimeLabel = `Uptime · ${running ? `${monthLabel(month, { short: true }).split(' ')[0]} so far` : monthLabel(month, { short: true })}`;
  // an empty month (MReports "Empty month")
  if (!sites.length)
    return [
      { label: uptimeLabel, value: '—', caption: 'No client sites watched' },
      { label: 'Downtime', value: '—', caption: '—' },
      { label: 'Incidents', value: '0', caption: '—' },
    ];
  // time-weighted over every client site, as a client's own figure (spec §5, D-073 item 9)
  const uptime = sites.length
    ? aggregateUptime(
        sites.map((s) => ({
          windowMinutes: s.windowMinutes,
          maintenanceMinutes: s.maintenanceMinutes,
          downMinutes: (1 - s.uptime!) * (s.windowMinutes - s.maintenanceMinutes),
        })),
      )
    : null;
  const sum = (k: 'outages' | 'degraded' | 'open' | 'downMinutes') => all.reduce((n, f) => n + f[k], 0);
  // the tile reads "6 outages · 2 degraded · 2 still open" (board Reports); a row says "1 open"
  const note = incidentNote({ outages: sum('outages'), degraded: sum('degraded'), open: 0 });
  const open = sum('open') ? `${sum('open')} still open` : null;
  return [
    {
      label: uptimeLabel,
      value: uptime === null ? '—' : formatPercent(uptime),
      // the running month says how far it runs (board: "11 client sites · to Fri 25 Sep 10:07")
      caption: `${sites.length} client site${sites.length === 1 ? '' : 's'} · ${running ? `to ${formatDay(now, { weekday: true })} ${formatTime(now)}` : 'maintenance excluded'}`,
    },
    {
      label: 'Downtime',
      value: formatDuration(sum('downMinutes')),
      caption: 'Outages only, across all clients',
    },
    {
      label: 'Incidents',
      value: String(sum('outages') + sum('degraded')),
      caption: note ? [...note.split(', '), ...(open ? [open] : [])].join(' · ') : 'None',
    },
  ];
}
