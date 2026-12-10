import { describe, expect, it } from 'vitest';
import { fakeDb, type FakeCall } from '../../../test/fake-db';
import type { ServerClient } from '@/lib/supabase/server';
import { loadChannels } from './queries';

const NOW = new Date('2026-12-09T05:00:00Z');
const env = { chatConnected: true, emailFrom: 'DxT Monitor <alerts@example.test>' };

const asksClientReports = (c: FakeCall) =>
  c.filters.some((f) => f[0] === 'or' && String(f[1]).includes('client_report_send_id'));

describe('loadChannels — the delivery log', () => {
  it('lists a client report email without its addresses (S20b)', async () => {
    const { db } = fakeDb({
      'organisation_settings.select': {
        data: {
          down_reminder_min: 15,
          problem_reminder_min: 60,
          response_start: '09:00:00',
          response_end: '18:00:00',
          response_days: [1, 2, 3, 4, 5],
        },
      },
      // the Admins list, then the viewer's own row
      'profiles.select': (c) =>
        c.filters.some((f) => f[0] === 'eq' && f[1] === 'role')
          ? { data: [{ display_name: 'Tao' }] }
          : { data: { google_chat_user_id: null } },
      'notifications.select': (c) =>
        asksClientReports(c)
          ? {
              data: [
                {
                  id: 'n1',
                  channel: 'email',
                  template: 'client_report',
                  status: 'sent',
                  attempts: 1,
                  created_at: NOW.toISOString(),
                  hold_until: null,
                  sent_at: NOW.toISOString(),
                  client_report_send_id: 's1',
                  incident: null,
                  report: null,
                  event: null,
                  person: null,
                },
              ],
            }
          : { data: [] },
    });
    const data = await loadChannels(db as unknown as ServerClient, env, 'u1', NOW);
    expect(data.log[0]).toMatchObject({ clientReport: true, reportKind: null });
  });

  it('a database without the client report column yet (42703) reads the log as before', async () => {
    let retried = false;
    const { db } = fakeDb({
      'organisation_settings.select': {
        data: {
          down_reminder_min: 15,
          problem_reminder_min: 60,
          response_start: '09:00:00',
          response_end: '18:00:00',
          response_days: [1, 2, 3, 4, 5],
        },
      },
      // the Admins list, then the viewer's own row
      'profiles.select': (c) =>
        c.filters.some((f) => f[0] === 'eq' && f[1] === 'role')
          ? { data: [{ display_name: 'Tao' }] }
          : { data: { google_chat_user_id: null } },
      'notifications.select': (c) => {
        if (asksClientReports(c))
          return { data: null, error: { code: '42703', message: 'column does not exist' } };
        if (c.filters.some((f) => f[0] === 'or')) retried = true;
        return { data: [] };
      },
    });
    await expect(loadChannels(db as unknown as ServerClient, env, 'u1', NOW)).resolves.toBeDefined();
    expect(retried).toBe(true);
  });
});
