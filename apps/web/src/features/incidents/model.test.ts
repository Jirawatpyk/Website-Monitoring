import { describe, expect, it } from 'vitest';
import {
  countLabel,
  DEFAULT_FILTERS,
  desktopViewCounts,
  durationMinutes,
  filterIncidents,
  hiddenNote,
  isUnackedDown,
  lastOneLine,
  listKpis,
  nextLine,
  nowSeverity,
  okTwoRoundsAt,
  phoneViewCounts,
  resolveGate,
  sortIncidents,
  listStillFailing,
  stillFailingHeader,
  timelineOf,
  triggerWords,
  type EventRow,
  type ListIncident,
} from './model';

// Spec §1: Fri 25 Sep 2026 10:07 (UTC+7).
const NOW = new Date('2026-09-25T03:07:00Z');
const at = (local: string) => new Date(`2026-09-${local}+07:00`).toISOString();

const base: ListIncident = {
  id: 'i142',
  number: 142,
  siteId: 's-muvmi',
  siteName: 'MuvMi',
  tier: 1,
  severity: 'down',
  trigger: 'hard_fail',
  state: 'unacked',
  escalationLevel: 0,
  startedAt: at('25T09:48:12'),
  downStartedAt: null,
  detectedAt: at('25T09:48:41'),
  ackedAt: null,
  ackedByName: null,
  recoveredAt: null,
  resolvedAt: null,
  autoResolved: false,
  isFlapping: false,
  isManual: false,
  ownerName: 'Arm',
  primaryOwnerId: null,
  backupOwnerId: null,
  drops: [],
  rootCauseCategory: null,
  rootCause: null,
  rootCauseFix: null,
};
const inc = (over: Partial<ListIncident>): ListIncident => ({ ...base, ...over });

// The Incidents board's sample, cut to what S07 has (no In review / Closed transitions yet).
const muvmi = inc({});
const fuji = inc({
  id: 'i141',
  number: 141,
  siteId: 's-fuji',
  siteName: 'Fuji Links',
  severity: 'problem',
  trigger: 'slow',
  state: 'acknowledged',
  startedAt: at('25T09:52:00'),
  detectedAt: at('25T09:52:30'),
  ackedAt: at('25T09:58:00'),
  ackedByName: 'Ploy',
  ownerName: 'Ploy',
});
const orca = inc({
  id: 'i139',
  number: 139,
  siteId: 's-orca',
  siteName: 'ORCA Thailand',
  tier: 2,
  state: 'needs_root_cause',
  startedAt: at('24T22:14:00'),
  detectedAt: at('24T22:14:30'),
  recoveredAt: at('24T22:22:00'),
  ownerName: 'Tao',
});
const tubtong = inc({
  id: 'i138',
  number: 138,
  siteId: 's-tubtong',
  siteName: 'Tubtong',
  severity: 'problem',
  trigger: 'blocked_unverified',
  state: 'resolved',
  startedAt: at('24T14:02:00'),
  detectedAt: at('24T14:02:00'),
  recoveredAt: at('24T14:14:00'),
  resolvedAt: at('24T14:30:00'),
  rootCauseCategory: 'false_alarm',
  rootCause: 'The verifier was stuck',
  rootCauseFix: 'Verifier restarted',
});
const wecare = inc({
  id: 'i129',
  number: 129,
  siteId: 's-wecare',
  siteName: 'WeCare Asia',
  severity: 'problem',
  trigger: 'keyword',
  state: 'resolved',
  startedAt: at('12T16:40:00'),
  detectedAt: at('12T16:40:00'),
  recoveredAt: at('12T17:02:00'),
  resolvedAt: at('12T17:10:00'),
  rootCauseCategory: 'deploy',
  rootCause: 'Broken deploy, rolled back',
});
const old = inc({
  id: 'i100',
  number: 100,
  siteId: 's-muvmi',
  state: 'resolved',
  startedAt: '2026-08-20T01:00:00.000Z',
  detectedAt: at('01T08:01:00'),
  recoveredAt: at('01T08:40:00'),
  resolvedAt: at('01T09:00:00'),
  rootCauseCategory: 'hosting',
  rootCause: 'Host moved the server',
});
const autoA = inc({
  id: 'a1',
  number: 150,
  siteId: 's-fuji',
  severity: 'problem',
  trigger: 'slow',
  state: 'resolved',
  autoResolved: true,
  startedAt: at('24T03:00:00'),
  detectedAt: at('24T03:00:00'),
  recoveredAt: at('24T03:03:00'),
  resolvedAt: at('24T03:03:00'),
});
const autoB = inc({ ...autoA, id: 'a2', number: 151, startedAt: at('20T03:00:00') });
const ALL = [tubtong, muvmi, wecare, orca, fuji, old, autoA, autoB];

