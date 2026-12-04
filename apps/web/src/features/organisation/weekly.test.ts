import { describe, expect, it } from 'vitest';
import { addressingLine, fieldOf, recipientsLine, weeklyRecipientsOf } from './weekly';

const P = (id: string, display_name: string, role: string, gets_weekly_summary = false) => ({
  id,
  display_name,
  role,
  gets_weekly_summary,
});

describe('weeklyRecipientsOf (D-080)', () => {
  it('splits the CEO rule, the added people and the rest, each by name', () => {
    const r = weeklyRecipientsOf(
      [
        P('u4', 'Zed', 'viewer'),
        P('u1', 'Ceo', 'stakeholder'),
        P('u2', 'Am', 'stakeholder', true), // a client's AM: not the CEO rule, but added
        P('u3', 'Neung', 'admin', true),
        P('u5', 'Arm', 'responder'),
      ],
      new Set(['u2']),
      true,
    );
    expect(r.ceo.map((p) => p.name)).toEqual(['Ceo']);
    expect(r.added.map((p) => [p.name, p.role])).toEqual([
      ['Am', 'Stakeholder'],
      ['Neung', 'Admin'],
    ]);
    expect(r.others.map((p) => p.name)).toEqual(['Arm', 'Zed']);
    expect(r.ready).toBe(true);
    expect(recipientsLine(r)).toBe('3 people get it by email');
  });

  it('a flagged person the CEO rule also covers stays removable, marked; a client login never shows', () => {
    const r = weeklyRecipientsOf(
      [P('u1', 'Ceo', 'stakeholder', true), P('u9', 'Client', 'client')],
      new Set(),
      true,
    );
    expect(r.ceo).toEqual([]);
    expect(r.added).toEqual([{ id: 'u1', name: 'Ceo', role: 'Stakeholder', alsoCeo: true }]);
    expect(r.others).toEqual([]);
  });

  it('the CEO is on Cc once someone is added, else on To; the one-email line needs two people (D-081)', () => {
    const both = weeklyRecipientsOf(
      [P('u1', 'Ceo', 'stakeholder'), P('u2', 'Vee', 'admin', true)],
      new Set(),
      true,
    );
    expect(fieldOf(both, 'ceo')).toBe('Cc');
    expect(fieldOf(both, 'added')).toBe('To');
    expect(addressingLine(both)).toBe('One email each Monday 09:00 — everyone on it sees who else got it.');
    const ceoOnly = weeklyRecipientsOf([P('u1', 'Ceo', 'stakeholder')], new Set(), true);
    expect(fieldOf(ceoOnly, 'ceo')).toBe('To');
    expect(addressingLine(ceoOnly)).toBeNull();
  });

  it('counts one and none', () => {
    const one = weeklyRecipientsOf([P('u1', 'Ceo', 'stakeholder')], new Set(), false);
    expect(recipientsLine(one)).toBe('1 person gets it by email');
    expect(recipientsLine(weeklyRecipientsOf([], new Set(), true))).toBe('Nobody gets it by email yet');
  });
});
