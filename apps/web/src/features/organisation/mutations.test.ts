import { describe, expect, it, vi } from 'vitest';
import {
  addHoliday,
  addPhrase,
  checkPhrase,
  removeHoliday,
  removePhrase,
  renameHoliday,
  saveHours,
  setReportSettings,
  setStatusPage,
  setWeekly,
  type OrganisationDeps,
} from './mutations';

const UID = '00000000-0000-4000-8000-0000000000a1';

describe('setWeekly (D-080)', () => {
  it('sends the person, the direction and the note', async () => {
    const { deps, rpc } = db();
    expect(await setWeekly({ userId: UID, on: true, note: ' Group company ' }, deps)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('set_weekly_summary', {
      p_user_id: UID,
      p_on: true,
      p_note: 'Group company',
    });
  });

  it('refuses an empty note before the database', async () => {
    const { deps, rpc } = db();
    expect(await setWeekly({ userId: UID, on: false, note: '  ' }, deps)).toEqual({
      ok: false,
      message: 'Add a short note — it goes in the audit log with the change.',
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: '42501', message: 'x' }, 'Only an Admin can change who gets the weekly summary.'],
    [{ code: 'P0002', message: 'x' }, 'That person doesn’t have access any more.'],
    [
      { code: '22023', hint: 'note_too_long', message: 'Keep the note under 500 characters' },
      'Keep the note under 500 characters.',
    ],
    [{ code: 'PGRST202', message: 'x' }, 'The list can’t be changed for a minute — try again shortly.'],
    [{ code: '08006', message: 'x' }, 'Couldn’t save. Check your connection and try again.'],
  ])('words a refusal %#', async (error, message) => {
    const { deps } = db(error);
    expect(await setWeekly({ userId: UID, on: true, note: 'n' }, deps)).toEqual({ ok: false, message });
  });
});

describe('setReportSettings (S20b, D-083)', () => {
  const input = {
    clientId: UID,
    delivery: 'auto' as const,
    language: 'th' as const,
    emails: ['ops@acme.test'],
    note: ' Signed ',
  };

  it('sends the delivery, language, contacts and note', async () => {
    const { deps, rpc } = db();
    expect(await setReportSettings(input, deps)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('set_client_report_settings', {
      p_client_id: UID,
      p_delivery: 'auto',
      p_language: 'th',
      p_emails: ['ops@acme.test'],
      p_note: 'Signed',
    });
  });

  it.each([
    [{ ...input, emails: [] }, 'Add a report contact before sending automatically.'],
    [{ ...input, emails: ['nope'] }, 'That isn’t an email address: nope'],
    [
      { ...input, emails: ['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test', 'e@x.test', 'f@x.test'] },
      'A client can have up to 5 report contacts.',
    ],
    [{ ...input, note: ' ' }, 'Add a short note — it goes in the audit log with the change.'],
  ])('refuses before the database %#', async (bad, message) => {
    const { deps, rpc } = db();
    expect(await setReportSettings(bad, deps)).toEqual({ ok: false, message });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: '42501', message: 'x' }, 'Only an Admin can change who gets client reports.'],
    [{ code: 'P0002', message: 'x' }, 'That client no longer exists — reload the page.'],
    [
      { code: '22023', hint: 'internal_client', message: 'Internal clients get no report' },
      'Internal clients get no report.',
    ],
    [
      { code: 'PGRST202', message: 'x' },
      'Report settings can’t be changed for a minute — try again shortly.',
    ],
    [{ code: '08006', message: 'x' }, 'Couldn’t save. Check your connection and try again.'],
  ])('words a refusal %#', async (error, message) => {
    const { deps } = db(error);
    expect(await setReportSettings(input, deps)).toEqual({ ok: false, message });
  });
});

describe('setStatusPage (S21, D-084)', () => {
  it('sends the address trimmed and lower-cased', async () => {
    const { deps, rpc } = db();
    expect(await setStatusPage({ clientId: UID, slug: ' Acme-Shop ' }, deps)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('set_client_status_page', { p_client_id: UID, p_slug: 'acme-shop' });
  });

  it('an empty address takes the page down', async () => {
    const { deps, rpc } = db();
    expect(await setStatusPage({ clientId: UID, slug: '' }, deps)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('set_client_status_page', { p_client_id: UID, p_slug: '' });
  });

  it.each(['ab', 'acme--shop', 'acme shop', 'x'.repeat(41)])(
    'refuses %s before the database',
    async (slug) => {
      const { deps, rpc } = db();
      expect(await setStatusPage({ clientId: UID, slug }, deps)).toEqual({
        ok: false,
        message: 'Use 3–40 lower-case letters, digits and single hyphens, like acme-shop.',
      });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ code: '42501', message: 'x' }, 'Only an Admin can set up a client status page.'],
    [{ code: 'P0002', message: 'x' }, 'That client no longer exists — reload the page.'],
    [
      { code: '23505', hint: 'slug_taken', message: 'Another client already uses that address' },
      'Another client already uses that address.',
    ],
    [
      { code: '22023', hint: 'internal_client', message: 'Internal clients get no status page' },
      'Internal clients get no status page.',
    ],
    [
      { code: '22023', hint: 'bad_slug', message: 'Use … like an-example' },
      'Use 3–40 lower-case letters, digits and single hyphens, like acme-shop.',
    ],
    [{ code: 'PGRST202', message: 'x' }, 'Status pages can’t be set up for a minute — try again shortly.'],
    [{ code: '08006', message: 'x' }, 'Couldn’t save. Check your connection and try again.'],
  ])('words a refusal %#', async (error, message) => {
    const { deps } = db(error);
    expect(await setStatusPage({ clientId: UID, slug: 'acme' }, deps)).toEqual({ ok: false, message });
  });
});

