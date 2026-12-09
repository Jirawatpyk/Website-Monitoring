// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { IncidentFacts, Notification } from './facts';
import { ladderFactsOf, toldAtOf } from './ladder-facts';
import { emailReason, renderChat, renderEmail } from './render';

// INC-0142 MuvMi (Tier 1): confirmed 09:48:41 Bangkok; Arm owns, Ploy backs up, Tao the Admin (spec §4).
const arm = { id: 'u-arm', display_name: 'Arm', google_chat_user_id: 'ARM' };
const ploy = { id: 'u-ploy', display_name: 'Ploy', google_chat_user_id: 'PLOY' };
const tao = { id: 'u-tao', display_name: 'Tao', google_chat_user_id: 'TAO' };
const HOURS = { startMin: 540, endMin: 1080, days: [1, 2, 3, 4, 5], holidays: new Set<string>() };
const plan = {
  severity: 'down',
  tier: 1,
  reminderMin: 15,
  steps: [
    { level: 0, delayMin: 0, targets: ['owner'], channels: ['chat', 'space', 'email'] },
    { level: 1, delayMin: 15, targets: ['backup', 'admins'], channels: ['chat', 'email'] },
  ],
};
const incident: IncidentFacts = {
  id: 'inc-142',
  number: 142,
  state: 'unacked',
  severity: 'down',
  trigger: 'hard_fail',
  started_at: '2026-09-25T02:48:12Z',
  detected_at: '2026-09-25T02:48:41Z',
  acked_at: null,
  recovered_at: null,
  acker: null,
  sites: { name: 'MuvMi', tier: 1, primary: arm, backup: ploy },
  escalation_plan: plan,
  escalation_level: 0,
  ladder: { admins: [tao], hours: HOURS },
};
const row = (template: string, context: Notification['context'] = {}, over: Partial<Notification> = {}) =>
  ({
    id: 'n1',
    incident_id: 'inc-142',
    system_alert_id: null,
    user_id: null,
    channel: 'google_chat',
    template,
    context,
    created_at: '2026-09-25T02:48:42Z',
    hold_until: null,
    ...over,
  }) as Notification;
const appUrl = 'https://monitor.example.test';
const thread = { threadId: '<inc-inc-142@notify.example.test>', startsThread: false };

