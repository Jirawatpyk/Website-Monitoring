import { describe, expect, it } from 'vitest';
import type { Trigger } from '@dxt/shared';
import { buildStatusPage, statusParams, type StatusInput, type StatusSiteRow } from './model';
import type { FigureIncident } from '@/features/reports/server';

/** Bangkok wall clock → UTC (UTC+7). */
const bkk = (iso: string) => new Date(new Date(`${iso}Z`).getTime() - 7 * 3_600_000);
const at = (iso: string) => bkk(iso).toISOString();
const NOW = bkk('2026-09-25T10:07:00');

const TW = 'b1000000-0000-4000-8000-000000000001';
const CN = 'b1000000-0000-4000-8000-000000000002';

const site = (id: string, name: string, over: Partial<StatusSiteRow> = {}): StatusSiteRow => ({
  id,
  name,
  tier: 1,
  monitoringStartedAt: bkk('2026-01-01T00:00:00'),
  host: name.includes('Taiwan') ? 'www.bangkokair.example' : 'cn.bangkokair.example',
  status: 'ok',
  lastCheckedAt: bkk('2026-09-25T10:06:30'),
  ...over,
});

let n = 100;
function incident(
  siteId: string,
  severity: 'down' | 'problem',
  trigger: Trigger,
  start: string,
  end: string | null,
  over: Partial<FigureIncident> = {},
): FigureIncident {
  const events = [{ type: 'detected', at: at(start), payload: { trigger } }];
  if (end) events.push({ type: 'recovered', at: at(end), payload: {} as never });
  return {
    siteId,
    number: n++,
    severity,
    trigger,
    startedAt: at(start),
    resolvedAt: end ? at(end) : null,
    rootCauseCategory: 'hosting',
    rootCause: 'Kernel panic on db-02 after the 03:30 cron — internal',
    events,
    ...over,
  };
}

function input(over: Partial<StatusInput> = {}): StatusInput {
  return {
    now: NOW,
    lang: 'en',
    clientName: 'Bangkok Airways',
    sites: [site(TW, 'Bangkok Airways – Taiwan'), site(CN, 'Bangkok Airways – China')],
    incidents: [],
    maintenance: new Map(),
    stopped: new Map(),
    sweepAt: null,
    locations: ['BKK', 'SIN', 'TYO'],
    ...over,
  };
}

