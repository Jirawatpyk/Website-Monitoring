/**
 * Incidents list, resolve gate and timeline — pure rules for S07 (FR-06, spec §11, §14.3, §15.4,
 * §16.1–5, §19, D-032, D-033). Everything here takes `now` and plain rows, so the table tests can
 * use the boards' samples.
 */
import {
  canResolve,
  metricDropsOf,
  MIN_DOWN_INCIDENTS,
  mttrMinutes,
  outageMinutes,
  episodesFromTimeline,
  openEpisode,
  settledOutageMinutes,
  responseKpis,
  UNKNOWN_ROOT_CAUSE,
  type MetricIncident,
  type ResolveBlocker,
} from '@dxt/engine';
import { expiryNow } from '@dxt/notifier';
import {
  clockMinutes,
  CLOSED_INCIDENT_STATES,
  formatAckedCount,
  formatConfirmedBy,
  confirmedByWafOf,
  formatDay,
  formatDuration,
  formatShortWhen,
  formatTime,
  formatTimeWithSeconds,
  formatWhen,
  isSameBangkokDay,
  ROOT_CAUSE_CATEGORIES,
  ROOT_CAUSE_LABELS,
  TRIGGER_LABELS,
  type IncidentState,
  type RootCauseCategory,
  type Severity,
  type Trigger,
} from '@dxt/shared';

// ── List ─────────────────────────────────────────────────────────────────

/** One incident as the list needs it (`listIncidents`). Times are ISO strings. */
export interface ListIncident {
  id: string;
  number: number;
  siteId: string;
  siteName: string;
  tier: number;
  severity: Severity;
  trigger: Trigger;
  state: IncidentState;
  escalationLevel: number;
  startedAt: string;
  /** When the outage started, for a PROBLEM raised to DOWN (D-021); else null. */
  downStartedAt: string | null;
  detectedAt: string;
  ackedAt: string | null;
  ackedByName: string | null;
  recoveredAt: string | null;
  resolvedAt: string | null;
  autoResolved: boolean;
  isFlapping: boolean;
  isManual: boolean;
  ownerName: string | null;
  /** The site's owners: who may acknowledge it (`mayAcknowledge`, D-016). */
  primaryOwnerId: string | null;
  backupOwnerId: string | null;
  /** The person L0 paged (S10): the person on call outside response hours, else null (the owner). */
  l0UserId?: string | null;
  rootCauseCategory: string | null;
  rootCause: string | null;
  rootCauseFix: string | null;
  /** D-077: what stops it happening again (internal); absent from older fixtures. */
  preventiveAction?: string | null;
  /** Its drops from the timeline (`episodesFromTimeline`), for how long it was down (`outageMinutes`). */
  drops: { start: string; end: string | null; severity: Severity; confirmedAt?: string | null }[];
  /** §37.9: the home page came back with something still failing (`listStillFailing`); else null. */
  stillFailing?: ListStillFailing | null;
}

export interface ListStillFailing {
  homeBackAt: string;
  /** "/booking"; null for the home page's own chain. */
  path: string | null;
  /** "Key page", "TLS chain". */
  trigger: string;
  /** "404", "TLS chain misconfigured" — what still fails, short. */
  failure: string | null;
  /** What made it DOWN ("Browser", "Hard fail"); the incident's own trigger when not known. */
  downTrigger?: string;
}

export type DesktopView = 'needs_action' | 'done' | 'all';
export type PhoneView = 'open' | 'unacked' | 'past';
export type SeverityFilter = 'all' | Severity;
export type PeriodDays = 30 | 7;

export interface ListFilters {
  view: DesktopView | PhoneView;
  severity: SeverityFilter;
  siteId: string | null;
  period: PeriodDays;
}

export const DEFAULT_FILTERS: ListFilters = {
  view: 'needs_action',
  severity: 'all',
  siteId: null,
  period: 30,
};

const CLOSED: readonly IncidentState[] = CLOSED_INCIDENT_STATES;
const WAITING_ACK: readonly IncidentState[] = ['unacked', 'escalated'];

/** Open = any state before Resolved (spec §19, §21.2). */
export const isOpen = (i: Pick<ListIncident, 'state'>) => !CLOSED.includes(i.state);

/**
 * D-032: "Unacked" counts DOWN incidents waiting for an ack — the Overview's banners and card. DOWN now
 * (`nowSeverity`), as the Overview's Live issues read the drop in progress: one back from DOWN with a
 * PROBLEM still open isn't an unacked DOWN (§19.7).
 */
export const isUnackedDown = (i: Pick<ListIncident, 'state' | 'severity' | 'recoveredAt' | 'drops'>) =>
  nowSeverity(i) === 'down' && WAITING_ACK.includes(i.state);

/** Needs action (Incidents) = everything not done: open, Needs root cause, In review. */
const needsAction = (i: ListIncident) => i.state !== 'resolved' && i.state !== 'closed';

/**
 * Sort (Incidents footer, D-033): unacked / escalated DOWN first, then the other open ones, then those
 * waiting for a root cause or review, then the done ones. Inside the first group escalated before
 * unacked, then the longest wait (§21.4, as the Overview); inside the others the newest start first.
 */
export function sortGroup(i: ListIncident): number {
  if (isUnackedDown(i)) return 0;
  if (i.state === 'needs_root_cause' || i.state === 'in_review') return 2;
  if (isOpen(i)) return 1;
  return 3;
}

export function sortIncidents(list: readonly ListIncident[]): ListIncident[] {
  const escalated = (i: ListIncident) => (i.state === 'escalated' ? 0 : 1);
  return [...list].sort((a, b) => {
    const group = sortGroup(a) - sortGroup(b);
    if (group) return group;
    if (sortGroup(a) === 0) {
      return escalated(a) - escalated(b) || a.detectedAt.localeCompare(b.detectedAt) || a.number - b.number;
    }
    return b.startedAt.localeCompare(a.startedAt) || b.number - a.number;
  });
}

const inView = (i: ListIncident, view: ListFilters['view']) => {
  switch (view) {
    case 'needs_action':
      return needsAction(i);
    case 'done':
      return !needsAction(i);
    case 'open':
      return isOpen(i);
    case 'unacked':
      return isUnackedDown(i);
    case 'past':
      return !isOpen(i);
    default:
      return true;
  }
};

/** In the period: started in it, or still open (an old incident still waiting stays on the list). */
const inPeriod = (i: ListIncident, days: PeriodDays, now: Date) =>
  isOpen(i) || new Date(i.startedAt).getTime() >= now.getTime() - days * 86_400_000;

export interface FilteredList {
  rows: ListIncident[];
  /** Short PROBLEMs that resolved on their own (§16.1, D-024), left out of every view. */
  hiddenAutoResolved: number;
}

export function filterIncidents(list: readonly ListIncident[], f: ListFilters, now: Date): FilteredList {
  const matching = list.filter(
    (i) =>
      inPeriod(i, f.period, now) &&
      // what it is now (§37, D-064), as the badge beside it
      (f.severity === 'all' || nowSeverity(i) === f.severity) &&
      (!f.siteId || i.siteId === f.siteId) &&
      inView(i, f.view),
  );
  return {
    rows: sortIncidents(matching.filter((i) => !i.autoResolved)),
    hiddenAutoResolved: matching.filter((i) => i.autoResolved).length,
  };
}

export const isDefaultFilter = (f: ListFilters) => f.severity === 'all' && !f.siteId && f.period === 30;

/** Desktop view options with their counts ("Needs action · 4"). */
export function desktopViewCounts(list: readonly ListIncident[], f: ListFilters, now: Date) {
  const count = (view: DesktopView) => filterIncidents(list, { ...f, view }, now).rows.length;
  return { needs_action: count('needs_action'), done: count('done'), all: count('all') };
}

