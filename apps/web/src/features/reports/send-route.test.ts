// @vitest-environment node
import type { DbClient } from '@dxt/db';
import { describe, expect, it, vi } from 'vitest';
import { reportSendHandler } from './send-route';

// S20b (D-083). Sample client and figures are made up for the test.
const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const NOW = new Date('2026-11-03T03:00:00Z');
const FIGURES = {
  v: 1,
  month: '2026-10',
  generatedAt: '2026-11-01T00:00:00.000Z',
};

vi.mock('./queries', () => ({
  loadDrafts: vi.fn(async (_db: unknown, _month: string, clientId: string) =>
    clientId === CLIENT
      ? new Map([
          [
            CLIENT,
            {
              id: 'r1',
              clientId: CLIENT,
              generatedAt: FIGURES.generatedAt,
              storagePath: 'x',
              frozenAt: null,
              amNote: null,
              figuresChangedAt: null,
              figures: FIGURES,
            },
          ],
        ])
      : new Map(),
  ),
}));
vi.mock('./words', () => ({ pdfModel: vi.fn((_f: unknown, o: unknown) => ({ printed: o })) }));

function deps(
  rpcResult: { data?: unknown; error?: unknown } = { data: 's1' },
  role = 'stakeholder',
  amUserId = 'u1',
) {
  const rpc = vi.fn().mockResolvedValue(rpcResult);
  const upload = vi.fn().mockResolvedValue({ error: null });
  const remove = vi.fn().mockResolvedValue({ error: null });
  const render = vi.fn(async () => Buffer.from('%PDF'));
  const dispatch = vi.fn(async () => ({}));
  const handler = reportSendHandler({
    access: async () => ({ status: 'active', profile: { id: 'u1', role } }) as never,
    userDb: async () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: { am_user_id: amUserId } }),
      };
      return { rpc, from: () => q } as unknown as DbClient;
    },
    service: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: { delivered_at: null, failed_at: null } }),
      };
      return { storage: { from: () => ({ upload, remove }) }, from: () => q } as unknown as DbClient;
    },
    render: render as never,
    clock: () => NOW,
    dispatch,
  });
  return { handler, rpc, upload, remove, render, dispatch };
}
const post = (body: unknown) =>
  new Request('http://x', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
const ctx = (clientId = CLIENT, month = '2026-10') => ({ params: Promise.resolve({ clientId, month }) });

describe('POST /api/reports/[clientId]/[month]/send', () => {
  it('a first Send with a note prints it under its own name, then sends through the SQL and dispatches', async () => {
    const d = deps();
    const res = await d.handler(
      post({ kind: 'manual', note: ' ขอบคุณ ', version: FIGURES.generatedAt }),
      ctx(),
    );
    expect(res.status).toBe(200);
    // not delivered yet in this fake: the toast says "on its way" (D-083 item 6)
    expect(await res.json()).toEqual({ ok: true, sendId: 's1', delivered: false, failed: false });
    const path = `${CLIENT}/2026-10/sent-${NOW.getTime()}.pdf`;
    expect(d.render).toHaveBeenCalledWith({ printed: { amNote: 'ขอบคุณ' } });
    expect(d.upload).toHaveBeenCalledWith(path, expect.any(Buffer), {
      contentType: 'application/pdf',
      upsert: false,
    });
    expect(d.rpc).toHaveBeenCalledWith('send_client_report', {
      p_report_id: 'r1',
      p_kind: 'manual',
      p_note: 'ขอบคุณ',
      p_version: FIGURES.generatedAt,
      p_sent_path: path,
    });
    expect(d.dispatch).toHaveBeenCalled();
  });

  it('Resend prints nothing and takes no note', async () => {
    const d = deps();
    await d.handler(post({ kind: 'resend', note: 'ignored' }), ctx());
    expect(d.render).not.toHaveBeenCalled();
    expect(d.rpc).toHaveBeenCalledWith('send_client_report', {
      p_report_id: 'r1',
      p_kind: 'resend',
      p_note: undefined,
      p_version: FIGURES.generatedAt,
      p_sent_path: undefined,
    });
  });

  it('a refusal comes back in words, and the printed file is removed', async () => {
    const d = deps({
      error: {
        code: '22023',
        hint: 'needs_root_cause',
        message: 'Can’t send: an incident still needs a root cause',
      },
    });
    const res = await d.handler(post({ kind: 'manual', note: 'Hi', version: FIGURES.generatedAt }), ctx());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      message: 'Can’t send: an incident still needs a root cause.',
    });
    expect(d.remove).toHaveBeenCalledWith([`${CLIENT}/2026-10/sent-${NOW.getTime()}.pdf`]);
    expect(d.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['a Viewer', deps(undefined, 'viewer'), post({ kind: 'manual' }), ctx(), 403],
    ['a client login', deps(undefined, 'client'), post({ kind: 'manual' }), ctx(), 403],
    ['a bad body', deps(), post({ kind: 'blast' }), ctx(), 400],
    ['a bad id', deps(), post({ kind: 'manual' }), ctx('nope'), 404],
    ['no draft', deps(), post({ kind: 'manual' }), ctx('00000000-0000-4000-8000-0000000000c9'), 404],
  ])('refuses %s', async (_, d, req, c, status) => {
    expect((await d.handler(req, c)).status).toBe(status);
    expect(d.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', new Request('http://x', { method: 'POST', body: '{bad json' })],
    ['an unknown kind', post({ kind: 'blast' })],
    ['an unreadable version', post({ kind: 'manual', version: 'yesterday' })],
    ['a note that isn’t text', post({ kind: 'manual', note: 5 })],
  ])('a bad body (%s) gets one plain sentence', async (_, req) => {
    const res = await deps().handler(req, ctx());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      ok: false,
      message: 'Check the request — reload the page and try again.',
    });
  });

  it('a draft that changed since the person looked is refused before printing', async () => {
    const d = deps();
    const res = await d.handler(
      post({ kind: 'manual', note: 'Hi', version: '2026-11-02T00:00:00.000Z' }),
      ctx(),
    );
    expect(res.status).toBe(409);
    expect(d.render).not.toHaveBeenCalled();
  });

  it('another client’s AM is refused before anything is printed', async () => {
    const d = deps(undefined, 'stakeholder', 'someone-else');
    expect((await d.handler(post({ kind: 'manual', note: 'Hi' }), ctx())).status).toBe(403);
    expect(d.render).not.toHaveBeenCalled();
    expect(d.rpc).not.toHaveBeenCalled();
  });

  it('the SQL’s own refusal of a non-AM, and a dispatch failure doesn’t fail the send', async () => {
    const no = deps({ error: { code: '42501', message: 'x' } });
    expect((await no.handler(post({ kind: 'manual', version: FIGURES.generatedAt }), ctx())).status).toBe(
      403,
    );
    const d = deps();
    d.dispatch.mockRejectedValueOnce(new Error('chat down'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await d.handler(post({ kind: 'manual', version: FIGURES.generatedAt }), ctx())).status).toBe(200);
    log.mockRestore();
  });
});
