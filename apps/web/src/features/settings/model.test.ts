import { describe, expect, it } from 'vitest';
import {
  blockedBy,
  ceos,
  changeBlockedWhy,
  changeDialogText,
  gainsLoses,
  managementBlockedWhy,
  ceoStepsLine,
  managementDialog,
  managementFact,
  managementRoleBox,
  missingPicks,
  oncallOf,
  reassignPayload,
  roleRows,
  usageOf,
  usageSummary,
  type UsersData,
} from './model';

// Fri 25 Sep 2026 10:08 Bangkok (the boards' "now").
const NOW = new Date('2026-09-25T03:08:00Z');
const day = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

/** The Users board's people, cut down: Nok owns realme.link, backs up Fuji Links, is on call next. */
function data(over: Partial<UsersData> = {}): UsersData {
  return {
    viewerId: 'tao',
    people: [
      { id: 'tao', name: 'Tao', email: 'tao@x', role: 'admin', chatLinked: true, lastActive: null },
      { id: 'arm', name: 'Arm', email: 'arm@x', role: 'responder', chatLinked: true, lastActive: null },
      { id: 'ploy', name: 'Ploy', email: 'ploy@x', role: 'responder', chatLinked: true, lastActive: null },
      { id: 'nok', name: 'Nok', email: 'nok@x', role: 'responder', chatLinked: true, lastActive: null },
      { id: 'thee', name: 'Thee', email: 'thee@x', role: 'stakeholder', chatLinked: true, lastActive: null },
      { id: 'ceo', name: 'CEO', email: 'ceo@x', role: 'stakeholder', chatLinked: true, lastActive: null },
      { id: 'mint', name: 'Mint', email: 'mint@x', role: 'viewer', chatLinked: false, lastActive: null },
    ],
    invites: [],
    sites: [
      { id: 's1', name: 'realme.link', live: true, ownerId: 'nok', backupId: 'arm' },
      { id: 's2', name: 'Fuji Links', live: true, ownerId: 'ploy', backupId: 'nok' },
    ],
    clients: [{ id: 'c1', name: 'realme', amId: 'thee' }],
    rotation: ['ploy', 'nok'],
    shifts: [
      { id: 'w1', userId: 'ploy', startsAt: day(-4), endsAt: day(3) },
      { id: 'w2', userId: 'nok', startsAt: day(3), endsAt: day(10) },
    ],
    swaps: [{ id: 'x1', requesterId: 'ploy', counterpartId: 'nok' }],
    acks: [],
    ...over,
  };
}