describe('render — L2 and the L3 FYI (S10)', () => {
  const ceo = { id: 'u-ceo', display_name: 'CEO', google_chat_user_id: 'CEO' };
  const bua = { id: 'u-bua', display_name: 'Bua', google_chat_user_id: 'BUA' };
  const full = {
    ...plan,
    steps: [
      ...plan.steps,
      { level: 2, delayMin: 30, targets: ['ceo'], channels: ['chat', 'email', 'voice'] },
      { level: 3, delayMin: 60, targets: ['ceo', 'site_am'], channels: ['chat', 'email'], fyi: true },
    ],
  };
  const t1: IncidentFacts = {
    ...incident,
    sites: { ...incident.sites, client: { am: bua } } as IncidentFacts['sites'],
    escalation_plan: full,
    ladder: { admins: [tao], ceo: [ceo], hours: HOURS },
  };

  it('L1 says when the CEO is next: "· CEO at 10:18"', () => {
    const m = renderChat(
      row('step_fired', {
        level: 1,
        severity: 'down',
        elapsedMin: 15,
        mentioned: ['u-ploy'],
        fyi: ['u-tao'],
      }),
      { ...t1, state: 'escalated', escalation_level: 1 },
      appUrl,
      new Date('2026-09-25T03:03:42Z'),
    )!;
    expect(m.text).toBe(
      '<users/PLOY> ESCALATED · L1 · MuvMi DOWN 15 min, not acknowledged · please acknowledge · Tao FYI · CEO at 10:18',
    );
  });

  it('Tier 2 L1 names no next level: its L2 only reminds the Admin', () => {
    const t2plan = {
      ...plan,
      tier: 2,
      steps: [...plan.steps, { level: 2, delayMin: 30, targets: ['admins'], channels: ['chat', 'email'] }],
    };
    const m = renderChat(
      row('step_fired', {
        level: 1,
        severity: 'down',
        elapsedMin: 15,
        mentioned: ['u-ploy'],
        fyi: ['u-tao'],
      }),
      {
        ...t1,
        sites: { ...t1.sites, tier: 2 },
        escalation_plan: t2plan,
        state: 'escalated',
        escalation_level: 1,
      },
      appUrl,
      new Date('2026-09-25T03:03:42Z'),
    )!;
    expect(m.text).toBe(
      '<users/PLOY> ESCALATED · L1 · MuvMi DOWN 15 min, not acknowledged · please acknowledge · Tao FYI',
    );
  });

  it('L1 · night: the backup on call was paged at L0, so L1 asks the Admin and says so (ChatAlert)', () => {
    const m = renderChat(
      row('step_fired', { level: 1, severity: 'down', elapsedMin: 15, mentioned: ['u-tao'], fyi: [] }),
      {
        ...incident,
        l0: { ...ploy, is_active: true, role: 'responder' },
        state: 'escalated',
        escalation_level: 1,
      },
      appUrl,
      new Date('2026-09-25T03:03:42Z'),
    )!;
    expect(m.text).toMatch(
      /^<users\/TAO> ESCALATED · L1 · MuvMi DOWN 15 min, not acknowledged · please acknowledge · Ploy \(on call\) already paged/,
    );
  });

  it('L2 @mentions the CEO and names who was told', () => {
    const m = renderChat(
      row('step_fired', { level: 2, severity: 'down', elapsedMin: 30, mentioned: ['u-ceo'], fyi: [] }),
      { ...t1, state: 'escalated', escalation_level: 2 },
      appUrl,
      new Date('2026-09-25T03:18:42Z'),
    )!;
    expect(m.text).toBe(
      '<users/CEO> ESCALATED · L2 · MuvMi DOWN 30 min, not acknowledged · Arm, Ploy, Tao informed',
    );
  });

  it('L3 FYI after Arm acknowledged at 10:07', () => {
    const m = renderChat(
      row('step_fired', {
        level: 3,
        severity: 'down',
        elapsedMin: 60,
        mentioned: ['u-ceo', 'u-bua'],
        fyi: [],
        fyiStep: true,
        ackedBy: 'Arm',
        ackedAt: '2026-09-25T03:07:40Z',
      }),
      { ...t1, state: 'acknowledged', escalation_level: 3 },
      appUrl,
      new Date('2026-09-25T03:48:42Z'),
    )!;
    expect(m.text).toBe(
      '<users/CEO> <users/BUA> FYI · L3 · MuvMi still DOWN 1 h · acknowledged by Arm 10:07 · no action needed',
    );
  });

  // D-078: the FYI's Status is the newest note written before it was queued (10:48:42).
  const fyiCtx = {
    level: 3,
    severity: 'down',
    elapsedMin: 60,
    mentioned: ['u-ceo', 'u-bua'],
    fyi: [],
    fyiStep: true,
    ackedBy: 'Arm',
    ackedAt: '2026-09-25T03:07:40Z',
  };
  const noted: IncidentFacts = {
    ...t1,
    state: 'acknowledged',
    escalation_level: 3,
    incident_events: [
      { type: 'note', payload: { text: 'Looking at the host', by: 'Arm' }, at: '2026-09-25T03:10:00+00:00' },
      { type: 'note', payload: { text: 'Restarting Redis', by: 'Ploy' }, at: '2026-09-25T03:30:02Z' },
      { type: 'note', payload: { text: 'Written after the FYI', by: 'Arm' }, at: '2026-09-25T03:50:00Z' },
      { type: 'acknowledged', payload: {}, at: '2026-09-25T03:40:00Z' },
    ],
  };
  const queued = { created_at: '2026-09-25T03:48:42Z' };

  it('the FYI card shows the latest note before it was queued (D-078)', () => {
    const m = renderChat(row('step_fired', fyiCtx, queued), noted, appUrl, new Date('2026-09-25T03:55:00Z'))!;
    const card = JSON.stringify(m.cardsV2);
    expect(card).toContain('"topLabel":"Status","text":"Ploy 10:30 — Restarting Redis"');
    expect(card).toContain('"topLabel":"Down for","text":"1 h (confirmed down 09:48)"');
    expect(card).not.toContain('Written after the FYI');
  });

  it('after a PROBLEM went DOWN (D-021), "since" is the DOWN, not the PROBLEM (D-078)', () => {
    const escalated: IncidentFacts = {
      ...noted,
      detected_at: '2026-09-25T01:00:00Z',
      incident_events: [
        { type: 'detected', payload: { severity: 'problem' }, at: '2026-09-25T01:00:00Z' },
        {
          type: 'escalated_to_down',
          payload: { startedAt: '2026-09-25T02:48:41Z' },
          at: '2026-09-25T02:48:41Z',
        },
      ],
    };
    const m = renderChat(
      row('step_fired', fyiCtx, queued),
      escalated,
      appUrl,
      new Date('2026-09-25T03:55:00Z'),
    )!;
    expect(JSON.stringify(m.cardsV2)).toContain('"topLabel":"Down for","text":"1 h (confirmed down 09:48)"');
  });

  it('the FYI email shows the same Status; no note gives "No status note yet" (D-078)', () => {
    const email = (i: IncidentFacts) =>
      renderEmail(
        row('step_fired', { ...fyiCtx, asFyi: false }, { ...queued, channel: 'email', user_id: 'u-ceo' }),
        i,
        { id: 'u-ceo', display_name: 'CEO', email: 'ceo@example.test' },
        appUrl,
        thread,
      )!;
    expect(email(noted).text).toContain('Status: Ploy 10:30 — Restarting Redis');
    expect(email({ ...noted, incident_events: [] }).text).toContain('Status: No status note yet');
  });

  it('the CEO’s RECOVERED after an FYI says they were emailed about it, not a Chat fallback (D-078)', () => {
    const fyied: IncidentFacts = {
      ...noted,
      incident_events: [
        ...noted.incident_events!,
        {
          type: 'step_fired',
          payload: { level: 3, fyiStep: true, notified: ['u-ceo', 'u-bua'] },
          at: '2026-09-25T03:48:42Z',
        },
      ],
    };
    expect(emailReason(row('recovered', {}, { channel: 'email', user_id: 'u-ceo' }), fyied)).toBe('emailed');
    expect(emailReason(row('flap_summary', {}, { channel: 'email', user_id: 'u-ceo' }), fyied)).toBe(
      'emailed',
    );
    // Someone no step told stays the D-016 fallback.
    expect(emailReason(row('recovered', {}, { channel: 'email', user_id: 'u-x' }), fyied)).toBe('fallback');
  });

  it('ACKNOWLEDGED · L1–L2 stopped', () => {
    const m = renderChat(
      row('acknowledged', { ackedBy: 'Arm', ackedAt: '2026-09-25T03:07:40Z', escalationLevel: 1 }),
      { ...t1, state: 'acknowledged' },
      appUrl,
      new Date('2026-09-25T03:07:51Z'),
    )!;
    expect(m.text).toBe('ACKNOWLEDGED · MuvMi · by Arm 10:07 · L1–L2 stopped');
  });

  it('the CEO’s L2 email: voice configured, next L3 (CEO + Bua, no call) at 10:48', () => {
    const m = renderEmail(
      row(
        'step_fired',
        { level: 2, severity: 'down', elapsedMin: 30, mentioned: ['u-ceo'], fyi: [], asFyi: false },
        { channel: 'email', user_id: 'u-ceo' },
      ),
      { ...t1, state: 'escalated', escalation_level: 2 },
      { id: 'u-ceo', display_name: 'CEO', email: 'ceo@example.test' },
      appUrl,
      thread,
    )!;
    expect(m.html).toContain('Configured · off until approved');
    expect(m.html).toContain('L3 (CEO + Bua, no call) at 10:48');
    expect(m.html).toContain('the step you approved');
    expect(m.text).toContain(
      'MuvMi (Tier 1) has been down 30 min and nobody on the team has acknowledged. Arm (owner), Ploy (backup) and Tao were asked. Open it to see the latest, or call Tao.',
    );
    expect(m.text).toContain('Already told: Arm 09:48 · Ploy + Tao 10:03');
  });
});