describe('views and sort (Incidents, MIncidents, D-033)', () => {
  it('Needs action: open + Needs root cause, unacked DOWN first, then open, then root cause', () => {
    const { rows } = filterIncidents(ALL, DEFAULT_FILTERS, NOW);
    expect(rows.map((r) => r.number)).toEqual([142, 141, 139]);
  });
  it('Resolved & closed: done ones, newest first; auto-resolved hidden and counted', () => {
    const r = filterIncidents(ALL, { ...DEFAULT_FILTERS, view: 'done' }, NOW);
    expect(r.rows.map((x) => x.number)).toEqual([138, 129]);
    expect(r.hiddenAutoResolved).toBe(2);
  });
  it('the period: older than 30 days drops out unless still open', () => {
    const stillOpen = inc({ id: 'x', number: 90, startedAt: at('01T00:00:00'), state: 'acknowledged' });
    const r = filterIncidents([old, stillOpen], { ...DEFAULT_FILTERS, view: 'all', period: 7 }, NOW);
    expect(r.rows.map((x) => x.number)).toEqual([90]);
  });
  it('severity and site filters', () => {
    expect(
      filterIncidents(ALL, { ...DEFAULT_FILTERS, view: 'all', severity: 'problem' }, NOW).rows.map(
        (r) => r.number,
      ),
    ).toEqual([141, 138, 129]);
    expect(
      filterIncidents(ALL, { ...DEFAULT_FILTERS, view: 'all', siteId: 's-orca' }, NOW).rows.map(
        (r) => r.number,
      ),
    ).toEqual([139]);
  });
  it('phone: Open / Unacked (DOWN waiting, D-032) / Past', () => {
    expect(phoneViewCounts(ALL, NOW)).toEqual({ open: 3, unacked: 1, past: 2 });
    expect(isUnackedDown(inc({ severity: 'problem' }))).toBe(false);
    expect(isUnackedDown(inc({ state: 'escalated' }))).toBe(true);
  });
  it('desktop view counts', () => {
    expect(desktopViewCounts(ALL, DEFAULT_FILTERS, NOW)).toEqual({ needs_action: 3, done: 2, all: 5 });
  });
  it('sort: waiting DOWN — escalated first, then the longest wait (§21.4); others newest first', () => {
    const a = inc({ id: 'a', number: 1, detectedAt: at('25T08:00:00') });
    const b = inc({ id: 'b', number: 2, detectedAt: at('25T09:00:00') });
    const e = inc({ id: 'e', number: 3, state: 'escalated', detectedAt: at('25T09:30:00') });
    expect(sortIncidents([b, a, e]).map((r) => r.id)).toEqual(['e', 'a', 'b']);
    const x = inc({ id: 'x', number: 4, state: 'acknowledged', startedAt: at('25T08:00:00') });
    const y = inc({ id: 'y', number: 5, state: 'acknowledged', startedAt: at('25T09:00:00') });
    expect(sortIncidents([x, y]).map((r) => r.id)).toEqual(['y', 'x']);
  });
  it('nothing open: what was last true (EmptyStates panel 2)', () => {
    expect(lastOneLine([tubtong, wecare], NOW)).toBe(
      'Last one: Tubtong, Problem 12 min, recovered yesterday 14:14. 1 incident in the last 7 days.',
    );
    expect(lastOneLine([], NOW)).toBe('No incidents in the last 30 days.');
  });
  it('the last one and the week count skip auto-resolved PROBLEMs, as the list hides them (D-033)', () => {
    const hidden = inc({
      id: 'h',
      number: 9,
      severity: 'problem',
      autoResolved: true,
      startedAt: at('25T09:30:00'),
    });
    expect(lastOneLine([tubtong, wecare, hidden], NOW)).toBe(lastOneLine([tubtong, wecare], NOW));
  });
  it('acked by nobody named reads Acknowledged; the phone writes it out', () => {
    expect(nextLine(inc({ state: 'acknowledged', ackedAt: at('25T09:58:00') }), NOW).text).toBe(
      'Acknowledged 09:58',
    );
    expect(nextLine(fuji, NOW, true).text).toBe('Acknowledged by Ploy 09:58');
  });
});

describe('count line and hidden note', () => {
  it.each([
    [DEFAULT_FILTERS, '3 open'],
    [{ ...DEFAULT_FILTERS, period: 7 as const }, '3 incidents · last 7 days'],
    [{ ...DEFAULT_FILTERS, view: 'done' as const }, '2 incidents · last 30 days'],
    [{ ...DEFAULT_FILTERS, view: 'open' as const }, '3 open · unacknowledged first'],
    [{ ...DEFAULT_FILTERS, view: 'unacked' as const }, '1 not acknowledged'],
    [
      { ...DEFAULT_FILTERS, view: 'past' as const },
      'Last 30 days · all 2 resolved, in review or closed · 2 short PROBLEMs auto-resolved (hidden)',
    ],
  ])('%o → %s', (f, label) => {
    expect(countLabel(ALL, f, NOW)).toBe(label);
  });
  it('In review joins the count as the board words it', () => {
    expect(countLabel([muvmi, inc({ id: 'r', number: 133, state: 'in_review' })], DEFAULT_FILTERS, NOW)).toBe(
      '1 open + 1 review awaiting sign-off',
    );
  });
  it('the hidden note is computed (§16.1), never in Needs action', () => {
    expect(hiddenNote(ALL, { ...DEFAULT_FILTERS, view: 'all' }, NOW)).toBe(
      '5 shown · 2 short PROBLEMs auto-resolved in < 5 min are hidden.',
    );
    expect(hiddenNote(ALL, DEFAULT_FILTERS, NOW)).toBeNull();
    expect(hiddenNote([tubtong, autoA], { ...DEFAULT_FILTERS, view: 'done' }, NOW)).toBe(
      '1 shown · 1 short PROBLEM auto-resolved in < 5 min is hidden.',
    );
    expect(hiddenNote([tubtong], { ...DEFAULT_FILTERS, view: 'done' }, NOW)).toBeNull();
  });
});

describe('row words', () => {
  it.each([
    [muvmi, '18 min unacked', 'danger'],
    [inc({ severity: 'problem' }), '18 min unacked', 'warning'],
    [fuji, 'Acked by Ploy 09:58', 'secondary'],
    [
      inc({ state: 'monitoring', recoveredAt: at('25T10:05:00') }),
      'Recovered 10:05 — watching for 2 OK rounds',
      'secondary',
    ],
    [orca, 'Recovered — add a root cause to resolve', 'warning'],
    [tubtong, 'Verifier restarted', 'secondary'],
    [wecare, 'Broken deploy, rolled back', 'secondary'],
  ])('next line %#', (i, text, tone) => {
    expect(nextLine(i, NOW)).toEqual({ text, tone });
  });
  it('trigger words', () => {
    expect(triggerWords(inc({ isFlapping: true }))).toBe('Hard fail, flapped');
    expect(triggerWords(inc({ trigger: 'tls_chain' }))).toBe('TLS chain');
  });
});