describe('Management (D-078, spec §43.3–5)', () => {
  const vee = {
    id: 'vee',
    name: 'Vee',
    email: 'vee@x',
    role: 'admin' as const,
    chatLinked: true,
    lastActive: null,
  };
  const people = (more: UsersData['people']) => [...data().people, ...more];

  it('who may carry it: an Admin with a Chat id; removing is never blocked here', () => {
    const p = data().people;
    expect(managementBlockedWhy(p.find((x) => x.id === 'arm')!)).toBe('Only Admins can be Management');
    expect(managementBlockedWhy({ ...vee, chatLinked: false })).toBe(
      'Add a Google Chat id first — Management is @mentioned.',
    );
    expect(managementBlockedWhy(vee)).toBeNull();
    expect(managementBlockedWhy({ ...vee, role: 'responder', management: true })).toBeNull();
  });

  it.each([
    [
      'no step uses it yet',
      false,
      vee,
      [],
      /^No escalation step goes to Management yet — they get no step as Management until/,
    ],
    ['set, with Tao still outside Management', true, vee, [], /^Gets the L2 step on Tier 1 DOWN/],
  ])('set · %s', (_, used, who, extra, first) => {
    const w = managementDialog(
      data({ managementUsed: used, emailOn: true, people: people([who, ...extra]) }),
      who,
    );
    expect(w.title).toBe('Set Vee as Management?');
    expect(w.rows[0]!.text).toMatch(first);
    // D-078 (3b): from the next step; the email promise sits in the description
    // The Admin token changes at once either way (D-078 3a), so the description is the same.
    expect(w.description).toBe(
      'Takes effect from the next escalation step that fires. Vee stays an Admin and gets an email saying what changed.',
    );
    void used;
    expect(w.placeholder).not.toMatch(/Bua|Vee|Tao/);
  });

  it('set the last Admin outside Management: warns L1 then tells no Admin (allowed)', () => {
    const d = data({
      managementUsed: true,
      people: people([vee]).map((p) => (p.id === 'tao' ? { ...p, management: true } : p)),
    });
    expect(managementDialog(d, vee).rows.map((r) => r.text)).toContain(
      'Every active Admin would then be Management, so L1 tells only the backup — no Admin.',
    );
  });

  it('remove: back at L1, and who L2 still goes to', () => {
    const d = data({
      managementUsed: true,
      people: people([{ ...vee, management: true }]).map((p) =>
        p.id === 'tao' ? { ...p, management: true } : p,
      ),
    });
    const w = managementDialog(d, { ...vee, management: true });
    expect(w.title).toBe('Remove Vee from Management?');
    expect(w.rows).toEqual([
      { icon: 'minus', text: 'No longer gets the L2 step on Tier 1 DOWN.' },
      { icon: 'plus', text: 'Told again as an Admin on every escalation step.' },
      { icon: 'info', text: 'L2 still goes to Tao.' },
    ]);
    expect(w.refuse).toBeNull();
    expect(w.refuseOpensEscalation).toBe(false);
    expect(w.done).toBe('Vee left Management · Tier 1 DOWN L2 now goes to Tao · logged');
  });

  it('the tag leaves the Admin steps at once, even before a step names Management (D-078 3a)', () => {
    const d = data({ managementUsed: false, people: people([vee]) });
    expect(managementDialog(d, vee).rows.map((r) => r.text)).toContain(
      'No longer told as an Admin on any escalation step.',
    );
    const back = managementDialog(
      data({ managementUsed: false, people: people([{ ...vee, management: true }]) }),
      { ...vee, management: true },
    );
    expect(back.rows).toEqual([{ icon: 'plus', text: 'Told again as an Admin on every escalation step.' }]);
  });

  it('every Admin would be Management: L1 and Tier 2–3 warnings, allowed (D-078 3f)', () => {
    const d = data({ people: people([vee]).map((p) => (p.id === 'tao' ? { ...p, management: true } : p)) });
    const warn = managementDialog(d, vee).rows.filter((r) => r.icon === 'warn');
    expect(warn.map((r) => r.text)).toEqual([
      'Every active Admin would then be Management, so L1 tells only the backup — no Admin.',
      'Tier 2–3 Admin steps would then tell no Admin.',
    ]);
  });

  it('an open incident’s plan still names Management: the last one stays (spec-check M1)', () => {
    const mgVee = { ...vee, management: true };
    const d = data({ managementUsed: false, managementOpen: true, people: people([mgVee]) });
    // Escalation can't fix an open incident's plan: Close only (spec re-check M3).
    expect(managementDialog(d, mgVee).refuseOpensEscalation).toBe(false);
    expect(managementDialog(d, mgVee).refuse).toBe(
      'Can’t remove: an open incident still asks Management at L2 and Vee is the last one. Try again once it’s resolved, or set someone else as Management.',
    );
    expect(managementRoleBox(d, mgVee, true, 'viewer')).toMatchObject({
      blocks: true,
      lines: [expect.stringMatching(/^Can’t deactivate: an open incident still asks Management/)],
    });
  });

  it('remove the last one while a step uses it: only the refusal (§43.5)', () => {
    const d = data({ managementUsed: true, people: people([{ ...vee, management: true }]) });
    const w = managementDialog(d, { ...vee, management: true });
    expect(w.refuse).toBe(
      'Can’t remove: Tier 1 DOWN L2 goes to Management and Vee is the last one. Change the L2 step on Escalation first, or set someone else as Management.',
    );
    expect(w.rows).toEqual([]);
    expect(w.description).toBeUndefined();
    // Nothing uses the token yet: removing the last one is fine.
    expect(managementDialog({ ...d, managementUsed: false }, { ...vee, management: true }).refuse).toBeNull();
  });

  it('the role dialog box: the tag goes with the role; the last one blocks (§43.5)', () => {
    const mgVee = { ...vee, management: true };
    const tagged = (more: UsersData['people'], used = true) =>
      data({ managementUsed: used, people: people([mgVee, ...more]) });
    expect(managementRoleBox(tagged([]), mgVee, false, 'admin')).toBeNull();
    expect(managementRoleBox(tagged([]), vee, true, 'viewer')).toBeNull();
    expect(managementRoleBox(tagged([], false), mgVee, false, 'responder')).toEqual({
      title: 'Vee will also leave Management.',
      lines: [],
      blocks: false,
    });
    const pim = { ...vee, id: 'pim', name: 'Pim', management: true };
    expect(managementRoleBox(tagged([pim]), mgVee, true, 'viewer')).toEqual({
      title: 'Vee will also leave Management.',
      lines: ['Tier 1 DOWN L2 still goes to Pim.'],
      blocks: false,
    });
    expect(managementRoleBox(tagged([]), mgVee, true, 'viewer')).toMatchObject({
      blocks: true,
      lines: [
        expect.stringMatching(
          /^Can’t deactivate: Tier 1 DOWN L2 goes to Management and Vee is the last one./,
        ),
      ],
    });
    expect(managementRoleBox(tagged([]), mgVee, false, 'responder')?.lines[0]).toMatch(
      /^Can’t change the role:/,
    );
  });

  it('the Management step’s level and delay come from the policy, not the board’s L2 / +30', () => {
    const mgVee = { ...vee, management: true };
    const pim = { ...vee, id: 'pim', name: 'Pim', management: true };
    const d = data({
      managementUsed: true,
      managementStep: { level: 3, delayMin: 45 },
      people: people([vee, pim]),
    });
    expect(managementDialog(d, vee).rows[0]).toEqual({
      icon: 'plus',
      text: 'Gets the L3 step on Tier 1 DOWN (+45 min, @mentioned in Chat + email).',
    });
    expect(managementDialog(d, vee).done).toBe('Vee is now Management · gets Tier 1 DOWN L3 · logged');
    const both = data({ ...d, people: people([mgVee, pim]) });
    expect(managementRoleBox(both, mgVee, true, 'viewer')?.lines).toEqual([
      'Tier 1 DOWN L3 still goes to Pim.',
    ]);
    expect(managementFact(d)).toBe('Gets the L3 step on Tier 1 DOWN');
  });

  it('the CEO’s steps come from the Tier 1 policy (§43.1)', () => {
    const l3 = { level: 3, delayMin: 60, targets: ['ceo', 'site_am'], fyi: true };
    expect(ceoStepsLine([{ level: 1, delayMin: 15, targets: ['backup'] }, l3])).toBe(
      'Tier 1 DOWN · L3 FYI (+60 min, also after an ack)',
    );
    expect(ceoStepsLine([{ level: 2, delayMin: 30, targets: ['ceo'] }, l3])).toBe(
      'Tier 1 DOWN · L2 (+30 min) · L3 FYI (+60 min, also after an ack)',
    );
    expect(ceoStepsLine([])).toBeNull();
  });
});