function db(error: { code?: string; hint?: string; message: string; details?: string } | null = null) {
  const rpc = vi.fn().mockResolvedValue({ data: null, error });
  return { deps: { db: { rpc } } as unknown as OrganisationDeps, rpc };
}

describe('saveHours (S17, D-069)', () => {
  it('sends the board’s choices as SQL’s days and times, with the trimmed note', async () => {
    const { deps, rpc } = db();
    expect(
      await saveHours({ days: 'Mon–Sat', from: '08:30', to: '17:30', note: ' Office opens earlier ' }, deps),
    ).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('save_response_hours', {
      p_start: '08:30',
      p_end: '17:30',
      p_days: [1, 2, 3, 4, 5, 6],
      p_note: 'Office opens earlier',
    });
  });

  it('refuses without a note, backwards hours or an off-grid time before the database', async () => {
    const { deps, rpc } = db();
    expect(await saveHours({ days: 'Mon–Fri', from: '09:00', to: '18:00', note: ' ' }, deps)).toEqual({
      ok: false,
      message: 'Add a short note — it goes in the audit log with the change',
    });
    expect(await saveHours({ days: 'Mon–Fri', from: '18:00', to: '09:00', note: 'n' }, deps)).toEqual({
      ok: false,
      message: '“To” must be after “From”',
    });
    expect((await saveHours({ days: 'Mon–Fri', from: '09:15', to: '18:00', note: 'n' }, deps)).ok).toBe(
      false,
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it('words what the SQL refused', async () => {
    expect(
      await saveHours(
        { days: 'Mon–Fri', from: '09:00', to: '18:00', note: 'n' },
        db({ code: '42501', message: 'Only an Admin can change the response hours' }).deps,
      ),
    ).toEqual({ ok: false, message: 'Only an Admin can change the response hours.' });
    expect(
      await saveHours(
        { days: 'Mon–Fri', from: '09:00', to: '18:00', note: 'n' },
        db({ code: '22023', hint: 'hours_order', message: '“To” must be after “From”' }).deps,
      ),
    ).toEqual({ ok: false, message: '“To” must be after “From”' });
    expect(
      await saveHours(
        { days: 'Mon–Fri', from: '09:00', to: '18:00', note: 'n' },
        db({ message: 'timeout' }).deps,
      ),
    ).toEqual({ ok: false, message: 'Couldn’t save. Check your connection and try again.' });
  });
});

describe('company holidays (S17 PR 3a)', () => {
  const ID = '00000000-0000-4000-8000-000000000002';
  it('add sends the day, the trimmed name and the kind', async () => {
    const { deps, rpc } = db();
    expect(await addHoliday({ day: '2026-12-30', name: ' Year-end ', kind: 'company' }, deps)).toEqual({
      ok: true,
    });
    expect(rpc).toHaveBeenCalledWith('add_company_holiday', {
      p_day: '2026-12-30',
      p_name: 'Year-end',
      p_kind: 'company',
    });
  });

  it('a taken day names the holiday it already is', async () => {
    const taken = db({
      code: '23505',
      hint: 'holiday_taken',
      message: 'That day is already a holiday',
      details: 'Father’s Day (substitute)',
    });
    expect(await addHoliday({ day: '2026-12-07', name: 'Outing', kind: 'company' }, taken.deps)).toEqual({
      ok: false,
      message: 'Mon 7 Dec is already Father’s Day (substitute).',
    });
  });

  it('SQL refusals in words; a Responder; the minutes before the migration; anything else', async () => {
    const past = db({ code: '22023', hint: 'holiday_past', message: 'Past days can’t be changed' });
    expect(await renameHoliday({ id: ID, name: 'x' }, past.deps)).toEqual({
      ok: false,
      message: 'Past days can’t be changed.',
    });
    const responder = db({ code: '42501', message: 'nope' });
    expect(await removeHoliday(ID, responder.deps)).toEqual({
      ok: false,
      message: 'Only an Admin can change the company holidays.',
    });
    const lag = db({ code: 'PGRST202', message: 'Could not find the function' });
    expect(await removeHoliday(ID, lag.deps)).toEqual({
      ok: false,
      message: 'Holidays can’t be changed for a minute — try again shortly.',
    });
    const other = db({ code: '57014', message: 'timeout' });
    expect(await removeHoliday(ID, other.deps)).toEqual({
      ok: false,
      message: 'Couldn’t save. Check your connection and try again.',
    });
  });

  it('refuses a bad id or an empty name before the database', async () => {
    const { deps, rpc } = db();
    expect(await removeHoliday('not-an-id', deps)).toEqual({
      ok: false,
      message: 'That holiday is gone — reload the page.',
    });
    expect(await renameHoliday({ id: ID, name: '  ' }, deps)).toEqual({
      ok: false,
      message: 'Give the day a name.',
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('shared forbidden words (S17 PR 3c)', () => {
  const PID = '00000000-0000-4000-8000-000000000009';
  const add = {
    group: 'gambling_th' as const,
    phrase: 'สล็อตเว็บตรง แตกง่าย',
    note: 'Seen on a client site',
  };

  it('adds through the audited function with the note', async () => {
    const { deps, rpc } = db();
    expect(await addPhrase(add, deps)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('add_forbidden_phrase', {
      p_group: 'gambling_th',
      p_phrase: 'สล็อตเว็บตรง แตกง่าย',
      p_note: 'Seen on a client site',
    });
  });

  it.each([
    [{ code: '42501', message: 'x' }, 'Only an Admin can change the shared forbidden words.'],
    [{ code: '22023', hint: 'phrase_short', message: 'x' }, /a single short word is refused/],
    [{ code: '23505', hint: 'phrase_taken', message: 'x' }, 'Already in the list.'],
    [{ code: '23505', message: 'duplicate key' }, 'Already in the list.'],
    [
      { code: '22023', hint: 'phrase_found', message: 'x', details: 'MuvMi' },
      'Found on MuvMi’s home page — change the phrase and check again.',
    ],
    [
      { code: '22023', hint: 'phrases_full', message: 'The list holds at most 300 phrases' },
      'The list holds at most 300 phrases.',
    ],
    [
      { code: '22023', hint: 'group_last', message: 'A group keeps at least one phrase' },
      'A group keeps at least one phrase.',
    ],
    [
      { code: 'PGRST202', message: 'x' },
      'Forbidden words can’t be changed for a minute — try again shortly.',
    ],
    [{ code: '57014', message: 'timeout' }, 'Couldn’t save. Check your connection and try again.'],
  ])('a refusal %o reads as words', async (error, words) => {
    const r = await addPhrase(add, db(error).deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(words);
  });

  it('refuses a missing note or a bad id before the database', async () => {
    const { deps, rpc } = db();
    expect(await addPhrase({ ...add, note: ' ' }, deps)).toEqual({
      ok: false,
      message: 'Add a short note — it goes in the audit log with the change.',
    });
    expect(await removePhrase({ id: 'nope', note: 'n' }, deps)).toMatchObject({ ok: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('removes with the note', async () => {
    const { deps, rpc } = db();
    expect(await removePhrase({ id: PID, note: 'Added by mistake' }, deps)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('remove_forbidden_phrase', { p_id: PID, p_note: 'Added by mistake' });
  });

  it('check reads the counts and hits; a bad answer or a refusal says so', async () => {
    const answer = { sites: 2, checked: 1, unchecked: ['B'], found: 0, hits: [] };
    const ok = {
      deps: {
        db: { rpc: vi.fn().mockResolvedValue({ data: answer, error: null }) },
      } as unknown as OrganisationDeps,
    };
    expect(await checkPhrase('slot vip room', ok.deps)).toEqual({ ok: true, check: answer });
    const odd = {
      deps: {
        db: { rpc: vi.fn().mockResolvedValue({ data: { sites: 'x' }, error: null }) },
      } as unknown as OrganisationDeps,
    };
    expect(await checkPhrase('slot vip room', odd.deps)).toEqual({
      ok: false,
      message: 'Couldn’t check. Try again.',
    });
    expect(await checkPhrase('slot vip room', db({ code: '42501', message: 'x' }).deps)).toEqual({
      ok: false,
      message: 'Only an Admin can check a forbidden phrase.',
    });
    expect(await checkPhrase('slot vip room', db({ code: 'PGRST202', message: 'x' }).deps)).toEqual({
      ok: false,
      message: 'Phrases can’t be checked for a minute — try again shortly.',
    });
    expect(await checkPhrase('slot vip room', db({ code: '57014', message: 't' }).deps)).toEqual({
      ok: false,
      message: 'Couldn’t check. Check your connection and try again.',
    });
  });
});