describe('KPIs (D-032 MTTA mean, D-033 MTTR median, Unacked until S08)', () => {
  it('captions from the open incidents', () => {
    const k = listKpis(ALL, NOW);
    expect(k).toMatchObject({
      open: 3,
      openCaption: '1 DOWN · 1 PROBLEM · 1 needs root cause',
      unacked: 1,
      unackedCaption: 'MuvMi · 18 min unacked',
      needsRootCause: 1,
      needsRootCauseCaption: 'ORCA Thailand · recovered, not resolved',
    });
  });
  it('MTTA and MTTR wait for 3 DOWN incidents in 30 days', () => {
    expect(listKpis([muvmi, orca], NOW)).toMatchObject({
      mttaEnough: false,
      mttaSeconds: null,
      mttrMinutes: null,
    });
  });
  it('MTTR is the median of recovered DOWN incidents; MTTA the mean ack wait', () => {
    const d = (n: number, minutes: number, ackSec: number) =>
      inc({
        id: `d${n}`,
        number: n,
        startedAt: at('24T10:00:00'),
        detectedAt: at('24T10:00:30'),
        recoveredAt: new Date(Date.parse(at('24T10:00:00')) + minutes * 60_000).toISOString(),
        ackedAt: new Date(Date.parse(at('24T10:00:30')) + ackSec * 1000).toISOString(),
        state: 'resolved',
        // the drop the list reads from the timeline (episodesFromTimeline)
        drops: [
          {
            start: at('24T10:00:00'),
            end: new Date(Date.parse(at('24T10:00:00')) + minutes * 60_000).toISOString(),
            severity: 'down',
            confirmedAt: at('24T10:00:30'), // as every timeline drop carries it (D-075)
          },
        ],
      });
    const k = listKpis([d(1, 10, 60), d(2, 30, 120), d(3, 20, 180)], NOW);
    expect(k).toMatchObject({
      mttaEnough: true,
      mttaSeconds: 120,
      mttaAckedCaption: '3 of 3 acknowledged',
      mttrMinutes: 20,
      open: 0,
      openCaption: 'Nothing open',
    });
  });
  it('MTTA counts from the drop the ack answered, with the count (D-075, INC-0038)', () => {
    // Confirmed down 2 Nov 22:05, back the same night, down again 10 Nov 12:17:38, acked 12:23:39.
    const eneos = inc({
      id: 'eneos',
      number: 38,
      startedAt: '2026-11-02T14:59:44Z',
      detectedAt: '2026-11-02T15:05:14Z',
      ackedAt: '2026-11-10T05:23:39Z',
      state: 'resolved',
      drops: [
        {
          start: '2026-11-02T15:04:01Z',
          end: '2026-11-02T15:07:01Z',
          severity: 'down',
          confirmedAt: '2026-11-02T15:05:14Z',
        },
        {
          start: '2026-11-10T05:17:01Z',
          end: '2026-11-10T05:28:01Z',
          severity: 'down',
          confirmedAt: '2026-11-10T05:17:38Z',
        },
      ],
    });
    const unacked = (n: number, day: string) =>
      inc({
        id: `u${n}`,
        number: n,
        startedAt: `2026-11-${day}T22:44:01Z`,
        detectedAt: `2026-11-${day}T22:44:38Z`,
        ackedAt: null,
        state: 'resolved',
        drops: [
          {
            start: `2026-11-${day}T22:44:01Z`,
            end: `2026-11-${day}T23:44:01Z`,
            severity: 'down',
            confirmedAt: `2026-11-${day}T22:44:38Z`,
          },
        ],
      });
    const k = listKpis([eneos, unacked(65, '25'), unacked(66, '26')], new Date('2026-11-27T04:00:00Z'));
    expect(k).toMatchObject({ mttaEnough: true, mttaSeconds: 361, mttaAckedCaption: '1 of 3 acknowledged' });

    // D-076: on 5 Dec INC-0038's outage began 33 days back, but its acked drop (10 Nov) is in the 30 days
    const dec5 = new Date('2026-12-05T04:00:00Z');
    const later = listKpis([eneos, unacked(65, '25'), unacked(66, '26')], dec5);
    expect(later).toMatchObject({
      mttaEnough: true,
      mttaSeconds: 361,
      mttaAckedCaption: '1 of 3 acknowledged',
    });
    // MTTR keeps its own gate: only 2 outages began in the 30 days (D-033)
    expect(later.mttrMinutes).toBeNull();
    // and the empty-state line never names an incident from before the 30 days
    expect(lastOneLine([{ ...eneos, resolvedAt: '2026-11-10T06:01:00Z' }], dec5)).toBe(
      'No incidents in the last 30 days.',
    );
  });
});

// ── Resolve gate (T10) ──────────────────────────────────────────────────
const ev = (
  type: string,
  local: string,
  payload: Record<string, unknown> = {},
  actor: string | null = null,
): EventRow => ({
  type,
  at: at(local),
  actor_id: actor,
  payload,
});
const names = new Map([
  ['u-arm', 'Arm'],
  ['u-tao', 'Tao'],
  ['u-ploy', 'Ploy'],
]);
const nameOf = (id: string | null) => (id ? (names.get(id) ?? 'someone') : 'someone');
const gateBase = {
  siteName: 'MuvMi',
  state: 'acknowledged' as const,
  recoveredAt: null,
  clientUpdateRequired: false,
  clientUpdatedAt: null,
  rootCauseCategory: null,
};

