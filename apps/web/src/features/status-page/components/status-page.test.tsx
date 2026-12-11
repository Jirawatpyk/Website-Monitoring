import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { Trigger } from '@dxt/shared';
import { buildStatusPage, type StatusInput, type StatusSiteRow } from '../model';
import type { FigureIncident } from '@/features/reports/server';
import { StatusPage } from './status-page';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), refresh }),
  usePathname: () => '/status/acme',
}));

/** Bangkok wall clock → UTC. */
const bkk = (iso: string) => new Date(new Date(`${iso}Z`).getTime() - 7 * 3_600_000);
const NOW = bkk('2026-09-25T10:07:00');
const A = 'a1000000-0000-4000-8000-000000000001';

const site = (over: Partial<StatusSiteRow> = {}): StatusSiteRow => ({
  id: A,
  name: 'Acme shop',
  tier: 1,
  monitoringStartedAt: bkk('2026-01-01T00:00:00'),
  host: 'shop.acme.example',
  status: 'ok',
  lastCheckedAt: bkk('2026-09-25T10:06:30'),
  ...over,
});

const open = (severity: 'down' | 'problem', trigger: Trigger): FigureIncident => ({
  siteId: A,
  number: 7,
  severity,
  trigger,
  startedAt: bkk('2026-09-25T10:00:00').toISOString(),
  resolvedAt: null,
  rootCauseCategory: null,
  rootCause: null,
  events: [{ type: 'detected', at: bkk('2026-09-25T10:00:00').toISOString(), payload: { trigger } }],
});

function page(over: Partial<StatusInput> = {}) {
  const input: StatusInput = {
    now: NOW,
    lang: 'en',
    clientName: 'Acme',
    sites: [site()],
    incidents: [],
    maintenance: new Map(),
    stopped: new Map(),
    sweepAt: null,
    locations: ['BKK', 'SIN', 'TYO'],
    ...over,
  };
  return render(<StatusPage view={buildStatusPage(input)} />);
}

const banner = () => screen.getAllByRole('heading', { level: 2 })[0]!;

// The page compares the clock with when it was built (an open tab goes stale): the clock is NOW.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

/** Spec §12, one row each (Done-when 1). */
describe('spec §12 mapping, rendered', () => {
  it.each<[string, Partial<StatusSiteRow>, FigureIncident[], string, string]>([
    [
      'DOWN → Outage (red, solid)',
      { status: 'down' },
      [open('down', 'hard_fail')],
      'Outage · Acme shop',
      'Outage',
    ],
    [
      'PROBLEM slow → Degraded',
      { status: 'problem' },
      [open('problem', 'slow')],
      'Degraded performance · Acme shop',
      'Degraded',
    ],
    [
      'PROBLEM key page → Degraded',
      { status: 'problem' },
      [open('problem', 'key_page')],
      'Degraded performance · Acme shop',
      'Degraded',
    ],
    [
      'PROBLEM regional → Degraded',
      { status: 'problem' },
      [open('problem', 'regional')],
      'Degraded performance · Acme shop',
      'Degraded',
    ],
    [
      'PROBLEM SSL → internal, not shown',
      { status: 'problem' },
      [open('problem', 'ssl')],
      'All websites are operational',
      'Operational',
    ],
    [
      'PROBLEM domain → internal',
      { status: 'problem' },
      [open('problem', 'domain')],
      'All websites are operational',
      'Operational',
    ],
    [
      'PROBLEM keyword → internal',
      { status: 'problem' },
      [open('problem', 'keyword')],
      'All websites are operational',
      'Operational',
    ],
    [
      'PROBLEM redirect → internal',
      { status: 'problem' },
      [open('problem', 'redirect')],
      'All websites are operational',
      'Operational',
    ],
    [
      'PROBLEM blocked, not verified → internal',
      { status: 'problem' },
      [open('problem', 'blocked_unverified')],
      'All websites are operational',
      'Operational',
    ],
    ['OK with a note → internal', { status: 'ok' }, [], 'All websites are operational', 'Operational'],
    [
      'Maintenance → Planned maintenance (grey)',
      { status: 'maintenance' },
      [],
      'Planned maintenance in progress',
      'Planned maintenance',
    ],
  ])('%s', (_, s, incidents, title, badge) => {
    page({ sites: [site(s)], incidents });
    expect(banner()).toHaveTextContent(title);
    // desktop and phone each draw the site
    expect(screen.getAllByText(badge, { selector: '.aura-badge, .aura-badge *' }).length).toBeGreaterThan(0);
  });

  // §12's colours, with the words above (the slice-verifier: the rows checked words only).
  it.each<[string, Partial<StatusSiteRow>, FigureIncident[], string]>([
    ['Outage is red', { status: 'down' }, [open('down', 'hard_fail')], 'bg-alert-danger-bg'],
    ['Degraded is amber', { status: 'problem' }, [open('problem', 'intermittent')], 'bg-alert-warning-bg'],
    ['Planned maintenance is grey', { status: 'maintenance' }, [], 'bg-status-neutral-bg'],
    [
      'an internal PROBLEM stays green',
      { status: 'problem' },
      [open('problem', 'ssl')],
      'bg-alert-success-bg',
    ],
  ])('%s', (_, s, incidents, box) => {
    page({ sites: [site(s)], incidents });
    expect(banner().closest('section')).toHaveClass(box);
  });

  it('an internal PROBLEM never paints the page amber or red', () => {
    const { container } = page({
      sites: [site({ status: 'problem' })],
      incidents: [open('problem', 'keyword')],
    });
    expect(container.querySelector('.bg-alert-warning-bg, .bg-alert-danger-bg')).toBeNull();
  });
});