// D-078 (spec §43): Tier 1 DOWN with L2 = Management (Vee) — the plan an incident opens with after the switch.
describe('render — L2 Management (D-078)', () => {
  const vee = { id: 'u-vee', display_name: 'Vee', google_chat_user_id: 'VEE' };
  const ceo = { id: 'u-ceo', display_name: 'CEO', google_chat_user_id: 'CEO' };
  const bua = { id: 'u-bua', display_name: 'Bua', google_chat_user_id: 'BUA' };
  const mgmtPlan = {
    ...plan,
    steps: [
      ...plan.steps,
      { level: 2, delayMin: 30, targets: ['management'], channels: ['chat', 'email'] },
      { level: 3, delayMin: 60, targets: ['ceo', 'site_am'], channels: ['chat', 'email'], fyi: true },
    ],
  };
  const t1: IncidentFacts = {
    ...incident,
    sites: { ...incident.sites, client: { am: bua } } as IncidentFacts['sites'],
    escalation_plan: mgmtPlan,
    ladder: { admins: [tao], management: [vee], ceo: [ceo], hours: HOURS },
  };

  it('L1 says Management comes next, by the token', () => {
    const m = renderChat(
      row('step_fired', {
        level: 1,
        severity: 'down',
        elapsedMin: 15,
        mentioned: ['u-ploy'],
        fyi: ['u-tao'],
      }),
      { ...t1, state: 'escalated', escalation_level: 1 },
      appUrl,
      new Date('2026-09-25T03:03:42Z'),
    )!;
    expect(m.text).toMatch(/· Management at 10:18$/);
  });

  it('L2 @mentions Management and asks them to step in; the FYI is ahead', () => {
    const m = renderChat(
      row('step_fired', { level: 2, severity: 'down', elapsedMin: 30, mentioned: ['u-vee'], fyi: [] }),
      { ...t1, state: 'escalated', escalation_level: 2 },
      appUrl,
      new Date('2026-09-25T03:18:42Z'),
    )!;
    expect(m.text).toBe(
      '<users/VEE> ESCALATED · L2 · MuvMi DOWN 30 min, not acknowledged · please step in — find someone to take it · Arm, Ploy, Tao informed',
    );
    expect(JSON.stringify(m.cardsV2)).toContain('CEO + Bua get an FYI at 10:48');
  });

  it('Management’s L2 email: the footer says why, and the next step is the FYI', () => {
    const m = renderEmail(
      row(
        'step_fired',
        { level: 2, severity: 'down', elapsedMin: 30, mentioned: ['u-vee'], fyi: [], asFyi: false },
        { channel: 'email', user_id: 'u-vee' },
      ),
      { ...t1, state: 'escalated', escalation_level: 2 },
      { id: 'u-vee', display_name: 'Vee', email: 'vee@example.test' },
      appUrl,
      thread,
    )!;
    expect(m.text).toContain(
      'You got this because you’re Management — Tier 1 DOWN comes to you at L2 when nobody acknowledges in 30 min.',
    );
    expect(m.text).toContain('Next step: L3 FYI (CEO + Bua, no call) at 10:48');
  });

  it('Management’s L2 email: Already told names the client-update AM (EmailAlert L2)', () => {
    const email = (dueAt: string | null) =>
      renderEmail(
        row(
          'step_fired',
          { level: 2, severity: 'down', elapsedMin: 30, mentioned: ['u-vee'], fyi: [], asFyi: false },
          { channel: 'email', user_id: 'u-vee' },
        ),
        { ...t1, state: 'escalated', escalation_level: 2, client_update_due_at: dueAt },
        { id: 'u-vee', display_name: 'Vee', email: 'vee@example.test' },
        appUrl,
        thread,
      )!.text;
    expect(email('2026-09-25T03:03:41Z')).toMatch(/Already told: .* · Bua \(client update\) 10:03/);
    // The track hadn't fired, or fires later: no AM in the row.
    expect(email(null)).not.toContain('(client update)');
  });

  it('the L1 emails name Management next (EmailAlert L1)', () => {
    const l1 = (to: { id: string; display_name: string; email: string }, asFyi: boolean) =>
      renderEmail(
        row(
          'step_fired',
          { level: 1, severity: 'down', elapsedMin: 15, mentioned: ['u-ploy'], fyi: ['u-tao'], asFyi },
          { channel: 'email', user_id: to.id },
        ),
        { ...t1, state: 'escalated', escalation_level: 1 },
        to,
        appUrl,
        thread,
      )!;
    expect(l1({ id: 'u-ploy', display_name: 'Ploy', email: 'ploy@example.test' }, false).text).toContain(
      'Next step: Management (Vee) at 10:18 if still not acknowledged',
    );
    expect(l1({ id: 'u-tao', display_name: 'Tao', email: 'tao@example.test' }, true).text).toContain(
      'Nothing needed from you; if nobody acknowledges by 10:18, Management (Vee) step in.',
    );
    // Sent by hand: no promise of the next level.
    const byHand = renderEmail(
      row(
        'step_fired',
        { level: 1, severity: 'down', elapsedMin: 15, mentioned: ['u-ploy'], fyi: [], byHand: true },
        { channel: 'email', user_id: 'u-ploy' },
      ),
      { ...t1, state: 'escalated', escalation_level: 1 },
      { id: 'u-ploy', display_name: 'Ploy', email: 'ploy@example.test' },
      appUrl,
      thread,
    )!;
    expect(byHand.text).not.toContain('Management (Vee)');
    // A Tier 1 plan whose L2 is still the CEO: no Management row.
    const ceoPlan = renderEmail(
      row(
        'step_fired',
        { level: 1, severity: 'down', elapsedMin: 15, mentioned: ['u-ploy'], fyi: [] },
        { channel: 'email', user_id: 'u-ploy' },
      ),
      { ...incident, state: 'escalated', escalation_level: 1 },
      { id: 'u-ploy', display_name: 'Ploy', email: 'ploy@example.test' },
      appUrl,
      thread,
    )!;
    expect(ceoPlan.text).not.toContain('Management');
  });
});