describe('resolveGate (T10, D-033)', () => {
  it('still down: 1 of 3 met (client update not required), locked naming the site', () => {
    const g = resolveGate(gateBase, [], nameOf);
    expect(g.conditions.map((c) => [c.label, c.met, c.detail])).toEqual([
      ['OK for 2 rounds', false, 'Still down · needs 2 OK rounds once it recovers'],
      ['Client update marked', true, 'Not required — the client-update track didn’t fire'],
      ['Root cause written', false, 'Not written yet · needed before Resolve'],
    ]);
    expect(g).toMatchObject({
      metCount: 1,
      ok: false,
      canOpenDialog: false,
      lockedReason: 'Resolve locked · 1 of 3 met — MuvMi is still down',
    });
  });
  it('§37.7: an internal site says so; the key page still failing is named in the recovery condition', () => {
    const g = resolveGate(
      { ...gateBase, siteName: 'VOCA', severity: 'problem', internal: true, stillFailingPath: '/booking' },
      [],
      nameOf,
    );
    expect(g.conditions.map((c) => c.detail)).toEqual([
      'Still has a problem · needs 2 OK rounds of /booking once it clears',
      'Not required — internal site',
      'Not written yet · needed before Resolve',
    ]);
  });
  it('monitoring stopped (D-079): the OK-rounds condition is waived; the dialog opens; a root cause still needed', () => {
    const g = resolveGate({ ...gateBase, severity: 'problem', monitoringStopped: true }, [], nameOf);
    expect(g.conditions[0]).toMatchObject({
      met: true,
      detail: 'Not needed — monitoring of this site is stopped',
    });
    expect(g).toMatchObject({ metCount: 2, ok: false, canOpenDialog: true, lockedReason: null });
    const done = resolveGate(
      { ...gateBase, monitoringStopped: true, rootCauseCategory: 'hosting' },
      [],
      nameOf,
    );
    expect(done.ok).toBe(true);
  });
  it('a PROBLEM still open reads "still has a problem", not "still down" (S09c /verify)', () => {
    const g = resolveGate({ ...gateBase, severity: 'problem' }, [], nameOf);
    expect(g.conditions[0]!.detail).toBe('Still has a problem · needs 2 OK rounds once it clears');
    expect(g.lockedReason).toBe('Resolve locked · 1 of 3 met — MuvMi still has a problem');
  });
  it('one OK round: waiting for the second', () => {
    const g = resolveGate({ ...gateBase, state: 'monitoring', recoveredAt: at('25T10:31:00') }, [], nameOf);
    expect(g.conditions[0]!.detail).toBe('OK since 10:31 · waiting for the second OK round');
    expect(g.lockedReason).toBe('Resolve locked · 1 of 3 met — waiting for the second OK round');
  });
  it('Needs root cause: the dialog opens; Resolve itself waits for a real category', () => {
    const g = resolveGate(
      { ...gateBase, state: 'needs_root_cause', recoveredAt: at('25T10:31:00') },
      [ev('ok_two_rounds', '25T10:32:10', { state: 'needs_root_cause' })],
      nameOf,
    );
    expect(g.conditions[0]!.detail).toBe('OK since 10:31 · 2 rounds done 10:32');
    expect(g).toMatchObject({ metCount: 2, ok: false, canOpenDialog: true, lockedReason: null });
  });
  it('"Unknown — keep investigating" doesn’t count', () => {
    const g = resolveGate(
      {
        ...gateBase,
        state: 'needs_root_cause',
        recoveredAt: at('25T10:31:00'),
        rootCauseCategory: 'unknown',
      },
      [ev('ok_two_rounds', '25T10:32:10')],
      nameOf,
    );
    expect(g.conditions[2]).toMatchObject({ met: false, detail: 'Unknown keeps the incident open' });
    expect(g.ok).toBe(false);
  });
  it('root cause written first, settled in Monitoring: all three met, names who wrote it', () => {
    const g = resolveGate(
      { ...gateBase, state: 'monitoring', recoveredAt: at('25T10:31:00'), rootCauseCategory: 'hosting' },
      [
        ev('root_cause', '25T10:07:00', { category: 'hosting' }, 'u-tao'),
        ev('ok_two_rounds', '25T10:32:10', { state: 'monitoring' }),
      ],
      nameOf,
    );
    expect(g.conditions[2]!.detail).toBe('Tao · 10:07 · Hosting / server');
    expect(g).toMatchObject({ metCount: 3, ok: true, canOpenDialog: true });
  });
  it('the OK rounds before a relapse don’t count (same rule as resolve_incident)', () => {
    const i = { ...gateBase, state: 'monitoring' as const, recoveredAt: at('25T10:40:00') };
    expect(okTwoRoundsAt(i, [ev('ok_two_rounds', '25T10:32:10')])).toBeNull();
  });
  it('once resolved the card still reads "2 rounds done", not "waiting" (S07 /verify)', () => {
    const g = resolveGate(
      { ...gateBase, state: 'resolved', recoveredAt: at('25T10:31:00'), rootCauseCategory: 'dns' },
      [ev('ok_two_rounds', '25T10:32:10')],
      nameOf,
    );
    expect(g.conditions[0]).toMatchObject({ met: true, detail: 'OK since 10:31 · 2 rounds done 10:32' });
  });
  it('client update required and not marked (S11): locked on it', () => {
    const g = resolveGate(
      { ...gateBase, state: 'needs_root_cause', recoveredAt: at('25T10:31:00'), clientUpdateRequired: true },
      [ev('ok_two_rounds', '25T10:32:10')],
      nameOf,
    );
    expect(g.lockedReason).toBe('Resolve locked · 1 of 3 met — mark the client update first');
  });
});

// ── Timeline ────────────────────────────────────────────────────────────
describe('timelineOf — home page back, a key page still failing (§37.8)', () => {
  it('words the partial recovery as one line: the DOWN minutes stop, the same incident carries on', () => {
    const t = timelineOf(
      { severity: 'down', trigger: 'hard_fail', startedAt: at('24T23:41:36'), recoveredAt: null },
      [
        ev('recovered', '25T09:35:20'),
        ev('relapsed', '25T09:35:20', {
          severity: 'problem',
          summary: 'key page /booking, HTTP 404',
          keyPage: { path: '/booking', cause: '/booking → HTTP 404 (BKK, SIN, TYO)' },
          homeBackAt: at('25T09:35:20'),
        }),
      ],
      nameOf,
      NOW,
    );
    expect(t.find((x) => x.title.startsWith('Home page back'))).toMatchObject({
      kind: 'problem',
      title: 'Home page back — /booking still failing',
      detail: expect.stringContaining('The DOWN minutes stop here. Same incident, now a PROBLEM.'),
    });
    // The RECOVERED of the same round is in that line, not a line of its own.
    expect(t.some((x) => x.title.startsWith('Recovered'))).toBe(false);
  });
});