describe('the banner (spec §12, D-084 items 6–8)', () => {
  it('all operational: green words, Last checked with the date, the cadence worked out', () => {
    const v = buildStatusPage(input());
    expect(v.banner).toEqual({
      kind: 'operational',
      title: 'All websites are operational',
      lines: ['Last checked Fri 25 Sep 10:06 (UTC+7) · every minute from Bangkok, Singapore and Tokyo'],
    });
    expect(v.windows[90].sites.map((s) => s.stateLabel)).toEqual(['Operational', 'Operational']);
  });

  it('mixed tiers and a missing location change the cadence line', () => {
    const v = buildStatusPage(
      input({ sites: [site(TW, 'A', { tier: 1 }), site(CN, 'B', { tier: 3 })], locations: ['SIN', 'BKK'] }),
    );
    expect(v.banner.lines[0]).toContain('every 1–5 minutes from Bangkok and Singapore');
  });

  it('an outage: named, started, minutes so far, the generic line — no staff text', () => {
    const v = buildStatusPage(
      input({
        sites: [
          site(TW, 'Bangkok Airways – Taiwan', { status: 'down' }),
          site(CN, 'Bangkok Airways – China'),
        ],
        incidents: [incident(TW, 'down', 'hard_fail', '2026-09-25T10:00:00', null)],
      }),
    );
    expect(v.banner.title).toBe('Outage · Bangkok Airways – Taiwan');
    expect(v.banner.lines[0]).toBe(
      'Started Fri 25 Sep 10:00 · 7 min so far · Last checked Fri 25 Sep 10:06 (UTC+7)',
    );
    expect(v.banner.lines[1]).toBe('Visitors can’t reach the website right now. Our team is working on it.');
    expect(v.windows[90].sites[0]!.state).toBe('outage');
    expect(v.windows[90].sites[1]!.state).toBe('operational');
  });

  it('an SSL PROBLEM is internal: the page stays green (§12)', () => {
    const v = buildStatusPage(
      input({
        sites: [
          site(TW, 'Bangkok Airways – Taiwan', { status: 'problem' }),
          site(CN, 'Bangkok Airways – China'),
        ],
        incidents: [incident(TW, 'problem', 'ssl', '2026-09-24T09:00:00', null)],
      }),
    );
    expect(v.banner.kind).toBe('operational');
    expect(v.windows[90].sites[0]!.stateLabel).toBe('Operational');
    expect(v.windows[90].events).toEqual([]);
  });

  it('a slow PROBLEM is Degraded, with its own banner', () => {
    const v = buildStatusPage(
      input({
        sites: [
          site(TW, 'Bangkok Airways – Taiwan', { status: 'problem' }),
          site(CN, 'Bangkok Airways – China'),
        ],
        incidents: [incident(TW, 'problem', 'slow', '2026-09-25T09:47:00', null)],
      }),
    );
    expect(v.banner.title).toBe('Degraded performance · Bangkok Airways – Taiwan');
    expect(v.banner.lines[0]).toMatch(/^Started Fri 25 Sep 09:47 · 20 min so far/);
    expect(v.windows[90].sites[0]!.stateLabel).toBe('Degraded');
  });

  it('Degraded starts at the first slow check, as the day cell counts it, not at the confirm (/verify 11 Dec)', () => {
    const slow = incident(TW, 'problem', 'slow', '2026-09-25T09:47:00', null, {
      events: [{ type: 'detected', at: at('2026-09-25T09:50:00'), payload: { trigger: 'slow' } }],
    });
    const v = buildStatusPage(
      input({ sites: [site(TW, 'Bangkok Airways – Taiwan', { status: 'problem' })], incidents: [slow] }),
    );
    expect(v.banner.lines[0]).toMatch(/^Started Fri 25 Sep 09:47 · 20 min so far/);
  });

  it('a PROBLEM AGAIN after a recovery starts at its first failed check, not its confirm (spec-checker)', () => {
    const again = incident(TW, 'down', 'hard_fail', '2026-09-25T09:00:00', null, {
      events: [
        {
          type: 'detected',
          at: at('2026-09-25T09:00:00'),
          payload: { trigger: 'hard_fail', severity: 'down' },
        },
        { type: 'recovered', at: at('2026-09-25T09:30:00'), payload: {} as never },
        {
          type: 'relapsed',
          at: at('2026-09-25T09:59:00'),
          payload: { severity: 'problem', trigger: 'slow', startedAt: at('2026-09-25T09:55:00') },
        },
      ],
    });
    const v = buildStatusPage(
      input({ sites: [site(TW, 'Bangkok Airways – Taiwan', { status: 'problem' })], incidents: [again] }),
    );
    expect(v.banner.title).toBe('Degraded performance · Bangkok Airways – Taiwan');
    expect(v.banner.lines[0]).toMatch(/^Started Fri 25 Sep 09:55 · 12 min so far/);
  });

  it('an internal PROBLEM that turns slow starts the client’s clock at the change', () => {
    const turned = incident(TW, 'problem', 'keyword', '2026-09-25T09:00:00', null, {
      events: [
        { type: 'detected', at: at('2026-09-25T09:00:00'), payload: { trigger: 'keyword' } },
        { type: 'new_cause', at: at('2026-09-25T09:57:00'), payload: { trigger: 'slow', was: 'keyword' } },
      ],
    });
    const v = buildStatusPage(
      input({ sites: [site(TW, 'Bangkok Airways – Taiwan', { status: 'problem' })], incidents: [turned] }),
    );
    expect(v.banner.title).toBe('Degraded performance · Bangkok Airways – Taiwan');
    expect(v.banner.lines[0]).toMatch(/^Started Fri 25 Sep 09:57 · 10 min so far/);
    const today = v.windows[90].sites[0]!.days.at(-1)!;
    expect(today.state).toBe('Degraded · 10 min so far');
  });

  it.each<[string, [string, Trigger][], string, string]>([
    [
      'slow → key page is one spell: the banner and today’s cell agree',
      [
        ['09:40', 'slow'],
        ['09:55', 'key_page'],
      ],
      'Started Fri 25 Sep 09:40 · 27 min so far',
      'Degraded · 27 min so far',
    ],
    [
      'slow → SSL → slow: the client saw it end, so the banner starts again; the day counts both',
      [
        ['09:20', 'slow'],
        ['09:40', 'ssl'],
        ['09:50', 'slow'],
      ],
      'Started Fri 25 Sep 09:50 · 17 min so far',
      'Degraded · 37 min so far',
    ],
  ])('%s', (_, seq, started, cell) => {
    const [first, ...rest] = seq;
    const t = (hm: string) => at(`2026-09-25T${hm}:00`);
    const inc = incident(TW, 'problem', first![1], `2026-09-25T${first![0]}:00`, null, {
      events: [
        { type: 'detected', at: t(first![0]), payload: { trigger: first![1] } },
        ...rest.map(([hm, trigger], i) => ({
          type: 'new_cause',
          at: t(hm),
          payload: { trigger, was: seq[i]![1] },
        })),
      ],
    });
    const v = buildStatusPage(
      input({ sites: [site(TW, 'Bangkok Airways – Taiwan', { status: 'problem' })], incidents: [inc] }),
    );
    expect(v.banner.lines[0]).toMatch(new RegExp(`^${started}`));
    expect(v.windows[90].sites[0]!.days.at(-1)!.state).toBe(cell);
  });

  it('stale: neutral, Last confirmed, every site "No live data", today a no-data cell, nothing green', () => {
    const v = buildStatusPage(
      input({
        sites: [
          site(TW, 'Bangkok Airways – Taiwan', { lastCheckedAt: bkk('2026-09-25T10:00:00') }),
          site(CN, 'Bangkok Airways – China'),
        ],
      }),
    );
    expect(v.banner.kind).toBe('stale');
    expect(v.banner.title).toBe('Live status temporarily unavailable');
    expect(v.banner.lines[0]).toBe('Last confirmed Fri 25 Sep 10:00 (UTC+7)');
    expect(v.windows[90].sites.every((s) => s.state === 'no_data' && s.stateLabel === 'No live data')).toBe(
      true,
    );
    expect(v.windows[90].sites.every((s) => s.days.at(-1)!.kind === 'none')).toBe(true);
    expect(v.windows[90].sites[0]!.days.at(-1)!.note).toBe('No fresh results since 10:00');
    expect(JSON.stringify(v)).not.toContain('All websites are operational');
  });

  it('maintenance: the window and the sites not affected, never the staff reason', () => {
    const v = buildStatusPage(
      input({
        sites: [
          site(TW, 'Bangkok Airways – Taiwan'),
          site(CN, 'Bangkok Airways – China', { status: 'maintenance' }),
        ],
        maintenance: new Map([
          [CN, [{ start: bkk('2026-09-25T09:00:00'), end: bkk('2026-09-25T12:00:00') }]],
        ]),
      }),
    );
    expect(v.banner.title).toBe('Planned maintenance in progress');
    expect(v.banner.lines).toEqual([
      'Bangkok Airways – China · Fri 25 Sep 09:00 – Fri 25 Sep 12:00 (UTC+7)',
      'Bangkok Airways – Taiwan is not affected.',
      'Last checked Fri 25 Sep 10:06 (UTC+7)',
    ]);
    expect(v.windows[90].sites[1]!.stateLabel).toBe('Planned maintenance');
  });
});

