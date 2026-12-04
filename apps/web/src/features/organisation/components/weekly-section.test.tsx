import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WeeklyRecipients } from '../weekly';
import { WeeklySection } from './weekly-section';

const actions = vi.hoisted(() => ({ setWeeklySummary: vi.fn() }));
const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock('../actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/settings/organisation' }));

const CEO = { id: '00000000-0000-4000-8000-000000000001', name: 'Ceo', role: 'Stakeholder' };
const ADDED = { id: '00000000-0000-4000-8000-000000000002', name: 'Neung', role: 'Admin' };
const OTHER = { id: '00000000-0000-4000-8000-000000000003', name: 'Mint', role: 'Viewer' };
const LIST: WeeklyRecipients = { ceo: [CEO], added: [ADDED], others: [OTHER], ready: true };

beforeEach(() => vi.clearAllMocks());

describe('Weekly summary email (D-080)', () => {
  it('lists the CEO by rule and the added people; only the added ones can be removed', () => {
    render(<WeeklySection weekly={LIST} />);
    expect(screen.getByText('2 people get it by email')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Weekly summary email recipients' });
    // One email (D-081): the added people on To, the CEO on Cc.
    expect(within(list).getByText('Cc · CEO · a Stakeholder who manages no client')).toBeInTheDocument();
    expect(within(list).getByText('To · Added by an Admin')).toBeInTheDocument();
    expect(
      screen.getByText('One email each Monday 09:00 — everyone on it sees who else got it.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove Ceo/ })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Remove Neung from the weekly summary email' }),
    ).toBeInTheDocument();
  });

  it('add needs a note, saves, then focus moves to the result line', async () => {
    actions.setWeeklySummary.mockResolvedValue({ ok: true });
    render(<WeeklySection weekly={LIST} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add person' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add person' }));
    expect(
      within(dialog).getByText('Add a short note — it goes in the audit log with the change.'),
    ).toBeInTheDocument();
    expect(actions.setWeeklySummary).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByLabelText(/Change note/), 'Group company');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add person' }));
    expect(actions.setWeeklySummary).toHaveBeenCalledWith({
      userId: OTHER.id,
      on: true,
      note: 'Group company',
    });
    const status = await screen.findByText(/Added Mint · logged/);
    await waitFor(() => expect(status).toHaveFocus());
    expect(router.refresh).toHaveBeenCalled();
  });

  it('remove with a note; a refusal stays in the dialog', async () => {
    actions.setWeeklySummary.mockResolvedValue({
      ok: false,
      message: 'That person doesn’t have access any more.',
    });
    render(<WeeklySection weekly={LIST} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove Neung from the weekly summary email' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Change note/), 'Left');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(actions.setWeeklySummary).toHaveBeenCalledWith({ userId: ADDED.id, on: false, note: 'Left' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('doesn’t have access any more');
  });

  it('before the update finishes, Add waits; a failed read says so', () => {
    const { rerender } = render(<WeeklySection weekly={{ ...LIST, ready: false }} />);
    expect(screen.getByRole('button', { name: 'Add person' })).toBeDisabled();
    expect(screen.getByText(/Adding people opens in a minute/)).toBeInTheDocument();
    rerender(<WeeklySection weekly={null} />);
    expect(screen.getByText('Couldn’t read the list')).toBeInTheDocument();
  });
});