describe('timelineOf (§16.11, §19.7)', () => {
  const i = {
    severity: 'down' as const,
    trigger: 'hard_fail' as const,
    startedAt: at('25T09:48:12'),
    recoveredAt: at('25T10:31:00'),
  };
  const events: EventRow[] = [
    ev('detected', '25T09:48:41', {
      cause: 'Timeout > 30 s (BKK, TYO) · HTTP 504 (SIN)',
      confirmingLocations: 3,
    }),
    ev('alerted', '25T09:48:43', { channel: 'google_chat', template: 'down' }),
    ev('alerted', '25T09:48:44', { channel: 'email', template: 'down', user_id: 'u-arm' }),
    ev('evidence', '25T09:49:20', { screenshotPath: 'x.jpg' }),
    ev('acknowledged', '25T10:07:40', { posts_at: at('25T10:07:50') }, 'u-arm'),
    ev('alerted', '25T10:07:51', { channel: 'google_chat', template: 'acknowledged' }),
    ev('note', '25T10:10:00', { text: 'Host says the app server is restarting' }, 'u-arm'),
    ev(
      'root_cause',
      '25T10:12:00',
      {
        category: 'hosting',
        what: 'Host rebooted the app server',
        fix: null,
        state: 'acknowledged',
        first: true,
      },
      'u-arm',
    ),
    ev('recovered', '25T10:31:00', { okLocations: 3 }),
    ev('ok_two_rounds', '25T10:32:10', { state: 'monitoring' }),
    ev(
      'root_cause',
      '25T10:33:00',
      {
        category: 'hosting',
        what: 'Host rebooted the app server',
        fix: 'Host restarted it',
        prevent: 'Disk alert at 80% on the host',
        state: 'monitoring',
        first: false,
      },
      'u-arm',
    ),
    ev(
      'resolved',
      '25T10:33:10',
      { category: 'hosting', what: 'Host rebooted the app server', posts_at: at('25T10:33:20') },
      'u-arm',
    ),
  ];
  const later = new Date(at('25T10:33:15'));
  it('every event in words, oldest first', () => {
    expect(timelineOf(i, events, nameOf, later).map((t) => [t.time, t.title])).toEqual([
      ['09:48:12', 'First failed check'],
      ['09:48:41', 'Confirmed down 09:48:41'],
      ['09:48:43', 'DOWN posted in Chat'],
      ['09:48:44', 'DOWN emailed to Arm'],
      ['09:49:20', 'Screenshot attached'],
      ['10:07:40', 'Acknowledged by Arm (posted 10:07:51)'],
      ['10:07:51', 'ACKNOWLEDGED posted in Chat'],
      ['10:10:00', 'Note by Arm'],
      ['10:12:00', 'Root cause draft by Arm · incident kept open (still down)'],
      ['10:31:00', 'Recovered → Monitoring'],
      ['10:32:10', 'OK for 2 rounds'],
      ['10:33:00', 'Root cause edited by Arm'],
      ['10:33:10', 'Resolved by Arm (posts 10:33:20 unless undone)'],
    ]);
  });
  it('details: cause, confirmation, note text, root cause, OK-rounds wording by state (M2)', () => {
    const t = timelineOf(i, events, nameOf, later);
    expect(t[0]!.detail).toBe('Timeout > 30 s (BKK, TYO) · HTTP 504 (SIN)');
    expect(t[1]!.detail).toBe('Confirmed by 3 locations, 2 checks. Incident opened.');
    expect(t[7]!.detail).toBe('Host says the app server is restarting');
    expect(t[8]!.detail).toBe('Hosting / server · “Host rebooted the app server”');
    expect(t[10]!.detail).toBe('Root cause already written — ready to resolve');
    // D-077: the preventive action closes the line
    expect(t[11]!.detail).toBe(
      'Hosting / server · “Host rebooted the app server” · Fix: Host restarted it · Prevent: Disk alert at 80% on the host',
    );
  });
  it('same time: RECOVERED before PROBLEM AGAIN (§19.7)', () => {
    const t = timelineOf(
      i,
      [
        ev('relapsed', '25T10:31:00', { severity: 'problem', summary: 'Key page /booking failing' }),
        ev('recovered', '25T10:31:00'),
      ],
      nameOf,
      later,
    );
    expect(t.map((x) => x.title)).toEqual(['First failed check', 'Recovered → Monitoring', 'Problem again']);
  });
  it('an undone resolve and ack never post; Unknown is a note; a late screenshot says so', () => {
    const t = timelineOf(
      i,
      [
        ev('acknowledged', '25T10:00:00', { posts_at: at('25T10:00:10') }, 'u-tao'),
        ev('ack_undone', '25T10:00:05', {}, 'u-tao'),
        ev('evidence', '25T10:40:00'),
        ev(
          'root_cause',
          '25T10:41:00',
          { category: 'unknown', what: 'Still looking', state: 'needs_root_cause', first: true },
          'u-tao',
        ),
        ev('resolved', '25T10:42:00', { posts_at: at('25T10:42:10') }, 'u-tao'),
        ev('resolve_undone', '25T10:42:05', {}, 'u-tao'),
      ],
      nameOf,
      new Date(at('25T10:42:06')),
    );
    expect(t.map((x) => x.title)).toEqual([
      'First failed check',
      'Acknowledged by Tao',
      'Acknowledgement undone by Tao',
      'Screenshot attached',
      'Root cause note by Tao · doesn’t count — incident stays open',
      'Resolved by Tao',
      'Resolve undone by Tao',
    ]);
    expect(t[3]!.detail).toBe('Browser verifier, Bangkok — evidence only · taken after recovery.');
  });
  it('PROBLEM, relapse, escalation and auto-resolve lines', () => {
    const p = { ...i, severity: 'problem' as const, trigger: 'keyword' as const };
    const t = timelineOf(
      p,
      [
        ev('detected', '25T09:00:00', { summary: 'Keyword missing on /' }),
        ev('escalated_to_down', '25T09:05:00', { cause: 'HTTP 500 (SIN, TYO)' }),
        ev('relapsed', '25T09:20:00', { severity: 'down', flapping: true, cause: 'HTTP 502' }),
        ev('recovered', '25T09:25:00', { autoResolved: true }),
        ev('auto_resolved', '25T09:25:00'),
        ev('ok_two_rounds', '25T09:26:00', { state: 'needs_root_cause' }),
      ],
      nameOf,
      NOW,
    );
    expect(t.map((x) => [x.title, x.detail])).toEqual([
      ['First failed check', 'Keyword'],
      ['PROBLEM detected 09:00:00', 'Keyword missing on /'],
      // Every board: "Raised to DOWN"; nobody acknowledged, so the DOWN ladder starts from L0 (D-021).
      ['Raised to DOWN', 'HTTP 500 (SIN, TYO) · DOWN ladder from L0'],
      ['Down again · flapping', 'HTTP 502'],
      ['Recovered', 'First OK round · OK from 2 locations'],
      ['Resolved automatically', 'Short PROBLEM, never acknowledged — no root cause needed'],
      ['OK for 2 rounds → Needs root cause', 'Needs a root cause before it can be resolved'],
    ]);
  });
});

describe('timelineOf — escalation (S08, D-034)', () => {
  const i = {
    severity: 'down' as const,
    trigger: 'hard_fail' as const,
    startedAt: at('25T09:48:12'),
    recoveredAt: null,
  };
  it('L1 names who it asked and who it told FYI (ChatAlert 10:03)', () => {
    const t = timelineOf(
      i,
      [
        ev('step_fired', '25T10:03:41', {
          level: 1,
          notified: ['u-ploy', 'u-tao'],
          mentioned: ['u-ploy'],
          fyi: ['u-tao'],
        }),
      ],
      nameOf,
      new Date(at('25T10:05:00')),
    );
    expect(t.at(-1)).toMatchObject({
      kind: 'escalated',
      title: 'Escalated to L1 — not acknowledged',
      detail: '“@Ploy · please acknowledge · Tao FYI” in the thread + email',
    });
  });
  it('a step with nobody new to tell says so', () => {
    const t = timelineOf(
      i,
      [ev('step_fired', '25T10:03:41', { level: 1, notified: [] })],
      nameOf,
      new Date(at('25T10:05:00')),
    );
    expect(t.at(-1)?.title).toBe('L1 reached — nobody new to tell');
  });
});