describe('history: the day bars and past incidents (D-073 rules, D-084 item 9)', () => {
  const past = [
    incident(TW, 'down', 'hard_fail', '2026-09-02T03:40:00', '2026-09-02T03:51:00'),
    incident(TW, 'problem', 'regional', '2026-09-14T10:20:00', '2026-09-14T10:26:00'),
    incident(TW, 'problem', 'keyword', '2026-09-10T08:00:00', '2026-09-10T09:00:00'),
    incident(TW, 'down', 'hard_fail', '2026-09-20T01:00:00', '2026-09-20T01:30:00', {
      rootCauseCategory: 'false_alarm',
    }),
  ];
  const v = buildStatusPage(input({ incidents: past }));
  const tw = v.windows[90].sites[0]!;
  const cell = (d: string) => tw.days.find((x) => x.date === d)!;

  it('an outage day, worded with its minutes and the generic title', () => {
    expect(cell('Wed 2 Sep')).toMatchObject({
      kind: 'outage',
      state: 'Outage · 11 min',
      body: 'Website unreachable',
      note: 'Counted in uptime',
      eventful: true,
    });
    expect(cell('Wed 2 Sep').aria).toBe('2 Sep · Outage 11 min');
  });

  it('a regional PROBLEM is a degraded day', () => {
    expect(cell('Mon 14 Sep')).toMatchObject({
      kind: 'degraded',
      state: 'Degraded · 6 min',
      body: 'Slower loading in one region',
      note: 'Site stayed up · not counted in uptime',
    });
  });

  it('a keyword PROBLEM leaves no mark (internal), and a false alarm leaves the history', () => {
    expect(cell('Thu 10 Sep').kind).toBe('ok');
    expect(cell('Sun 20 Sep').kind).toBe('ok');
  });

  it('uptime counts the outage only: 11 min over the 90 days', () => {
    const minutes = 89 * 1440 + (10 * 60 + 7);
    expect(tw.uptime).toBe(`${(100 * (1 - 11 / minutes)).toFixed(2)}% uptime`);
  });

  it('past incidents, newest first, generic words, nothing internal', () => {
    expect(v.windows[90].events.map((e) => [e.kindLabel, e.when, e.title])).toEqual([
      ['Degraded', '14 Sep 10:20 · 6 min', 'Slower loading in one region'],
      ['Outage', '2 Sep 03:40 · 11 min', 'Website unreachable'],
    ]);
    expect(v.windows[90].events[1]!.status).toBe('Resolved');
  });

  it('the page data carries no incident number, root cause, tier or row id', () => {
    const json = JSON.stringify(v);
    expect(json).not.toMatch(/Kernel panic|hosting|INC-|tier/i);
    expect(json).not.toContain(TW);
    expect(json).not.toContain('"100"');
  });

  it('counts the days with events', () => {
    expect(tw.eventDays).toBe(2);
    expect(v.windows[90].sheet[tw.key]!.withEvents).toBe('With events (2)');
  });
});

