import 'server-only';
import { cache } from 'react';
import type { DbClient } from '@dxt/db';
import {
  DROP_EVENT_TYPES,
  downEpisodesFromTimeline,
  episodesFromTimeline,
  outageMinutes,
  siteUptimeOver,
} from '@dxt/engine';
import { clientUpdateDraft, describeFailure } from '@dxt/notifier';
import type { LocationGlyph } from '@/components/site-cells';
import {
  bangkokMonthStart,
  CLOSED_INCIDENT_STATES_IN,
  formatDuration,
  formatMonth,
  formatPercent,
  formatWhen,
  isTlsChainError,
  PROBE_LOCATIONS,
  TRIGGER_LABELS,
  UNDO_WINDOW_SEC,
  type IncidentState,
  type ProbeLocation,
  type ProblemDetail,
  type Role,
  type Severity,
  type Trigger,
} from '@dxt/shared';
import { getAccess } from '@/lib/auth/session';
import { downEpisodesBySite, maintenanceSpansBySite } from '@/features/sites/server';
import { changeRows, headerCause, type ChangeRowView, type PageChangeView } from '@/features/page-change';
import { loadPageChange } from '@/features/page-change/server';
import { fetchAllPages } from '@/lib/csv';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/server/db';
import { SCREENSHOT_BUCKET } from '@/server/verifier/jobs';
import {
  canMarkClientUpdate,
  clientUpdateCardOf,
  durationMinutes,
  listStillFailing,
  nowSeverity,
  resolveGate,
  stillFailingHeader,
  timelineOf,
  type ClientUpdateCard,
  type EventRow,
  type Gate,
  type ListIncident,
  stillPhrase,
  type StillFailingHeader,
  type TimelineItem,
} from './model';
import { loadOnCallNow } from './oncall-now';
import {
  isEngineStopped,
  isInsideHours,
  minutesInsideHours,
  ofCurrentLadder,
  openEpisode,
} from '@dxt/engine';
import { escalationPlanSchema, formatShortWhen, formatTime, type ResponseHours } from '@dxt/shared';
import { loadResponseHours } from '@/server/escalation/response-hours';
import { escalationCardOf, pendingClientUpdate, type EscalationCardView } from './escalation-card';
import type { ReminderView } from './components/escalation-card';
import { incidentIdSchema } from './schemas';
import { buildIncidentView, canAcknowledge, type IncidentRow, type IncidentView, type Viewer } from './view';

/** Signed screenshot links live this long (D-033): enough to open, not to share around. */
const SIGNED_URL_SEC = 600;
/** A long incident's timeline is read in pages (PostgREST answers 1,000 rows at most). */
const MAX_EVENTS = 5000;
/** Ids per `in` filter (kept well under URL limits). */
const ID_CHUNK = 150;
/** The events `episodesFromTimeline` reads an incident's drops from. */
const DROP_EVENTS: readonly string[] = DROP_EVENT_TYPES;

/** One location's checks for the Evidence card: first check, the recheck and the latest. */
export interface LocationEvidence {
  location: ProbeLocation;
  first: CheckCell | null;
  recheck: CheckCell | null;
  latest: CheckCell | null;
}
export interface CheckCell {
  text: string;
  /** The §11 legend glyph (D-029: a broken certificate chain is not a hard fail). */
  glyph: LocationGlyph;
  /** When the check ran. */
  at?: string;
}

export interface IncidentDetail {
  /** The MobileAck parts (S02b): badges, title, the ack state and its log. */
  view: IncidentView;
  siteId: string;
  siteName: string;
  tier: number;
  trigger: Trigger;
  triggerLabel: string;
  severity: Severity;
  /**
   * What it is now: the drop in progress (`nowSeverity`, spec §19.7, D-023). A DOWN whose home page came back
   * with a key page or the certificate chain still failing reads as a PROBLEM; `severity` stays the record.
   */
  nowSeverity: Severity;
  /** When the drop in progress started (ISO); the incident's start without one. */
  nowSince: string;
  /**
   * D-079: resolved on a stopped site while still in a drop — when monitoring stopped (ISO). The page
   * then never says "recovered": nobody saw it come back.
   */
  stoppedAt?: string | null;
  /**
   * §37: the home page came back while a key page (or the certificate chain) still fails — the DOWN is
   * over, the incident carries on as a PROBLEM. Null otherwise.
   */
  stillFailing: {
    /** "/booking", or "TLS chain misconfigured" for the home page's own chain. */
    what: string;
    path: string | null;
    /** "Key page" — what the incident is now; `downTrigger` is the DOWN's ("Hard fail"). */
    trigger: string;
    /** Its code: only `tls_chain` is worded as the home page's own certificate chain (D-029). */
    code: Trigger | null;
    /**
     * What holds it now, as the home page's monitor says it this round ("/ → x.example · not in this
     * site's allowlist (as Googlebot)") — it can differ from the PROBLEM AGAIN's words (INC-0081: a
     * crawler fetch held a Redirect after the probes passed). Null without one.
     */
    cause: string | null;
    downTrigger: string;
    /** When the home page came back (ISO). */
    since: string;
    /** The DOWN: from its first failed check to the home page back (ISO). */
    downFrom: string;
    downTo: string;
    keyPage: { path: string; rows: KeyPageRow[] } | null;
  } | null;
  state: IncidentState;
  escalationLevel: number;
  startedAt: string;
  detectedAt: string;
  recoveredAt: string | null;
  resolvedAt: string | null;
  autoResolved: boolean;
  /** Seconds from the first failed check to confirmed down (MTTD on the facts strip). */
  detectSeconds: number;
  durationMinutes: number;
  owner: string | null;
  /** The viewer is the site's owner (by id: two people may share a display name). */
  youOwn: boolean;
  backup: string | null;
  /** The site's client is DxT itself (no client to tell): "internal site" beside the owner (§37). */
  internal?: boolean;
  am: string | null;
  /**
   * The person L0 paged on call (S10, §28.6): set when a Tier 1 incident opened outside response hours
   * and someone other than the owner was on call — the owner wasn't paged. `at`: when L0 went out.
   */
  /** `when` is "today 03:41" / "yesterday 23:59" / "Thu 29 Oct 23:59": a page read the next day names it. */
  paged: { name: string; at: string; when: string; you: boolean } | null;
  acked: { by: string; at: string } | null;
  /** The ack's minutes into response hours when the alert was held to them (Tier 2–3 at night); else null. */
  ackInHoursMin?: number | null;
  /** Add note, root cause, Resolve: the Acknowledge rule (D-033). */
  canAct: boolean;
  /** The Client update card (S11), once the track fired (D-052 item 3); null before or never. */
  clientUpdate: ClientUpdateCard | null;
  /** The Escalation card (S12b, spec §30.6–8); null for an incident with no plan. */
  escalation?: EscalationCardView | null;
  /** "Send client-update reminder now" while the engine is stopped (§30.7, D-055 item 3); else null. */
  reminder?: ReminderView | null;
  rootCause: {
    category: string | null;
    what: string | null;
    fix: string | null;
    /** D-077: internal; absent from fixtures written before it. */
    prevent?: string | null;
  };
  gate: Gate;
  /**
   * The latest resolve, while its messages may still be held (Undo). `notifies` is false when nothing
   * was queued: no alert ever went out (D-047), so there is nothing to post or wait for.
   */
  resolved: {
    by: string;
    byViewer: boolean;
    at: string;
    postsAt: string;
    posted: string | null;
    notifies: boolean;
  } | null;
  /** An email about it went. D-047: a drop back inside 5 min emails nobody, so Resolve posts to Chat only. */
  emailed: boolean;
  timeline: TimelineItem[];
  locations: LocationEvidence[];
  evidence: { url: string; takenAt: string; afterRecovery: boolean } | null;
  /** Resolve's Uptime box (D-033, S09): this month's uptime with this incident, and whether a window covered it. */
  uptime?: { text: string; inWindow: boolean } | null;
  /**
   * A Page change incident (S09d, spec §26): the home page's live state, the rows it opened with and
   * its new script domains. Null for every other trigger.
   */
  pageChange: {
    view: PageChangeView;
    rows: ChangeRowView[];
    newScript: string[];
    /** This incident's accept (its latest `baseline_accepted`, not undone), for the card's success line. */
    accepted: { at: string; by: string; withResolve: boolean; matchedAt: string | null } | null;
  } | null;
  /** Accept as new baseline: Admins only (D-046, Tao 13 Oct) — not the Acknowledge rule. */
  canAcceptBaseline: boolean;
}