describe('stale data (> 5 min): the neutral message and nothing green (Done-when 1)', () => {
  it('a Tier 1 site 6 min old', () => {
    const { container } = page({ sites: [site({ lastCheckedAt: bkk('2026-09-25T10:01:00') })] });
    expect(banner()).toHaveTextContent('Live status temporarily unavailable');
    expect(screen.getAllByText('Last confirmed Fri 25 Sep 10:01 (UTC+7)').length).toBeGreaterThan(0);
    expect(screen.queryByText('All websites are operational')).toBeNull();
    expect(screen.queryAllByText('Operational', { selector: '.aura-badge *, .aura-badge' })).toHaveLength(0);
    expect(screen.getAllByText('No live data').length).toBeGreaterThan(0);
    expect(container.querySelector('.bg-alert-success-bg')).toBeNull();
  });

  it('a monitor fault (the engine’s heartbeat missing) is stale too', () => {
    page({ sweepAt: new Date(NOW.getTime() - 10 * 60_000) });
    expect(banner()).toHaveTextContent('Live status temporarily unavailable');
  });

  it('a Tier 3 site 6 min old is still live (its checks are 5 min apart)', () => {
    page({ sites: [site({ tier: 3, lastCheckedAt: bkk('2026-09-25T10:01:00') })] });
    expect(banner()).toHaveTextContent('All websites are operational');
  });
});