/** Phone views: "Open 3" · "Unacked 1" · "Past". */
export function phoneViewCounts(list: readonly ListIncident[], now: Date) {
  const f = { ...DEFAULT_FILTERS };
  const count = (view: PhoneView) => filterIncidents(list, { ...f, view }, now).rows.length;
  return { open: count('open'), unacked: count('unacked'), past: count('past') };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The count line next to the view control (Incidents, MIncidents). */
export function countLabel(list: readonly ListIncident[], f: ListFilters, now: Date): string {
  const { rows, hiddenAutoResolved } = filterIncidents(list, f, now);
  const period = `last ${f.period} days`;
  switch (f.view) {
    case 'needs_action': {
      if (!isDefaultFilter(f)) return `${plural(rows.length, 'incident')} · ${period}`;
      const open = rows.filter(isOpen).length;
      const review = rows.filter((i) => i.state === 'in_review').length;
      return review ? `${open} open + ${review} review awaiting sign-off` : `${open} open`;
    }
    case 'open':
      return `${rows.length} open · unacknowledged first`;
    case 'unacked':
      return `${rows.length} not acknowledged`;
    case 'past': {
      const hidden = hiddenAutoResolved
        ? ` · ${plural(hiddenAutoResolved, 'short PROBLEM')} auto-resolved (hidden)`
        : '';
      return `Last ${f.period} days · all ${rows.length} resolved, in review or closed${hidden}`;
    }
    default:
      return `${plural(rows.length, 'incident')} · ${period}`;
  }
}

/** "N shown · M short PROBLEMs auto-resolved in < 5 min are hidden." (§16.1) — none in Needs action. */
export function hiddenNote(list: readonly ListIncident[], f: ListFilters, now: Date): string | null {
  if (f.view === 'needs_action' || f.view === 'open' || f.view === 'unacked') return null;
  const { rows, hiddenAutoResolved } = filterIncidents(list, f, now);
  if (!hiddenAutoResolved) return null;
  return `${rows.length} shown · ${plural(hiddenAutoResolved, 'short PROBLEM')} auto-resolved in < 5 min ${hiddenAutoResolved === 1 ? 'is' : 'are'} hidden.`;
}

/** Elapsed whole minutes, at least 1 (how long someone has waited). */
const minutesBetween = (from: string, to: Date) =>
  Math.max(1, Math.floor((to.getTime() - new Date(from).getTime()) / 60_000));

/**
 * How long it was down (D-033): the sum of its drops, DOWN ones only for a DOWN incident, in whole clock
 * minutes — the number Site detail, MTTR and the Chat / email messages use. Without drops (no timeline
 * read) it falls back to first failed check → recovered, or now while still down.
 */
export function durationMinutes(
  i: Pick<ListIncident, 'startedAt' | 'recoveredAt' | 'resolvedAt' | 'drops'>,
  now: Date,
): number {
  const fromDrops = outageMinutes(
    i.drops.map((d) => ({
      start: new Date(d.start),
      end: d.end ? new Date(d.end) : null,
      severity: d.severity,
    })),
    now,
  );
  if (fromDrops !== null) return fromDrops;
  const end = i.recoveredAt ?? i.resolvedAt;
  return clockMinutes(new Date(i.startedAt), end ? new Date(end) : now);
}

/**
 * What it is now (spec §19.7, D-023): the severity of the drop in progress. A DOWN whose home page came
 * back while a key page or the certificate chain still fails carries on as a PROBLEM — the incident's own
 * severity stays DOWN for the record (and for how long it was down), but the page words it as a PROBLEM.
 * Recovered, or no drop read: the incident's own severity.
 */
export function nowSeverity(i: Pick<ListIncident, 'severity' | 'recoveredAt' | 'drops'>): Severity {
  const open = openEpisode(i.drops);
  return !i.recoveredAt && open ? open.severity : i.severity;
}

/**
 * The header of a DOWN that came back with something still failing (spec §19.7: "titled by what still
 * fails, e.g. '/booking still failing after the home page came back'"): the newest PROBLEM AGAIN names it.
 * Call it only while `nowSeverity` is a PROBLEM on a DOWN incident.
 */
export function stillFailingHeader(
  site: string,
  events: readonly Pick<EventRow, 'type' | 'at' | 'payload'>[],
): StillFailingHeader {
  const relapse = [...events]
    .filter((e) => e.type === 'relapsed' && e.payload.severity === 'problem')
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const plain = { title: `${site} has a problem`, partial: null };
  if (!relapse) return { ...plain, cause: null };
  const p = relapse.payload;
  const key = p.keyPage && typeof p.keyPage === 'object' ? (p.keyPage as Record<string, unknown>) : null;
  // §37.2 meta line: "Key page /booking → HTTP 404 (BKK, SIN, TYO)"
  const cause = text(key?.cause) ? `Key page ${text(key?.cause)}` : text(p.cause);
  // Only D-023's partial recovery (the engine stamps `homeBackAt`): a DOWN that recovered fully and later
  // had a key page fail isn't "still failing" — it failed again.
  const homeBackAt = text(p.homeBackAt);
  if (!homeBackAt) return { ...plain, cause };
  const path = text(key?.path);
  const trigger = text(p.trigger);
  const code = trigger && trigger in TRIGGER_LABELS ? (trigger as Trigger) : null;
  const partial = {
    homeBackAt,
    path,
    monitorUrl: text(p.monitorUrl),
    trigger: code ? TRIGGER_LABELS[code] : path ? 'Key page' : null,
    triggerCode: code,
  };
  // §37.1: short — "VOCA · /booking still failing"; the home page's own certificate chain (no key page)
  // "ENEOS Industrial · TLS chain misconfigured".
  if (path)
    return { title: `${site} · ${path} still failing`, short: `${path} still failing`, cause, partial };
  const what = text(p.summary);
  return what
    ? { title: `${site} · ${what}`, short: what, cause, partial }
    : { title: `${site} has a problem`, cause, partial };
}

/** What a partial recovery's words are built from (D-087). */
export interface StillWords {
  path: string | null;
  code: Trigger | null;
  /** "Redirect", "SSL expiring" — the label of `code`. */
  trigger: string;
  /** The home page's own chain: "TLS chain misconfigured". */
  what: string;
}

/** An SSL / domain expiry still due after the DOWN (D-068): it ends at the renewal, not after OK rounds. */
export function isExpiry(s: Pick<StillWords, 'code' | 'path'>): boolean {
  return !s.path && (s.code === 'ssl' || s.code === 'domain');
}

/**
 * What still fails, short (D-087): "/booking still failing", the home page's own chain "TLS chain
 * misconfigured", an expiry "still SSL expiring" (the timeline's "Back up · still …"), blocked "blocked by
 * bot protection · not verified", else "Redirect still failing". The facts strip, the note's lead and a
 * title whose cause has changed since the PROBLEM AGAIN all read it.
 */
export function stillPhrase(s: StillWords): string {
  if (s.path) return `${s.path} still failing`;
  if (s.code === 'tls_chain') return s.what;
  if (s.code === 'blocked_unverified') return 'blocked by bot protection · not verified';
  if (isExpiry(s)) return `still ${s.trigger}`;
  return `${s.trigger} still failing`;
}

export interface StillFailingHeader {
  title: string;
  /** §37.1: the phone's h1 without the site ("/booking still failing"); the site sits above it. */
  short?: string;
  cause: string | null;
  /** D-023's partial recovery: when the home page came back, the key page still failing, its trigger. */
  partial: {
    homeBackAt: string;
    path: string | null;
    monitorUrl: string | null;
    trigger: string | null;
    /** The PROBLEM AGAIN's own trigger code: only `tls_chain` is worded as the home page's chain (D-029). */
    triggerCode: Trigger | null;
  } | null;
}

/** The trigger as the list writes it: "Hard fail", "Slow, flapped"; §37.9 "Key page · was Hard fail". */
export function triggerWords(i: Pick<ListIncident, 'trigger' | 'isFlapping' | 'stillFailing'>): string {
  const own = `${TRIGGER_LABELS[i.trigger]}${i.isFlapping ? ', flapped' : ''}`;
  if (!i.stillFailing) return own;
  const was = i.stillFailing.downTrigger
    ? `${i.stillFailing.downTrigger}${i.isFlapping ? ', flapped' : ''}`
    : own;
  return `${i.stillFailing.trigger} · was ${was}`;
}

/**
 * §37.9: a list row's partial recovery, from its drop events — the same gate as the incident page (a DOWN
 * whose drop in progress is a PROBLEM that came with `homeBackAt`).
 */
export function listStillFailing(
  i: Pick<ListIncident, 'severity' | 'recoveredAt' | 'drops' | 'siteName'>,
  events: readonly Pick<EventRow, 'type' | 'at' | 'payload'>[],
): ListStillFailing | null {
  if (i.severity !== 'down' || nowSeverity(i) !== 'problem') return null;
  const h = stillFailingHeader(i.siteName, events);
  if (!h.partial) return null;
  const relapse = [...events]
    .filter((e) => e.type === 'relapsed' && e.payload.severity === 'problem')
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  const detail = relapse?.payload.detail as { failing?: { statusCode?: number | null }[] } | undefined;
  const code = detail?.failing?.find((f) => typeof f.statusCode === 'number')?.statusCode;
  const summary = typeof relapse?.payload.summary === 'string' ? relapse.payload.summary : null;
  return {
    homeBackAt: h.partial.homeBackAt,
    path: h.partial.path,
    trigger: h.partial.trigger ?? TRIGGER_LABELS.key_page,
    failure: code ? String(code) : h.partial.path ? null : summary,
  };
}

export const rootCauseLabel = (category: string | null) =>
  category && (ROOT_CAUSE_CATEGORIES as readonly string[]).includes(category)
    ? ROOT_CAUSE_LABELS[category as RootCauseCategory]
    : null;

const shorten = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The "Next / ack" cell (desktop) and the card's last line (phone): what happens or happened next. */
export function nextLine(
  i: ListIncident,
  now: Date,
  /** MIncidents writes "Acknowledged by Ploy 09:58"; the desktop column "Acked by …". */
  long = false,
): { text: string; tone: 'danger' | 'warning' | 'secondary' } {
  if (WAITING_ACK.includes(i.state)) {
    const waited = minutesBetween(i.detectedAt, now);
    return {
      text: `${formatDuration(waited)} unacked`,
      tone: nowSeverity(i) === 'down' ? 'danger' : 'warning',
    };
  }
  // §37.9: why it is still open — the home page is back, something still fails (warning, as the board)
  if (i.stillFailing && !i.recoveredAt) {
    const s = i.stillFailing;
    const what = s.path
      ? long
        ? `${s.path} still failing`
        : [s.path, s.failure].filter(Boolean).join(' ')
      : (s.failure ?? 'still failing');
    return {
      text: `Home page back ${formatShortWhen(new Date(s.homeBackAt), now)} · ${what}`,
      tone: 'warning',
    };
  }
  if (i.state === 'acknowledged') {
    return {
      text: [
        i.ackedByName ? `${long ? 'Acknowledged' : 'Acked'} by ${i.ackedByName}` : 'Acknowledged',
        i.ackedAt ? formatTime(new Date(i.ackedAt)) : null,
      ]
        .filter(Boolean)
        .join(' '),
      tone: 'secondary',
    };
  }
  if (i.state === 'monitoring') {
    const when = i.recoveredAt ? ` ${formatTime(new Date(i.recoveredAt))}` : '';
    return { text: `Recovered${when} — watching for 2 OK rounds`, tone: 'secondary' };
  }
  if (i.state === 'needs_root_cause') {
    return { text: 'Recovered — add a root cause to resolve', tone: 'warning' };
  }
  const summary = i.rootCauseFix ?? i.rootCause;
  return {
    text: summary ? shorten(summary) : (rootCauseLabel(i.rootCauseCategory) ?? 'Resolved'),
    tone: 'secondary',
  };
}

/** EmptyStates panel 2: with nothing open, what was last true ("Last one: …, N in the last 7 days"). */
export function lastOneLine(all: readonly ListIncident[], now: Date): string {
  // auto-resolved PROBLEMs are hidden everywhere (D-033): not the "last one", not in the count; the list
  // also holds older incidents resolved in the 30 days, for MTTA (D-076) — the 30-day period, as the views
  const list = all.filter((i) => !i.autoResolved && inPeriod(i, 30, now));
  const last = [...list].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  if (!last) return 'No incidents in the last 30 days.';
  const week = list.filter((i) => Date.parse(i.startedAt) >= now.getTime() - 7 * 86_400_000).length;
  const what = `${last.siteName}, ${last.severity === 'down' ? 'Down' : 'Problem'} ${formatDuration(durationMinutes(last, now))}`;
  const back = last.recoveredAt
    ? `, recovered ${formatWhen(new Date(last.recoveredAt), now, { midSentence: true })}`
    : '';
  return `Last one: ${what}${back}. ${week} ${week === 1 ? 'incident' : 'incidents'} in the last 7 days.`;
}

// ── KPIs ─────────────────────────────────────────────────────────────────

export interface ListKpis {
  open: number;
  openCaption: string;
  unacked: number;
  unackedCaption: string;
  /** Escalated (a step paged someone, S08) and still not acknowledged. */
  escalated: number;
  escalatedCaption: string;
  needsRootCause: number;
  needsRootCauseCaption: string;
  /** MTTA as the Overview counts it (D-032, D-075): null until 3 DOWN incidents in 30 days. */
  mttaSeconds: number | null;
  mttaEnough: boolean;
  /** "1 of 8 acknowledged" beside the mean (D-075). */
  mttaAckedCaption: string;
  /** MTTR · DOWN only · median (D-033). */
  mttrMinutes: number | null;
}

const toMetric = (i: ListIncident): MetricIncident => ({
  severity: i.severity,
  tier: i.tier,
  startedAt: new Date(i.startedAt),
  downStartedAt: i.downStartedAt ? new Date(i.downStartedAt) : null,
  detectedAt: new Date(i.detectedAt),
  ackedAt: i.ackedAt ? new Date(i.ackedAt) : null,
  isManual: i.isManual,
  // D-075: from the confirm of the drop the ack answered — the same rule as the Overview and weekly
  drops: metricDropsOf(
    i.drops.map((d) => ({
      start: new Date(d.start),
      end: d.end ? new Date(d.end) : null,
      severity: d.severity,
      ...(d.confirmedAt ? { confirmedAt: new Date(d.confirmedAt) } : {}),
    })),
  ),
});

export function listKpis(list: readonly ListIncident[], now: Date): ListKpis {
  const open = list.filter(isOpen);
  // What each is now: failing (DOWN / PROBLEM), recovered and being watched, or waiting for a root cause.
  const failing = open.filter((i) => !['monitoring', 'needs_root_cause', 'in_review'].includes(i.state));
  const down = failing.filter((i) => nowSeverity(i) === 'down').length;
  const problem = failing.filter((i) => nowSeverity(i) === 'problem').length;
  // §37.9: a DOWN back with something still failing is counted as a PROBLEM, and said so.
  const afterDown = failing.filter((i) => nowSeverity(i) === 'problem' && i.severity === 'down').length;
  const watching = open.filter((i) => i.state === 'monitoring').length;
  const rc = open.filter((i) => i.state === 'needs_root_cause');
  const unacked = sortIncidents(open.filter(isUnackedDown));
  const from = new Date(now.getTime() - 30 * 86_400_000);
  const kpis = responseKpis(list.map(toMetric), from, now);
  const recent = list.filter((i) => new Date(i.downStartedAt ?? i.startedAt) >= from);
  const first = unacked[0];
  const escalated = sortIncidents(open.filter((i) => i.state === 'escalated'));
  const firstEscalated = escalated[0];
  return {
    open: open.length,
    openCaption: open.length
      ? [
          down ? `${down} DOWN` : null,
          problem ? `${problem} PROBLEM${afterDown ? ` (${afterDown} after a DOWN)` : ''}` : null,
          watching ? `${watching} recovering` : null,
          rc.length ? `${rc.length} needs root cause` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : 'Nothing open',
    unacked: unacked.length,
    unackedCaption: first
      ? `${first.siteName} · ${formatDuration(minutesBetween(first.detectedAt, now))} unacked`
      : 'Nobody waiting',
    escalated: escalated.length,
    escalatedCaption: firstEscalated
      ? `${firstEscalated.siteName} · ${formatDuration(minutesBetween(firstEscalated.detectedAt, now))} unacked`
      : 'None escalated',
    needsRootCause: rc.length,
    needsRootCauseCaption: rc[0] ? `${rc[0].siteName} · recovered, not resolved` : 'None waiting',
    mttaSeconds: kpis.mttaSeconds,
    mttaEnough: kpis.enough,
    mttaAckedCaption: formatAckedCount(kpis.ackedCount, kpis.downCount),
    // its own sample's gate: outages that began in the 30 days (D-033); MTTA's N goes by drop (D-076)
    mttrMinutes:
      recent.filter((i) => i.severity === 'down').length >= MIN_DOWN_INCIDENTS
        ? mttrMinutes(
            recent.map((i) => ({
              severity: i.severity,
              minutes: settledOutageMinutes(
                i.drops.map((d) => ({
                  start: new Date(d.start),
                  end: d.end ? new Date(d.end) : null,
                  severity: d.severity,
                })),
                !isOpen(i),
                now,
              ),
            })),
          )
        : null,
  };
}

// ── Detail: events, the resolve gate, the timeline ───────────────────────

export interface EventRow {
  type: string;
  at: string;
  actor_id: string | null;
  payload: Record<string, unknown>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : null);

/** An ack stored with an event (D-068: set aside / given back): who and when, or null. */
function ackOf(v: unknown): { by: string; at: Date } | null {
  const a = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  const at = str(a?.at);
  return a && str(a.by) && at && !Number.isNaN(Date.parse(at)) ? { by: str(a.by)!, at: new Date(at) } : null;
}

/**
 * Whether an acknowledgement stood just before this event (D-021: an ack of the outage keeps the ladder
 * where it was; none, or one an expiry gave and the raise cleared, starts the DOWN ladder from L0).
 */
function ackStanding(sorted: readonly EventRow[], at: EventRow): boolean {
  let acked = false;
  for (const e of sorted) {
    if (e === at) break;
    if (e.type === 'acknowledged') acked = true;
    else if (e.type === 'ack_undone') acked = false;
    else if (e.payload.ackCleared === true) acked = false;
    else if (e.type === 'new_cause' && e.payload.ackBack) acked = true;
  }
  return acked;
}

/** "Domain expires in 9 days (…)" read mid-line: "domain expires …" (SSL keeps its capitals). */
const midSentence = (s: string | null) => (s && s.startsWith('Domain ') ? `d${s.slice(1)}` : s);

/** An SSL / domain detail's cause, days counted for `asOf` (D-066 item 6). */
const expiryNowWords = (detail: unknown, asOf: Date) => expiryNow(detail, asOf)?.cause ?? null;
const num = (v: unknown) => (typeof v === 'number' ? v : null);

/** The gate's view of the incident (the same facts `resolve_incident` reads). */
export interface GateIncident {
  state: IncidentState;
  /** A PROBLEM drop reads "still has a problem", not "still down" (as the notifier's ACKNOWLEDGED). */
  severity?: Severity;
  /** §37.7: the key page still failing after the home page came back ("2 OK rounds of /booking"). */
  stillFailingPath?: string | null;
  recoveredAt: string | null;
  clientUpdateRequired: boolean;
  clientUpdatedAt: string | null;
  rootCauseCategory: string | null;
  /** The track's record for the condition's words (S11); absent = the S07 wording. */
  clientUpdate?: ClientUpdateFacts;
  /** An internal site (no client): no track, said plainly (§37.7). */
  internal?: boolean;
  /** The site's monitoring was stopped (D-079): no OK round can come, so that condition is waived. */
  monitoringStopped?: boolean;
}

/** The client-update record (S11, spec §9, §16.2): what the card and the Resolve condition say. */
export interface ClientUpdateFacts {
  tier: number;
  dueAt: string | null;
  /** Who marked it, by name; null while not marked. */
  by: string | null;
  notNeeded: boolean;
  note: string | null;
}

/** Why the track fired, in the boards' words: "Tier 1 down 15 min". */
export const clientUpdateWhy = (tier: number) =>
  tier === 1 ? 'Tier 1 down 15 min' : 'Tier 2 down 60 min inside response hours';

/** The Client update condition's detail (Incident, MIncident, Resolve boards). */
function clientDetail(i: GateIncident): string {
  const c = i.clientUpdate;
  if (!i.clientUpdateRequired)
    return i.internal ? 'Not required — internal site' : 'Not required — the client-update track didn’t fire';
  const t = (iso: string | null) => (iso ? formatTime(new Date(iso)) : '');
  if (!i.clientUpdatedAt) {
    return c
      ? `Required — ${clientUpdateWhy(c.tier)} · due ${t(c.dueAt)} · not marked yet`
      : 'Required — Tier 1 down 15 min or more · not marked yet';
  }
  if (!c) return 'Marked';
  return c.notNeeded
    ? `Not needed · ${c.by ?? 'someone'} ${t(i.clientUpdatedAt)} · reason recorded`
    : `Marked by ${c.by ?? 'someone'} ${t(i.clientUpdatedAt)}`;
}

/** The incident page's Client update card (Incident / MIncident boards; D-052: only once it fired). */
export interface ClientUpdateCard {
  /** Who was told, as the track recorded it (D-052 item 2): the AM's name, or null when the Admins were. */
  am: string | null;
  client: string;
  dueAt: string;
  /** When the @mention went (the `client_update_due` event): the due time, or a muted incident's late alert. */
  notifiedAt: string;
  /** Sent by hand while the engine was stopped (§30.7): "Notified 02:36 (by hand)". */
  byHand: boolean;
  /** "10:03 · Tier 1 down 15 min". */
  dueLine: string;
  status: 'pending' | 'marked' | 'not_needed';
  /** "Not marked yet" · "Updated by Bua 10:12" · "Not needed · Tao 10:07". */
  stateText: string;
  /** The phone's success line (MIncident): "Marked by Bua 10:12" · "Not needed · Tao 10:07"; null while pending. */
  markedLine: string | null;
  note: { label: 'Note' | 'Reason'; text: string } | null;
  /** The banner above the cards while it waits: "Client update due 10:03 · Bua notified 10:03 · not marked yet". */
  banner: string | null;
  foot: string;
  drafts: { th: string; en: string };
  lang: 'th' | 'en';
  /** §16.6 (D-052 item 4), as `private.can_client_update`: the page only mirrors it. */
  canMark: boolean;
}

export function clientUpdateCardOf(input: {
  required: boolean;
  dueAt: string | null;
  updatedAt: string | null;
  by: string | null;
  notNeeded: boolean;
  note: string | null;
  tier: number;
  /** What the `client_update_due` event recorded: whom it told and when (null for an older row). */
  /** `byHand`: sent with "Send client-update reminder now" (S12b, §30.7). */
  notified: { am: string | null; at: string; byHand?: boolean } | null;
  /** The client's AM now: the fallback when no event was read. */
  am: string | null;
  client: string;
  drafts: { th: string; en: string };
  lang: 'th' | 'en';
  canMark: boolean;
}): ClientUpdateCard | null {
  if (!input.required || !input.dueAt) return null;
  const am = input.notified ? input.notified.am : input.am;
  const notifiedAt = input.notified?.at ?? input.dueAt;
  const due = formatTime(new Date(input.dueAt));
  // §30.7: "Thee notified 02:36 (by hand)".
  const told = `${formatTime(new Date(notifiedAt))}${input.notified?.byHand ? ' (by hand)' : ''}`;
  const at = input.updatedAt ? formatTime(new Date(input.updatedAt)) : null;
  const status = !input.updatedAt ? 'pending' : input.notNeeded ? 'not_needed' : 'marked';
  const by = input.by ?? 'someone';
  return {
    am,
    client: input.client,
    dueAt: input.dueAt,
    notifiedAt,
    byHand: input.notified?.byHand === true,
    dueLine: `${due} · ${clientUpdateWhy(input.tier)}`,
    status,
    stateText:
      status === 'pending'
        ? 'Not marked yet'
        : status === 'not_needed'
          ? `Not needed · ${by} ${at}`
          : `Updated by ${by} ${at}`,
    markedLine:
      status === 'pending'
        ? null
        : status === 'not_needed'
          ? `Not needed · ${by} ${at}`
          : `Marked by ${by} ${at}`,
    note: input.note ? { label: status === 'not_needed' ? 'Reason' : 'Note', text: input.note } : null,
    banner:
      status === 'pending'
        ? `Client update due ${due} · ${am ? `${am} notified ${told}` : `no AM · Admins notified ${told}`} · not marked yet`
        : null,
    foot:
      status === 'pending'
        ? `${clientUpdateWhy(input.tier)}: Resolve needs this marked, or marked “Not needed” with a reason.`
        : 'Recorded in the audit log and the post-incident review (Client notified).',
    drafts: input.drafts,
    lang: input.lang,
    canMark: input.canMark,
  };
}

/** Who may mark it (spec §16.6, D-052 item 4) — `private.can_client_update`'s rule, for the page. */
export function canMarkClientUpdate(
  viewer: { id: string; role: string },
  site: { primaryOwnerId: string | null; backupOwnerId: string | null; amId: string | null },
): boolean {
  if (viewer.role === 'admin') return true;
  if (
    viewer.role === 'responder' &&
    (site.primaryOwnerId === viewer.id || site.backupOwnerId === viewer.id)
  ) {
    return true;
  }
  return (viewer.role === 'stakeholder' || viewer.role === 'responder') && site.amId === viewer.id;
}

/**
 * OK for 2 rounds (D-033): an `ok_two_rounds` event since the latest recovery, in Monitoring or Needs
 * root cause — exactly what `resolve_incident` checks, so the button and the database agree.
 */
export function okTwoRoundsAt(i: GateIncident, events: readonly EventRow[]): string | null {
  // Still in a drop (Unacked / Escalated / Acknowledged): an earlier recovery's rounds don't count.
  if (!i.recoveredAt || i.state === 'unacked' || i.state === 'escalated' || i.state === 'acknowledged') {
    return null;
  }
  const since = new Date(i.recoveredAt).getTime();
  const ok = events
    .filter((e) => e.type === 'ok_two_rounds' && new Date(e.at).getTime() >= since)
    .map((e) => e.at)
    .sort();
  return ok[0] ?? null;
}

export interface Condition {
  key: ResolveBlocker;
  label: string;
  met: boolean;
  detail: string;
}

export interface Gate {
  conditions: Condition[];
  metCount: number;
  /** All three met (`canResolve`). */
  ok: boolean;
  /** Recovery and the client update met: the Resolve dialog may open (the root cause is in it). */
  canOpenDialog: boolean;
  /** Why the page's Resolve button is disabled, or null when it isn't. */
  lockedReason: string | null;
}

/**
 * A Page change incident's gate inputs (spec §26.6–§26.7, IncidentPageChange "N of 2 met"): who may
 * accept-and-resolve, and the page's live state for the "Page matches the baseline" line.
 */
export interface GatePage {
  /** An Admin may resolve with "Also accept the current page", so the dialog opens before a match. */
  admin: boolean;
  /** An accept inside its Undo window, until (ISO). */
  pendingUntil: string | null;
  /** An Admin's accept the next fetch will compare against (ISO), and that fetch. */
  acceptedAt: string | null;
  nextFetchAt: string | null;
  /** When the page began to differ (ISO). */
  differsSince: string | null;
}

/**
 * D-079: the recovery condition on a stopped site. Its resolve can't be undone (`undo_resolve` refuses),
 * so the Resolve dialog shows no Undo when it reads this.
 */
export const STOPPED_DETAIL = 'Not needed — monitoring of this site is stopped';

/** The three conditions in the boards' words (Incident, MIncident, Resolve; §15.4, §16.1–3). */
export function resolveGate(
  i: GateIncident & { siteName: string },
  events: readonly EventRow[],
  nameOf: (id: string | null) => string,
  page?: GatePage,
): Gate {
  // D-079: a stopped site can never show 2 OK rounds — `resolve_incident` waives it, and so does the page.
  const stopped = !!i.monitoringStopped;
  const okAt = okTwoRoundsAt(i, events);
  const recovered =
    !!i.recoveredAt && i.state !== 'unacked' && i.state !== 'escalated' && i.state !== 'acknowledged';
  const clientPending = i.clientUpdateRequired && !i.clientUpdatedAt;
  const category = i.rootCauseCategory?.trim().toLowerCase() ?? null;
  const lastRc = [...events]
    .filter((e) => e.type === 'root_cause')
    .sort((a, b) => b.at.localeCompare(a.at))[0];

  const recovery: Condition = {
    key: 'recovery',
    label: 'OK for 2 rounds',
    met: !!okAt || stopped,
    detail: stopped
      ? STOPPED_DETAIL
      : okAt
        ? `OK since ${formatTime(new Date(i.recoveredAt!))} · 2 rounds done ${formatTime(new Date(okAt))}`
        : recovered
          ? `OK since ${formatTime(new Date(i.recoveredAt!))} · waiting for the second OK round`
          : i.severity === 'problem'
            ? `Still has a problem · needs 2 OK rounds${i.stillFailingPath ? ` of ${i.stillFailingPath}` : ''} once it clears`
            : 'Still down · needs 2 OK rounds once it recovers',
  };
  const client: Condition = {
    key: 'client_update',
    label: 'Client update marked',
    met: !clientPending,
    detail: clientDetail(i),
  };
  const rcLabel = rootCauseLabel(category);
  const root: Condition = {
    key: 'root_cause',
    label: 'Root cause written',
    met: !!category && category !== UNKNOWN_ROOT_CAUSE,
    detail: !category
      ? 'Not written yet · needed before Resolve'
      : category === UNKNOWN_ROOT_CAUSE
        ? 'Unknown keeps the incident open'
        : `${lastRc ? `${nameOf(lastRc.actor_id)} · ${formatTime(new Date(lastRc.at))} · ` : ''}${rcLabel ?? category}`,
  };
  if (page) return pageGate(i, okAt, recovered, root, page);
  const conditions = [recovery, client, root];
  const verdict = canResolve({
    okRounds: okAt || stopped ? 2 : 0,
    clientUpdate: clientPending
      ? 'pending'
      : !i.clientUpdateRequired
        ? 'not_required'
        : i.clientUpdate?.notNeeded
          ? 'not_needed'
          : 'marked',
    rootCauseCategory: i.rootCauseCategory,
  });
  const metCount = conditions.filter((c) => c.met).length;
  const canOpenDialog = recovery.met && client.met;
  return {
    conditions,
    metCount,
    ok: verdict.ok,
    canOpenDialog,
    lockedReason: canOpenDialog
      ? null
      : !recovery.met
        ? recovered
          ? `Resolve locked · ${metCount} of 3 met — waiting for the second OK round`
          : `Resolve locked · ${metCount} of 3 met — ${i.siteName} ${i.severity === 'problem' ? 'still has a problem' : 'is still down'}`
        : `Resolve locked · ${metCount} of 3 met — mark the client update first`,
  };
}

/**
 * A Page change incident needs the page to match its baseline and a root cause — no client-update track
 * (spec §26.3, §26.7); an Admin may open Resolve before the match to accept the page with it.
 */
function pageGate(
  i: GateIncident & { siteName: string },
  okAt: string | null,
  recovered: boolean,
  root: Condition,
  page: GatePage,
): Gate {
  const t = (iso: string) => formatTime(new Date(iso));
  const match: Condition = {
    key: 'recovery',
    label: 'Page matches the baseline',
    met: !!okAt,
    detail: okAt
      ? `Matched on the ${t(i.recoveredAt!)} fetch`
      : recovered
        ? `Matched on the ${t(i.recoveredAt!)} fetch · waiting for the next OK round`
        : page.pendingUntil
          ? `Baseline accepted — Undo open until ${formatTimeWithSeconds(new Date(page.pendingUntil))}`
          : page.acceptedAt
            ? `Baseline accepted ${t(page.acceptedAt)} · waiting for the ${page.nextFetchAt ? t(page.nextFetchAt) : 'next'} fetch`
            : `Not yet · differs since ${page.differsSince ? t(page.differsSince) : 'the first fetch that differed'}`,
  };
  const conditions = [match, root];
  const metCount = conditions.filter((c) => c.met).length;
  const canOpenDialog = match.met || page.admin;
  return {
    conditions,
    metCount,
    ok: match.met && root.met,
    canOpenDialog,
    lockedReason: canOpenDialog
      ? null
      : `Resolve locked · ${metCount} of 2 met — the page still differs from the baseline`,
  };
}

/** One line of the timeline. */
export interface TimelineItem {
  at: string;
  time: string;
  kind:
    | 'failed'
    | 'down'
    | 'problem'
    | 'alert'
    | 'ack'
    /** §40.5 (D-068): the ack of the expiry set aside (grey minus) / given back (green check). */
    | 'ack_aside'
    | 'ack_back'
    | 'evidence'
    | 'recovered'
    | 'ok'
    | 'note'
    | 'root_cause'
    | 'resolved'
    | 'escalated'
    | 'undone'
    | 'flapping'
    | 'baseline'
    /** S11: the client update fell due (mail, amber) / was marked (circle-check) / not needed (grey). */
    | 'client_due'
    | 'client_marked'
    | 'client_not_needed';
  title: string;
  detail: string | null;
  /** A collapsed flapping run (`kind: 'flapping'`): its lines, oldest first — kept, never dropped (§16.11). */
  run?: TimelineItem[];
}

/** Relapses in a row before the timeline folds them into one "Flapped ×n" line. */
export const FLAP_RUN_MIN = 3;

/** What a line is to a flapping run: a drop again, its recovery, or a message / OK round between them. */
type CycleTag = 'relapse' | 'recover' | 'between';

/** Same `at`: RECOVERED before PROBLEM AGAIN (§19.7, D-023). */
const TIE: Record<string, number> = { recovered: 0, ok_two_rounds: 1, relapsed: 2 };

const TEMPLATE_WORDS: Record<string, string> = {
  down: 'DOWN',
  problem: 'PROBLEM',
  acknowledged: 'ACKNOWLEDGED',
  recovered: 'RECOVERED',
  down_again: 'DOWN AGAIN',
  problem_again: 'PROBLEM AGAIN',
  flap_summary: 'Flapping summary',
  resolved: 'RESOLVED',
  note: 'NOTE',
};

export interface TimelineIncident {
  severity: Severity;
  trigger: Trigger;
  startedAt: string;
  recoveredAt: string | null;
}

/** Down again by hand (D-055 item 7): "Down again, reported by Tao from a hand check · “502 again”". */
const manualDownTitle = (by: string, payload: Record<string, unknown>, raised = false) => {
  const note = typeof payload.note === 'string' && payload.note ? payload.note : null;
  return `${raised ? 'Raised to DOWN by' : 'Down again, reported by'} ${by} from a hand check${note ? ` · “${note}”` : ''}`;
};
// True in the sweep-only fault too, where probes and Bangkok-batch engine runs still go (D-055 item 1).
const MANUAL_DOWN_DETAIL = 'Reported by hand — no probe round confirms it yet';

/**
 * Every event in words (§16.11: rows never disappear), oldest first; the phone shows it reversed
 * (MIncident "Newest first"). `nameOf` maps profile ids to names.
 */
export function timelineOf(
  i: TimelineIncident,
  events: readonly EventRow[],
  nameOf: (id: string | null) => string,
  now: Date,
  /** The engine-back line's "Next: L2 at 03:01 if still unacked." (§30.8, §31.7); on the latest only. */
  nextLine: string | null = null,
): TimelineItem[] {
  const sorted = [...events].sort(
    (a, b) => a.at.localeCompare(b.at) || (TIE[a.type] ?? 1) - (TIE[b.type] ?? 1),
  );
  const detected = sorted.find((e) => e.type === 'detected');
  const items: TimelineItem[] = [];
  const tags = new Map<TimelineItem, CycleTag>();
  const item = (
    e: { at: string },
    kind: TimelineItem['kind'],
    title: string,
    detail: string | null = null,
    tag?: CycleTag,
  ) => {
    const line: TimelineItem = { at: e.at, time: formatTimeWithSeconds(new Date(e.at)), kind, title, detail };
    items.push(line);
    if (tag) tags.set(line, tag);
  };

  // The first failed check comes from the incident itself (no event of its own). Opened by hand
  // (S12b, §30.5) there was none: the detected line says who opened it.
  if (i.trigger !== 'manual')
    item(
      { at: i.startedAt },
      'failed',
      i.trigger === 'content_change' ? 'First fetch that differed' : 'First failed check',
      str(detected?.payload.cause) ?? TRIGGER_LABELS[i.trigger],
    );

  sorted.forEach((e, n) => {
    const by = nameOf(e.actor_id);
    const later = sorted.slice(n + 1);
    switch (e.type) {
      case 'detected': {
        const time = formatTimeWithSeconds(new Date(e.at));
        // Opened by hand from the hand check (S12b, spec §30.5).
        if (e.payload.manual === true) {
          const note = str(e.payload.note);
          item(
            e,
            'down',
            `Opened by ${by} from a hand check${note ? ` · “${note}”` : ''}`,
            'Trigger: Manual (hand check) · reported by hand — no probe round confirms it yet',
          );
          return;
        }
        if (
          typeof e.payload.summary === 'string' ||
          (i.severity === 'problem' && !e.payload.confirmingLocations)
        ) {
          item(e, 'problem', `PROBLEM detected ${time}`, str(e.payload.summary) ?? str(e.payload.cause));
        } else {
          const locations = num(e.payload.confirmingLocations) ?? 2;
          item(
            e,
            'down',
            `Confirmed down ${time}`,
            `Confirmed by ${formatConfirmedBy(locations, confirmedByWafOf(e.payload))}. Incident opened.`,
          );
        }
        return;
      }
      case 'alerted': {
        // D-067: a new cause rides problem_again but is neither an AGAIN nor part of a flapping cycle.
        const newCause = e.payload.newCause === true;
        const word = newCause ? 'New cause' : (TEMPLATE_WORDS[str(e.payload.template) ?? ''] ?? 'Alert');
        item(
          e,
          'alert',
          e.payload.channel === 'email'
            ? `${word} emailed to ${nameOf(str(e.payload.user_id))}`
            : `${word} posted in Chat`,
          null,
          !newCause && CYCLE_TEMPLATES.has(str(e.payload.template) ?? '') ? 'between' : undefined,
        );
        return;
      }
      case 'acknowledged':
      case 'resolved': {
        const isAck = e.type === 'acknowledged';
        const postsAt = str(e.payload.posts_at);
        const undone = later.some((l) => l.type === (isAck ? 'ack_undone' : 'resolve_undone'));
        const template = isAck ? 'acknowledged' : 'resolved';
        const posted = undone
          ? undefined
          : later.filter((l) => l.type === 'alerted' && l.payload.template === template).map((l) => l.at)[0];
        const holding = postsAt && !undone && new Date(postsAt) > now && e.payload.notifies !== false;
        const head = `${isAck ? 'Acknowledged' : 'Resolved'} by ${by}`;
        const title = posted
          ? `${head} (posted ${formatTimeWithSeconds(new Date(posted))})`
          : holding
            ? `${head} (posts ${formatTimeWithSeconds(new Date(postsAt))} unless undone)`
            : head;
        if (isAck) {
          item(e, 'ack', title);
        } else {
          const label = rootCauseLabel(str(e.payload.category));
          const what = str(e.payload.what);
          item(e, 'resolved', title, [label, what ? `“${what}”` : null].filter(Boolean).join(' · ') || null);
        }
        return;
      }
      case 'ack_undone':
        item(e, 'undone', `Acknowledgement undone by ${by}`);
        return;
      case 'baseline_accepted': {
        // §26.6: "Baseline accepted by Tao · “reason”".
        const reason = str(e.payload.reason);
        const applies = str(e.payload.applies_at);
        // the Undo of this accept: before the next accept
        const next = later.findIndex((l) => l.type === 'baseline_accepted');
        const undone = (next < 0 ? later : later.slice(0, next)).some((l) => l.type === 'baseline_undone');
        item(
          e,
          'baseline',
          `Baseline accepted by ${by}${reason ? ` · “${reason}”` : ''}`,
          undone
            ? 'Undone — the baseline is unchanged'
            : e.payload.with_resolve === true
              ? 'Accepted with the resolve'
              : applies && new Date(applies) > now
                ? `Undo open — applies at ${formatTimeWithSeconds(new Date(applies))}`
                : `Applied${applies ? ` ${formatTimeWithSeconds(new Date(applies))}` : ''} · the next fetch compares against it`,
        );
        return;
      }
      case 'baseline_undone':
        item(e, 'undone', `Baseline accept undone by ${by}`, 'The baseline is unchanged');
        return;
      case 'resolve_undone':
        item(e, 'undone', `Resolve undone by ${by}`, 'Back to waiting for a resolve');
        return;
      case 'evidence': {
        const after = i.recoveredAt && new Date(e.at) > new Date(i.recoveredAt);
        item(
          e,
          'evidence',
          'Screenshot attached',
          `Browser verifier, Bangkok — evidence only${after ? ' · taken after recovery' : ''}.`,
        );
        return;
      }
      case 'recovered': {
        // §37.8: a partial recovery's RECOVERED shares the round with its PROBLEM AGAIN — one line says both.
        if (
          events.some(
            (r) =>
              r.type === 'relapsed' &&
              r.at === e.at &&
              r.payload.severity === 'problem' &&
              str(r.payload.homeBackAt),
          )
        )
          return;
        const auto = e.payload.autoResolved === true;
        item(
          e,
          'recovered',
          auto ? 'Recovered' : 'Recovered → Monitoring',
          `First OK round · OK from ${num(e.payload.okLocations) ?? 2} locations`,
          'recover',
        );
        return;
      }
      case 'ok_two_rounds':
        // D-033 / engine re-review M2: Monitoring here means the root cause was already written.
        item(
          e,
          'ok',
          e.payload.state === 'monitoring' ? 'OK for 2 rounds' : 'OK for 2 rounds → Needs root cause',
          e.payload.state === 'monitoring'
            ? 'Root cause already written — ready to resolve'
            : 'Needs a root cause before it can be resolved',
          'between',
        );
        return;
      case 'monitoring_stopped':
        // D-079: written by the resolve, at the stop — the drop in progress ends here.
        // neutral, not a green "ok": the site was not seen back (engine review L5, spec §11)
        item(
          e,
          'note',
          'Monitoring stopped',
          'Nobody watched the site after this — the outage counts until here',
          'between',
        );
        return;
      case 'auto_resolved':
        item(
          e,
          'resolved',
          'Resolved automatically',
          'Short PROBLEM, never acknowledged — no root cause needed',
        );
        return;
      // D-067: the expiry incident took a more urgent PROBLEM as its cause.
      case 'new_cause': {
        const trig = str(e.payload.trigger);
        const was = str(e.payload.was);
        const label = (t: string | null) =>
          t && t in TRIGGER_LABELS ? TRIGGER_LABELS[t as Trigger] : 'a problem';
        // D-067 item 4: the new cause cleared, the expiry still under its line — back to it, silently.
        if (e.payload.back === true) {
          // From one expiry to the other (one renewed, or the other fell under its line — Tao, 17 Nov).
          const fromExpiry = was === 'ssl' || was === 'domain';
          item(
            e,
            'problem',
            `${fromExpiry ? 'Now' : 'Back to'} ${label(trig)}`,
            // Spec §40.5 boards (D-068 addendum): "Keyword cleared · SSL certificate expires in 13 days
            // (Tue 6 Oct) · no message sent"; from SSL to the domain, "SSL renewed · domain expires in …".
            [
              fromExpiry ? (was === 'ssl' ? 'SSL renewed' : `was ${label(was)}`) : `${label(was)} cleared`,
              midSentence(expiryNowWords(e.payload.detail, new Date(e.at))),
              // S20c (Tao, 9 Dec): its reply never went, so the restart was undone.
              e.payload.restartUndone === true ? 'escalation back where it was' : null,
              'no message sent',
            ]
              .filter(Boolean)
              .join(' · '),
          );
          // Spec §40.5 (D-068): the ack the new cause set aside comes back with the expiry.
          const back = ackOf(e.payload.ackBack);
          if (back)
            item(
              e,
              'ack_back',
              'Acknowledgement given back',
              `Acknowledged by ${back.by} ${formatShortWhen(back.at, new Date(e.at))} again — it was for ${label(trig)}`,
            );
          return;
        }
        item(
          e,
          'problem',
          `New cause: ${label(trig)}`,
          // S20c (D-067 as amended): the PROBLEM ladder started again for the new cause.
          `${str(e.payload.cause) ?? label(trig)} · was ${label(was)}${e.payload.ladderRestarted === true ? ' · escalation restarted from L0' : ''}`,
        );
        // D-067 item 2, spec §40.5: an ack of the expiry doesn't cover the new cause — its own row.
        if (e.payload.ackCleared === true) {
          const aside = ackOf(e.payload.setAside);
          item(
            e,
            'ack_aside',
            'Acknowledgement set aside',
            aside
              ? `${aside.by}’s acknowledgement of ${label(was)} (${formatShortWhen(aside.at, new Date(e.at))}) doesn’t cover ${label(trig)} — it needs its own`
              : `The acknowledgement of ${label(was)} doesn’t cover ${label(trig)} — it needs its own`,
          );
        }
        return;
      }
      case 'relapsed': {
        const down = e.payload.severity === 'down';
        // Down again by hand from the hand check (D-055 item 7).
        if (e.payload.manual === true) {
          item(e, 'down', manualDownTitle(by, e.payload), MANUAL_DOWN_DETAIL, 'relapse');
          return;
        }
        // §37.8: D-023's partial recovery — the DOWN minutes stop here, the same incident carries on.
        if (!down && str(e.payload.homeBackAt) && e.payload.stillExpiry === true) {
          // Spec §40.5, D-068: a DOWN that joined the expiry incident is over, the expiry isn't.
          const trig = str(e.payload.trigger);
          const label = trig && trig in TRIGGER_LABELS ? TRIGGER_LABELS[trig as Trigger] : 'expiring';
          // The drop that just ended, as the RECOVERED card says it (code review: not every DOWN drop).
          const ended = episodesFromTimeline({ started_at: i.startedAt, severity: i.severity }, events)
            .filter((d) => d.severity === 'down' && d.end && d.end.getTime() <= Date.parse(e.at))
            .at(-1);
          const downMin = ended ? outageMinutes([ended], new Date(e.at)) : null;
          const lastDrop = downMin
            ? `First OK round after ${formatDuration(downMin)} down`
            : 'First OK round';
          item(
            e,
            'ok',
            `Back up · still ${label}`,
            [lastDrop, expiryNowWords(e.payload.detail, new Date(e.at)), 'the DOWN needs a root cause']
              .filter(Boolean)
              .join(' · '),
            'recover',
          );
          return;
        }
        if (!down && str(e.payload.homeBackAt)) {
          const key =
            e.payload.keyPage && typeof e.payload.keyPage === 'object'
              ? (e.payload.keyPage as Record<string, unknown>)
              : null;
          const path = str(key?.path);
          const what = path
            ? `${path} still failing`
            : `${str(e.payload.summary) ?? 'a check'}, still failing`;
          const trig = str(e.payload.trigger);
          const label = trig && trig in TRIGGER_LABELS ? ` (${TRIGGER_LABELS[trig as Trigger]})` : '';
          // The DOWN minutes up to this round (D-033): the drops that ended by it.
          const downMin = outageMinutes(
            episodesFromTimeline({ started_at: i.startedAt, severity: i.severity }, events).filter(
              (d) => d.severity === 'down' && d.end && d.end.getTime() <= Date.parse(e.at),
            ),
            new Date(e.at),
          );
          item(
            e,
            'problem',
            `Home page back — ${what}`,
            `RECOVERED and PROBLEM AGAIN${label} posted together from the ${formatTime(new Date(e.at))} round.${downMin ? ` Down ${formatDuration(downMin)} — the DOWN minutes stop here.` : ' The DOWN minutes stop here.'} Same incident, now a PROBLEM.`,
            'relapse',
          );
          return;
        }
        item(
          e,
          down ? 'down' : 'problem',
          `${down ? 'Down' : 'Problem'} again${e.payload.flapping === true ? ' · flapping' : ''}`,
          // D-067 item 6: an ack of the expiry doesn't silence the outage.
          [
            str(e.payload.summary) ?? str(e.payload.cause),
            e.payload.ackCleared === true ? 'the acknowledgement of the expiry was cleared' : null,
          ]
            .filter(Boolean)
            .join(' · ') || null,
          'relapse',
        );
        return;
      }
      case 'escalated_to_down':
        if (e.payload.manual === true)
          item(e, 'down', manualDownTitle(by, e.payload, true), MANUAL_DOWN_DETAIL);
        else
          item(
            e,
            'down',
            // Every board says "Raised to DOWN" (§30, §40.5); spec-checker 19 Nov.
            'Raised to DOWN',
            // D-067 item 6: an ack of the expiry doesn't silence the outage. D-021: with no ack of the
            // outage standing, the DOWN ladder starts from L0.
            [
              str(e.payload.cause),
              e.payload.ackCleared === true ? 'the acknowledgement of the expiry was cleared' : null,
              e.payload.ackCleared === true || !ackStanding(sorted, e) ? 'DOWN ladder from L0' : null,
            ]
              .filter(Boolean)
              .join(' · ') || null,
          );
        return;
      // §30.8: the first engine run after a stop, on an incident someone acted on by hand.
      case 'engine_back': {
        const latest = !later.some((l) => l.type === 'engine_back');
        item(
          e,
          'ok',
          'Status engine back — automatic escalation running again',
          `Levels already sent won’t repeat.${latest && nextLine ? ` ${nextLine}` : ''}`,
        );
        return;
      }
      case 'step_fired': {
        // S08 (D-034): who the step asked (@mentioned) and told FYI, in the thread and by email.
        const ids = (k: string) =>
          (Array.isArray(e.payload[k]) ? (e.payload[k] as unknown[]) : []).filter(
            (x): x is string => typeof x === 'string',
          );
        const asked = ids('mentioned').map((id) => nameOf(id));
        const fyi = ids('fyi').map((id) => nameOf(id));
        const level = num(e.payload.level) ?? 1;
        if (!ids('notified').length) {
          item(
            e,
            'escalated',
            `L${level} reached — nobody new to tell`,
            'Everyone on this step was already told, or the step names no one for this site.',
          );
          return;
        }
        const words = [
          ...asked.map((n) => `@${n}`),
          ...(asked.length ? ['please acknowledge'] : []),
          ...(fyi.length ? [`${fyi.join(' and ')} FYI`] : []),
        ].join(' · ');
        // Escalate now (§30.6): "Escalated to L1 by Tao (engine down)".
        item(
          e,
          'escalated',
          e.payload.byHand === true
            ? `Escalated to L${level} by ${by} (engine down)`
            : `Escalated to L${level} — not acknowledged`,
          `“${words}” in the thread + email`,
        );
        return;
      }
      case 'note':
        item(e, 'note', `Note by ${by}`, str(e.payload.text));
        return;
      // S11 (spec §9, Incident board 10:03:12 / 10:12:05).
      case 'client_update_due': {
        const am = str(e.payload.am);
        const tier = num(e.payload.tier) ?? 1;
        // Sent by hand while the engine was stopped (§30.7, D-055 item 3).
        if (e.payload.byHand === true) {
          item(
            e,
            'client_due',
            `Client-update reminder sent by ${by} (engine down)`,
            `${am ? `${am} (AM)` : 'The Admins'} @mentioned in the thread with a draft client message + email`,
          );
          return;
        }
        item(
          e,
          'client_due',
          am ? `Client update due — ${am} @mentioned` : 'Client update due — no AM, the Admins @mentioned',
          `${clientUpdateWhy(tier)} · draft client message posted in the thread${am ? ` for ${am} (AM)` : ''}`,
        );
        return;
      }
      case 'client_update_marked': {
        const note = str(e.payload.note);
        item(
          e,
          'client_marked',
          `Client update marked by ${str(e.payload.by) ?? by}`,
          `${note ? `“${note}” · ` : ''}client-update track closed`,
        );
        return;
      }
      case 'client_update_not_needed':
        item(
          e,
          'client_not_needed',
          `Client update marked not needed by ${str(e.payload.by) ?? by}`,
          `Reason: ${str(e.payload.note) ?? ''}`,
        );
        return;
      case 'root_cause': {
        const category = str(e.payload.category);
        const unknown = category === UNKNOWN_ROOT_CAUSE;
        const stillDown = ['unacked', 'escalated', 'acknowledged'].includes(str(e.payload.state) ?? '');
        const verb = unknown
          ? 'Root cause note'
          : e.payload.first === true
            ? stillDown
              ? 'Root cause draft'
              : 'Root cause written'
            : 'Root cause edited';
        const suffix = unknown
          ? ' · doesn’t count — incident stays open'
          : stillDown
            ? ' · incident kept open (still down)'
            : '';
        const what = str(e.payload.what);
        const fix = str(e.payload.fix);
        const prevent = str(e.payload.prevent);
        item(
          e,
          'root_cause',
          `${verb} by ${by}${suffix}`,
          [
            rootCauseLabel(category),
            what ? `“${what}”` : null,
            fix ? `Fix: ${fix}` : null,
            // D-077: the preventive action (internal)
            prevent ? `Prevent: ${prevent}` : null,
          ]
            .filter(Boolean)
            .join(' · ') || null,
        );
        return;
      }
      default:
        return;
    }
  });
  return collapseFlapping(items, tags);
}

/** The messages a flapping cycle posts: they fold into the run with it. */
const CYCLE_TEMPLATES = new Set(['down_again', 'problem_again', 'recovered', 'flap_summary']);

/**
 * Folds each run of `FLAP_RUN_MIN`+ drops-and-recoveries in a row (relapse, its messages, recovery,
 * OK rounds — nothing else in between) into one "Flapped ×n between … and …" line that keeps every
 * line in `run` (§16.11). A drop still open at the end of a run stays outside, so the current state
 * is always a line of its own. Production 12 Oct 2026: one flapping incident had 471 lines (D-038).
 */
function collapseFlapping(items: TimelineItem[], tags: ReadonlyMap<TimelineItem, CycleTag>): TimelineItem[] {
  const out: TimelineItem[] = [];
  let n = 0;
  while (n < items.length) {
    const first = items[n]!;
    if (tags.get(first) !== 'relapse') {
      out.push(first);
      n += 1;
      continue;
    }
    // The longest stretch of cycle lines from this relapse, cut after its last recovery's lines.
    let end = n;
    while (end < items.length && tags.has(items[end]!)) end += 1;
    let cut = n;
    for (let k = n; k < end; k += 1) {
      if (tags.get(items[k]!) === 'recover') {
        cut = k + 1;
        while (cut < end && tags.get(items[cut]!) === 'between') cut += 1;
      }
    }
    const run = items.slice(n, cut);
    const relapses = run.filter((t) => tags.get(t) === 'relapse');
    if (relapses.length < FLAP_RUN_MIN) {
      out.push(first);
      n += 1;
      continue;
    }
    out.push(flapLine(run, relapses, tags));
    n = cut;
  }
  return out;
}

function flapLine(
  run: TimelineItem[],
  relapses: TimelineItem[],
  tags: ReadonlyMap<TimelineItem, CycleTag>,
): TimelineItem {
  const from = new Date(relapses[0]!.at);
  const to = new Date([...run].reverse().find((t) => tags.get(t) === 'recover')!.at);
  const sameDay = isSameBangkokDay(from, to);
  const when = (d: Date) => (sameDay ? formatTime(d) : `${formatDay(d, { weekday: true })} ${formatTime(d)}`);
  const downs = relapses.filter((t) => t.kind === 'down').length;
  const problems = relapses.length - downs;
  const kinds = [problems ? `PROBLEM again ×${problems}` : null, downs ? `DOWN again ×${downs}` : null]
    .filter(Boolean)
    .join(', ');
  return {
    at: relapses[0]!.at,
    time: relapses[0]!.time,
    kind: 'flapping',
    title: `Flapped ×${relapses.length} between ${when(from)} and ${when(to)}`,
    detail: `${kinds} · each recovered · ${run.length} events`,
    run,
  };
}