interface DetailRow extends IncidentRow {
  site_id: string;
  monitor_id: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  auto_resolved: boolean;
  client_update_required: boolean;
  client_updated_at: string | null;
  client_update_due_at: string | null;
  client_updated_by: string | null;
  client_update_note: string | null;
  client_update_not_needed: boolean;
  root_cause_category: string | null;
  root_cause: string | null;
  root_cause_fix: string | null;
  preventive_action: string | null;
  alerted_at: string | null;
  escalation_plan: unknown;
  /** S20c: a new cause restarted the PROBLEM ladder here (D-067); absent before the migration. */
  ladder_restarted_at?: string | null;
  l0: { is_active: boolean; role: string } | null;
  sites: IncidentRow['sites'] & {
    clients: { am_user_id: string | null; name: string; language: string; is_internal: boolean } | null;
  };
}

/** The engine's verdict for a monitor after its last judged round (every active person reads it: `is_staff()`). */
interface MonitorStatusRow {
  status: string;
  trigger?: string | null;
  cause: string | null;
}

/**
 * The home page's own PROBLEM this round — its trigger and cause together, so the label and the words
 * never come from two sources (spec-checker M1) — or null when it isn't in a PROBLEM.
 */
export function liveCauseOf(
  ms: MonitorStatusRow | MonitorStatusRow[] | null | undefined,
): { code: Trigger | null; cause: string } | null {
  const row = Array.isArray(ms) ? ms[0] : ms;
  if (row?.status !== 'problem' || !row.cause?.trim()) return null;
  const code = row.trigger && row.trigger in TRIGGER_LABELS ? (row.trigger as Trigger) : null;
  return { code, cause: row.cause.trim() };
}

/**
 * Which monitor holds a home-page partial recovery now (D-087): the home page while it is in a PROBLEM;
 * once its own row reads OK, the first key page in one (its own cause, "Home OK · /contact-us → HTTP
 * 404 …"). Null when the engine hasn't written a row yet or nothing is in a PROBLEM — the
 * event's words then stand.
 */
export function holderOf(
  home: MonitorStatusRow | MonitorStatusRow[] | null | undefined,
  keyPages: readonly (MonitorStatusRow | MonitorStatusRow[] | null | undefined)[],
): { code: Trigger | null; cause: string } | null {
  const own = liveCauseOf(home);
  if (own) return own;
  const homeRow = Array.isArray(home) ? home[0] : home;
  if (!homeRow) return null;
  for (const k of keyPages) {
    const held = liveCauseOf(k);
    if (held) return { code: held.code ?? 'key_page', cause: held.cause };
  }
  return null;
}

/**
 * What a partial recovery is now (D-087): the home page's monitor as of its last round — trigger, code,
 * cause and short words from that one row — else the PROBLEM AGAIN's. A live trigger other than the
 * event's brings its own words (spec-checker N1: a drop opened as Redirect, now a TLS chain, must not read
 * "redirects to …" beside "certificate chain"). A key page keeps the event's (`live` is null for it).
 */
export function stillWordsOf(
  still: Pick<StillFailingHeader, 'title' | 'cause'> & {
    partial: NonNullable<StillFailingHeader['partial']>;
  },
  live: { code: Trigger | null; cause: string } | null,
  fallbackLabel: string,
): Pick<NonNullable<IncidentDetail['stillFailing']>, 'what' | 'trigger' | 'code' | 'cause'> & {
  /** Only when the cause has changed since the PROBLEM AGAIN: the h1's short words (Tao, 18 Dec /verify). */
  short: string | null;
} {
  const p = still.partial;
  const switched = !!live && live.code !== p.triggerCode;
  const words = {
    path: p.path,
    // a live cause without its location list ("TLS chain misconfigured", as the event's summary reads)
    what:
      p.path ??
      (switched ? live!.cause.replace(/ \([^()]*\)$/, '') : still.title.split(' · ').slice(1).join(' · ')),
    trigger: live?.code ? TRIGGER_LABELS[live.code] : (p.trigger ?? fallbackLabel),
    code: live?.code ?? p.triggerCode,
  };
  return { ...words, cause: live?.cause ?? still.cause, short: switched ? stillPhrase(words) : null };
}

interface CheckRow {
  location: string;
  outcome: string;
  status_code: number | null;
  response_ms: number | null;
  error: string | null;
  checked_at: string;
}

const cellOf = (c: CheckRow | undefined, timeoutMs: number): CheckCell | null =>
  c ? { ...checkWords(c, timeoutMs), at: c.checked_at } : null;

const checkWords = (c: CheckRow, timeoutMs: number): CheckCell => {
  if (c.outcome === 'pass') {
    const secs = c.response_ms !== null ? ` · ${(c.response_ms / 1000).toFixed(1)} s` : '';
    return { text: `HTTP ${c.status_code ?? 200}${secs}`, glyph: 'pass' };
  }
  if (c.outcome === 'blocked') return { text: 'Blocked by bot protection', glyph: 'blocked' };
  const what = describeFailure(
    { location: c.location as ProbeLocation, statusCode: c.status_code, error: c.error },
    timeoutMs,
  );
  const secs = c.response_ms !== null && c.status_code ? ` · ${(c.response_ms / 1000).toFixed(1)} s` : '';
  return { text: `${what}${secs}`, glyph: isTlsChainError(c.error) ? 'chain' : 'fail' };
};

/**
 * First check, recheck and latest per location (Incident "Evidence by location"): the first check is
 * each location's earliest row from the first failed check on, the recheck its latest at or before
 * the confirm, the latest its newest row.
 */
export function locationsOf(
  around: readonly CheckRow[],
  latest: readonly CheckRow[],
  detectedAt: string,
  timeoutMs: number,
): LocationEvidence[] {
  const confirm = Date.parse(detectedAt);
  return PROBE_LOCATIONS.flatMap((location) => {
    const mine = around
      .filter((c) => c.location === location)
      .sort((a, b) => a.checked_at.localeCompare(b.checked_at));
    const recheck = mine.filter((c) => Date.parse(c.checked_at) <= confirm).at(-1);
    const first = mine[0];
    const last = latest
      .filter((c) => c.location === location)
      .sort((a, b) => b.checked_at.localeCompare(a.checked_at))[0];
    if (!first && !last) return [];
    return [
      {
        location,
        first: cellOf(first, timeoutMs),
        recheck: recheck && recheck !== first ? cellOf(recheck, timeoutMs) : null,
        latest: cellOf(last, timeoutMs),
      },
    ];
  });
}

