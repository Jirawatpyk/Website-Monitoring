import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as Aura from '@jirawatpyk/aura-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportRow } from '../page-data';
import { sendView } from '../send-state';
import { SendDialog } from './send-dialog';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@jirawatpyk/aura-react', async (orig) => ({
  ...(await orig<typeof Aura>()),
  toast,
}));

// Boards Reports / MReports S20b; sample client and people are made up.
const base = {
  monthKey: '2026-08',
  running: false,
  now: new Date('2026-09-25T03:07:00Z'),
  delivery: 'am' as const,
  autoSince: null,
  draft: 'ok' as const,
  needsRootCause: false,
  canAct: true,
  contacts: ['ops@realme.test'],
};
const row = (sends = [] as Parameters<typeof sendView>[0]['sends']): ReportRow => ({
  clientId: '00000000-0000-4000-8000-0000000000c1',
  client: 'realme',
  sites: 1,
  siteNames: ['realme.link'],
  uptime: '99.98%',
  down: '11 min',
  incidents: '1',
  incidentNote: '1 outage',
  am: 'Thee',
  needsRootCause: false,
  tier1: true,
  status: 'draft',
  delivery: 'am',
  send: sendView({ ...base, sends }),
  contacts: ['ops@realme.test'],
  version: '2026-09-01T00:00:00.000Z',
  changedNote: null,
  amNote: null,
});

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  refresh.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('SendDialog (S20b, D-083)', () => {
  it('names what goes to whom, sends with the AM note, then toasts and refreshes', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, sendId: 's1' }), { status: 200 }));
    const onClose = vi.fn();
    render(
      <SendDialog
        open
        row={row()}
        month="2026-08"
        sender="Tao"
        fromAddress="reports@example.test"
        onClose={onClose}
      />,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Send the August 2026 report to realme?');
    expect(dialog).toHaveTextContent('August 2026 · PDF, DxT branding');
    expect(dialog).toHaveTextContent('99.98% · 1 (1 outage)');
    expect(dialog).toHaveTextContent('ops@realme.test · cc Thee (AM)');
    expect(dialog).toHaveTextContent('reports@example.test · sent as Tao');
    expect(dialog).toHaveTextContent('Emails can’t be recalled · logged in the audit log');

    await userEvent.type(within(dialog).getByLabelText(/Note from your account manager/), 'ขอบคุณครับ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send report' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/reports/00000000-0000-4000-8000-0000000000c1/2026-08/send');
    expect(JSON.parse(init.body)).toEqual({
      kind: 'manual',
      note: 'ขอบคุณครับ',
      version: '2026-09-01T00:00:00.000Z',
    });
    expect(toast.success).toHaveBeenCalledWith(
      'August 2026 report sent to realme · cc Thee · logged in the audit log',
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('Resend says it is a second copy and takes no note', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const sent = [
      {
        kind: 'auto' as const,
        deliveredAt: '2026-09-01T02:00:05Z',
        failedAt: null,
        createdAt: '2026-09-01T02:00:00Z',
        by: null,
      },
    ];
    render(
      <SendDialog
        open
        row={row(sent)}
        month="2026-08"
        sender="Tao"
        fromAddress="reports@"
        onClose={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(
      'It already went out automatically on 1 Sep. The client gets a second copy.',
    );
    expect(within(dialog).queryByLabelText(/Note from your account manager/)).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: /Resend/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ kind: 'resend' });
    expect(toast.success.mock.calls[0]![0]).toContain('report resent to realme');
  });

  it('a refusal stays in the dialog, in words', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ ok: false, message: 'The draft changed a moment ago — check it again.' }),
        {
          status: 409,
        },
      ),
    );
    const onClose = vi.fn();
    render(
      <SendDialog open row={row()} month="2026-08" sender="Tao" fromAddress="reports@" onClose={onClose} />,
    );
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send report' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The draft changed a moment ago — check it again.',
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('SendDialog after a failed send with a note', () => {
  it('shows the note already printed, and asks for none', () => {
    render(
      <SendDialog
        open
        row={{ ...row(), amNote: 'ขอบคุณครับ' }}
        month="2026-08"
        sender="Tao"
        fromAddress="reports@"
        onClose={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Note already printed on the PDF: “ขอบคุณครับ”');
    expect(within(dialog).queryByLabelText(/Note from your account manager/)).toBeNull();
  });
});

describe('SendDialog when the provider refuses at once', () => {
  it('says the email couldn’t be sent, not that it is on its way', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, sendId: 's1', delivered: false, failed: true }), {
        status: 200,
      }),
    );
    render(
      <SendDialog open row={row()} month="2026-08" sender="Tao" fromAddress="reports@" onClose={vi.fn()} />,
    );
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Send/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0]![0]).toBe('The email to realme couldn’t be sent');
    expect(toast.error.mock.calls[0]![1]).toEqual({
      description: 'Nothing reached the client. Try again from the row · logged in the audit log.',
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a failed Resend says the client still has the first copy', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, sendId: 's2', delivered: false, failed: true }), {
        status: 200,
      }),
    );
    const sent = [
      {
        kind: 'manual' as const,
        deliveredAt: '2026-09-01T03:00:00Z',
        failedAt: null,
        createdAt: '2026-09-01T02:59:00Z',
        by: 'Thee',
      },
    ];
    render(
      <SendDialog
        open
        row={row(sent)}
        month="2026-08"
        sender="Tao"
        fromAddress="reports@"
        onClose={vi.fn()}
      />,
    );
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Resend/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0]![0]).toBe('The second copy to realme couldn’t be sent');
    expect(toast.error.mock.calls[0]![1]).toEqual({
      description:
        'The client still has the copy sent before. Try again from the row · logged in the audit log.',
    });
  });
});
