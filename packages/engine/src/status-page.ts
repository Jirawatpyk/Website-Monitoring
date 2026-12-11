import { TIER_CONFIG, type Tier, type Trigger } from '@dxt/shared';
import { clientKindOf, type ReportMonth } from './client-report';
import { ROUND_DEADLINE_MS } from './monitor';

/**
 * The public client status page (FR-16, S21, D-084): what a client sees right now. Spec §12: DOWN →
 * Outage, a slow / key page / regional (and intermittent) PROBLEM → Degraded, every other PROBLEM and
 * OK with a note → internal (not shown, not coloured), maintenance → Planned maintenance, stale data
 * → neutral "Live status temporarily unavailable" and nothing green.
 */

const BANGKOK_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/**
 * Spec §12's "stale data (> 5 min)" (D-084 item 6). A site's last check is when the engine last judged
 * one of its rounds (`site_status.last_evaluated_at`). The next judgement comes within its tier's
 * interval, plus the round deadline (a location that never reports), plus the engine cron's minute, so
 * a slower tier waits that long before it counts as stale: Tier 1 5 min, Tier 2 5 min 45 s, Tier 3
 * 7 min 45 s.
 */
export const STATUS_STALE_MS = 5 * 60_000;
const STALE_SLACK_MS = ROUND_DEADLINE_MS + 90_000;

/** How old a site's last check may be before the page stops vouching for it. */
export function staleAfterMs(tier: Tier): number {
  return Math.max(STATUS_STALE_MS, TIER_CONFIG[tier].intervalSec * 1000 + STALE_SLACK_MS);
}

/**
 * The last `days` Bangkok days, today so far (D-084 item 9): the window the page's day bars and uptime
 * use, shaped as a running month so `siteMonth` works it out exactly as the monthly report does.
 */
export function bangkokWindow(days: number, now: Date): ReportMonth {
  const today = Math.floor((now.getTime() + BANGKOK_MS) / DAY_MS) * DAY_MS - BANGKOK_MS;
  const from = today - (days - 1) * DAY_MS;
  const out: Date[] = [];
  for (let t = from; t <= today; t += DAY_MS) out.push(new Date(t));
  return { from: new Date(from), to: now, running: true, days: out };
}

/** A site's last check is too old to stand for its status now. No check yet is stale too. */
export function siteIsStale(lastCheckedAt: Date | null, tier: Tier, now: Date): boolean {
  if (!lastCheckedAt) return true;
  return now.getTime() - lastCheckedAt.getTime() > staleAfterMs(tier);
}

export interface StatusSiteNow {
  name: string;
  tier: Tier;
  /** `site_status.status`. */
  status: 'ok' | 'problem' | 'down' | 'maintenance';
  /** The open incident's current cause (D-067: new_cause / cause_back), null with none open. */
  openTrigger: Trigger | null;
  /** When the open incident started (its first failed check). */
  openStartedAt: Date | null;
  /** When the engine last judged one of its rounds (`site_status.last_evaluated_at`). */
  lastCheckedAt: Date | null;
}

export type PublicState = 'operational' | 'degraded' | 'outage' | 'maintenance' | 'no_data';

/**
 * One site as the client sees it now. The state comes from the open incident's cause, not from
 * `site_status` alone: a PROBLEM there may be internal (an SSL warning must not read as Degraded).
 */
export function publicStateOf(site: StatusSiteNow, now: Date, engineFault = false): PublicState {
  if (engineFault || siteIsStale(site.lastCheckedAt, site.tier, now)) return 'no_data';
  switch (site.status) {
    case 'down':
      return 'outage';
    case 'maintenance':
      return 'maintenance';
    case 'problem':
      return site.openTrigger && clientKindOf(site.openTrigger, false) === 'degraded'
        ? 'degraded'
        : 'operational';
    default:
      return 'operational';
  }
}

export interface StatusBanner {
  kind: 'stale' | 'outage' | 'degraded' | 'maintenance' | 'operational';
  /** The sites the banner names (outage, degraded, maintenance). */
  sites: string[];
  /** The earliest start among the named open incidents. */
  since: Date | null;
  /** "Last checked" (the newest round), or "Last confirmed" when stale (the oldest round). */
  lastCheckedAt: Date | null;
}

/** The page's banner (D-084 item 8): stale, then outage, degraded, maintenance, all operational. */
export function statusBanner(
  sites: readonly StatusSiteNow[],
  { now, engineFault }: { now: Date; engineFault: boolean },
): StatusBanner {
  const rounds = sites.map((s) => s.lastCheckedAt?.getTime() ?? null);
  const known = rounds.filter((t): t is number => t !== null);
  // No live site is no data either: nothing green to vouch for (spec-checker, D-084 item 6).
  const stale =
    sites.length === 0 || engineFault || sites.some((s) => siteIsStale(s.lastCheckedAt, s.tier, now));
  if (stale) {
    return {
      kind: 'stale',
      sites: [],
      since: null,
      lastCheckedAt: known.length ? new Date(Math.min(...known)) : null,
    };
  }
  const lastCheckedAt = known.length ? new Date(Math.max(...known)) : null;
  const states = sites.map((s) => publicStateOf(s, now));
  for (const kind of ['outage', 'degraded', 'maintenance'] as const) {
    const named = sites.filter((_, i) => states[i] === kind);
    if (!named.length) continue;
    const starts = named.map((s) => s.openStartedAt?.getTime()).filter((t): t is number => t !== undefined);
    return {
      kind,
      sites: named.map((s) => s.name),
      since: kind !== 'maintenance' && starts.length ? new Date(Math.min(...starts)) : null,
      lastCheckedAt,
    };
  }
  return { kind: 'operational', sites: [], since: null, lastCheckedAt };
}