/**
 * Up to `max` of the newest rows, in time order. `page` must answer newest first, so a cut drops the
 * oldest rows: the resolve gate, the root cause and the timeline's end always come from the newest
 * (engine-reviewer M1, a long flapping incident).
 */
export async function newestInOrder<T>(
  page: Parameters<typeof fetchAllPages<T>>[0],
  max: number,
): Promise<T[]> {
  return (await fetchAllPages<T>(page, { max })).reverse();
}

/**
 * Whether a mute covered the incident's detection (D-036): nothing posted then. Staff read the windows
 * (RLS); anyone else reads none, so false.
 */
async function muteCovered(db: DbClient, i: { site_id: string; detected_at: string }): Promise<boolean> {
  const { data } = await db
    .from('maintenance_windows')
    .select('ended_at')
    .eq('site_id', i.site_id)
    .eq('kind', 'mute')
    .is('cancelled_at', null)
    .lte('starts_at', i.detected_at)
    .gt('ends_at', i.detected_at)
    .limit(5);
  return (data ?? []).some((w) => !w.ended_at || Date.parse(w.ended_at) > Date.parse(i.detected_at));
}

/** Minutes into response hours the ack came (≥ 1), or null when the rule doesn't apply (see the caller). */
export function ackInHoursOf(
  i: { acked_at: string | null; alerted_at: string | null; detected_at: string; sites: { tier: number } },
  hours: ResponseHours,
): number | null {
  if (!i.acked_at || i.sites.tier < 2 || i.alerted_at) return null;
  const detected = new Date(i.detected_at);
  if (isInsideHours(detected, hours)) return null;
  const min = minutesInsideHours(detected, new Date(i.acked_at), hours);
  return min > 0 ? Math.max(1, Math.round(min)) : null;
}

/**
 * What made it DOWN (§37 meta line "down from Wed 21 Oct 21:15 (Browser)"): a PROBLEM raised to DOWN by
 * the browser verifier says Browser; a DOWN trigger names itself; else a hard fail. The incident's own
 * trigger is its first drop's (INC-0003: TLS chain), not the DOWN's.
 */
export function downTriggerOf(
  trigger: Trigger,
  events: readonly Pick<EventRow, 'type' | 'payload'>[],
): string {
  // The event that opened the first DOWN drop — the one whose start the line names ("down from Thu 23:41"):
  // the incident's own detection when it opened DOWN, else the raise or the DOWN AGAIN.
  const openedDown = trigger === 'hard_fail' || trigger === 'manual';
  const opened = events.find(
    (e) =>
      (e.type === 'detected' && openedDown) ||
      e.type === 'escalated_to_down' ||
      (e.type === 'relapsed' && e.payload.severity === 'down'),
  );
  if (opened?.payload.verifyJobId) return 'Browser';
  if (opened?.payload.manual === true || (opened?.type === 'detected' && trigger === 'manual'))
    return 'Manual';
  return !opened && trigger === 'manual' ? 'Manual' : TRIGGER_LABELS.hard_fail;
}

/**
 * §37.4: per location, the home page's latest, and the failing key page's first fail around the partial
 * recovery and its latest.
 */
export function keyPageRows(
  homeLatest: readonly CheckRow[],
  keyAround: readonly CheckRow[],
  keyLatest: readonly CheckRow[],
  homeTimeoutMs: number,
  keyTimeoutMs: number,
  homeBackAt: string,
): KeyPageRow[] {
  // From the round that ended the DOWN on: key pages are probed while the site is down, and a timeout
  // from then isn't the failure that keeps the incident open (spec-checker H1).
  const from = Date.parse(homeBackAt) - 30_000;
  // A key page failing now is a PROBLEM: amber "Fail", never the red hard fail (§37.4).
  const amber = (c: CheckCell | null): CheckCell | null =>
    c && c.glyph === 'fail' ? { ...c, glyph: 'problem' } : c;
  const newest = (rows: readonly CheckRow[], location: string) =>
    rows.filter((c) => c.location === location).sort((a, b) => b.checked_at.localeCompare(a.checked_at))[0];
  return PROBE_LOCATIONS.flatMap((location) => {
    const home = newest(homeLatest, location);
    const first = keyAround
      .filter((c) => c.location === location && c.outcome !== 'pass' && Date.parse(c.checked_at) >= from)
      .sort((a, b) => a.checked_at.localeCompare(b.checked_at))[0];
    const last = newest(keyLatest, location);
    if (!home && !first && !last) return [];
    return [
      {
        location,
        home: cellOf(home, homeTimeoutMs),
        first: amber(cellOf(first, keyTimeoutMs)),
        latest: amber(cellOf(last, keyTimeoutMs)),
      },
    ];
  });
}

export interface KeyPageRow {
  location: ProbeLocation;
  home: CheckCell | null;
  first: CheckCell | null;
  latest: CheckCell | null;
}

/** The latest resolve and whether its RESOLVED is still held (the Undo card / the dialog's done state). */
function resolvedOf(
  i: DetailRow,
  events: readonly EventRow[],
  viewer: Viewer,
  nameOf: (id: string | null) => string,
): IncidentDetail['resolved'] {
  if (i.state !== 'resolved' || i.auto_resolved || !i.resolved_at) return null;
  const e = [...events].filter((x) => x.type === 'resolved').sort((a, b) => b.at.localeCompare(a.at))[0];
  const postsAt =
    (typeof e?.payload.posts_at === 'string' ? e.payload.posts_at : null) ??
    new Date(Date.parse(i.resolved_at) + UNDO_WINDOW_SEC * 1000).toISOString();
  const posted = events
    .filter((x) => x.type === 'alerted' && x.payload.template === 'resolved' && x.at >= i.resolved_at!)
    .map((x) => x.at)
    .sort()[0];
  return {
    by: nameOf(i.resolved_by),
    byViewer: i.resolved_by === viewer.id,
    at: i.resolved_at,
    postsAt,
    posted: posted ?? null,
    notifies: e?.payload.notifies !== false,
  };
}

/** The incident's number for the phone top bar (MIncident "INC-0142", D-045); null when unknown. */
export const getIncidentNumber = cache(async (incidentId: string): Promise<number | null> => {
  if (!incidentIdSchema.safeParse(incidentId).success) return null;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('incidents')
    .select('number')
    .eq('id', incidentId)
    .maybeSingle();
  if (error) throw new Error(`incident number: ${error.message}`);
  return data?.number ?? null;
});

/** The incident page (Incident / MIncident boards), read as the signed-in person. */
export const getIncident = cache(async function getIncident(
  incidentId: string,
  now = new Date(),
): Promise<IncidentDetail | null> {
  if (!incidentIdSchema.safeParse(incidentId).success) return null;
  const access = await getAccess();
  if (access.status !== 'active') return null;
  return loadIncident(await createClient(), access.profile, incidentId, now, signScreenshot);
});