describe('timelineOf — acknowledgements (from the S02b log tests)', () => {
  const i = {
    severity: 'down' as const,
    trigger: 'hard_fail' as const,
    startedAt: at('25T09:48:12'),
    recoveredAt: null,
  };
  const ackAt = (local: string, payload: Record<string, unknown> = {}) =>
    ev(
      'acknowledged',
      local,
      { posts_at: new Date(Date.parse(at(local)) + 10_000).toISOString(), ...payload },
      'u-arm',
    );
  const titles = (events: EventRow[], when: string) =>
    timelineOf(i, events, nameOf, new Date(at(when)))
      .map((t) => t.title)
      .filter((t) => t.startsWith('Acknowledg'));
  it('an ack undone, then acked again and posted: only the later one posted', () => {
    expect(
      titles(
        [
          ackAt('25T10:07:00'),
          ev('ack_undone', '25T10:07:05', {}, 'u-arm'),
          ackAt('25T10:07:40'),
          ev('alerted', '25T10:07:51', { channel: 'google_chat', template: 'acknowledged' }),
        ],
        '25T10:08:00',
      ),
    ).toEqual([
      'Acknowledged by Arm',
      'Acknowledgement undone by Arm',
      'Acknowledged by Arm (posted 10:07:51)',
    ]);
  });
  it('a muted ack posts nothing: no "posts … unless undone"', () => {
    expect(titles([ackAt('25T10:07:40', { notifies: false })], '25T10:07:43')).toEqual([
      'Acknowledged by Arm',
    ]);
  });
  it('confirmed behind a WAF names who confirmed it (D-027)', () => {
    const t = timelineOf(
      i,
      [
        ev('detected', '25T09:48:41', {
          confirmingLocations: 1,
          confirmingFrom: ['BKK'],
          wafBlocked: ['SIN', 'TYO'],
        }),
      ],
      nameOf,
      NOW,
    );
    expect(t[1]!.detail).toBe(
      'Confirmed by BKK only, 2 checks — SIN, TYO blocked by bot protection. Incident opened.',
    );
  });
});

describe('durationMinutes — whole clock minutes, as the RECOVERED message (S07 /verify)', () => {
  it.each([
    [
      '22:14:50 → 22:23:10 reads 9 min, as the range 22:14–22:23',
      '2026-09-24T15:14:50Z',
      '2026-09-24T15:23:10Z',
      9,
    ],
    ['inside one minute reads 1 min, never 0', '2026-09-24T15:14:10Z', '2026-09-24T15:14:40Z', 1],
  ])('%s', (_, startedAt, recoveredAt, minutes) => {
    expect(
      durationMinutes(
        { startedAt, recoveredAt, resolvedAt: null, drops: [] },
        new Date('2026-09-25T00:00:00Z'),
      ),
    ).toBe(minutes);
  });
});

describe('durationMinutes — from the drops, the same number as Site detail and RESOLVED (D-033)', () => {
  it('two DOWN drops 03:12–03:19 · 03:24–03:35 read 18 min, not the 23 min span', () => {
    const drops = [
      { start: '2026-09-21T03:12:00Z', end: '2026-09-21T03:19:00Z', severity: 'down' as const },
      { start: '2026-09-21T03:24:00Z', end: '2026-09-21T03:35:00Z', severity: 'down' as const },
    ];
    const i = { startedAt: drops[0]!.start, recoveredAt: drops[1]!.end, resolvedAt: null, drops };
    expect(durationMinutes(i, new Date('2026-09-21T04:00:00Z'))).toBe(18);
  });
});
describe('the Incidents list on a partial recovery (§37.9, INC-0140)', () => {
  const drops = [
    { start: '2026-09-24T16:41:36Z', end: '2026-09-25T02:35:20Z', severity: 'down' as const },
    { start: '2026-09-25T02:35:20Z', end: null, severity: 'problem' as const },
  ];
  const relapsed = {
    type: 'relapsed',
    at: '2026-09-25T02:35:20Z',
    payload: {
      severity: 'problem',
      trigger: 'key_page',
      summary: 'key page /booking, HTTP 404',
      keyPage: { path: '/booking', cause: '/booking → HTTP 404 (BKK, SIN, TYO)' },
      homeBackAt: '2026-09-25T02:35:20Z',
      detail: { failing: [{ location: 'BKK', statusCode: 404, error: null }] },
    },
  };
  const voca = inc({
    siteName: 'VOCA',
    severity: 'down',
    state: 'acknowledged',
    recoveredAt: null,
    drops,
    ackedByName: 'Ploy',
    ackedAt: '2026-09-25T02:06:12Z',
  });

  it('reads the row from its drop events', () => {
    expect(listStillFailing(voca, [relapsed])).toEqual({
      homeBackAt: '2026-09-25T02:35:20Z',
      path: '/booking',
      trigger: 'Key page',
      failure: '404',
    });
    // Not a partial recovery (no homeBackAt), or recovered: nothing.
    expect(
      listStillFailing(voca, [{ ...relapsed, payload: { ...relapsed.payload, homeBackAt: undefined } }]),
    ).toBeNull();
    expect(listStillFailing({ ...voca, recoveredAt: '2026-09-25T03:00:00Z' }, [relapsed])).toBeNull();
  });

  it('Trigger "Key page · was Hard fail"; Next "Home page back 09:35 · /booking 404" (phone: still failing)', () => {
    const row = { ...voca, stillFailing: listStillFailing(voca, [relapsed]) };
    expect(triggerWords(row)).toBe('Key page · was Hard fail');
    // INC-0003's shape: opened as a TLS-chain PROBLEM, the browser raised it — the DOWN's own cause.
    expect(
      triggerWords({
        ...row,
        trigger: 'tls_chain',
        stillFailing: { ...row.stillFailing!, trigger: 'TLS chain', downTrigger: 'Browser' },
      }),
    ).toBe('TLS chain · was Browser');
    expect(nextLine(row, NOW)).toEqual({ text: 'Home page back 09:35 · /booking 404', tone: 'warning' });
    expect(nextLine(row, NOW, true).text).toBe('Home page back 09:35 · /booking still failing');
  });
});

