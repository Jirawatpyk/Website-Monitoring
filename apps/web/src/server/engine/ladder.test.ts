// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../../../test/fake-db';
import { escalationTick } from './ladder';

const bkk = (iso: string) => new Date(`${iso}+07:00`);
const HOURS = { startMin: 540, endMin: 1080, days: [1, 2, 3, 4, 5], holidays: new Set<string>() };
const plan = (tier: number) => ({
  severity: 'down',
  tier,
  reminderMin: 15,
  steps: [
    { level: 0, delayMin: 0, targets: ['owner'], channels: ['chat', 'space', 'email'] },
    { level: 1, delayMin: 15, targets: ['backup', 'admins'], channels: ['chat', 'email'] },
  ],
});
// INC-0142 MuvMi (Tier 1), confirmed down 09:48:41 (spec §4).
const inc0142 = (over: Record<string, unknown> = {}) => ({
  id: 'i142',
  state: 'unacked',
  detected_at: bkk('2026-09-25T09:48:41').toISOString(),
  escalation_level: 0,
  escalation_plan: plan(1),
  ...over,
});

describe('escalationTick (S08, D-034)', () => {
  it('fires L1 at 10:03:41 with how long it has been', async () => {
    const { db, rpcCalls } = fakeDb({
      'incidents.select': { data: [inc0142()] },
      'rpc.engine_fire_step': { data: true },
    });
    expect((await escalationTick(db, bkk('2026-09-25T10:03:41'), HOURS)).queued).toBe(1);
    expect(rpcCalls).toEqual([
      {
        name: 'engine_fire_step',
        args: {
          p_incident_id: 'i142',
          p_level: 1,
          p_due_at: bkk('2026-09-25T10:03:41').toISOString(),
          p_context: { elapsedMin: 15 },
        },
      },
    ]);
  });

  it('S10: an acknowledged Tier 1 DOWN still sends its L3 FYI at 10:48:41, and no reminder', async () => {
    const full = {
      ...plan(1),
      steps: [
        ...plan(1).steps,
        { level: 2, delayMin: 30, targets: ['ceo'], channels: ['chat', 'email', 'voice'] },
        { level: 3, delayMin: 60, targets: ['ceo', 'site_am'], channels: ['chat', 'email'], fyi: true },
      ],
    };
    const { db, rpcCalls } = fakeDb({
      'incidents.select': {
        data: [inc0142({ state: 'acknowledged', escalation_level: 1, escalation_plan: full })],
      },
      'rpc.engine_fire_step': { data: true },
    });
    expect((await escalationTick(db, bkk('2026-09-25T10:48:41'), HOURS)).queued).toBe(1);
    expect(rpcCalls).toEqual([
      {
        name: 'engine_fire_step',
        args: {
          p_incident_id: 'i142',
          p_level: 3,
          p_due_at: bkk('2026-09-25T10:48:41').toISOString(),
          p_context: { elapsedMin: 60 },
        },
      },
    ]);
  });

  it('does nothing a second early', async () => {
    const { db, rpcCalls } = fakeDb({ 'incidents.select': { data: [inc0142()] } });
    expect((await escalationTick(db, bkk('2026-09-25T10:03:40'), HOURS)).queued).toBe(0);
    expect(rpcCalls).toEqual([]);
  });

  it('queues the +30 reminder once L1 has fired', async () => {
    const { db, rpcCalls } = fakeDb({
      'incidents.select': { data: [inc0142({ state: 'escalated', escalation_level: 1 })] },
      'rpc.engine_remind': { data: true },
    });
    expect((await escalationTick(db, bkk('2026-09-25T10:19:00'), HOURS)).queued).toBe(1);
    expect(rpcCalls[0]).toEqual({
      name: 'engine_remind',
      args: {
        p_incident_id: 'i142',
        p_due_at: bkk('2026-09-25T10:18:41').toISOString(),
        p_context: { elapsedMin: 30, afterMin: 30 },
      },
    });
  });

  it('counts nothing when the guarded SQL refused (another run fired it)', async () => {
    const { db } = fakeDb({
      'incidents.select': { data: [inc0142()] },
      'rpc.engine_fire_step': { data: false },
    });
    expect((await escalationTick(db, bkk('2026-09-25T10:05:00'), HOURS)).queued).toBe(0);
  });

  it('INC-0139 (Tier 2, Thu 22:14): waits through the night, L1 at Fri 09:15', async () => {
    const orca = inc0142({
      id: 'i139',
      detected_at: bkk('2026-09-24T22:14:00').toISOString(),
      escalation_plan: plan(2),
    });
    const night = fakeDb({ 'incidents.select': { data: [orca] } });
    expect((await escalationTick(night.db, bkk('2026-09-25T03:00:00'), HOURS)).queued).toBe(0);
    const morning = fakeDb({ 'incidents.select': { data: [orca] }, 'rpc.engine_fire_step': { data: true } });
    await escalationTick(morning.db, bkk('2026-09-25T09:15:00'), HOURS);
    // L0 went out at 22:14: by 09:15 it has gone 11 h unacknowledged.
    expect(morning.rpcCalls[0]?.args).toMatchObject({ p_level: 1, p_context: { elapsedMin: 661 } });
  });

  it('a Tier 2 PROBLEM held overnight counts from the 09:00 opening: STILL PROBLEM at 10:00 says 60 min', async () => {
    const steps = plan(2).steps;
    const held = inc0142({
      id: 'i141',
      severity: 'problem',
      detected_at: bkk('2026-09-24T22:14:00').toISOString(),
      escalation_plan: {
        ...plan(2),
        severity: 'problem',
        reminderMin: 60,
        steps: [steps[0], { ...steps[1], delayMin: 60, targets: ['backup'] }],
      },
    });
    const { db, rpcCalls } = fakeDb({
      'incidents.select': { data: [held] },
      'rpc.engine_fire_step': { data: true },
    });
    await escalationTick(db, bkk('2026-09-25T10:00:00'), HOURS);
    expect(rpcCalls[0]?.args).toMatchObject({ p_level: 1, p_context: { elapsedMin: 60 } });
  });

  it('skips an incident opened before S08 (no plan) and one whose plan is broken', async () => {
    const { db, rpcCalls } = fakeDb({
      'incidents.select': {
        data: [inc0142({ escalation_plan: null }), inc0142({ escalation_plan: { steps: 'x' } })],
      },
    });
    expect((await escalationTick(db, bkk('2026-09-25T11:00:00'), HOURS)).queued).toBe(0);
    expect(rpcCalls).toEqual([]);
  });

  it('a failed write is reported and the other incidents still escalate', async () => {
    const { db, rpcCalls } = fakeDb({
      'incidents.select': { data: [inc0142(), inc0142({ id: 'i2' })] },
      'rpc.engine_fire_step': (call) =>
        (call.values as { p_incident_id: string }).p_incident_id === 'i142'
          ? { error: { message: 'boom' } }
          : { data: true },
    });
    expect(await escalationTick(db, bkk('2026-09-25T10:05:00'), HOURS)).toEqual({
      queued: 1,
      failed: ['i142: engine_fire_step: boom'],
    });
    expect(rpcCalls).toHaveLength(2);
  });

  it('D-023: a DOWN incident whose home page is back (key page still failing) pauses its ladder', async () => {
    const { db, rpcCalls } = fakeDb({
      'incidents.select': { data: [inc0142({ severity: 'down', episode_severity: 'problem' })] },
    });
    await escalationTick(db, bkk('2026-09-25T10:30:00'), HOURS);
    expect(rpcCalls).toEqual([]);
  });

  // S20c (D-067): a new cause restarted the PROBLEM ladder Tue 14:02 — L1 pages again at 15:02, not at
  // once from the first clock (flagged a day earlier).
  it('S20c: a restarted PROBLEM ladder counts from the restart', async () => {
    const restarted = {
      id: 'i-ssl',
      state: 'unacked',
      severity: 'problem',
      detected_at: bkk('2026-09-21T09:00:00').toISOString(),
      ladder_restarted_at: bkk('2026-09-22T14:02:00').toISOString(),
      escalation_level: 0,
      escalation_plan: {
        severity: 'problem',
        tier: 1,
        reminderMin: 60,
        steps: [
          { level: 0, delayMin: 0, targets: ['owner'], channels: ['chat', 'space', 'email'] },
          { level: 1, delayMin: 60, targets: ['backup'], channels: ['chat', 'email'] },
        ],
      },
    };
    const early = fakeDb({
      'incidents.select': { data: [restarted] },
      'rpc.engine_fire_step': { data: true },
    });
    await escalationTick(early.db, bkk('2026-09-22T15:01:00'), HOURS);
    expect(early.rpcCalls).toEqual([]);
    const due = fakeDb({ 'incidents.select': { data: [restarted] }, 'rpc.engine_fire_step': { data: true } });
    await escalationTick(due.db, bkk('2026-09-22T15:02:00'), HOURS);
    expect(due.rpcCalls).toEqual([
      {
        name: 'engine_fire_step',
        args: {
          p_incident_id: 'i-ssl',
          p_level: 1,
          p_due_at: bkk('2026-09-22T15:02:00').toISOString(),
          p_context: { elapsedMin: 60 },
        },
      },
    ]);
  });

  it('S20c: a database without ladder_restarted_at yet (42703) is read again without it', async () => {
    let reads = 0;
    const { db, calls, rpcCalls } = fakeDb({
      'incidents.select': () =>
        ++reads === 1
          ? { error: { message: 'column incidents.ladder_restarted_at does not exist', code: '42703' } }
          : { data: [inc0142()] },
      'rpc.engine_fire_step': { data: true },
    });
    expect((await escalationTick(db, bkk('2026-09-25T10:03:41'), HOURS)).queued).toBe(1);
    expect(calls.filter((c) => c.table === 'incidents')).toHaveLength(2);
    expect(rpcCalls).toHaveLength(1);
  });

  it('throws when the incidents can’t be read', async () => {
    const { db } = fakeDb({ 'incidents.select': { error: { message: 'down' } } });
    await expect(escalationTick(db, bkk('2026-09-25T10:05:00'), HOURS)).rejects.toThrow('incidents: down');
  });
});

