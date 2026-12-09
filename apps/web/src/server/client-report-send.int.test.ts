// @vitest-environment node
/**
 * S20b (D-083) on the LOCAL Supabase stack, end to end: the drafts cron at 09:00 on the 1st makes a
 * client's draft (a file per print), then sends it automatically to its report contacts, once; the
 * notifier attaches the stored PDF, copies the AM in and marks the send delivered (Done-when 1, the
 * automatic half). The root-cause hold on the 1st (Done-when 2) is pgTAP's (`client_report_sending.test.sql`)
 * and the drafts cron's unit test.
 * Run with `pnpm --filter @dxt/web test:int` (CI: the `db` job). Local URLs only.
 */
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database, DbClient } from '@dxt/db';
import { runReportDrafts } from '@/features/reports/server';
import { dispatchNotifications } from './notifier/dispatch';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
// The Supabase CLI's well-known local demo key — not a secret, and never sent to a non-local URL.
const SECRET_KEY = process.env.E2E_SUPABASE_SECRET_KEY ?? 'sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_))
  throw new Error('integration tests run on the local stack only');

const db: DbClient = createClient<Database>(URL_, SECRET_KEY, { auth: { persistSession: false } });

// The 1st of a month far ahead, a different one each run: 09:00 Bangkok = 02:00 UTC.
const months = Math.floor(Math.random() * 300);
const first = new Date(Date.UTC(2032 + Math.floor(months / 12), months % 12, 1, 2, 0, 0));
const monthKey = (() => {
  const d = new Date(first.getTime() + 7 * 3_600_000 - 86_400_000); // the day before, Bangkok
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
})();
const render = async () => Buffer.from('%PDF-1.7 local');

let client: { id: string; name: string } | null = null;
const before: { delivery?: string; since?: string | null } = {};

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await db.from('notifications').update({ status: 'cancelled' }).eq('status', 'queued');
  // A seeded client with a live site and an AM.
  const { data } = await db
    .from('clients')
    .select('id, name, report_delivery, report_auto_since, sites!inner(id)')
    .eq('is_internal', false)
    .eq('sites.is_active', true)
    .not('am_user_id', 'is', null)
    .limit(1);
  const c = data?.[0];
  if (!c) throw new Error('the seed has no client with a live site and an AM');
  client = { id: c.id, name: c.name };
  before.delivery = c.report_delivery;
  before.since = c.report_auto_since;
  await db
    .from('clients')
    .update({ report_delivery: 'auto', report_auto_since: '2026-01-01T00:00:00Z' })
    .eq('id', c.id);
  await db.from('client_report_contacts').upsert({ client_id: c.id, email: 'ops@client.example.test' });
});

afterAll(async () => {
  if (!client) return;
  const reports =
    (await db.from('client_reports').select('id, storage_path').eq('month', `${monthKey}-01`)).data ?? [];
  const ids = reports.map((r) => r.id);
  const sends =
    (await db.from('client_report_sends').select('id, storage_path').in('report_id', ids)).data ?? [];
  const rows =
    (
      await db
        .from('notifications')
        .select('id')
        .in(
          'client_report_send_id',
          sends.map((s) => s.id),
        )
    ).data ?? [];
  await db
    .from('notification_attempts')
    .delete()
    .in(
      'notification_id',
      rows.map((r) => r.id),
    );
  await db
    .from('notifications')
    .delete()
    .in(
      'id',
      rows.map((r) => r.id),
    );
  await db
    .from('client_report_sends')
    .delete()
    .in(
      'id',
      sends.map((s) => s.id),
    );
  await db.storage.from('client-reports').remove(reports.map((r) => r.storage_path));
  await db.from('client_reports').delete().in('id', ids);
  await db
    .from('client_report_contacts')
    .delete()
    .eq('client_id', client.id)
    .eq('email', 'ops@client.example.test');
  await db
    .from('clients')
    .update({ report_delivery: before.delivery ?? 'am', report_auto_since: before.since ?? null })
    .eq('id', client.id);
});

describe('the automatic client report send (S20b)', () => {
  it('drafts, then sends once to the contacts with the PDF, the AM copied in, and marks it delivered', async () => {
    // 1st run: makes the drafts; the automatic send reads the drafts it found at the start (none yet).
    const made = await runReportDrafts(db, first, render);
    expect(made.made).toBeGreaterThan(0);
    const report = (
      await db
        .from('client_reports')
        .select('id, storage_path, frozen_at')
        .eq('client_id', client!.id)
        .eq('month', `${monthKey}-01`)
        .single()
    ).data!;
    expect(report.storage_path).toMatch(new RegExp(`^${client!.id}/${monthKey}/\\d+\\.pdf$`));

    // 2nd run (10 min later): the automatic send.
    const second = await runReportDrafts(db, new Date(first.getTime() + 600_000), render);
    expect(second.autoSent).toBeGreaterThan(0);
    const sends = (
      await db
        .from('client_report_sends')
        .select('id, kind, to_emails, storage_path')
        .eq('report_id', report.id)
    ).data!;
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      kind: 'auto',
      to_emails: ['ops@client.example.test'],
      storage_path: report.storage_path,
    });

    // A third run sends nothing more, and the frozen draft isn't reprinted.
    const third = await runReportDrafts(db, new Date(first.getTime() + 1_200_000), render);
    expect(third.frozen).toBeGreaterThan(0);
    expect((await db.from('client_report_sends').select('id').eq('report_id', report.id)).data).toHaveLength(
      1,
    );

    // The notifier: the stored PDF attached, To the contacts, Cc / Reply-To the AM.
    const send = vi.fn(async () => ({ ok: true as const, id: 'em_local' }));
    await dispatchNotifications({
      db,
      webhookUrl: undefined,
      email: { apiKey: 're_local_test', from: 'DxT Monitor <alerts@notify.example.test>' },
      reportEmailFrom: 'DxT Solutions <reports@notify.example.test>',
      appUrl: 'https://monitor.example.test',
      send,
    });
    const call = (send.mock.calls as unknown as [{ subject: string }, Record<string, unknown>][]).find(
      ([, o]) => o.from === 'DxT Solutions <reports@notify.example.test>',
    );
    expect(call).toBeDefined();
    const [message, opts] = call!;
    expect(message.subject).toContain(client!.name);
    expect(opts.to).toEqual(['ops@client.example.test']);
    expect((opts.cc as string[] | undefined)?.length).toBe(1);
    expect(opts.attachments).toEqual([
      {
        filename: expect.stringMatching(/uptime report .*\.pdf$/),
        content: Buffer.from('%PDF-1.7 local').toString('base64'),
      },
    ]);
    const delivered = (
      await db.from('client_report_sends').select('delivered_at').eq('id', sends[0]!.id).single()
    ).data!;
    expect(delivered.delivered_at).not.toBeNull();
    const audit = (await db.from('audit_log').select('action, actor_id').eq('entity_id', report.id)).data!;
    expect(audit).toEqual([{ action: 'client_report.auto_send', actor_id: null }]);
  });
});