describe('changeDialogText (spec §34, D-013)', () => {
  it('promises the email only when the email provider is on', () => {
    expect(changeDialogText('Nok', false, true)).toBe(
      'Takes effect as soon as you confirm. Nok gets an email saying what changed.',
    );
    expect(changeDialogText('Nok', false, false)).toBe('Takes effect as soon as you confirm.');
    expect(changeDialogText('Bua', true, true)).toMatch(
      /adding them again\. Bua gets an email saying what changed\.$/,
    );
    expect(changeDialogText('Bua', true, false)).not.toMatch(/email/);
  });
});

describe('the role matrix (Users / MUsers)', () => {
  it('one role at a time, with its foot', () => {
    const r = roleRows('responder');
    expect(r.rows).toHaveLength(10);
    expect(r.rows[2]).toEqual({
      label: 'Acknowledge and resolve incidents',
      cell: 'Own sites (owner or backup) + Tier 1 when on call',
    });
    expect(r.foot).toBe('Responder: 7 of 10 allowed. “Own” = only where they are owner, backup or Site AM.');
    expect(roleRows('client').foot).toMatch(/^Client · Phase 3: 2 of 10/);
  });

  it.each([
    [
      'responder',
      'stakeholder',
      // D-083 item 3: a Responder AM sends its clients' reports already
      [],
      // D-062 item 13: own sites → own clients is named too.
      [
        'Acknowledge and resolve incidents',
        'Mark client update / Not needed outside own clients',
        'Maintenance windows and mute',
      ],
    ],
    [
      'responder',
      'admin',
      [
        'Acknowledge and resolve incidents (all sites)',
        'Mark client update / Not needed (all sites)',
        'Maintenance windows and mute (all sites)',
        'Send client reports / edit AM note (all sites)',
        'Approve incident review',
        'Edit sites, monitors and escalation',
        'Manage users and roles',
      ],
      [],
    ],
    [
      'stakeholder',
      'viewer',
      [],
      [
        'Receive alerts and digests',
        'Mark client update / Not needed',
        'Download uptime reports',
        'Send client reports / edit AM note',
      ],
    ],
  ] as const)('%s → %s', (from, to, gains, loses) => {
    expect(gainsLoses(from, to)).toEqual({ gains, loses });
  });

  it('nothing changes for the same role', () => {
    expect(gainsLoses('viewer', 'viewer')).toEqual({ gains: [], loses: [] });
  });
});

