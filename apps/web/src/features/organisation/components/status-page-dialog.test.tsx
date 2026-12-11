import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clientRows } from '../model';
import { StatusPageDialog } from './status-page-dialog';

const actions = vi.hoisted(() => ({ setStatusPage: vi.fn() }));
vi.mock('../actions', () => actions);

const ACME = '00000000-0000-4000-8000-0000000000c1';
const base = {
  internal: false,
  amName: 'Bua',
  language: 'en' as const,
  sites: ['Acme'],
  delivery: 'am' as const,
  contacts: [],
};
const [notSetUp, live] = clientRows([
  { ...base, id: ACME, name: 'Acme', statusSlug: null },
  { ...base, id: '00000000-0000-4000-8000-0000000000c2', name: 'Bee Co', statusSlug: 'bee-co' },
]);

function open(row = notSetUp!) {
  const onDone = vi.fn();
  const onClose = vi.fn();
  render(<StatusPageDialog open row={row} onClose={onClose} onDone={onDone} />);
  return { dialog: screen.getByRole('dialog'), onDone, onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.setStatusPage.mockResolvedValue({ ok: true });
});

describe('Status page set-up (S21, D-084 item 4)', () => {
  it('suggests an address from the name and publishes it', async () => {
    const { dialog, onDone } = open();
    const address = within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Address' });
    expect(address.value).toMatch(/^acme-[a-z0-9]{6}$/);
    await userEvent.clear(address);
    await userEvent.type(address, 'acme-k7x2pq');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Publish page' }));
    expect(actions.setStatusPage).toHaveBeenCalledWith({ clientId: ACME, slug: 'acme-k7x2pq' });
    expect(onDone).toHaveBeenCalledWith('Acme’s status page is live at /status/acme-k7x2pq · logged');
  });

  it('an emptied address is an error, never a take-down (spec-checker High)', async () => {
    const { dialog } = open(live);
    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Address' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save address' }));
    expect(actions.setStatusPage).not.toHaveBeenCalled();
    expect(
      within(dialog).getByText(
        'Use 3–40 lower-case letters, digits and single hyphens, like bangkok-airways.',
      ),
    ).toBeInTheDocument();
  });

  it('saving the same address just closes', async () => {
    const { dialog, onClose } = open(live);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save address' }));
    expect(actions.setStatusPage).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('take down asks once more; focus follows the step both ways', async () => {
    const { dialog, onDone } = open(live);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Take down…' }));
    expect(within(dialog).getByText(/stops working at once/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep it' })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(within(dialog).getByRole('button', { name: 'Take down…' })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Take down…' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Take the page down' }));
    expect(actions.setStatusPage).toHaveBeenCalledWith({ clientId: live!.id, slug: '' });
    expect(onDone).toHaveBeenCalledWith('Bee Co’s status page is down · logged');
  });

  it('a refusal stays in the dialog', async () => {
    actions.setStatusPage.mockResolvedValue({
      ok: false,
      message: 'Another client already uses that address.',
    });
    const { dialog, onDone } = open();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Publish page' }));
    expect(await within(dialog).findByText('Another client already uses that address.')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});
