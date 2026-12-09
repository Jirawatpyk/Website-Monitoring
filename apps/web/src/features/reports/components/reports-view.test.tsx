import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReportRow, ReportsPage } from '../page-data';
import { sendView } from '../send-state';
import { ReportsView } from './reports-view';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
const actions = vi.hoisted(() => ({ setScheduledReport: vi.fn() }));
vi.mock('../actions', () => actions);

// S20, boards Reports / MReports (spec §42): sample rows are made up for the test.
const row = (over: Partial<ReportRow> = {}): ReportRow => {
  const status = over.status ?? 'draft';
  return {
    ...base(over),
    // S20b: the signed-in Admin; a draft whose outage has no root cause yet
    send:
      over.send ??
      sendView({
        monthKey: status === 'running' ? '2026-11' : '2026-10',
        running: status === 'running',
        now: new Date('2026-11-22T06:03:00Z'),
        delivery: 'am',
        autoSince: null,
        draft: status === 'not_drafted' ? null : status === 'unreadable' ? 'unreadable' : 'ok',
        needsRootCause: over.needsRootCause ?? true,
        sends: [],
        canAct: true,
        contacts: ['ops@ba.test'],
      }),
  };
};
const base = (over: Partial<ReportRow>): Omit<ReportRow, 'send'> => ({
  clientId: 'c1',
  client: 'Bangkok Airways',
  sites: 2,
  siteNames: ['BA China', 'BA Taiwan'],
  uptime: '99.97%',
  down: '26 min',
  incidents: '2',
  incidentNote: '1 outage, 1 degraded',
  am: 'Bua',
  needsRootCause: true,
  tier1: true,
  status: 'draft',
  delivery: 'am',
  contacts: ['ops@ba.test'],
  version: '2026-11-01T00:00:00.000Z',
  changedNote: null,
  amNote: null,
  ...over,
});

const page = (over: Partial<ReportsPage> = {}): ReportsPage => ({
  month: '2026-10',
  label: 'October 2026',
  running: false,
  closed: '2026-10',
  runningMonth: '2026-11',
  rows: [
    row(),
    row({
      clientId: 'c2',
      client: 'ENEOS',
      tier1: false,
      needsRootCause: false,
      status: 'not_drafted',
      incidents: '0',
      incidentNote: '',
      siteNames: ['ENEOS'],
      sites: 1,
    }),
  ],
  tiles: [
    { label: 'Uptime · Oct 2026', value: '99.98%', caption: '11 client sites · maintenance excluded' },
    { label: 'Downtime', value: '1 h 58 min', caption: 'Outages only, across all clients' },
    { label: 'Incidents', value: '10', caption: '8 outages · 2 degraded' },
  ],
  switches: { daily: true, weekly: true, monthly: true, ready: true },
  ...over,
});

const card = (name: RegExp) => screen.getByRole('button', { name });