describe('render — the ladder (S08, D-034)', () => {
  it('the DOWN card promises the L1 time and names Ploy, Tao', () => {
    const m = renderChat(
      row('down', { cause: 'Timeout > 30 s (BKK, TYO)' }),
      incident,
      appUrl,
      new Date('2026-09-25T02:48:45Z'),
    )!;
    expect(m.text).toBe('<users/ARM> DOWN · MuvMi (Tier 1) · acknowledge by 10:03 or it escalates');
    expect(JSON.stringify(m.cardsV2)).toContain('L1 at 10:03 if not acknowledged — Ploy, Tao');
  });

  it('an incident opened before S08 (no plan) keeps the old card', () => {
    const m = renderChat(
      row('down'),
      { ...incident, escalation_plan: null },
      appUrl,
      new Date('2026-09-25T02:48:45Z'),
    )!;
    expect(m.text).toBe('<users/ARM> DOWN · MuvMi (Tier 1)');
  });

  it('ESCALATED · L1 from the people the SQL named', () => {
    const m = renderChat(
      row('step_fired', {
        level: 1,
        severity: 'down',
        elapsedMin: 15,
        mentioned: ['u-ploy'],
        fyi: ['u-tao'],
        notified: ['u-ploy', 'u-tao'],
      }),
      { ...incident, state: 'escalated', escalation_level: 1 },
      appUrl,
      new Date('2026-09-25T03:03:42Z'),
    )!;
    expect(m.text).toBe(
      '<users/PLOY> ESCALATED · L1 · MuvMi DOWN 15 min, not acknowledged · please acknowledge · Tao FYI',
    );
  });

  it('STILL DOWN reminder', () => {
    const m = renderChat(
      row('reminder', { severity: 'down', elapsedMin: 30, mentioned: ['u-arm', 'u-ploy'] }),
      incident,
      appUrl,
      new Date('2026-09-25T03:18:42Z'),
    )!;
    expect(m.text).toBe(
      '<users/ARM> <users/PLOY> STILL DOWN · MuvMi · 30 min, not acknowledged · please acknowledge',
    );
  });

  it('ACKNOWLEDGED · L1 stopped', () => {
    const m = renderChat(
      row('acknowledged', { ackedBy: 'Arm', ackedAt: '2026-09-25T03:07:40Z', escalationLevel: 1 }),
      { ...incident, state: 'acknowledged' },
      appUrl,
      new Date('2026-09-25T03:07:51Z'),
    )!;
    expect(m.text).toBe('ACKNOWLEDGED · MuvMi · by Arm 10:07 · L1 stopped');
  });

  it('the L1 emails: the backup is asked, the Admin informed, each with their footer', () => {
    const ctx = { level: 1, severity: 'down', elapsedMin: 15, mentioned: ['u-ploy'], fyi: ['u-tao'] };
    const toPloy = renderEmail(
      row('step_fired', { ...ctx, asFyi: false }, { channel: 'email', user_id: 'u-ploy' }),
      incident,
      { id: 'u-ploy', email: 'ploy@example.test', display_name: 'Ploy' },
      appUrl,
      thread,
    )!;
    expect(toPloy.text).toContain('Please acknowledge — you’re the next person for this incident.');
    expect(toPloy.text).toContain(
      'You got this because you’re backup for MuvMi and it wasn’t acknowledged in 15 min.',
    );
    const toTao = renderEmail(
      row('step_fired', { ...ctx, asFyi: true }, { channel: 'email', user_id: 'u-tao' }),
      incident,
      { id: 'u-tao', email: 'tao@example.test', display_name: 'Tao' },
      appUrl,
      thread,
    )!;
    expect(toTao.text).toContain('For your information — Ploy has been asked to acknowledge.');
    expect(toTao.text).toContain('You got this because you’re the Admin — L1 keeps you informed.');
  });

  it('a step_fired email sent as the Chat fallback carries the fallback footer', () => {
    const e = renderEmail(
      row(
        'step_fired',
        {
          level: 1,
          severity: 'down',
          elapsedMin: 15,
          mentioned: ['u-ploy'],
          fyi: ['u-tao'],
          asFyi: true,
          fallback: true,
        },
        { channel: 'email', user_id: 'u-tao' },
      ),
      incident,
      { id: 'u-tao', email: 'tao@example.test', display_name: 'Tao' },
      appUrl,
      thread,
    )!;
    expect(e.text).toContain('The Google Chat reply couldn’t be delivered, so this email is the alert.');
    expect(e.text).not.toContain('L1 keeps you informed');
  });

  it('toldAtOf: a DOWN at detection; a Tier 2 PROBLEM held overnight at the opening', () => {
    expect(toldAtOf(incident)).toEqual(new Date('2026-09-25T02:48:41Z'));
    const held: IncidentFacts = {
      ...incident,
      severity: 'problem',
      detected_at: '2026-09-24T15:14:00Z',
      sites: { name: 'ORCA Thailand', tier: 2, primary: tao, backup: ploy },
    };
    expect(toldAtOf(held)).toEqual(new Date('2026-09-25T02:00:00Z'));
    expect(toldAtOf({ ...held, sites: { ...held.sites, tier: 1 } })).toEqual(
      new Date('2026-09-24T15:14:00Z'),
    );
    expect(toldAtOf({ ...held, ladder: undefined })).toEqual(new Date('2026-09-24T15:14:00Z'));
  });

  it('a Tier 2 DOWN at night: timers paused until 09:00 (INC-0139)', () => {
    const orca: IncidentFacts = {
      ...incident,
      detected_at: '2026-09-24T15:14:00Z',
      sites: { name: 'ORCA Thailand', tier: 2, primary: tao, backup: ploy },
      escalation_plan: { ...plan, tier: 2 },
    };
    const m = renderChat(row('down'), orca, appUrl, new Date('2026-09-24T15:14:05Z'))!;
    expect(m.text).toBe(
      '<users/TAO> DOWN · ORCA Thailand (Tier 2) · outside response hours · timers paused until 09:00',
    );
    // Tao owns it, so L1 asks Ploy alone — the Admin was already told at L0.
    expect(JSON.stringify(m.cardsV2)).toContain('L1 at 09:15 if not acknowledged — Ploy');
  });
});