describe('nowSeverity — what it is now: the drop in progress (§19.7, D-023)', () => {
  const down = { start: '2026-09-25T01:00:00Z', end: '2026-09-25T01:03:00Z', severity: 'down' as const };
  const problemOpen = { start: '2026-09-25T01:03:00Z', end: null, severity: 'problem' as const };
  it.each([
    [
      'a DOWN back with a PROBLEM still open reads PROBLEM',
      { recoveredAt: null, drops: [down, problemOpen] },
      'problem',
    ],
    ['a DOWN still down reads DOWN', { recoveredAt: null, drops: [{ ...down, end: null }] }, 'down'],
    ['recovered: the record (Was down)', { recoveredAt: down.end, drops: [down] }, 'down'],
    ['no drop read: the record', { recoveredAt: null, drops: [] }, 'down'],
  ] as const)('%s', (_, over, expected) => {
    expect(nowSeverity({ severity: 'down', ...over, drops: [...over.drops] })).toBe(expected);
  });
  it('counts it as a PROBLEM now, never an unacked DOWN (list KPIs, Unacked tab)', () => {
    const backWithProblem = inc({
      severity: 'down',
      state: 'unacked',
      recoveredAt: null,
      drops: [down, problemOpen],
    });
    expect(isUnackedDown(backWithProblem)).toBe(false);
    const k = listKpis([backWithProblem], new Date('2026-09-25T05:00:00Z'));
    expect(k.openCaption).toBe('1 PROBLEM (1 after a DOWN)');
  });

  it('titles it by what still fails (§19.7: "/booking still failing after the home page came back")', () => {
    const relapse = (at: string, payload: Record<string, unknown>) => ({ type: 'relapsed', at, payload });
    // The engine's PROBLEM AGAIN payload (run-engine: keyPage, homeBackAt).
    const keyPage = {
      severity: 'problem',
      summary: 'key page /booking, HTTP 404',
      cause: 'Key page /booking → HTTP 404 (BKK, SIN, TYO)',
      keyPage: { path: '/booking', cause: '/booking → HTTP 404 (BKK, SIN, TYO)' },
      homeBackAt: '2026-09-25T01:03:00Z',
      trigger: 'key_page',
      monitorUrl: 'https://voca.example/booking',
    };
    // §37.1: short — the long §19.7 sentence stays the Chat card's.
    expect(stillFailingHeader('VOCA', [relapse('2026-09-25T01:03:00Z', keyPage)])).toEqual({
      title: 'VOCA · /booking still failing',
      // §37.1: the phone's h1, the site a label above it
      short: '/booking still failing',
      cause: 'Key page /booking → HTTP 404 (BKK, SIN, TYO)',
      partial: {
        homeBackAt: '2026-09-25T01:03:00Z',
        path: '/booking',
        monitorUrl: 'https://voca.example/booking',
        trigger: 'Key page',
        triggerCode: 'key_page',
      },
    });
    // The home page's certificate chain, no key page.
    expect(
      stillFailingHeader('Cando Asia', [
        relapse('2026-09-25T01:03:00Z', {
          severity: 'problem',
          summary: 'TLS chain misconfigured',
          cause: 'TLS chain misconfigured (BKK, SIN, TYO)',
          homeBackAt: '2026-09-25T01:03:00Z',
        }),
      ]).title,
    ).toBe('Cando Asia · TLS chain misconfigured');
    // Recovered fully, then a key page failed later (no homeBackAt): not "still failing".
    expect(
      stillFailingHeader('VOCA', [relapse('2026-09-25T01:03:00Z', { ...keyPage, homeBackAt: undefined })]),
    ).toEqual({
      title: 'VOCA has a problem',
      cause: 'Key page /booking → HTTP 404 (BKK, SIN, TYO)',
      partial: null,
    });
    // The newest PROBLEM AGAIN names it; a DOWN AGAIN in between doesn't.
    expect(
      stillFailingHeader('VOCA', [
        relapse('2026-09-25T01:03:00Z', keyPage),
        relapse('2026-09-25T00:30:00Z', { severity: 'down', cause: 'Timeout > 30 s' }),
      ]).title,
    ).toBe('VOCA · /booking still failing');
    // No PROBLEM AGAIN read (an older row): a plain PROBLEM title, the header cause kept.
    expect(stillFailingHeader('Fuji Links', [])).toEqual({
      title: 'Fuji Links has a problem',
      cause: null,
      partial: null,
    });
  });

  it('keeps the DOWN minutes as how long it was down (D-033)', () => {
    const i = { startedAt: down.start, recoveredAt: null, resolvedAt: null, drops: [down, problemOpen] };
    expect(durationMinutes(i, new Date('2026-09-25T05:00:00Z'))).toBe(3);
  });
});

