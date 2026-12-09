// @vitest-environment node
import type { DbClient } from '@dxt/db';
import { describe, expect, it, vi } from 'vitest';
import { deliverClientReport, markClientReportSend } from './client-report';

// S20b (D-083 item 7). Sample client, AM and addresses are made up for the test.
const SEND = {
  id: 's1',
  to_emails: ['ops@acme.test', 'cto@acme.test'],
  storage_path: 'c1/2026-10/sent-1765000000000.pdf',
  cc: { display_name: 'Bua', email: 'bua@example.test', is_active: true },
  report: {
    month: '2026-10-01',
    figures: { uptime: 0.9998, outages: 1, degraded: 0, incidents: [] },
    client: { name: 'Acme', language: 'th', is_internal: false },
  },
};

function db(
  send: unknown = SEND,
  file: { data: Blob | null; error: { message: string } | null } = {
    data: new Blob([Buffer.from('%PDF-1.7')]),
    error: null,
  },
) {
  const download = vi.fn().mockResolvedValue(file);
  const rpc = vi.fn().mockResolvedValue({ error: null });
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: send, error: null }),
  };
  return {
    db: { from: () => query, storage: { from: () => ({ download }) }, rpc } as unknown as DbClient,
    download,
    rpc,
  };
}

const ROW = { id: 'n1', client_report_send_id: 's1', template: 'client_report', channel: 'email' };

describe('deliverClientReport', () => {
  it('sends the stored PDF to the frozen contacts, Cc and Reply-To the AM, in the client’s language', async () => {
    const f = db();
    const send = vi.fn().mockResolvedValue({ ok: true, id: 'e1' });
    const out = await deliverClientReport(
      { db: f.db, apiKey: 're_test', from: 'DxT Solutions <reports@example.test>', send },
      ROW,
    );
    expect(out).toEqual({ ok: true, providerId: 'e1' });
    expect(f.download).toHaveBeenCalledWith('c1/2026-10/sent-1765000000000.pdf');
    const [message, opts] = send.mock.calls[0]!;
    expect(message.subject).toBe('รายงาน uptime เว็บไซต์ · ตุลาคม 2026 · Acme');
    expect(opts).toMatchObject({
      from: 'DxT Solutions <reports@example.test>',
      to: ['ops@acme.test', 'cto@acme.test'],
      cc: ['bua@example.test'],
      replyTo: 'bua@example.test',
      idempotencyKey: 'notification-n1',
      attachments: [
        { filename: 'Acme uptime report 2026-10.pdf', content: Buffer.from('%PDF-1.7').toString('base64') },
      ],
    });
  });

  it('an inactive AM is neither copied in nor named', async () => {
    const f = db({ ...SEND, cc: { ...SEND.cc, is_active: false } });
    const send = vi.fn().mockResolvedValue({ ok: true, id: 'e1' });
    await deliverClientReport({ db: f.db, apiKey: 'k', from: 'f', send }, ROW);
    const [message, opts] = send.mock.calls[0]!;
    expect(opts.cc).toBeUndefined();
    expect(opts.replyTo).toBeUndefined();
    expect(message.text).not.toContain('Bua');
  });

  it.each([
    ['no sender set: the row waits', { from: undefined }, SEND, { retryable: true }],
    ['the send is gone', {}, null, { retryable: false, error: 'Client report send not found' }],
    [
      'an internal client',
      {},
      { ...SEND, report: { ...SEND.report, client: { ...SEND.report.client, is_internal: true } } },
      { retryable: false, error: 'Internal clients get no report' },
    ],
  ])('%s', async (_, over, send, outcome) => {
    const f = db(send);
    const sendEmail = vi.fn();
    const out = await deliverClientReport(
      { db: f.db, apiKey: 'k', from: 'f', send: sendEmail, ...over },
      ROW,
    );
    expect(out).toMatchObject({ ok: false, ...outcome });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a missing PDF is retried, never sent without it', async () => {
    const f = db(SEND, { data: null, error: { message: 'Object not found' } });
    const send = vi.fn();
    expect(await deliverClientReport({ db: f.db, apiKey: 'k', from: 'f', send }, ROW)).toMatchObject({
      ok: false,
      retryable: true,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('only by email', async () => {
    const f = db();
    expect(
      await deliverClientReport({ db: f.db, apiKey: 'k', from: 'f' }, { ...ROW, channel: 'google_chat' }),
    ).toMatchObject({ ok: false, retryable: false });
  });

  it('marks the send', async () => {
    const f = db();
    await markClientReportSend(f.db, 's1', true);
    expect(f.rpc).toHaveBeenCalledWith('mark_client_report_send', { p_send_id: 's1', p_delivered: true });
  });
});