describe('maintenance in the history', () => {
  it('one window on two sites is one event; the day has the cap and the span', () => {
    const span = { start: bkk('2026-08-12T22:00:00'), end: bkk('2026-08-13T00:00:00') };
    const v = buildStatusPage(
      input({
        maintenance: new Map([
          [TW, [span]],
          [CN, [span]],
        ]),
      }),
    );
    expect(v.windows[90].events).toEqual([
      expect.objectContaining({
        kind: 'maintenance',
        sites: 'Bangkok Airways – Taiwan and Bangkok Airways – China',
        when: '12 Aug 22:00 · 2 h',
        status: 'Completed',
        title: 'Planned work',
      }),
    ]);
    const day = v.windows[90].sites[0]!.days.find((d) => d.date === 'Wed 12 Aug')!;
    expect(day.maintenance).toBe(true);
    expect(day.note).toBe('Planned maintenance 22:00–00:00 · not counted in uptime');
  });

  it('a degraded day with maintenance says "not counted" once; an outage day keeps its own note', () => {
    const span = { start: bkk('2026-08-12T22:00:00'), end: bkk('2026-08-13T00:00:00') };
    const v = buildStatusPage(
      input({
        incidents: [
          incident(TW, 'problem', 'slow', '2026-08-12T10:00:00', '2026-08-12T10:20:00'),
          incident(TW, 'down', 'hard_fail', '2026-08-20T10:00:00', '2026-08-20T10:10:00'),
        ],
        maintenance: new Map([
          [TW, [span, { start: bkk('2026-08-20T22:00:00'), end: bkk('2026-08-21T00:00:00') }]],
        ]),
      }),
    );
    const days = v.windows[90].sites[0]!.days;
    expect(days.find((d) => d.date === 'Wed 12 Aug')!.note).toBe(
      'Site stayed up · Planned maintenance 22:00–00:00 · not counted in uptime',
    );
    expect(days.find((d) => d.date === 'Thu 20 Aug')!.note).toBe(
      'Counted in uptime · Planned maintenance 22:00–00:00 · not counted in uptime',
    );
  });
});