// D-058: ENEOS, 4 Nov — down 5 min on Mon 2 Nov, nobody acked, back up; down again Wed 07:44. The old
// wall clock found L1 overdue at the relapse; the paused clock fires it at 07:54 (5 + 10 min down).
describe('escalationTick — a relapse resumes the clock (D-058)', () => {
  const relapsed = inc0142({
    id: 'eneos',
    started_at: bkk('2026-11-02T09:59:00').toISOString(),
    detected_at: bkk('2026-11-02T10:00:00').toISOString(),
    severity: 'down',
  });
  const drops = [
    { incident_id: 'eneos', type: 'detected', at: bkk('2026-11-02T10:00:00').toISOString(), payload: {} },
    { incident_id: 'eneos', type: 'recovered', at: bkk('2026-11-02T10:05:00').toISOString(), payload: {} },
    {
      incident_id: 'eneos',
      type: 'relapsed',
      at: bkk('2026-11-04T07:44:00').toISOString(),
      payload: { startedAt: bkk('2026-11-04T07:43:00').toISOString(), severity: 'down' },
    },
  ];
  const db = () =>
    fakeDb({
      'incidents.select': { data: [relapsed] },
      'incident_events.select': { data: drops },
      'rpc.engine_fire_step': { data: true },
    });

  it('fires nothing at the relapse', async () => {
    const { db: d, rpcCalls } = db();
    expect((await escalationTick(d, bkk('2026-11-04T07:44:30'), HOURS)).queued).toBe(0);
    expect(rpcCalls).toEqual([]);
  });

  it('fires L1 once 15 min of down time are reached, and says 15 min', async () => {
    const { db: d, rpcCalls } = db();
    expect((await escalationTick(d, bkk('2026-11-04T07:54:00'), HOURS)).queued).toBe(1);
    expect(rpcCalls).toEqual([
      {
        name: 'engine_fire_step',
        args: {
          p_incident_id: 'eneos',
          p_level: 1,
          p_due_at: bkk('2026-11-04T07:54:00').toISOString(),
          p_context: { elapsedMin: 15 },
        },
      },
    ]);
  });
});