/** A short-lived link to a verifier screenshot (private bucket, no storage policies: S03). */
async function signScreenshot(path: string): Promise<string | null> {
  const { data, error } = await serviceDb()
    .storage.from(SCREENSHOT_BUCKET)
    .createSignedUrl(path, SIGNED_URL_SEC);
  return error ? null : data.signedUrl;
}

/** `getIncident` with the client and the signer passed in, for the integration test. */
export async function loadIncident(
  db: DbClient,
  viewer: Viewer,
  incidentId: string,
  now: Date,
  sign: (path: string) => Promise<string | null>,
): Promise<IncidentDetail | null> {
  const read = (restart: boolean) => {
    // A plain string: the row is typed by `overrideTypes` (two select strings send the parser too deep).
    const cols: string = `id, number, state, severity, trigger, escalation_level, started_at, detected_at, acked_at, acked_by,
       recovered_at, resolved_at, resolved_by, auto_resolved, client_update_required, client_updated_at,
       client_update_due_at, client_updated_by, client_update_note, client_update_not_needed,
       root_cause_category, root_cause, root_cause_fix, preventive_action, site_id, monitor_id, l0_user_id, alerted_at, escalation_plan,${restart ? ' ladder_restarted_at,' : ''}
       l0:profiles!incidents_l0_user_id_fkey(is_active, role),
       sites!inner(name, tier, primary_owner_id, backup_owner_id, is_active,
         monitors(id, url, is_primary, timeout_ms, allowed_redirect_domains, removed_at, monitor_status(status, trigger, cause)),
         clients(am_user_id, name, language, is_internal))`;
    return db
      .from('incidents')
      .select(cols)
      .eq('id', incidentId)
      .maybeSingle()
      .overrideTypes<DetailRow, { merge: false }>();
  };
  // S20c: `ladder_restarted_at` (D-067). A deploy runs before migrate-production adds it (42703): the
  // page reads without it — no ladder has restarted yet.
  let incident = await read(true);
  if (incident.error?.code === '42703') incident = await read(false);
  if (incident.error) throw new Error(`incident: ${incident.error.message}`);
  const i = incident.data;
  if (!i) return null;
  // L0 pages an inactive person's owner instead (escalation_people, D-048 item 10): the page says so too.
  if (i.l0_user_id && !(i.l0?.is_active && (i.l0.role === 'admin' || i.l0.role === 'responder'))) {
    i.l0_user_id = null;
  }

  const siteMonitors = i.sites.monitors as {
    id?: string;
    url: string;
    is_primary: boolean;
    timeout_ms?: number;
    allowed_redirect_domains?: string[];
    removed_at?: string | null;
    monitor_status?: MonitorStatusRow | MonitorStatusRow[] | null;
  }[];
  const primary = siteMonitors.find((m) => m.is_primary);
  const monitorId = i.monitor_id;
  // From the first failed check (`started_at`): a passing check before it isn't evidence.
  const aroundFrom = i.started_at;
  const aroundTo = new Date(Date.parse(i.detected_at) + 60_000).toISOString();
  const checkCols = 'location, outcome, status_code, response_ms, error, checked_at';
  // can_ack's on-call branch (S10, D-048): a Responder holding the shift acts on any Tier 1 incident.
  const askShift = viewer.role === 'responder' && i.sites.tier === 1;
  const [events, ladderEvents, around, latest, onCall, engineRun, admins, hours] = await Promise.all([
    newestInOrder<EventRow>(
      (from, to) =>
        db
          .from('incident_events')
          .select('type, at, actor_id, payload')
          .eq('incident_id', incidentId)
          .order('at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
          .overrideTypes<EventRow[], { merge: false }>(),
      MAX_EVENTS,
    ),
    // The drops and the ladder from their own read: a few rows per drop, never cut by the timeline's cap.
    fetchAllPages<EventRow>(
      (from, to) =>
        db
          .from('incident_events')
          .select('type, at, actor_id, payload')
          .eq('incident_id', incidentId)
          .in('type', [...DROP_EVENTS, 'step_fired'])
          .order('at')
          .order('id')
          .range(from, to)
          .overrideTypes<EventRow[], { merge: false }>(),
      { max: MAX_EVENTS * 10 },
    ),
    monitorId
      ? db
          .from('check_results')
          .select(checkCols)
          .eq('monitor_id', monitorId)
          .gte('checked_at', aroundFrom)
          .lte('checked_at', aroundTo)
          .order('checked_at')
          .limit(60)
      : Promise.resolve({ data: [] as CheckRow[], error: null }),
    monitorId
      ? db
          .from('check_results')
          .select(checkCols)
          .eq('monitor_id', monitorId)
          .gt('checked_at', new Date(now.getTime() - 15 * 60_000).toISOString())
          .order('checked_at', { ascending: false })
          .limit(30)
      : Promise.resolve({ data: [] as CheckRow[], error: null }),
    askShift ? loadOnCallNow(db, now) : Promise.resolve(null),
    // S12b: the ladder's people and clock, and whether any engine run happened in the last 3 min (D-055).
    db.from('agent_heartbeats').select('last_seen_at').eq('name', 'engine-run').maybeSingle(),
    db
      .from('profiles')
      .select('display_name, is_management')
      .eq('role', 'admin')
      .eq('is_active', true)
      .order('display_name'),
    loadResponseHours(db, now),
  ]);
  if (engineRun.error) throw new Error(`agent_heartbeats: ${engineRun.error.message}`);
  if (admins.error) throw new Error(`profiles: ${admins.error.message}`);
  if (around.error) throw new Error(`check_results: ${around.error.message}`);
  if (latest.error) throw new Error(`check_results: ${latest.error.message}`);

  const ids = new Set<string>();
  const am = i.sites.clients?.am_user_id ?? null;
  for (const id of [
    i.acked_by,
    i.resolved_by,
    i.sites.primary_owner_id,
    i.sites.backup_owner_id,
    am,
    i.l0_user_id ?? null,
    i.client_updated_by,
  ]) {
    if (id) ids.add(id);
  }
  for (const e of [...events, ...ladderEvents]) {
    if (e.actor_id) ids.add(e.actor_id);
    if (typeof e.payload.user_id === 'string') ids.add(e.payload.user_id);
  }
  // S20c (message-checker): the restarted PROBLEM ladder's L0 is whoever its new-cause reply @mentioned
  // (the set-aside acker, or on call at night), as the L1 messages name them.
  // Only on the PROBLEM ladder: after a D-021 raise the DOWN ladder's L0 is the owner again (engine N1).
  const problemLadder = (i.escalation_plan as { severity?: unknown } | null)?.severity === 'problem';
  const restartEvent =
    i.ladder_restarted_at && problemLadder
      ? events.find(
          (e) =>
            e.type === 'new_cause' &&
            e.payload.ladderRestarted === true &&
            Date.parse(e.at) === Date.parse(i.ladder_restarted_at!),
        )
      : undefined;
  const restartMention = (restartEvent?.payload.mention as { id?: unknown } | undefined)?.id;
  const restartL0 = typeof restartMention === 'string' ? restartMention : null;
  if (restartL0) ids.add(restartL0);
  // S09d: a Page change incident's card — read beside the names (it doesn't need them).
  const pageChangeRead =
    i.trigger === 'content_change' && primary?.id
      ? pageChangeOf(db, i, events, { ...primary, id: primary.id }, viewer, now)
      : Promise.resolve(null);
  const people = ids.size
    ? await db
        .from('profiles')
        .select('id, display_name')
        .in('id', [...ids])
    : { data: [], error: null };
  if (people.error) throw new Error(`profiles: ${people.error.message}`);
  const names = new Map((people.data ?? []).map((p) => [p.id, p.display_name]));
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? 'someone') : 'someone');

  const pageChangeLive = await pageChangeRead;
  const pageChange = pageChangeLive
    ? { ...pageChangeLive, accepted: incidentAccept(i, events, nameOf) }
    : null;
  const actor: Viewer = askShift ? { ...viewer, onCallNow: onCall === viewer.id } : viewer;
  const drops = episodesFromTimeline(i, ladderEvents);
  const openDrop = openEpisode(drops);
  const current = nowSeverity({
    severity: i.severity,
    recoveredAt: i.recovered_at,
    drops: drops.map((d) => ({
      start: d.start.toISOString(),
      end: d.end?.toISOString() ?? null,
      severity: d.severity,
    })),
  });
  const nowSince = !i.recovered_at && openDrop ? openDrop.start.toISOString() : i.started_at;
  const built = buildIncidentView(i, events, actor, names, now);
  // §19.7: "the same incident continues as a PROBLEM — titled by what still fails, e.g. '/booking still
  // failing after the home page came back'": the PROBLEM AGAIN that opened the drop names it.
  const still =
    current === 'problem' && i.severity === 'down' && !i.recovered_at
      ? stillFailingHeader(i.sites.name, ladderEvents)
      : null;
  // The title stays the PROBLEM AGAIN's (§19.7); the cause is what holds the drop now — on a home-page
  // partial recovery its monitor may by now name something else than the event did (INC-0081: a crawler
  // fetch, "(as Googlebot)"). A key page keeps §37.2's "Key page /booking → …"; its checks show live.
  // The trigger travels with it: a drop opened as Redirect whose home page is now Slow says Slow (D-087).
  // The home page cleared but a key page took over (INC-0081 again: /contact-us 404 after the move) —
  // name the key page rather than the home page's old trigger.
  const live =
    still?.partial && !still.partial.path
      ? holderOf(
          primary?.monitor_status,
          // a removed key page keeps its last row; it holds nothing
          siteMonitors.filter((m) => !m.is_primary && !m.removed_at).map((m) => m.monitor_status),
        )
      : null;
  const words =
    still?.partial && current === 'problem'
      ? stillWordsOf({ ...still, partial: still.partial }, live, TRIGGER_LABELS[i.trigger])
      : null;
  // The h1 is the PROBLEM AGAIN's (§19.7) until the cause changes inside the drop; then it says what
  // still fails now, as the badge does (Tao, 18 Dec /verify: "redirects to …" beside "TLS chain").
  const view = still
    ? {
        ...built,
        title: words?.short ? `${i.sites.name} · ${words.short}` : still.title,
        titleShort: words?.short ?? still.short ?? null,
        cause: live?.cause ?? still.cause ?? built.cause,
      }
    : built;
  // §37.4: the failing key page's own checks beside the home page's — from its first fail at the
  // partial recovery, and its latest.
  const keyMonitor = still?.partial?.monitorUrl
    ? (i.sites.monitors as { id: string; url: string; is_primary: boolean; timeout_ms?: number }[]).find(
        (m) => !m.is_primary && m.url === still.partial!.monitorUrl,
      )
    : undefined;
  const keyChecks =
    keyMonitor && still?.partial
      ? await Promise.all([
          db
            .from('check_results')
            .select(checkCols)
            .eq('monitor_id', keyMonitor.id)
            .gte('checked_at', new Date(Date.parse(still.partial.homeBackAt) - 5 * 60_000).toISOString())
            .lte('checked_at', new Date(Date.parse(still.partial.homeBackAt) + 60_000).toISOString())
            .order('checked_at')
            .limit(30),
          db
            .from('check_results')
            .select(checkCols)
            .eq('monitor_id', keyMonitor.id)
            .gt('checked_at', new Date(now.getTime() - 15 * 60_000).toISOString())
            .order('checked_at', { ascending: false })
            .limit(30),
        ])
      : null;
  if (keyChecks?.[0].error) throw new Error(`check_results: ${keyChecks[0].error.message}`);
  if (keyChecks?.[1].error) throw new Error(`check_results: ${keyChecks[1].error.message}`);
  const downDrops = drops.filter((d) => d.severity === 'down');
  const stillFailing: IncidentDetail['stillFailing'] =
    still?.partial && words
      ? {
          what: words.what,
          trigger: words.trigger,
          code: words.code,
          cause: words.cause,
          path: still.partial.path,
          downTrigger: downTriggerOf(i.trigger, ladderEvents),
          since: nowSince,
          downFrom: (downDrops[0]?.start ?? new Date(i.started_at)).toISOString(),
          downTo: (downDrops.at(-1)?.end ?? new Date(nowSince)).toISOString(),
          keyPage:
            keyChecks && still.partial.path
              ? {
                  path: still.partial.path,
                  rows: keyPageRows(
                    latest.data ?? [],
                    keyChecks[0].data ?? [],
                    keyChecks[1].data ?? [],
                    primary?.timeout_ms ?? 30_000,
                    keyMonitor?.timeout_ms ?? 30_000,
                    still.partial.homeBackAt,
                  ),
                }
              : null,
        }
      : null;
  const clientUpdate = clientUpdateOf(i, events, nameOf, viewer, now);

  const evidenceEvent = [...events].reverse().find((e) => e.type === 'evidence');
  const shot =
    typeof evidenceEvent?.payload.screenshotPath === 'string' ? evidenceEvent.payload.screenshotPath : null;
  const [url, mutedAtDetection] = await Promise.all([shot ? sign(shot) : null, muteCovered(db, i)]);

  const engineSince = engineRun.data?.last_seen_at ?? null;
  const stopped = isEngineStopped(engineSince ? new Date(engineSince) : null, now);
  const open = !['resolved', 'in_review', 'closed'].includes(i.state);
  const byHand = ((): { escalation: EscalationCardView | null; reminder: ReminderView | null } => {
    const plan = escalationPlanSchema.safeParse(i.escalation_plan);
    const canAct = canAcknowledge(actor, i);
    const escalation = escalationCardOf({
      plan: plan.success ? plan.data : null,
      tier: i.sites.tier,
      severity: i.severity,
      level: i.escalation_level,
      state: i.state,
      detectedAt: i.detected_at,
      alertedAt: i.alerted_at,
      restartedAt: i.ladder_restarted_at ?? null,
      ackedAt: i.acked_at,
      mutedAtDetection,
      episodes: drops,
      now,
      hours,
      // D-052: only a Tier 1–2 client site has the track
      clientTrack:
        (i.sites.tier === 1 || i.sites.tier === 2) && !!i.sites.clients && !i.sites.clients.is_internal,
      problemSince: stillFailing ? formatShortWhen(new Date(stillFailing.since), now) : null,
      steps: ladderEvents
        .filter(
          (e) =>
            e.type === 'step_fired' &&
            e.payload.reminder !== true &&
            e.payload.severity === i.severity &&
            // S20c: the current ladder only; the steps before a restart stay in the timeline.
            ofCurrentLadder(i.ladder_restarted_at, e.payload),
        )
        .map((e) => ({
          level: typeof e.payload.level === 'number' ? e.payload.level : 0,
          at: e.at,
          sentBy: e.payload.byHand === true && e.actor_id ? nameOf(e.actor_id) : null,
        })),
      people: {
        owner: restartL0
          ? {
              name: nameOf(restartL0),
              onCall: false,
              role: restartEvent?.payload.ackCleared === true ? 'acked earlier' : 'on call',
            }
          : i.l0_user_id
            ? { name: nameOf(i.l0_user_id), onCall: i.l0_user_id !== i.sites.primary_owner_id }
            : i.sites.primary_owner_id
              ? { name: nameOf(i.sites.primary_owner_id), onCall: false }
              : null,
        backup: i.sites.backup_owner_id ? nameOf(i.sites.backup_owner_id) : null,
        am: am ? nameOf(am) : null,
        // D-078 3a: the Admin token leaves out the Admins tagged Management, who have their own token.
        admins: (admins.data ?? []).filter((a) => !a.is_management).map((a) => a.display_name),
        management: (admins.data ?? []).filter((a) => a.is_management).map((a) => a.display_name),
      },
      acked:
        i.acked_at && i.acked_by
          ? { by: nameOf(i.acked_by), at: formatShortWhen(new Date(i.acked_at), now) }
          : null,
      engine: { stopped, since: engineSince },
      canAct,
    });
    // §30.7: a Tier 1–2 client site's open DOWN, the track not fired, the engine stopped.
    const client = i.sites.clients;
    const reminder =
      stopped &&
      open &&
      canAct &&
      i.severity === 'down' &&
      !i.client_update_required &&
      (i.sites.tier === 1 || i.sites.tier === 2) &&
      client &&
      !client.is_internal &&
      ['unacked', 'escalated', 'acknowledged'].includes(i.state)
        ? {
            to: am ? nameOf(am) : 'the Admins',
            role: am ? 'Site AM' : 'Admin',
            dueAt:
              i.sites.tier === 1 ? formatTime(new Date(Date.parse(i.started_at) + 15 * 60_000)) : 'when sent',
            preFire: true,
          }
        : null;
    return { escalation, reminder };
  })();

  return {
    // §26.3: the header reads "Page title changed on /", not the Chat cause.
    view: pageChange?.rows.length
      ? { ...view, cause: headerCause(pageChange.rows, pageChange.newScript) }
      : view,
    siteId: i.site_id,
    siteName: i.sites.name,
    tier: i.sites.tier,
    trigger: i.trigger,
    triggerLabel: TRIGGER_LABELS[i.trigger],
    severity: i.severity,
    nowSeverity: current,
    nowSince,
    stoppedAt: i.recovered_at ? null : (events.find((e) => e.type === 'monitoring_stopped')?.at ?? null),
    stillFailing,
    state: i.state,
    escalationLevel: i.escalation_level,
    startedAt: i.started_at,
    detectedAt: i.detected_at,
    recoveredAt: i.recovered_at,
    resolvedAt: i.resolved_at,
    autoResolved: i.auto_resolved,
    detectSeconds: Math.max(0, Math.round((Date.parse(i.detected_at) - Date.parse(i.started_at)) / 1000)),
    durationMinutes:
      outageMinutes(drops, now) ??
      durationMinutes(
        { startedAt: i.started_at, recoveredAt: i.recovered_at, resolvedAt: i.resolved_at, drops: [] },
        now,
      ),
    owner: i.sites.primary_owner_id ? nameOf(i.sites.primary_owner_id) : null,
    youOwn: !!i.sites.primary_owner_id && i.sites.primary_owner_id === viewer.id,
    backup: i.sites.backup_owner_id ? nameOf(i.sites.backup_owner_id) : null,
    internal: !!i.sites.clients?.is_internal,
    am: am ? nameOf(am) : null,
    paged:
      i.l0_user_id && i.l0_user_id !== i.sites.primary_owner_id
        ? {
            name: nameOf(i.l0_user_id),
            at: i.alerted_at ?? i.detected_at,
            when: formatWhen(new Date(i.alerted_at ?? i.detected_at), now, { midSentence: true }),
            you: i.l0_user_id === viewer.id,
          }
        : null,
    acked: i.acked_at && i.acked_by ? { by: nameOf(i.acked_by), at: i.acked_at } : null,
    // A Tier 2–3 incident confirmed outside response hours (D-034): the Space had it at once and the
    // timers waited for the opening, so the ack counts from there. An ack before the opening (INC-0133's
    // 08:04) keeps its own words; an incident a mute held (`alerted_at`, D-036) isn't this.
    ackInHoursMin: mutedAtDetection ? null : ackInHoursOf(i, hours),
    canAct: canAcknowledge(actor, i),
    rootCause: {
      category: i.root_cause_category,
      what: i.root_cause,
      fix: i.root_cause_fix,
      prevent: i.preventive_action,
    },
    gate: pendingClientUpdate(
      byHand.reminder,
      resolveGate(
        {
          siteName: i.sites.name,
          state: i.state,
          // the gate words what is still failing now (§19.7)
          severity: current,
          stillFailingPath: stillFailing?.path ?? null,
          internal: !!i.sites.clients?.is_internal,
          monitoringStopped: i.sites.is_active === false,
          recoveredAt: i.recovered_at,
          clientUpdateRequired: i.client_update_required,
          clientUpdatedAt: i.client_updated_at,
          rootCauseCategory: i.root_cause_category,
          clientUpdate: {
            tier: i.sites.tier,
            dueAt: i.client_update_due_at,
            by: i.client_updated_by ? nameOf(i.client_updated_by) : null,
            notNeeded: i.client_update_not_needed,
            note: i.client_update_note,
          },
        },
        events,
        nameOf,
        pageChange
          ? {
              admin: viewer.role === 'admin',
              pendingUntil: pageChange.view.pending?.until ?? null,
              acceptedAt:
                pageChange.view.status === 'accepted' ? (pageChange.view.baseline?.acceptedAt ?? null) : null,
              nextFetchAt: pageChange.view.nextFetchAt,
              differsSince: pageChange.view.firstSeenAt ?? i.started_at,
            }
          : undefined,
      ),
    ),
    clientUpdate,
    ...byHand,
    resolved: resolvedOf(i, events, viewer, nameOf),
    emailed: events.some((e) => e.type === 'alerted' && e.payload.channel === 'email'),
    timeline: timelineOf(
      { severity: i.severity, trigger: i.trigger, startedAt: i.started_at, recoveredAt: i.recovered_at },
      events,
      nameOf,
      now,
      byHand.escalation?.nextLine ?? null,
    ),
    locations: locationsOf(
      around.data ?? [],
      latest.data ?? [],
      i.detected_at,
      primary?.timeout_ms ?? 30_000,
    ),
    uptime: await uptimeBox(db, i, events, now),
    pageChange,
    canAcceptBaseline: viewer.role === 'admin',
    evidence:
      url && evidenceEvent
        ? {
            url,
            takenAt: evidenceEvent.at,
            afterRecovery: !!i.recovered_at && evidenceEvent.at > i.recovered_at,
          }
        : null,
  };
}