// D-058: the ladder's words after a relapse read the paused clock. MuvMi was down 5 min on Mon 2 Nov
// (10:00–10:05, nobody acked) and drops again Wed 4 Nov, confirmed 07:44.
describe('render — the ladder after a relapse (D-058)', () => {
  const relapsed: IncidentFacts = {
    ...incident,
    started_at: '2026-11-02T02:59:30Z',
    detected_at: '2026-11-02T03:00:00Z',
    incident_events: [
      { type: 'detected', payload: {}, at: '2026-11-02T03:00:00Z' },
      { type: 'recovered', payload: {}, at: '2026-11-02T03:05:00Z' },
      {
        type: 'relapsed',
        payload: { startedAt: '2026-11-04T00:43:30Z', severity: 'down' },
        at: '2026-11-04T00:44:00Z',
      },
    ],
  };

  it('after the relapse the next level is L1 at 07:54 (5 + 10 min down), not at once', () => {
    expect(ladderFactsOf(relapsed, new Date('2026-11-04T00:44:05Z'))?.next).toEqual({
      level: 1,
      at: new Date('2026-11-04T00:54:00Z'),
      ask: ['Ploy'],
      fyi: ['Tao'],
    });
  });

  it('ESCALATED · L1 says 15 min, and its email the time it went', () => {
    const ctx = {
      level: 1,
      severity: 'down',
      elapsedMin: 15,
      dueAt: '2026-11-04T00:54:00Z',
      mentioned: ['u-ploy'],
      fyi: ['u-tao'],
    };
    const fired = { ...relapsed, state: 'escalated' as const, escalation_level: 1 };
    expect(renderChat(row('step_fired', ctx), fired, appUrl, new Date('2026-11-04T00:54:01Z'))!.text).toBe(
      '<users/PLOY> ESCALATED · L1 · MuvMi DOWN 15 min, not acknowledged · please acknowledge · Tao FYI',
    );
    const email = renderEmail(
      row(
        'step_fired',
        { ...ctx, asFyi: false },
        { channel: 'email', user_id: 'u-ploy', created_at: '2026-11-04T00:54:01Z' },
      ),
      fired,
      { id: 'u-ploy', email: 'ploy@example.test', display_name: 'Ploy' },
      appUrl,
      thread,
    )!;
    // Sent Wed 07:54; without its due time the email would place it 15 min after Monday's alert.
    expect(email.text).toContain('Already told');
    expect(email.text).not.toContain('1 d 21 h');
    expect(email.text).toContain('15 min (down again 07:44:00)');
    expect(email.text).toContain('Arm — Chat + email Mon 2 Nov 10:00');
  });

  it('the L2 email’s "Already told" gives when each level really went', () => {
    const ceo = { id: 'u-ceo', display_name: 'CEO', google_chat_user_id: 'CEO' };
    const full = {
      ...plan,
      steps: [...plan.steps, { level: 2, delayMin: 30, targets: ['ceo'], channels: ['chat', 'email'] }],
    };
    const atL2: IncidentFacts = {
      ...relapsed,
      state: 'escalated',
      escalation_level: 2,
      escalation_plan: full,
      ladder: { admins: [tao], ceo: [ceo], hours: HOURS },
      incident_events: [
        ...relapsed.incident_events!,
        {
          type: 'step_fired',
          payload: { level: 1, severity: 'down', reminder: false },
          at: '2026-11-04T00:54:00Z',
        },
      ],
    };
    const email = renderEmail(
      row(
        'step_fired',
        { level: 2, severity: 'down', elapsedMin: 30, dueAt: '2026-11-04T01:09:00Z', mentioned: ['u-ceo'] },
        { channel: 'email', user_id: 'u-ceo', created_at: '2026-11-04T01:09:01Z' },
      ),
      atL2,
      { id: 'u-ceo', email: 'ceo@example.test', display_name: 'CEO' },
      appUrl,
      thread,
    )!;
    expect(email.text).toContain('Arm Mon 2 Nov 10:00 · Ploy + Tao 07:54');
    expect(email.text).toContain('30 min (down again 07:44:00)');
  });
});

