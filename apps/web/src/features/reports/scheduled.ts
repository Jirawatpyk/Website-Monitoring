import { BANGKOK_OFFSET_MS, formatDay } from '@dxt/shared';

/**
 * The "Scheduled reports" card's words (boards Reports, MReports S20b; spec §42 item 7; D-083 item 8):
 * each switch's when-line and its next / off note, worked out from `now`. The weekly copy follows
 * D-081 (one email), not the board's Space text. Pure.
 */

export type ScheduledKind = 'daily' | 'weekly' | 'monthly';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** `at` as a Bangkok wall-clock Date (read with getUTC*). */
const wall = (at: Date) => new Date(at.getTime() + BANGKOK_OFFSET_MS);
/** A Bangkok wall-clock moment back to the instant. */
const instant = (w: number) => new Date(w - BANGKOK_OFFSET_MS);

/** The next 09:00 Bangkok at or after `now`, and whether it is today. */
export function nextDigest(now: Date): { at: Date; today: boolean } {
  const w = wall(now);
  const nine = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), 9);
  return w.getTime() < nine ? { at: instant(nine), today: true } : { at: instant(nine + DAY), today: false };
}

/** The next Monday 09:00 Bangkok at or after `now`. */
export function nextWeekly(now: Date): Date {
  const w = wall(now);
  const nineToday = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), 9);
  const ahead = (8 - w.getUTCDay()) % 7; // days to Monday, 0 on a Monday
  const candidate = nineToday + ahead * DAY;
  return instant(candidate > w.getTime() ? candidate : candidate + 7 * DAY);
}

/** The next 1st at 06:00 Bangkok after `now` (the drafts run). */
export function nextDrafts(now: Date): Date {
  const w = wall(now);
  const thisFirst = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), 1, 6);
  return instant(
    w.getTime() < thisFirst ? thisFirst : Date.UTC(w.getUTCFullYear(), w.getUTCMonth() + 1, 1, 6),
  );
}

const day = (at: Date) => formatDay(at, { weekday: true });

/** "A", "A and B", "A, B and C". */
export function namesLine(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export interface ScheduledCard {
  kind: ScheduledKind;
  on: boolean;
  title: string;
  /** The desktop card's description. */
  text: string;
  /** The phone row's short when-line. */
  short: string;
  /** Under the switch: when it next runs, or what switching it off stopped. */
  note: string;
  /** The phone's shorter note (it drops "· switching off takes effect now"). */
  noteShort: string;
}

export function scheduledCards(
  on: { daily: boolean; weekly: boolean; monthly: boolean },
  autoClients: readonly string[],
  clientCount: number,
  now: Date,
): ScheduledCard[] {
  const digest = nextDigest(now);
  const digestWhen = `${digest.today ? 'today' : 'tomorrow'} 09:00`;
  const monday = day(nextWeekly(now));
  const drafts = nextDrafts(now);
  const monthly =
    autoClients.length === 0
      ? 'Drafts on the 1st at 06:00. For each client the AM adds a note in TH or EN, then sends.'
      : autoClients.length === clientCount
        ? 'Drafts on the 1st at 06:00. Every client is emailed from reports@ automatically.'
        : `Drafts on the 1st at 06:00. ${namesLine(autoClients)} ${autoClients.length === 1 ? 'is' : 'are'} emailed from reports@ automatically; for the others the AM adds a note in TH or EN, then sends.`;
  return [
    {
      kind: 'daily',
      on: on.daily,
      title: 'Daily digest',
      text: 'Every day 09:00 in the “DxT Website Reports” Space, in the OK / PROBLEM / DOWN format the CEO uses. A missing digest means the monitor needs checking.',
      short: 'Every day 09:00 · DxT Website Reports Space',
      note: on.daily
        ? `Next ${digestWhen} · switching off takes effect now`
        : `Off — takes effect now · no digest ${digestWhen}`,
      noteShort: on.daily ? `Next ${digestWhen}` : `Off — no digest ${digestWhen}`,
    },
    {
      kind: 'weekly',
      on: on.weekly,
      title: 'Weekly summary',
      text: 'Mondays 09:00 in the “DxT Website Reports” Space, and one email to the people on the weekly list, copied to the CEO. Uptime per site, MTTA / MTTR, downtime still without a root cause, false alerts reviewed.',
      short: 'Mondays 09:00 · Space and one email',
      note: on.weekly
        ? `Next ${monday} 09:00 · switching off takes effect now`
        : `Off — takes effect now · ${monday} is skipped`,
      noteShort: on.weekly ? `Next ${monday} 09:00` : `Off — ${monday} is skipped`,
    },
    {
      kind: 'monthly',
      on: on.monthly,
      title: 'Monthly client report',
      text: monthly,
      short: 'Drafts on the 1st at 06:00',
      note: on.monthly
        ? `Next drafts ${day(drafts)} 06:00`
        : `Off — no drafts or automatic sends on ${formatDay(drafts)}`,
      noteShort: on.monthly
        ? `Next drafts ${day(drafts)} 06:00`
        : `Off — no drafts or automatic sends on ${formatDay(drafts)}`,
    },
  ];
}

/** The page's meta line about delivery (board Reports S20b), from each client's setting. */
export function deliveryMeta(autoClients: readonly string[], clientCount: number): string | null {
  if (clientCount === 0) return null;
  const others = clientCount - autoClients.length;
  if (autoClients.length === 0)
    return 'Each client’s report waits for its AM to review and send (set per client in Settings › Organisation).';
  if (others === 0)
    return 'Every client’s report goes out automatically (set per client in Settings › Organisation).';
  return `${namesLine(autoClients)} ${autoClients.length === 1 ? 'goes' : 'go'} out automatically; the other ${others === 1 ? 'client waits' : `${others} clients wait`} for their AM to review and send (set per client in Settings › Organisation).`;
}