/** The Client update card (S11, spec §9): the record, the TH / EN draft and who may mark it. */
function clientUpdateOf(
  i: DetailRow,
  events: readonly EventRow[],
  nameOf: (id: string | null) => string,
  viewer: Viewer,
  now: Date,
): ClientUpdateCard | null {
  const amId = i.sites.clients?.am_user_id ?? null;
  const client = i.sites.clients?.name ?? i.sites.name;
  // Whom the track told and when, as it recorded them — not the client's AM now (spec-check M1).
  const fired = events.find((e) => e.type === 'client_update_due');
  const notified = fired
    ? {
        am: typeof fired.payload.am === 'string' && fired.payload.noAm !== true ? fired.payload.am : null,
        at: fired.at,
        byHand: fired.payload.byHand === true,
      }
    : null;
  const am = notified ? notified.am : amId ? nameOf(amId) : null;
  // Unavailable since the first DOWN drop's first failed check — a PROBLEM raised to DOWN (D-021)
  // was up until then (code review, S11).
  const since = downEpisodesFromTimeline(i, events)[0]?.start ?? new Date(i.started_at);
  const draft = (lang: 'th' | 'en') => clientUpdateDraft({ client, since, am, lang, now });
  return clientUpdateCardOf({
    notified,
    required: i.client_update_required,
    dueAt: i.client_update_due_at,
    updatedAt: i.client_updated_at,
    by: i.client_updated_by ? nameOf(i.client_updated_by) : null,
    notNeeded: i.client_update_not_needed,
    note: i.client_update_note,
    tier: i.sites.tier,
    am,
    client,
    drafts: { th: draft('th'), en: draft('en') },
    lang: i.sites.clients?.language === 'th' ? 'th' : 'en',
    canMark: canMarkClientUpdate(viewer, {
      primaryOwnerId: i.sites.primary_owner_id,
      backupOwnerId: i.sites.backup_owner_id,
      amId,
    }),
  });
}