describe('Thai (D-084 item 10)', () => {
  it('the banner and labels in Thai', () => {
    const v = buildStatusPage(input({ lang: 'th' }));
    expect(v.banner.title).toBe('เว็บไซต์ทั้งหมดใช้งานได้ปกติ');
    expect(v.banner.lines[0]).toBe(
      'ตรวจสอบล่าสุด ศ. 25 ก.ย. 10:06 น. (UTC+7) · ตรวจทุก 1 นาทีจากกรุงเทพฯ สิงคโปร์ และโตเกียว',
    );
    expect(v.labels.footer).toBe('เวลาทั้งหมดเป็นเวลาประเทศไทย (UTC+7)');
    expect(v.windows[90].sites[0]!.stateLabel).toBe('ใช้งานได้ปกติ');
  });
});

describe('an open tab that expires (D-084 item 6)', () => {
  it('says the OLDEST site check as Last confirmed, not the newest', () => {
    const v = buildStatusPage(
      input({
        sites: [
          site(TW, 'Bangkok Airways – Taiwan', { lastCheckedAt: bkk('2026-09-25T10:06:30') }),
          site(CN, 'Bangkok Airways – China', { lastCheckedAt: bkk('2026-09-25T10:04:00') }),
        ],
      }),
    );
    expect(v.banner.kind).toBe('operational');
    expect(v.labels.expiredLines[0]).toBe('Last confirmed Fri 25 Sep 10:04 (UTC+7)');
    expect(v.labels.expiredTodayNote).toBe('No fresh results since 10:04');
  });
});

describe('both windows (D-084 item 10: desktop opens on 90 days, the phone on 30)', () => {
  it('30 days has 30 cells and its own words', () => {
    const v = buildStatusPage(input());
    expect(v.windows[30].sites[0]!.days).toHaveLength(30);
    expect(v.windows[90].sites[0]!.days).toHaveLength(90);
    expect(v.windows[30].availability).toBe('Availability, last 30 days');
    expect(v.windows[90].daysAgo).toBe('90 days ago');
  });

  it('an event older than 30 days is only in the 90-day list', () => {
    const v = buildStatusPage(
      input({ incidents: [incident(TW, 'down', 'hard_fail', '2026-08-01T03:40:00', '2026-08-01T03:51:00')] }),
    );
    expect(v.windows[90].events).toHaveLength(1);
    expect(v.windows[30].events).toHaveLength(0);
  });
});

describe('statusParams', () => {
  it.each([
    [{}, 'th'],
    [{ lang: 'en' }, 'en'],
    [{ lang: 'fr' }, 'th'],
    [{ lang: ['en', 'th'] }, 'en'],
  ] as const)('%j → %s', (p, out) => {
    expect(statusParams(p, 'th')).toBe(out);
  });
});
