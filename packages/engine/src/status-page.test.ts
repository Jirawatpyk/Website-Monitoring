import { describe, expect, it } from 'vitest';
import type { Trigger } from '@dxt/shared';
import {
  bangkokWindow,
  publicStateOf,
  siteIsStale,
  statusBanner,
  STATUS_STALE_MS,
  staleAfterMs,
  type StatusSiteNow,
} from './status-page';
import { siteMonth } from './client-report';

/** Bangkok wall clock → UTC (UTC+7). */
const bkk = (iso: string) => new Date(new Date(`${iso}Z`).getTime() - 7 * 3_600_000);
const NOW = bkk('2026-09-25T10:07:00');
const min = (n: number) => n * 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const site = (over: Partial<StatusSiteNow> = {}): StatusSiteNow => ({
  name: 'Bangkok Airways – Taiwan',
  tier: 1,
  status: 'ok',
  openTrigger: null,
  openStartedAt: null,
  lastCheckedAt: ago(min(1)),
  ...over,
});

describe('bangkokWindow — the last N Bangkok days, today so far (D-084 item 9)', () => {
  it('90 days end today at now and start at Bangkok midnight 89 days back', () => {
    const w = bangkokWindow(90, NOW);
    expect(w.days).toHaveLength(90);
    expect(w.from).toEqual(bkk('2026-06-28T00:00:00'));
    expect(w.days[89]).toEqual(bkk('2026-09-25T00:00:00'));
    expect(w.to).toEqual(NOW);
    expect(w.running).toBe(true);
  });

  it.each([
    ['just after Bangkok midnight', '2026-09-25T00:00:30', '2026-08-27T00:00:00'],
    ['just before Bangkok midnight', '2026-09-24T23:59:59', '2026-08-26T00:00:00'],
  ])('30 days %s', (_, now, from) => {
    const w = bangkokWindow(30, bkk(now));
    expect(w.days).toHaveLength(30);
    expect(w.from).toEqual(bkk(from));
  });

  it('feeds siteMonth: a site started mid-window draws the days before empty, today counts so far', () => {
    const w = bangkokWindow(30, NOW);
    const r = siteMonth(
      {
        name: 'S',
        tier: 1,
        monitoringStartedAt: bkk('2026-09-20T12:00:00'),
        maintenance: [],
        incidents: [
          {
            number: 1,
            episodes: [
              { severity: 'down', start: bkk('2026-09-25T09:00:00'), end: bkk('2026-09-25T09:10:00') },
            ],
            causes: [{ at: bkk('2026-09-25T09:00:00'), trigger: 'hard_fail' }],
            rootCauseCategory: null,
          },
        ],
      },
      w,
    );
    expect(r.days.slice(0, 24).every((d) => d.kind === 'none')).toBe(true);
    expect(r.days[24]!.kind).not.toBe('none');
    expect(r.days[29]!.kind).toBe('outage');
    expect(r.downMinutes).toBe(10);
  });
});

describe('siteIsStale — the last check older than its tier allows (D-084 item 6)', () => {
  it.each([
    [1, min(5), false],
    [1, min(5) + 1_000, true],
    [2, min(5) + 45_000, false],
    [2, min(5) + 46_000, true],
    [3, min(6), false],
    [3, min(7) + 45_000, false],
    [3, min(7) + 46_000, true],
  ] as const)('Tier %i, %i ms old → stale %s', (tier, age, stale) => {
    expect(siteIsStale(ago(age), tier, NOW)).toBe(stale);
  });

  it('a site that never had a round is stale', () => {
    expect(siteIsStale(null, 1, NOW)).toBe(true);
  });

  it('the floor is spec §12’s 5 min; slower tiers wait their interval + deadline + a cron minute', () => {
    expect(STATUS_STALE_MS).toBe(min(5));
    expect([1, 2, 3].map((t) => staleAfterMs(t as 1 | 2 | 3) / 1000)).toEqual([300, 345, 465]);
  });
});