/** Open incidents (any state before Resolved) for the nav count; null when it can't be read. */
export async function countOpenIncidents(): Promise<number | null> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from('incidents')
    .select('id', { count: 'exact', head: true })
    .not('state', 'in', CLOSED_INCIDENT_STATES_IN);
  return error ? null : count;
}

/** States an incident is done in: its L0 person no longer acts on it (S10). */
const CLOSED = new Set<string>(['resolved', 'in_review', 'closed']);

// ── List ─────────────────────────────────────────────────────────────────

export interface IncidentList {
  /** The signed-in person (`listIncidents` only; the CSV reads without one). */
  viewer?: { id: string; role: Role; onCallNow?: boolean };
  incidents: ListIncident[];
  sites: { id: string; name: string }[];
}

interface ListRow {
  id: string;
  number: number;
  site_id: string;
  severity: Severity;
  trigger: Trigger;
  state: IncidentState;
  escalation_level: number;
  started_at: string;
  detected_at: string;
  acked_at: string | null;
  recovered_at: string | null;
  resolved_at: string | null;
  auto_resolved: boolean;
  is_flapping: boolean;
  is_manual: boolean;
  root_cause_category: string | null;
  root_cause: string | null;
  root_cause_fix: string | null;
  preventive_action: string | null;
  l0_user_id: string | null;
  acker: { display_name: string } | null;
  sites: {
    name: string;
    tier: number;
    primary_owner_id: string | null;
    backup_owner_id: string | null;
    owner: { display_name: string } | null;
  };
}

