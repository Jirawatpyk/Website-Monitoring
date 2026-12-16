import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clientRows } from '../model';
import { ClientsSection } from './clients-section';

const actions = vi.hoisted(() => ({ setReportSettings: vi.fn() }));
const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock('../actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/settings/organisation' }));

const ACME = '00000000-0000-4000-8000-0000000000c1';
const rows = clientRows([
  {
    id: ACME,
    name: 'Acme',
    internal: false,
    amName: 'Bua',
    language: 'en',
    sites: ['Acme'],
    delivery: 'am',
    contacts: [],
  },
  {
    id: '00000000-0000-4000-8000-0000000000c2',
    name: 'Internal',
    internal: true,
    amName: null,
    language: 'en',
    sites: ['DxT'],
    delivery: 'am',
    contacts: [],
  },
]);
// Wed 9 Dec 2026, Bangkok
const NOW = '2026-12-09T07:00:00.000Z';

beforeEach(() => vi.clearAllMocks());

describe('Clients · Monthly report (S20b, D-083)', () => {
  it('shows the board’s badges; an internal client has no Edit', () => {
    render(<ClientsSection rows={rows} now={NOW} />);
    // The desktop table (the phone list shows the badge too, and no internal one).
    expect(screen.getAllByText('Draft, AM sends')).toHaveLength(2);
    expect(screen.getAllByText('Internal — none')).toHaveLength(1);
    expect(screen.getByText('No report contacts')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit report settings for Acme' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit report settings for Internal' })).toBeNull();
  });

  it('on a table under 1024 px (as jsdom draws it) the client’s lines carry the AM, the language and the site count', () => {
    const row = (id: string, name: string, amName: string | null, sites: string[], internal = false) => ({
      id,
      name,
      internal,
      amName,
      language: 'th' as const,
      sites,
      delivery: 'am' as const,
      contacts: [],
    });
    render(
      <ClientsSection
        rows={clientRows([
          row('c1', 'Acme', 'Bua', ['Acme shop', 'Acme blog']),
          row('c2', 'New client', null, []),
          row('c3', 'Internal', null, ['DxT'], true),
        ])}
        now={NOW}
      />,
    );
    // the table comes before the phone list
    const cell = (name: string) => screen.getAllByText(name)[0]!.parentElement!;
    expect(cell('Acme')).toHaveTextContent('Acme2 sites · Acme shop, Acme blogAM Bua · TH');
    expect(cell('New client')).toHaveTextContent('New clientNo sites yetNo AM · TH');
    expect(cell('Internal')).toHaveTextContent(/^InternalDxT$/);
    expect(screen.queryByText(/AM No AM/)).toBeNull();
  });

  it('automatic needs a contact and a note, says from which month, saves, then focus moves to the result', async () => {
    actions.setReportSettings.mockResolvedValue({ ok: true });
    render(<ClientsSection rows={rows} now={NOW} />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit report settings for Acme' }));
    const dialog = await screen.findByRole('dialog');

    await userEvent.selectOptions(within(dialog).getAllByRole('combobox', { hidden: true })[0]!, 'auto');
    expect(
      within(dialog).getByText(
        'From the December 2026 report, it goes out by itself at 09:00 on Fri 1 Jan. Earlier months are never sent automatically.',
      ),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save and log' }));
    expect(
      within(dialog).getByText('Add a report contact before sending automatically.'),
    ).toBeInTheDocument();
    expect(actions.setReportSettings).not.toHaveBeenCalled();

    await userEvent.type(
      within(dialog).getByLabelText(/Report contacts/),
      ' Ops@Acme.test{enter}cto@acme.test',
    );
    await userEvent.type(within(dialog).getByLabelText(/Change note/), 'Signed contract');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save and log' }));
    expect(actions.setReportSettings).toHaveBeenCalledWith({
      clientId: ACME,
      delivery: 'auto',
      language: 'en',
      emails: ['ops@acme.test', 'cto@acme.test'],
      note: 'Signed contract',
    });
    const status = await screen.findByText('Saved Acme’s report settings · logged');
    await waitFor(() => expect(status).toHaveFocus());
    expect(router.refresh).toHaveBeenCalled();
    // types two fields key by key: slow under coverage instrumentation
  }, 20_000);

  it('shows the refusal and keeps the dialog open', async () => {
    actions.setReportSettings.mockResolvedValue({ ok: false, message: 'Internal clients get no report.' });
    render(<ClientsSection rows={rows} now={NOW} />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit report settings for Acme' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Change note/), 'x');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save and log' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Internal clients get no report.');
  });
});
