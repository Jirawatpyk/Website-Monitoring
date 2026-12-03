import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerClient } from '@/lib/supabase/server';
import { loadHolidays, loadWeeklyRecipients } from './queries';

type Result = { data: unknown; error: { code: string; message: string } | null };

/** A `from(…).select(cols).gte(…).order(…)` chain answering per selected column list. */
function fakeDb(answer: (cols: string) => Result) {
  const selects: string[] = [];
  const from = vi.fn(() => ({
    select: (cols: string) => {
      selects.push(cols);
      const chain = { gte: () => chain, order: () => Promise.resolve(answer(cols)) };
      return chain;
    },
  }));
  return { db: { from } as unknown as Pick<ServerClient, 'from'>, selects };
}

const NOW = new Date('2026-09-25T03:08:00Z');
const ROW = { id: 'a', day: '2026-12-30', name: 'Year-end' };

afterEach(() => vi.restoreAllMocks());

describe('loadHolidays (S17 PR 3a)', () => {
  it('reads the kind', async () => {
    const { db } = fakeDb(() => ({ data: [{ ...ROW, kind: 'company' }], error: null }));
    expect(await loadHolidays(db, NOW)).toEqual([{ ...ROW, kind: 'company' }]);
  });

  it('before migrate-production adds the column (42703), lists them as public holidays and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, selects } = fakeDb((cols) =>
      cols.includes('kind')
        ? { data: null, error: { code: '42703', message: 'column company_holidays.kind does not exist' } }
        : { data: [ROW], error: null },
    );
    expect(await loadHolidays(db, NOW)).toEqual([{ ...ROW, kind: 'public' }]);
    expect(selects).toEqual(['id, day, name, kind', 'id, day, name']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('company_holidays_kind_missing'));
  });

  it('any other failure is a real one: no fallback (holidays)', async () => {
    const { db, selects } = fakeDb(() => ({ data: null, error: { code: '57014', message: 'timeout' } }));
    await expect(loadHolidays(db, NOW)).rejects.toThrow('company_holidays: timeout');
    expect(selects).toHaveLength(1);
  });
});

/** `from('profiles').select(cols).eq(…)` answering per column list; clients: the AM ids. */
function fakePeople(
  answer: (cols: string) => Result,
  ams: Result = { data: [{ am_user_id: 'u3' }], error: null },
) {
  const selects: string[] = [];
  const from = vi.fn((table: string) => ({
    select: (cols: string) => {
      if (table === 'clients') return { not: () => Promise.resolve(ams) };
      selects.push(cols);
      return { eq: () => Promise.resolve(answer(cols)) };
    },
  }));
  return { db: { from } as unknown as Pick<ServerClient, 'from'>, selects };
}

const PERSON = { id: 'u1', display_name: 'Ceo', role: 'stakeholder' };

describe('loadWeeklyRecipients (D-080)', () => {
  it('reads the flag and the AMs; a client login is never listed', async () => {
    const { db } = fakePeople(() => ({
      data: [
        PERSON,
        { id: 'u2', display_name: 'Neung', role: 'viewer', gets_weekly_summary: true },
        { id: 'u3', display_name: 'Am', role: 'stakeholder', gets_weekly_summary: false },
        { id: 'u4', display_name: 'Client', role: 'client', gets_weekly_summary: false },
      ],
      error: null,
    }));
    const r = await loadWeeklyRecipients(db);
    expect(r?.ready).toBe(true);
    expect(r?.ceo.map((p) => p.name)).toEqual(['Ceo']);
    expect(r?.added.map((p) => p.name)).toEqual(['Neung']);
    expect(r?.others.map((p) => p.name)).toEqual(['Am']);
  });

  it('before migrate-production adds the flag (42703), the CEO rule with Add waiting', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, selects } = fakePeople((cols) =>
      cols.includes('gets_weekly_summary')
        ? { data: null, error: { code: '42703', message: 'no column' } }
        : { data: [PERSON], error: null },
    );
    const r = await loadWeeklyRecipients(db);
    expect(r).toMatchObject({ ready: false, ceo: [{ name: 'Ceo' }] });
    expect(selects).toEqual(['id, display_name, role, gets_weekly_summary', 'id, display_name, role']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('weekly_recipients_flag_missing'));
  });

  it('another failure leaves the section saying so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, selects } = fakePeople(() => ({ data: null, error: { code: '57014', message: 'timeout' } }));
    expect(await loadWeeklyRecipients(db)).toBeNull();
    expect(selects).toHaveLength(1);
    const ams = fakePeople(() => ({ data: [PERSON], error: null }), {
      data: null,
      error: { code: '57014', message: 'x' },
    });
    expect(await loadWeeklyRecipients(ams.db)).toBeNull();
  });
});