/** Incidents of the last 30 days plus any still open (the list, its KPIs and the CSV). */
export async function listIncidents(now = new Date()): Promise<IncidentList | null> {
  const access = await getAccess();
  if (access.status !== 'active') return null;
  const db = await createClient();
  const [list, onCall] = await Promise.all([loadIncidentList(db, now), loadOnCallNow(db, now)]);
  const { id, role } = access.profile;
  return { ...list, viewer: { id, role, onCallNow: onCall === id } };
}

export async function loadIncidentList(db: DbClient, now: Date): Promise<IncidentList> {
  const from = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const [rows, sites] = await Promise.all([
    fetchAllPages<ListRow>(
      (lo, hi) =>
        db
          .from('incidents')
          .select(
            `id, number, site_id, severity, trigger, state, escalation_level, started_at, detected_at,
             acked_at, recovered_at, resolved_at, auto_resolved, is_flapping, is_manual,
             root_cause_category, root_cause, root_cause_fix, preventive_action, l0_user_id,
             acker:profiles!incidents_acked_by_fkey(display_name),
             sites!inner(name, tier, primary_owner_id, backup_owner_id,
               owner:profiles!sites_primary_owner_id_fkey(display_name))`,
          )
          // + resolved in the 30 days: an older incident down again in them counts toward MTTA (D-076);
          // the list itself still shows by `inPeriod`
          .or(`started_at.gte.${from},state.not.in.(resolved,in_review,closed),resolved_at.gte.${from}`)
          .order('started_at', { ascending: false })
          .order('id')
          .range(lo, hi)
          .overrideTypes<ListRow[], { merge: false }>(),
      { max: 5000 },
    ),
    db.from('sites').select('id, name').order('name'),
  ]);
  if (sites.error) throw new Error(`sites: ${sites.error.message}`);
  const ids = rows.map((r) => r.id);
  // The drop events: how long each was down (D-033), and D-021's escalation, which counts the outage
  // from the escalation (MTTA / MTTR, D-032). A few rows per incident (one per drop and recovery).
  // In chunks: an `in` list rides in the URL, which a few hundred uuids would overflow.
  const chunks: string[][] = [];
  for (let n = 0; n < ids.length; n += ID_CHUNK) chunks.push(ids.slice(n, n + ID_CHUNK));
  const parts = await Promise.all(
    chunks.map((chunk) =>
      fetchAllPages<{ incident_id: string; type: string; at: string; payload: unknown }>(
        (lo, hi) =>
          db
            .from('incident_events')
            .select('incident_id, type, at, payload')
            .in('type', DROP_EVENTS)
            .in('incident_id', chunk)
            .order('at')
            .order('id')
            .range(lo, hi),
        // a flapping night is hundreds of rows; past PostgREST's max_rows a page would end silently
        { max: MAX_EVENTS * ID_CHUNK },
      ),
    ),
  );
  const dropEvents = new Map<string, { type: string; at: string; payload: unknown }[]>();
  for (const e of parts.flat()) {
    dropEvents.set(e.incident_id, [...(dropEvents.get(e.incident_id) ?? []), e]);
  }
  const downStart = new Map(
    [...dropEvents].flatMap(([id, events]) => {
      const raised = events.find((e) => e.type === 'escalated_to_down');
      const p = raised?.payload as Record<string, unknown> | null | undefined;
      return typeof p?.downStartedAt === 'string' ? [[id, p.downStartedAt] as const] : [];
    }),
  );
  // A PROBLEM raised to DOWN by hand (D-055 item 7): no detection to measure, so out of MTTD (D-032).
  const raisedByHand = new Set(
    [...dropEvents].flatMap(([id, events]) =>
      events.some(
        (e) =>
          e.type === 'escalated_to_down' && (e.payload as Record<string, unknown> | null)?.manual === true,
      )
        ? [id]
        : [],
    ),
  );
  const dropsOf = (r: ListRow) =>
    episodesFromTimeline(r, dropEvents.get(r.id) ?? []).map((d) => ({
      start: d.start.toISOString(),
      end: d.end?.toISOString() ?? null,
      severity: d.severity,
      // MTTA counts from the confirm of the drop the ack answered (D-075)
      confirmedAt: d.confirmedAt?.toISOString() ?? null,
    }));
  return {
    incidents: rows.map((r): ListIncident => {
      const row: ListIncident = {
        id: r.id,
        number: r.number,
        siteId: r.site_id,
        siteName: r.sites.name,
        tier: r.sites.tier,
        severity: r.severity,
        trigger: r.trigger,
        state: r.state,
        escalationLevel: r.escalation_level,
        startedAt: r.started_at,
        downStartedAt: downStart.get(r.id) ?? null,
        detectedAt: r.detected_at,
        ackedAt: r.acked_at,
        ackedByName: r.acker?.display_name ?? null,
        recoveredAt: r.recovered_at,
        resolvedAt: r.resolved_at,
        autoResolved: r.auto_resolved,
        isFlapping: r.is_flapping,
        isManual: r.is_manual || raisedByHand.has(r.id),
        ownerName: r.sites.owner?.display_name ?? null,
        primaryOwnerId: r.sites.primary_owner_id,
        backupOwnerId: r.sites.backup_owner_id,
        // the L0 person acts only while it's open (private.oncall_acts_on)
        l0UserId: CLOSED.has(r.state) ? null : r.l0_user_id,
        rootCauseCategory: r.root_cause_category,
        rootCause: r.root_cause,
        rootCauseFix: r.root_cause_fix,
        preventiveAction: r.preventive_action,
        drops: dropsOf(r),
      };
      const events = (dropEvents.get(r.id) ?? []).map((e) => ({
        ...e,
        payload: (e.payload ?? {}) as Record<string, unknown>,
      }));
      const stillFailing = listStillFailing(row, events);
      return {
        ...row,
        // "was …" names the DOWN's own cause, as the page's meta line (INC-0003: "TLS chain · was Browser")
        stillFailing: stillFailing && { ...stillFailing, downTrigger: downTriggerOf(r.trigger, events) },
      };
    }),
    sites: sites.data ?? [],
  };
}