describe('ReportsView', () => {
  it('a card opens the sheet with the figures, Open PDF and Send off with its reason; closing returns focus', async () => {
    render(<ReportsView data={page()} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen />);
    const ba = card(
      /^Bangkok Airways, Tier 1, uptime 99\.97%, down 26 min, 2 incidents, report Draft, AM sends, needs root cause/,
    );
    fireEvent.click(ba);
    const sheet = screen.getByRole('dialog');
    expect(sheet).toHaveTextContent('October 2026 · Tier 1 · AM Bua');
    expect(sheet).toHaveTextContent('2 · 1 outage, 1 degraded');
    expect(sheet).toHaveTextContent('BA China, BA Taiwan');
    expect(within(sheet).getByRole('link', { name: /^Open PDF — Bangkok Airways/ })).toHaveAttribute(
      'href',
      '/api/reports/c1/2026-10',
    );
    expect(within(sheet).getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(sheet).toHaveTextContent('Can’t send: an incident still needs a root cause.');
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(ba).toHaveFocus();
  });

  it('settled statuses; one site is "Site"; a running month says so', () => {
    render(
      <ReportsView
        data={page({
          month: '2026-11',
          running: true,
          label: 'November 2026 (running)',
          rows: [row({ status: 'running', siteNames: ['MuvMi'], sites: 1 })],
        })}
        asOf="Sun 22 Nov 13:03"
        now="2026-11-22T06:03:00.000Z"
        canOpen
      />,
    );
    expect(screen.getByText('Preview draft · generated on demand')).toBeInTheDocument();
    fireEvent.click(card(/^Bangkok Airways/));
    const sheet = screen.getByRole('dialog');
    expect(sheet).toHaveTextContent('Month running');
    expect(sheet).toHaveTextContent('nothing is stored or sent until the 1 Dec draft');
    expect(within(sheet).getByText('Site')).toBeInTheDocument();
    expect(within(sheet).getByRole('link', { name: /^Open preview draft/ })).toBeInTheDocument();
  });

  it('the rule note opens with More; the month switch pushes the running month', () => {
    render(<ReportsView data={page()} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen />);
    const more = screen.getByRole('button', { name: 'More' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
    // two switches: the header's from md, a full-width one below md
    expect(screen.getAllByRole('radio', { name: 'Nov 2026' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('radio', { name: 'Nov 2026' })[0]!);
    expect(push).toHaveBeenCalledWith('/reports?month=2026-11', { scroll: false });
    expect(screen.getAllByText('No draft yet').length).toBeGreaterThan(0);
  });

  it('a Viewer sees the figures, but Preview and Open PDF are off with the reason (PRD §3)', () => {
    render(
      <ReportsView data={page()} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen={false} />,
    );
    expect(screen.queryByRole('link', { name: /opens in a new tab/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Preview' })[0]).toBeDisabled();
    fireEvent.click(card(/^Bangkok Airways/));
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByRole('button', { name: 'Open PDF' })).toBeDisabled();
    expect(sheet).toHaveTextContent('opening the PDF is for Admins, Responders and Stakeholders');
  });

  it('no rows: the empty state', () => {
    render(
      <ReportsView
        data={page({ rows: [] })}
        asOf="Sun 22 Nov 13:03"
        now="2026-11-22T06:03:00.000Z"
        canOpen
      />,
    );
    expect(screen.getByText('No client sites were watched this month')).toBeInTheDocument();
  });

  it('Send from a card’s sheet opens the confirm; closing it returns focus to the card (S20b)', async () => {
    const data = page({ rows: [row({ needsRootCause: false })] });
    render(
      <ReportsView data={data} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen sender="Tao" />,
    );
    const ba = card(/^Bangkok Airways/);
    fireEvent.click(ba);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send' }));
    const confirm = await screen.findByRole('dialog', { name: /Send the October 2026 report/ });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(ba).toHaveFocus();
  });
});

describe('Scheduled reports (S20b, D-083 item 8)', () => {
  it('an Admin switches one off at once; the page refreshes', async () => {
    actions.setScheduledReport.mockResolvedValue({ ok: true });
    render(
      <ReportsView data={page()} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen canSwitch />,
    );
    expect(screen.getByRole('heading', { name: 'SCHEDULED REPORTS' })).toBeInTheDocument();
    expect(screen.getByText('Next Mon 23 Nov 09:00 · switching off takes effect now')).toBeInTheDocument();
    expect(screen.getByText('Next drafts Tue 1 Dec 06:00')).toBeInTheDocument();
    const weekly = screen.getAllByRole('switch', { name: 'Weekly summary' })[0]!;
    await act(async () => fireEvent.click(weekly));
    expect(actions.setScheduledReport).toHaveBeenCalledWith({ kind: 'weekly', on: false });
    expect(refresh).toHaveBeenCalled();
  });

  it('anyone else sees the state with the reason the switches are locked', () => {
    render(<ReportsView data={page()} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen />);
    expect(screen.getByText('Only an Admin can change this.')).toBeInTheDocument();
    for (const s of screen.getAllByRole('switch')) expect(s).toHaveAttribute('aria-readonly', 'true');
  });

  it('the meta line names the clients that go out automatically', () => {
    const data = page({ rows: [page().rows[0]!, { ...page().rows[1]!, delivery: 'auto' }] });
    render(<ReportsView data={data} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen />);
    expect(
      screen.getByText(
        /ENEOS goes out automatically; the other client waits for their AM to review and send/,
      ),
    ).toBeInTheDocument();
  });
});

describe('S20b states on the page', () => {
  it('Monthly off: the meta says so; a changed-figures note shows once, on the row and in the card’s name', () => {
    const changed = 'Figures changed after it was sent on 1 Nov — the client has the copy sent then.';
    const data = page({
      switches: { daily: true, weekly: true, monthly: false, ready: true },
      rows: [row({ changedNote: changed })],
    });
    render(<ReportsView data={data} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen />);
    expect(
      screen.getByText(/monthly reports are switched off \(Scheduled reports below\)/),
    ).toBeInTheDocument();
    expect(card(new RegExp(changed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument();
    fireEvent.click(card(/^Bangkok Airways/));
    expect(within(screen.getByRole('dialog')).getAllByText(changed)).toHaveLength(1);
  });

  it('the confirm opened from the table returns focus to the row’s Send on Cancel', async () => {
    const data = page({ rows: [row({ needsRootCause: false })] });
    render(
      <ReportsView data={data} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen sender="Tao" />,
    );
    const send = screen.getByRole('button', { name: /^Send — Bangkok Airways/ });
    send.focus();
    fireEvent.click(send);
    const confirm = await screen.findByRole('dialog', { name: /Send the October 2026 report/ });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(send).toHaveFocus();
  });
});

describe('the sheet with the Monthly switch off', () => {
  const off = { daily: true, weekly: true, monthly: false, ready: true };
  // the rows as page-data builds them with the switch off (sendView gets monthlyOn: false)
  const offRow = (over: Partial<ReportRow>) => {
    const status = over.status ?? 'draft';
    return row({
      ...over,
      send: sendView({
        monthKey: status === 'running' ? '2026-11' : '2026-10',
        running: status === 'running',
        now: new Date('2026-11-22T06:03:00Z'),
        delivery: 'am',
        autoSince: null,
        draft: status === 'not_drafted' ? null : 'ok',
        needsRootCause: false,
        sends: [],
        canAct: true,
        contacts: ['ops@eneos.test'],
        monthlyOn: false,
      }),
    });
  };

  it('a closed month with no draft promises none', () => {
    const data = page({
      switches: off,
      rows: [offRow({ clientId: 'c2', client: 'ENEOS', needsRootCause: false, status: 'not_drafted' })],
    });
    render(<ReportsView data={data} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen />);
    fireEvent.click(card(/^ENEOS/));
    const sheet = screen.getByRole('dialog');
    expect(sheet).toHaveTextContent('monthly reports are switched off');
    expect(sheet).not.toHaveTextContent('within a few minutes');
  });

  it('the running month promises no draft on the 1st', () => {
    const data = page({
      month: '2026-11',
      switches: off,
      rows: [offRow({ clientId: 'c2', client: 'ENEOS', needsRootCause: false, status: 'running' })],
    });
    render(<ReportsView data={data} asOf="Sun 22 Nov 13:03" now="2026-11-22T06:03:00.000Z" canOpen />);
    fireEvent.click(card(/^ENEOS/));
    const sheet = screen.getByRole('dialog');
    expect(sheet).toHaveTextContent('nothing is stored or sent; monthly reports are switched off');
    expect(sheet).not.toHaveTextContent(/until the 1 \w+ draft/);
  });
});
