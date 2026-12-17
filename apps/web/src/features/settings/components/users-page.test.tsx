import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsersData } from '../model';
import { UsersPageView } from './users-page';

const actions = vi.hoisted(() => ({
  inviteUser: vi.fn(),
  revokeInvite: vi.fn(),
  changeUserRole: vi.fn(),
  deactivateUser: vi.fn(),
  setChatId: vi.fn(),
  setManagement: vi.fn(),
  loadHandover: vi.fn(),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock('../actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/settings/users' }));
vi.mock('@/features/oncall', () => ({ HandOverDialog: () => null }));

// Fri 25 Sep 2026 10:08 Bangkok.
const NOW = '2026-09-25T03:08:00.000Z';
const NOK = '00000000-0000-4000-8000-000000000004';
const ARM = '00000000-0000-4000-8000-000000000002';
const TAO = '00000000-0000-4000-8000-000000000001';
const SITE = '00000000-0000-4000-8000-0000000000a1';

const data: UsersData = {
  viewerId: TAO,
  people: [
    { id: TAO, name: 'Tao', email: 'tao@x', role: 'admin', chatLinked: true, lastActive: NOW },
    { id: ARM, name: 'Arm', email: 'arm@x', role: 'responder', chatLinked: true, lastActive: null },
    { id: NOK, name: 'Nok', email: 'nok@x', role: 'responder', chatLinked: true, lastActive: null },
  ],
  invites: [{ email: 'new@x', role: 'admin', addedAt: '2026-09-24T02:12:00Z' }],
  sites: [{ id: SITE, name: 'realme.link', live: true, ownerId: NOK, backupId: ARM }],
  clients: [],
  rotation: [],
  shifts: [],
  swaps: [],
  acks: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  actions.changeUserRole.mockResolvedValue({ ok: true });
  actions.inviteUser.mockResolvedValue({ ok: true, outcome: 'invited' });
});

async function openMenu(name: string, item: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
  return user;
}

