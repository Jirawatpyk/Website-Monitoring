import { formatDay } from '@dxt/shared';
import { monthLabel, nextMonth } from './month';

/**
 * Where a client's report stands in sending (boards Reports / MReports S20b, spec §42 items 6–8,
 * D-083): the pill, Send or Resend, and the reason when it can't be pressed. Pure; the SQL checks
 * every rule again when someone presses Send.
 */

export interface SendRecord {
  kind: 'auto' | 'manual' | 'resend';
  deliveredAt: string | null;
  failedAt: string | null;
  createdAt: string;
  /** Who pressed Send (null for the automatic one). */
  by: string | null;
}

export interface SendInput {
  monthKey: string;
  running: boolean;
  now: Date;
  /** null: the setting isn't there yet (before migrate-production). */
  delivery: 'auto' | 'am' | null;
  /** When the client turned automatic; a month that closed before it is the AM's. */
  autoSince: string | null;
  /** The stored draft's state; null = no draft yet. */
  draft: 'ok' | 'unreadable' | null;
  needsRootCause: boolean;
  sends: readonly SendRecord[];
  /** An Admin, or the client's AM (D-083 item 3). */
  canAct: boolean;
  /** The report contacts (null when this person can't read them). */
  contacts: readonly string[] | null;
  /** The "Monthly client report" switch (D-083 item 8): off, nothing goes by itself. */
  monthlyOn?: boolean;
}

export type SendTone = 'ready' | 'neutral' | 'warning';

export interface SendView {
  /** The pill; null keeps S20's draft status (no draft yet, out of date). */
  pill: { words: string; tone: SendTone } | null;
  action: 'send' | 'resend';
  /** Why Send / Resend can't be pressed; null when it can. */
  reason: string | null;
  /** This month goes out by itself (an automatic client, and it closed after the client turned so). */
  automatic: boolean;
  /** A draft is stored (only a stored draft can be waiting for the AM). */
  drafted: boolean;
  /** Delivered at least once. */
  sent: boolean;
  sentAutomatically: boolean;
  /** "It already went out automatically on 1 Sep." / "It already went out on 3 Sep (sent by Thee)." */
  resendLine: string | null;
}

const BANGKOK_MS = 7 * 3_600_000;
const dayOf = (iso: string) => formatDay(new Date(iso));
/** "1 Oct": the 1st of the month after `monthKey`. */
const firstAfter = (monthKey: string) =>
  `1 ${monthLabel(nextMonth(monthKey), { short: true }).split(' ')[0]}`;

/** 09:00 Bangkok on the 1st after the month (D-083 item 4). */
function autoFrom(monthKey: string): number {
  const [y, m] = nextMonth(monthKey).split('-').map(Number) as [number, number];
  return Date.UTC(y, m - 1, 1, 9) - BANGKOK_MS;
}
/** When the month ends in Bangkok. */
function monthEnd(monthKey: string): number {
  const [y, m] = nextMonth(monthKey).split('-').map(Number) as [number, number];
  return Date.UTC(y, m - 1, 1) - BANGKOK_MS;
}

export const SEND_WORDS = {
  notYours: 'Only an Admin or the client’s AM can send its report.',
  noContacts: 'No report contact yet — an Admin adds one on Settings › Organisation.',
  rootCause: 'Can’t send: an incident still needs a root cause.',
  sending: 'It is being sent now.',
  noDraft: 'No draft yet — it is made on its own within a few minutes.',
  monthlyOff: 'No draft — monthly reports are switched off (Scheduled reports below).',
  unreadable: 'Report contacts couldn’t be read — reload the page.',
  remaking: 'The draft is being made again — try again in a few minutes.',
} as const;

export function sendView(i: SendInput): SendView {
  const delivered = i.sends
    .filter((s) => s.deliveredAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const first = delivered[0];
  const latest = [...i.sends].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const pending = i.sends.some((s) => !s.deliveredAt && !s.failedAt);
  const automatic =
    i.monthlyOn !== false &&
    i.delivery === 'auto' &&
    (!i.autoSince || monthEnd(i.monthKey) > new Date(i.autoSince).getTime());

  const pill = ((): SendView['pill'] => {
    if (i.running)
      return automatic
        ? { words: `Sends automatically ${firstAfter(i.monthKey)}`, tone: 'neutral' }
        : { words: 'Month running', tone: 'neutral' };
    if (first?.deliveredAt)
      return first.kind === 'auto'
        ? { words: `Sent automatically ${dayOf(first.deliveredAt)}`, tone: 'ready' }
        : {
            words: `Sent by ${first.by ?? 'an Admin'} ${dayOf(first.deliveredAt)}`,
            tone: 'ready',
          };
    if (pending) return { words: 'Sending now', tone: 'neutral' };
    if (latest?.failedAt) return { words: 'Send failed — try again', tone: 'warning' };
    if (!i.draft || i.draft === 'unreadable') return null;
    if (automatic)
      return i.now.getTime() < autoFrom(i.monthKey)
        ? { words: `Sends automatically ${firstAfter(i.monthKey)}`, tone: 'neutral' }
        : i.needsRootCause
          ? { words: 'Held — sends once root causes are in', tone: 'warning' }
          : { words: 'Sending now', tone: 'neutral' };
    return i.delivery ? { words: 'Draft, AM sends', tone: 'neutral' } : null;
  })();

  const reason = !i.canAct
    ? SEND_WORDS.notYours
    : i.running
      ? i.monthlyOn === false
        ? 'Month still running — monthly reports are switched off.'
        : `Month still running — the report drafts on ${firstAfter(i.monthKey)}.`
      : !i.draft
        ? i.monthlyOn === false
          ? SEND_WORDS.monthlyOff
          : SEND_WORDS.noDraft
        : i.draft === 'unreadable'
          ? SEND_WORDS.remaking
          : pending
            ? SEND_WORDS.sending
            : i.needsRootCause
              ? SEND_WORDS.rootCause
              : i.contacts === null
                ? SEND_WORDS.unreadable
                : i.contacts.length === 0
                  ? SEND_WORDS.noContacts
                  : null;

  return {
    pill,
    action: first ? 'resend' : 'send',
    reason,
    automatic,
    drafted: i.draft !== null,
    sent: !!first,
    sentAutomatically: first?.kind === 'auto',
    resendLine: first?.deliveredAt
      ? first.kind === 'auto'
        ? `It already went out automatically on ${dayOf(first.deliveredAt)}. The client gets a second copy.`
        : `It already went out on ${dayOf(first.deliveredAt)} (sent by ${first.by ?? 'an Admin'}). The client gets a second copy.`
      : null,
  };
}

/** The "Reports sent" tile (boards Reports / MReports S20b). */
export function sentTile(
  rows: readonly { view: SendView; automatic: boolean }[],
  monthKey: string,
  running: boolean,
  monthlyOn = true,
): { label: string; value: string; caption: string } {
  if (running) {
    const auto = rows.filter((r) => r.automatic).length;
    return {
      label: 'Reports sent',
      value: '—',
      caption: monthlyOn
        ? `${firstAfter(monthKey)}: ${auto} automatic, ${rows.length - auto} to their AM`
        : 'Monthly reports are switched off',
    };
  }
  const sent = rows.filter((r) => r.view.sent);
  const auto = sent.filter((r) => r.view.sentAutomatically).length;
  const waiting = rows.filter((r) => r.view.drafted && !r.view.sent && !r.automatic).length;
  return {
    label: 'Reports sent',
    value: `${sent.length} / ${rows.length}`,
    caption: `${auto} automatic · ${waiting} draft${waiting === 1 ? '' : 's'} waiting for the AM`,
  };
}