/**
 * Resolve's Uptime box (Resolve board; D-033 left it for S09): the site's uptime this month with this
 * incident counted (spec §5: DOWN minutes only, maintenance left out of both sides), and whether a
 * maintenance window covered the incident.
 */
async function uptimeBox(
  db: DbClient,
  i: {
    site_id: string;
    severity: string;
    started_at: string;
    recovered_at: string | null;
    resolved_at?: string | null;
    sites: { name: string };
  },
  events: Parameters<typeof episodesFromTimeline>[1],
  now: Date,
): Promise<{ text: string; inWindow: boolean } | null> {
  const from = bangkokMonthStart(now);
  const [downs, spans] = await Promise.all([
    downEpisodesBySite(db, [i.site_id], from),
    maintenanceSpansBySite(db, [i.site_id], from),
  ]);
  const site = spans.get(i.site_id) ?? [];
  const r = siteUptimeOver(downs.get(i.site_id) ?? [], {
    now,
    rangeMinutes: (now.getTime() - from.getTime()) / 60_000,
    monitoringStartedAt: from,
    maintenance: site,
  });
  if (!r) return null;
  const start = Date.parse(i.started_at);
  // D-079: a resolve without a recovery (stopped site) ends at the resolve, not now.
  const end = Date.parse(i.recovered_at ?? i.resolved_at ?? now.toISOString());
  const inWindow = site.some((w) => w.start.getTime() < end && w.end.getTime() > start);
  const month = `${i.sites.name} ${formatMonth(now)} uptime ${formatPercent(r.uptime)}`;
  const minutes = outageMinutes(episodesFromTimeline(i as never, events), now);
  if (i.severity !== 'down') return { text: `A PROBLEM counts as up → ${month}`, inWindow };
  return {
    text: inWindow
      ? `Not counted — inside a maintenance window → ${month}`
      : `${formatDuration(minutes ?? 0)} counts as downtime → ${month}`,
    inWindow,
  };
}

/**
 * The What changed card's inputs (spec §26.4): the rows come from the change the incident opened with
 * (its latest detected / relapsed detail) — they stay after an accept, when the live diff is empty — and
 * the live state from the page's baseline and newest plain fetches.
 */
async function pageChangeOf(
  db: DbClient,
  i: DetailRow,
  events: readonly EventRow[],
  primary: { id: string; url: string; allowed_redirect_domains?: string[] },
  viewer: Viewer,
  now: Date,
): Promise<Omit<NonNullable<IncidentDetail['pageChange']>, 'accepted'>> {
  const view = await loadPageChange(
    db,
    {
      monitorId: primary.id,
      siteId: i.site_id,
      url: primary.url,
      allowedRedirectDomains: primary.allowed_redirect_domains ?? [],
    },
    viewer,
    now,
  );
  const opened = [...events]
    .filter((e) => e.type === 'detected' || e.type === 'relapsed')
    .map((e) => e.payload.detail as Partial<Extract<ProblemDetail, { kind: 'content_change' }>> | undefined)
    .filter((d) => d?.kind === 'content_change')
    .at(-1);
  const baselineDomains = Object.fromEntries(
    view.fingerprint.flatMap((r) => (r.kind === 'domains' ? [[r.field, r.domains]] : [])),
  ) as { scripts?: string[]; links?: string[] };
  const rows = opened?.changes
    ? changeRows(opened.changes, {
        title: null,
        description: null,
        robots: null,
        canonical: null,
        h1: null,
        scripts: baselineDomains.scripts ?? [],
        links: baselineDomains.links ?? [],
      })
    : view.rows;
  // The plain fetches read cover 6 fetches (3 h): First seen comes from when the incident's change began
  // (D-046 item 5), and "held" counts the 30-min fetches since then (spec-check 15 Oct).
  const firstSeen = opened?.firstSeenAt ?? null;
  const live =
    firstSeen && view.checkedAt && view.firstSeenAt && Date.parse(view.firstSeenAt) > Date.parse(firstSeen)
      ? {
          ...view,
          firstSeenAt: firstSeen,
          held: Math.round((Date.parse(view.checkedAt) - Date.parse(firstSeen)) / 1_800_000) + 1,
        }
      : view;
  return { view: live, rows, newScript: opened?.newScriptDomains ?? view.newScript };
}

/** The incident's latest accept that wasn't undone (§26.6): when, by whom, with the resolve, matched. */
export function incidentAccept(
  i: DetailRow,
  events: readonly EventRow[],
  nameOf: (id: string | null) => string,
): NonNullable<IncidentDetail['pageChange']>['accepted'] {
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at));
  const dropAt = sorted.filter((e) => e.type === 'detected' || e.type === 'relapsed').at(-1)?.at ?? '';
  const last = sorted.filter((e) => e.type === 'baseline_accepted' && e.at >= dropAt).at(-1);
  if (!last || sorted.some((e) => e.type === 'baseline_undone' && e.at >= last.at)) return null;
  return {
    at: last.at,
    by: nameOf(last.actor_id),
    withResolve: last.payload.with_resolve === true,
    matchedAt: i.recovered_at && i.recovered_at > last.at ? i.recovered_at : null,
  };
}