describe('UsersPageView (Users, MUsers)', () => {
  it('the one-Admin banner names the pending Admin, never a link or expiry (D-062)', () => {
    render(<UsersPageView data={data} now={NOW} />);
    expect(screen.getByText('1 active Admin — monitor-fault alerts reach only Tao')).toBeInTheDocument();
    expect(screen.getByText('new@x was added as an Admin but hasn’t signed in yet.')).toBeInTheDocument();
    expect(screen.queryByText(/expires|2-step/i)).toBeNull();
  });

  it('the narrow table’s on-call line under the person: the phone card’s words, none for "—"', () => {
    const shift = { id: 's', userId: NOK, startsAt: '2026-10-05T02:00:00Z', endsAt: '2026-10-12T02:00:00Z' };
    render(<UsersPageView data={{ ...data, shifts: [shift] }} now={NOW} />);
    const cell = (email: string) =>
      screen
        .getAllByRole('row')
        .flatMap((r) => within(r).queryAllByText(email))
        .map((e) => e.parentElement!.textContent)[0];
    expect(cell('tao@x')).toBe('Taotao@xAdmin backstop');
    expect(cell('nok@x')).toBe('Noknok@xNext on call 5 Oct');
    expect(cell('arm@x')).toBe('Armarm@x');
  });

  it('the narrow table’s Chat line under the person: only "No Chat id", never for a Viewer or an invite', () => {
    const people = [
      ...data.people.filter((p) => p.id !== ARM),
      {
        id: ARM,
        name: 'Arm',
        email: 'arm@x',
        role: 'responder' as const,
        chatLinked: false,
        lastActive: null,
      },
      {
        id: 'v',
        name: 'Mint',
        email: 'mint@x',
        role: 'viewer' as const,
        chatLinked: false,
        lastActive: null,
      },
    ];
    render(<UsersPageView data={{ ...data, people }} now={NOW} />);
    const cell = (email: string) =>
      screen
        .getAllByRole('row')
        .flatMap((r) => within(r).queryAllByText(email))
        .map((e) => e.parentElement!.textContent)[0];
    expect(cell('arm@x')).toBe('Armarm@xNo Chat id');
    expect(cell('mint@x')).toBe('Mintmint@x');
    expect(cell('tao@x')).toBe('Taotao@xAdmin backstop'); // the on-call line, no Chat line
    const invite = screen.getAllByRole('row').find((r) => within(r).queryByText('new@x'))!;
    expect(invite.textContent).not.toContain('No Chat id');
  });

  it('a role change waits for every pick, then sends them (Done-when 2)', async () => {
    render(<UsersPageView data={data} now={NOW} />);
    const user = await openMenu('Nok', 'Change role…');
    const dialog = await screen.findByRole('dialog', { name: 'Change Nok’s role' });
    expect(within(dialog).getByText('Owner of 1 site')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Change to Viewer' }));
    expect(actions.changeUserRole).not.toHaveBeenCalled();
    // Focus moves to the first pick still missing.
    await waitFor(() => expect(document.activeElement).toHaveAttribute('aria-invalid', 'true'));
    expect(
      within(dialog)
        .getAllByText('Pick a person')
        .filter((e) => e.tagName !== 'OPTION').length,
    ).toBeGreaterThan(0);

    // realme.link's owner pick: the native select that offers people (the other is New role).
    const select = [...dialog.querySelectorAll('select')].find((s) =>
      [...s.options].some((o) => o.value === TAO),
    );
    expect(select).toBeTruthy();
    await user.selectOptions(select!, TAO);
    await user.click(within(dialog).getByRole('button', { name: 'Change to Viewer' }));
    await waitFor(() =>
      expect(actions.changeUserRole).toHaveBeenCalledWith({
        userId: NOK,
        role: 'viewer',
        reassign: { owners: { [SITE]: TAO } },
      }),
    );
    expect(await screen.findByTestId('users-count')).toHaveTextContent(
      'Nok is now Viewer · reassignments applied · logged',
    );
  });

  it('focus goes back to the row’s ⋯ when the dialog closes', async () => {
    render(<UsersPageView data={data} now={NOW} />);
    const user = await openMenu('Nok', 'Edit Chat id…');
    const dialog = await screen.findByRole('dialog', { name: 'Nok’s Google Chat id' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Actions for Nok' })[0]).toHaveFocus());
  });

  it('Remove from access list: an empty reason takes focus; once removed, focus goes to Add person', async () => {
    actions.revokeInvite.mockResolvedValue({ ok: true });
    render(<UsersPageView data={data} now={NOW} />);
    const user = await openMenu('new@x', 'Remove from access list…');
    const dialog = await screen.findByRole('dialog', { name: 'Remove new@x from the access list?' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(actions.revokeInvite).not.toHaveBeenCalled();
    await waitFor(() => expect(within(dialog).getByLabelText(/Reason/)).toHaveFocus());
    await user.type(within(dialog).getByLabelText(/Reason/), 'Wrong address');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(actions.revokeInvite).toHaveBeenCalledWith({ email: 'new@x', reason: 'Wrong address' }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add person' })).toHaveFocus());
  });

  it('the invite dialog asks for the primary address and reminds about 2-Step (D-007)', async () => {
    render(<UsersPageView data={data} now={NOW} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add someone to Monitor' });
    expect(
      within(dialog).getByText('The person’s primary Google address — not a DxT alias.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/2-Step Verification page/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Add to access list' }));
    expect(actions.inviteUser).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/Primary Google address/), 'Someone@X');
    await user.click(within(dialog).getByRole('button', { name: 'Add to access list' }));
    await waitFor(() =>
      expect(actions.inviteUser).toHaveBeenCalledWith({ email: 'Someone@X', role: 'responder' }),
    );
  });

  // D-078 (§43.3–4): the ⋯ item under Change role, its confirm with a note, the badge.
  it('Set as Management: says nothing changes yet, needs a note, then sets it', async () => {
    actions.setManagement.mockResolvedValue({ ok: true });
    render(<UsersPageView data={data} now={NOW} />);
    const user = await openMenu('Tao', 'Set as Management…');
    const dialog = await screen.findByRole('dialog', { name: 'Set Tao as Management?' });
    expect(within(dialog).getByText(/No escalation step goes to Management yet/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Set as Management' }));
    expect(actions.setManagement).not.toHaveBeenCalled();
    await waitFor(() => expect(within(dialog).getByLabelText(/Note/)).toHaveFocus());
    await user.type(within(dialog).getByLabelText(/Note/), 'Bua review');
    await user.click(within(dialog).getByRole('button', { name: 'Set as Management' }));
    await waitFor(() =>
      expect(actions.setManagement).toHaveBeenCalledWith({ userId: TAO, on: true, note: 'Bua review' }),
    );
    expect(await screen.findByTestId('users-count')).toHaveTextContent('Tao is Management · logged');
    // focus back on the row's ⋯ once the dialog has closed (spec-checker L12)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Tao' })).toHaveFocus());
  });

  it("a Responder can't be Management; a Management Admin shows the badge and is removed the same way", async () => {
    const tagged = {
      ...data,
      managementUsed: true,
      people: data.people.map((p) => (p.id === TAO ? { ...p, management: true } : p)),
    };
    render(<UsersPageView data={tagged} now={NOW} />);
    expect(screen.getAllByText('Management').length).toBeGreaterThan(0);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Actions for Nok' }));
    expect(await screen.findByRole('menuitem', { name: /Set as Management…/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.keyboard('{Escape}');
    await openMenu('Tao', 'Remove from Management…');
    // Tao is the last one and Tier 1 L2 goes to Management: only the refusal (§43.5).
    const dialog = await screen.findByRole('dialog', { name: 'Remove Tao from Management?' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      /^Can’t remove: Tier 1 DOWN L2 goes to Management and Tao is the last one./,
    );
    expect(within(dialog).queryByLabelText(/Note/)).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Open Escalation' })).toHaveAttribute(
      'href',
      '/escalation',
    );
  });

  it('Clear Chat id asks first, and focus follows the confirm in and out', async () => {
    actions.setChatId.mockResolvedValue({ ok: true });
    render(<UsersPageView data={data} now={NOW} />);
    const user = await openMenu('Nok', 'Edit Chat id…');
    const dialog = await screen.findByRole('dialog', { name: 'Nok’s Google Chat id' });
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Clear Chat id…' }));
    expect(within(dialog).getByText('Clear Nok’s Chat id?')).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Clear Chat id' })).toHaveFocus());
    await user.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Clear Chat id…' })).toHaveFocus());
    await user.click(within(dialog).getByRole('button', { name: 'Clear Chat id…' }));
    await user.click(within(dialog).getByRole('button', { name: 'Clear Chat id' }));
    await waitFor(() => expect(actions.setChatId).toHaveBeenCalledWith({ userId: NOK, chatId: '' }));
    expect(await screen.findByTestId('users-count')).toHaveTextContent('Nok’s Chat id cleared · logged');
  });

  it('Hand over says why it didn’t open (§14.16: no dead controls)', async () => {
    actions.loadHandover.mockResolvedValue(null);
    const live = {
      ...data,
      rotation: [NOK],
      shifts: [{ id: 'w1', userId: NOK, startsAt: '2026-09-21T02:00:00Z', endsAt: '2026-09-28T02:00:00Z' }],
    };
    render(<UsersPageView data={live} now={NOW} />);
    await openMenu('Nok', 'Hand over shift…');
    expect(await screen.findByTestId('users-count')).toHaveTextContent(
      'Couldn’t open Hand over — reload the page and try again.',
    );
  });

  it('phone: a card opens the person’s sheet (§35.3)', async () => {
    render(<UsersPageView data={data} now={NOW} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Nok, Responder, .*Show details$/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Nok' });
    expect(within(sheet).getByText('Owner of 1 — realme.link')).toBeInTheDocument();
    expect(within(sheet).getByText('Roles and reassignments change on a larger screen.')).toBeInTheDocument();
  });
});