describe('the day bars (desktop)', () => {
  const past: FigureIncident = {
    ...open('down', 'hard_fail'),
    startedAt: bkk('2026-09-02T03:40:00').toISOString(),
    resolvedAt: bkk('2026-09-02T03:51:00').toISOString(),
    rootCauseCategory: 'hosting',
    events: [
      { type: 'detected', at: bkk('2026-09-02T03:40:00').toISOString(), payload: { trigger: 'hard_fail' } },
      { type: 'recovered', at: bkk('2026-09-02T03:51:00').toISOString(), payload: {} },
    ],
  };

  it('a day opens its detail; Esc closes it and focus goes back to the day', () => {
    page({ incidents: [past] });
    const day = screen.getByRole('button', { name: '2 Sep · Outage 11 min' });
    fireEvent.click(day);
    const pop = screen.getByRole('dialog', { name: 'Wed 2 Sep · details' });
    expect(within(pop).getByText('Outage · 11 min')).toBeInTheDocument();
    expect(within(pop).getByText('Website unreachable')).toBeInTheDocument();
    expect(within(pop).getByText('Counted in uptime')).toBeInTheDocument();
    fireEvent.keyDown(pop, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Wed 2 Sep · details' })).toBeNull();
    expect(day).toHaveFocus();
  });

  it('one day popover at a time: opening another site’s day closes the first (the board)', () => {
    page({ sites: [site(), site({ id: 'b0000000-0000-4000-8000-00000000000b', name: 'Acme blog' })] });
    const [a, b] = screen.getAllByRole('button', { name: '24 Sep · Operational' });
    fireEvent.click(a!);
    fireEvent.click(b!);
    expect(screen.getAllByRole('dialog', { name: 'Thu 24 Sep · details' })).toHaveLength(1);
    expect(a).toHaveAttribute('aria-expanded', 'false');
    expect(b).toHaveAttribute('aria-expanded', 'true');
  });

  it('switching the window closes an open day; coming back doesn’t reopen it', () => {
    page({ incidents: [past] });
    fireEvent.click(screen.getByRole('button', { name: '2 Sep · Outage 11 min' }));
    expect(screen.getByRole('dialog', { name: 'Wed 2 Sep · details' })).toBeInTheDocument();
    const [thirty, ninety] = [
      screen.getAllByRole('radio', { name: '30 days' })[0]!,
      screen.getAllByRole('radio', { name: '90 days' })[0]!,
    ];
    fireEvent.click(thirty);
    fireEvent.click(ninety);
    expect(screen.queryByRole('dialog', { name: 'Wed 2 Sep · details' })).toBeNull();
  });

  it('one Tab stop per site: only today is tabbable, ← moves to yesterday', () => {
    page();
    const group = screen.getAllByRole('group', { name: /daily availability, last 90 days/ })[0]!;
    const tabbable = within(group)
      .getAllByRole('button')
      .filter((b) => b.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toHaveAccessibleName('25 Sep · Operational');
    tabbable[0]!.focus();
    fireEvent.keyDown(tabbable[0]!, { key: 'ArrowLeft' });
    expect(within(group).getByRole('button', { name: '24 Sep · Operational' })).toHaveFocus();
  });

  it('past incidents show the generic words, never the staff root cause', () => {
    page({ incidents: [{ ...past, rootCause: 'db-02 kernel panic' }] });
    expect(screen.getAllByText(/Visitors couldn’t reach the website/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/kernel panic/)).toBeNull();
  });
});

describe('an open tab (D-084 item 6)', () => {
  it('asks for a fresh copy every minute, and without one for 5 min shows the stale state', () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    {
      const { container } = page();
      expect(banner()).toHaveTextContent('All websites are operational');
      act(() => vi.advanceTimersByTime(60_000));
      expect(refresh).toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(5 * 60_000));
      expect(banner()).toHaveTextContent('Live status temporarily unavailable');
      expect(screen.getByText('Last confirmed Fri 25 Sep 10:06 (UTC+7)')).toBeInTheDocument();
      expect(container.querySelector('.bg-alert-success-bg')).toBeNull();
      expect(screen.queryAllByText('Operational', { selector: '.aura-badge *, .aura-badge' })).toHaveLength(
        0,
      );
    }
  });

  it('a visitor’s clock 10 min fast doesn’t expire a fresh copy; the age is the browser’s own time', () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date(NOW.getTime() + 10 * 60_000) });
    page();
    act(() => vi.advanceTimersByTime(60_000));
    expect(banner()).toHaveTextContent('All websites are operational');
    act(() => vi.advanceTimersByTime(5 * 60_000));
    expect(banner()).toHaveTextContent('Live status temporarily unavailable');
  });
});

describe('no "Get updates" until its slice (D-084 item 2)', () => {
  it('draws no subscribe button', () => {
    page();
    expect(screen.queryByRole('button', { name: /Get updates/ })).toBeNull();
  });
});