// Production 12 Oct 2026 (D-038): one flapping incident had 471 timeline lines.
describe('timelineOf — flapping runs fold into one line', () => {
  const i = {
    severity: 'problem' as const,
    trigger: 'blocked_unverified' as const,
    startedAt: at('25T13:00:00'),
    recoveredAt: at('25T13:42:00'),
  };
  /** A PROBLEM AGAIN at minute `m`, its Chat card, its recovery 3 min later and the RECOVERED card. */
  const cycle = (m: number): EventRow[] => {
    const t = (min: number, sec = 0) =>
      `25T${String(13 + Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    return [
      ev('relapsed', t(m), {
        severity: 'problem',
        cause: 'BKK network check failed',
        flapping: true,
      }),
      ev('alerted', t(m, 5), {
        channel: 'google_chat',
        template: 'problem_again',
      }),
      ev('recovered', t(m + 3), { okLocations: 1 }),
      ev('alerted', t(m + 3, 5), {
        channel: 'google_chat',
        template: 'recovered',
      }),
    ];
  };
  const head: EventRow[] = [
    ev('detected', '25T13:00:40', { cause: 'BKK network check failed' }),
    ev('recovered', '25T13:03:00', { okLocations: 1 }),
  ];
  const now = new Date(at('25T14:00:00'));

  it('3+ cycles in a row become "Flapped ×n between … and …", every line kept in the run', () => {
    const events = [
      ...head,
      ...cycle(6),
      ...cycle(12),
      ...cycle(18),
      ev('note', '25T13:30:00', { text: 'x' }, 'u-arm'),
    ];
    const t = timelineOf(i, events, nameOf, now);
    const flap = t.find((l) => l.kind === 'flapping');
    expect(flap).toMatchObject({
      time: '13:06:00',
      title: 'Flapped ×3 between 13:06 and 13:21',
      detail: 'PROBLEM again ×3 · each recovered · 12 events',
    });
    expect(flap?.run).toHaveLength(12);
    expect(t.map((l) => l.title)).toEqual([
      'First failed check',
      'PROBLEM detected 13:00:40',
      'Recovered → Monitoring',
      'Flapped ×3 between 13:06 and 13:21',
      'Note by Arm',
    ]);
  });

  it('two cycles stay as they are', () => {
    const t = timelineOf(i, [...head, ...cycle(6), ...cycle(12)], nameOf, now);
    expect(t.some((l) => l.kind === 'flapping')).toBe(false);
    expect(t.filter((l) => l.title.startsWith('Problem again'))).toHaveLength(2);
  });

  it('the drop still open after a run stays its own line', () => {
    const open = cycle(24).slice(0, 2);
    const t = timelineOf(i, [...head, ...cycle(6), ...cycle(12), ...cycle(18), ...open], nameOf, now);
    expect(t.slice(-3).map((l) => l.title)).toEqual([
      'Flapped ×3 between 13:06 and 13:21',
      'Problem again · flapping',
      'PROBLEM AGAIN posted in Chat',
    ]);
  });

  it('a note in the middle splits the run (only drops, recoveries and their messages fold)', () => {
    const t = timelineOf(
      i,
      [
        ...head,
        ...cycle(6),
        ...cycle(12),
        ev('note', '25T13:17:00', { text: 'x' }, 'u-arm'),
        ...cycle(18),
        ...cycle(24),
      ],
      nameOf,
      now,
    );
    expect(t.some((l) => l.kind === 'flapping')).toBe(false);
  });

  it('a run over days names the days', () => {
    const events = [
      ...head,
      ...cycle(6),
      ...cycle(12),
      ev('relapsed', '26T09:00:00', { severity: 'down', cause: 'HTTP 503' }),
      ev('recovered', '26T09:05:00', { okLocations: 2 }),
    ];
    expect(timelineOf(i, events, nameOf, now).find((l) => l.kind === 'flapping')).toMatchObject({
      title: 'Flapped ×3 between Fri 25 Sep 13:06 and Sat 26 Sep 09:05',
      detail: 'PROBLEM again ×2, DOWN again ×1 · each recovered · 10 events',
    });
  });
});
// ── S09d: a Page change incident (spec §26.6–§26.7, IncidentPageChange) ────────────────────────
describe('resolveGate — Page change (§26.7: N of 2 met)', () => {
  const page = {
    admin: false,
    pendingUntil: null,
    acceptedAt: null,
    nextFetchAt: at('25T10:30:00'),
    differsSince: at('25T09:30:14'),
  };
  const problem = { ...gateBase, state: 'unacked' as const };

  it('page differs: 0 of 2 met, no client update, locked for a Responder', () => {
    const g = resolveGate(problem, [], nameOf, page);
    expect(g.conditions.map((c) => [c.label, c.met, c.detail])).toEqual([
      ['Page matches the baseline', false, 'Not yet · differs since 09:30'],
      ['Root cause written', false, 'Not written yet · needed before Resolve'],
    ]);
    expect(g).toMatchObject({
      metCount: 0,
      canOpenDialog: false,
      lockedReason: 'Resolve locked · 0 of 2 met — the page still differs from the baseline',
    });
  });

  it('an Admin may open Resolve before the match, to accept the page with it', () => {
    expect(resolveGate(problem, [], nameOf, { ...page, admin: true })).toMatchObject({
      canOpenDialog: true,
      lockedReason: null,
    });
  });

  it.each([
    [{ pendingUntil: at('25T10:07:10') }, 'Baseline accepted — Undo open until 10:07:10'],
    [{ acceptedAt: at('25T10:07:00') }, 'Baseline accepted 10:07 · waiting for the 10:30 fetch'],
    [
      { acceptedAt: at('25T10:07:00'), nextFetchAt: null },
      'Baseline accepted 10:07 · waiting for the next fetch',
    ],
    [{ differsSince: null }, 'Not yet · differs since the first fetch that differed'],
  ])('the match line reads its state: %o', (over, detail) => {
    expect(resolveGate(problem, [], nameOf, { ...page, ...over }).conditions[0]!.detail).toBe(detail);
  });

  it('matched on the 10:30 fetch, then the next OK round: both met with a root cause', () => {
    const recovered = {
      ...gateBase,
      state: 'needs_root_cause' as const,
      recoveredAt: at('25T10:30:14'),
    };
    expect(resolveGate(recovered, [], nameOf, page).conditions[0]!.detail).toBe(
      'Matched on the 10:30 fetch · waiting for the next OK round',
    );
    const g = resolveGate(
      { ...recovered, rootCauseCategory: 'client_change' },
      [ev('ok_two_rounds', '25T10:31:10', { state: 'needs_root_cause' })],
      nameOf,
      page,
    );
    expect(g.conditions[0]!.detail).toBe('Matched on the 10:30 fetch');
    expect(g).toMatchObject({ metCount: 2, ok: true });
  });
});

describe('timelineOf — baseline accepted (§26.6)', () => {
  const i = {
    severity: 'problem' as const,
    trigger: 'content_change' as const,
    startedAt: at('25T09:30:14'),
    recoveredAt: null,
  };
  const accepted = (payload: Record<string, unknown>) =>
    ev(
      'baseline_accepted',
      '25T10:07:00',
      { reason: 'Client redesign', applies_at: at('25T10:07:10'), ...payload },
      'u-tao',
    );
  const line = (events: EventRow[], now = NOW) =>
    timelineOf(i, events, nameOf, now).filter((t) => t.kind === 'baseline' || t.kind === 'undone');

  it('"Baseline accepted by Tao · “reason”", Undo open, then applied', () => {
    expect(line([accepted({})], new Date(at('25T10:07:05')))).toMatchObject([
      {
        title: 'Baseline accepted by Tao · “Client redesign”',
        detail: 'Undo open — applies at 10:07:10',
      },
    ]);
    expect(line([accepted({})], new Date(at('25T10:08:00')))).toMatchObject([
      { detail: 'Applied 10:07:10 · the next fetch compares against it' },
    ]);
  });

  it('starts at the first fetch that differed, not a failed check', () => {
    expect(timelineOf(i, [], nameOf, NOW)[0]).toMatchObject({ title: 'First fetch that differed' });
  });

  it('with the resolve, and undone', () => {
    expect(line([accepted({ with_resolve: true })])[0]!.detail).toBe('Accepted with the resolve');
    expect(line([accepted({}), ev('baseline_undone', '25T10:07:04', {}, 'u-tao')])).toMatchObject([
      { kind: 'baseline', detail: 'Undone — the baseline is unchanged' },
      {
        kind: 'undone',
        title: 'Baseline accept undone by Tao',
        detail: 'The baseline is unchanged',
      },
    ]);
  });
});