// S20c (D-067 as amended): an SSL PROBLEM's L1 went Mon 10:00; a keyword took over Tue 14:02 and the
// PROBLEM ladder restarted. The words count from the restart; the old L1 isn't "already told".
describe('render — a restarted PROBLEM ladder (S20c)', () => {
  const problemPlan = {
    severity: 'problem',
    tier: 1,
    reminderMin: 60,
    steps: [
      { level: 0, delayMin: 0, targets: ['owner'], channels: ['chat', 'space', 'email'] },
      { level: 1, delayMin: 60, targets: ['backup'], channels: ['chat', 'email'] },
    ],
  };
  const restarted: IncidentFacts = {
    ...incident,
    severity: 'problem',
    trigger: 'keyword',
    started_at: '2026-09-21T02:00:00Z',
    detected_at: '2026-09-21T02:00:00Z',
    ladder_restarted_at: '2026-09-22T07:02:00Z',
    escalation_plan: problemPlan,
    incident_events: [
      { type: 'detected', payload: {}, at: '2026-09-21T02:00:00Z' },
      {
        type: 'step_fired',
        payload: { level: 1, severity: 'problem', reminder: false },
        at: '2026-09-21T03:00:00Z',
      },
      {
        type: 'new_cause',
        payload: { trigger: 'keyword', was: 'ssl', ladderRestarted: true },
        at: '2026-09-22T07:02:00Z',
      },
    ],
  };

  it('the next level is L1 at 15:02, 60 min after the restart', () => {
    expect(ladderFactsOf(restarted, new Date('2026-09-22T07:02:05Z'))?.next).toMatchObject({
      level: 1,
      at: new Date('2026-09-22T08:02:00Z'),
    });
  });

  it('the L1 email names the owner as told at the restart, not the old L1', () => {
    const email = renderEmail(
      row(
        'step_fired',
        {
          level: 1,
          severity: 'problem',
          elapsedMin: 60,
          dueAt: '2026-09-22T08:02:00Z',
          mentioned: ['u-ploy'],
          restart: '2026-09-22T07:02:00Z',
          asFyi: false,
        },
        { channel: 'email', user_id: 'u-ploy', created_at: '2026-09-22T08:02:01Z' },
      ),
      { ...restarted, state: 'escalated', escalation_level: 1 },
      { id: 'u-ploy', email: 'ploy@example.test', display_name: 'Ploy' },
      appUrl,
      thread,
    )!;
    expect(email.text).toContain('STILL PROBLEM — MuvMi still has a problem — 1 h, no ack');
    // Counted from the restart, saying what took over (message-checker H2).
    expect(email.text).toContain('Problem for: 1 h (new cause 14:02:00 · was SSL expiring)');
    expect(email.text).not.toContain('1 d 6 h');
    // L0 heard of the new cause at the restart; the backup's first L1 (Mon 10:00) isn't counted.
    expect(email.text).toContain('Already told: Arm — Chat + email 14:02\n');
  });

  const ctxL1 = {
    level: 1,
    severity: 'problem',
    elapsedMin: 60,
    dueAt: '2026-09-22T08:02:00Z',
    mentioned: ['u-ploy'],
    restart: '2026-09-22T07:02:00Z',
  };

  it('the new cause cleared since (back to SSL): L1 no longer calls it the new cause', () => {
    const back = { ...restarted, trigger: 'ssl' as const, state: 'escalated' as const, escalation_level: 1 };
    const m = renderChat(row('step_fired', ctxL1), back, appUrl, new Date('2026-09-22T08:02:01Z'))!;
    expect(m.text).not.toContain('(new cause)');
    const email = renderEmail(
      row(
        'step_fired',
        { ...ctxL1, asFyi: false },
        { channel: 'email', user_id: 'u-ploy', created_at: '2026-09-22T08:02:01Z' },
      ),
      back,
      { id: 'u-ploy', email: 'ploy@example.test', display_name: 'Ploy' },
      appUrl,
      thread,
    )!;
    expect(email.text).not.toContain('new cause');
  });

  it('Chat: STILL PROBLEM names the new cause (message-checker M3)', () => {
    const m = renderChat(
      row('step_fired', ctxL1),
      { ...restarted, state: 'escalated', escalation_level: 1 },
      appUrl,
      new Date('2026-09-22T08:02:01Z'),
    )!;
    expect(m.text).toBe(
      '<users/ARM> <users/PLOY> STILL PROBLEM · MuvMi · Keyword (new cause) · 1 h, not acknowledged · Ploy (backup) please take it',
    );
  });

  it('the new cause @mentioned the acker (Tao) at the restart: L1 names Tao as told, not the owner (message-checker H1)', () => {
    const ctx = { ...ctxL1, l0Person: { id: 'u-tao', name: 'Tao', chatUserId: 'TAO' } };
    const m = renderChat(
      row('step_fired', ctx),
      { ...restarted, state: 'escalated', escalation_level: 1 },
      appUrl,
      new Date('2026-09-22T08:02:01Z'),
    )!;
    expect(m.text).toContain('<users/TAO>');
    expect(m.text).not.toContain('<users/ARM>');
    const email = renderEmail(
      row(
        'step_fired',
        { ...ctx, asFyi: false },
        { channel: 'email', user_id: 'u-ploy', created_at: '2026-09-22T08:02:01Z' },
      ),
      { ...restarted, state: 'escalated', escalation_level: 1 },
      { id: 'u-ploy', email: 'ploy@example.test', display_name: 'Ploy' },
      appUrl,
      thread,
    )!;
    expect(email.text).toContain('Tao hasn’t acknowledged.');
    expect(email.text).toContain('Already told: Tao — Chat + email 14:02\n');
  });
});