describe('usageOf — Used in (§14.9, Done-when 2)', () => {
  it('Nok Responder → Stakeholder: owner, backup and shifts need someone; the rotation and the swap close', () => {
    const items = usageOf(data(), 'nok', 'stakeholder', NOW);
    expect(items.map((i) => [i.key, i.need, !!i.info])).toEqual([
      ['owner', true, false],
      ['backup', true, false],
      ['shifts', true, false],
      ['rotation', false, true],
      ['swaps', false, true],
      ['ceo', false, true],
    ]);
    const owner = items[0]!;
    expect(owner.label).toBe('Owner of 1 site');
    expect(owner.detail).toBe('realme.link · A Stakeholder can’t do this — reassign first');
    // Owner ≠ backup: Arm backs up realme.link, so Arm isn't offered as its owner.
    expect(owner.sites![0]!.hint).toBe('Backup here: Arm');
    expect(owner.sites![0]!.options.map((o) => o.value)).toEqual(['tao', 'ploy']);
    expect(items[1]!.sites![0]!.options.map((o) => o.value)).toEqual(['tao', 'arm']);
    expect(items[5]!.detail).toMatch(/gets no escalation step, only the daily digest/);
    expect(usageSummary(items)).toBe('3 of 3 need a new person');
  });

  it('Nok → Admin: everything stays', () => {
    const items = usageOf(data(), 'nok', 'admin', NOW);
    expect(items.every((i) => !i.need)).toBe(true);
    expect(items[0]!.detail).toBe('realme.link · Stays with Nok — an Admin can still do this');
    expect(usageSummary(items)).toBe('Nothing needs reassigning');
  });

  it('the AM: fine as a Responder, picked for every client on deactivate', () => {
    expect(usageOf(data(), 'thee', 'responder', NOW)[0]).toMatchObject({ key: 'am', need: false });
    const am = usageOf(data(), 'thee', 'deactivated', NOW)[0]!;
    expect(am).toMatchObject({ key: 'am', need: true, detail: 'realme · Reassign before deactivating' });
    // An AM can be an Admin, Responder or Stakeholder (D-062), never the person or a Viewer.
    expect(am.pick!.options.map((o) => o.value)).toEqual(['tao', 'arm', 'ploy', 'nok', 'ceo']);
  });

  it('the last CEO: warns, never blocks (D-062 item 4)', () => {
    expect(ceos(data()).map((p) => p.id)).toEqual(['ceo']);
    const items = usageOf(data(), 'ceo', 'viewer', NOW);
    expect(items).toEqual([expect.objectContaining({ key: 'ceo', warn: true, need: false })]);
    expect(missingPicks(items, {})).toEqual([]);
  });

  it('the rotation’s last person blocks', () => {
    const d = data({ rotation: ['nok'], swaps: [] });
    const items = usageOf(d, 'nok', 'viewer', NOW);
    expect(blockedBy(items).map((i) => i.key)).toEqual(['rotation']);
  });

  it('an owner without a Chat id can’t be picked (D-015)', () => {
    const d = data();
    d.people.find((p) => p.id === 'ploy')!.chatLinked = false;
    const owner = usageOf(d, 'nok', 'viewer', NOW)[0]!;
    expect(owner.sites![0]!.options.map((o) => o.value)).toEqual(['tao']);
  });
});

describe('picks', () => {
  it('missing picks, then the payload the SQL takes', () => {
    const items = usageOf(data(), 'nok', 'stakeholder', NOW);
    expect(missingPicks(items, {})).toEqual(['owner:s1', 'backup:s2', 'shifts']);
    const picks = { 'owner:s1': 'ploy', 'backup:s2': 'arm', shifts: 'arm' };
    expect(missingPicks(items, picks)).toEqual([]);
    expect(reassignPayload(picks)).toEqual({ owners: { s1: 'ploy' }, backups: { s2: 'arm' }, shifts: 'arm' });
    expect(reassignPayload({ am: 'ceo', 'owner:s1': '' })).toEqual({ am: 'ceo' });
  });
});

describe('the table', () => {
  it('on-call: now, next, backstop', () => {
    const d = data();
    expect(oncallOf(d, d.people[2]!, NOW)).toEqual({ text: 'On call now', live: true });
    expect(oncallOf(d, d.people[3]!, NOW)).toEqual({ text: 'Next on call 28 Sep', live: false });
    expect(oncallOf(d, d.people[0]!, NOW)).toEqual({ text: 'Admin backstop', live: false });
    expect(oncallOf(d, d.people[6]!, NOW)).toEqual({ text: '—', live: false });
  });

  it('Change role is off for yourself and the only Admin', () => {
    const d = data();
    expect(changeBlockedWhy(d, d.people[0]!)).toBe('You can’t change your own access — ask another Admin.');
    expect(changeBlockedWhy({ ...d, viewerId: 'arm' }, d.people[0]!)).toBe(
      'They’re the only active Admin — invite another Admin first.',
    );
    expect(changeBlockedWhy(d, d.people[3]!)).toBeNull();
  });
});