describe('publicStateOf — spec §12 mapping, from the open incident’s cause (D-084 item 7)', () => {
  const rows: [string, Partial<StatusSiteNow>, string][] = [
    ['DOWN → Outage', { status: 'down', openTrigger: 'hard_fail' }, 'outage'],
    ['a manual DOWN → Outage', { status: 'down', openTrigger: 'manual' as Trigger }, 'outage'],
    ['PROBLEM slow → Degraded', { status: 'problem', openTrigger: 'slow' }, 'degraded'],
    ['PROBLEM key page → Degraded', { status: 'problem', openTrigger: 'key_page' }, 'degraded'],
    ['PROBLEM regional → Degraded', { status: 'problem', openTrigger: 'regional' }, 'degraded'],
    ['PROBLEM intermittent → Degraded', { status: 'problem', openTrigger: 'intermittent' }, 'degraded'],
    ['PROBLEM SSL → internal, Operational', { status: 'problem', openTrigger: 'ssl' }, 'operational'],
    ['PROBLEM domain → internal', { status: 'problem', openTrigger: 'domain' }, 'operational'],
    ['PROBLEM keyword → internal', { status: 'problem', openTrigger: 'keyword' }, 'operational'],
    ['PROBLEM redirect → internal', { status: 'problem', openTrigger: 'redirect' }, 'operational'],
    [
      'PROBLEM blocked, not verified → internal',
      { status: 'problem', openTrigger: 'blocked_unverified' },
      'operational',
    ],
    ['PROBLEM TLS chain → internal', { status: 'problem', openTrigger: 'tls_chain' }, 'operational'],
    ['PROBLEM page change → internal', { status: 'problem', openTrigger: 'content_change' }, 'operational'],
    ['PROBLEM with no open incident → internal', { status: 'problem', openTrigger: null }, 'operational'],
    ['OK (with a note) → Operational', { status: 'ok' }, 'operational'],
    ['Maintenance → Planned maintenance', { status: 'maintenance' }, 'maintenance'],
  ];
  it.each(rows)('%s', (_, over, state) => {
    expect(publicStateOf(site(over), NOW)).toBe(state);
  });

  it('a stale site is no data, whatever it last was', () => {
    expect(
      publicStateOf(site({ status: 'down', openTrigger: 'hard_fail', lastCheckedAt: ago(min(6)) }), NOW),
    ).toBe('no_data');
  });

  it('an engine fault makes every site no data', () => {
    expect(publicStateOf(site(), NOW, true)).toBe('no_data');
  });
});

describe('statusBanner — stale, then outage, degraded, maintenance, all operational (D-084 item 8)', () => {
  const ok = site({ name: 'A' });
  const down = site({
    name: 'B',
    status: 'down',
    openTrigger: 'hard_fail',
    openStartedAt: bkk('2026-09-25T10:00:00'),
  });
  const slow = site({
    name: 'C',
    status: 'problem',
    openTrigger: 'slow',
    openStartedAt: bkk('2026-09-25T09:50:00'),
  });
  const mw = site({ name: 'D', status: 'maintenance' });
  const ssl = site({ name: 'E', status: 'problem', openTrigger: 'ssl' });

  it('all operational (an internal PROBLEM included): green, with the newest round as Last checked', () => {
    const b = statusBanner([ok, ssl, site({ name: 'F', lastCheckedAt: ago(min(3)) })], {
      now: NOW,
      engineFault: false,
    });
    expect(b).toEqual({ kind: 'operational', sites: [], since: null, lastCheckedAt: ago(min(1)) });
  });

  it('an outage outranks degraded and maintenance and names its sites, earliest start as since', () => {
    const b = statusBanner([ok, slow, down, mw], { now: NOW, engineFault: false });
    expect(b.kind).toBe('outage');
    expect(b.sites).toEqual(['B']);
    expect(b.since).toEqual(bkk('2026-09-25T10:00:00'));
  });

  it('degraded outranks maintenance', () => {
    const b = statusBanner([ok, slow, mw], { now: NOW, engineFault: false });
    expect(b.kind).toBe('degraded');
    expect(b.sites).toEqual(['C']);
  });

  it('maintenance alone', () => {
    const b = statusBanner([ok, mw], { now: NOW, engineFault: false });
    expect(b).toMatchObject({ kind: 'maintenance', sites: ['D'] });
  });

  it('one stale site makes the page stale, even with an outage; Last confirmed is the oldest round', () => {
    const late = site({ name: 'G', lastCheckedAt: bkk('2026-09-25T10:00:00') });
    const b = statusBanner([ok, down, late], { now: NOW, engineFault: false });
    expect(b.kind).toBe('stale');
    expect(b.lastCheckedAt).toEqual(bkk('2026-09-25T10:00:00'));
  });

  it('an engine fault makes the page stale (MainFault: last round 02:17)', () => {
    const at = bkk('2026-09-26T02:31:00');
    const b = statusBanner([site({ lastCheckedAt: bkk('2026-09-26T02:17:00') })], {
      now: at,
      engineFault: true,
    });
    expect(b).toMatchObject({ kind: 'stale', lastCheckedAt: bkk('2026-09-26T02:17:00') });
  });

  it('a client with no live sites is stale: nothing green without data (§12)', () => {
    expect(statusBanner([], { now: NOW, engineFault: false })).toEqual({
      kind: 'stale',
      sites: [],
      since: null,
      lastCheckedAt: null,
    });
  });
});
