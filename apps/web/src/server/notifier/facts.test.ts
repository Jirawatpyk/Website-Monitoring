// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../../../test/fake-db';
import { loadFacts, type Notification } from './facts';

const row = {
  id: 'n1',
  incident_id: 'inc-1',
  system_alert_id: null,
  user_id: null,
  channel: 'google_chat',
  template: 'step_fired',
  context: {},
  created_at: '2026-12-09T07:00:00Z',
  hold_until: null,
} as unknown as Notification;

describe('loadFacts — S20c schema lag', () => {
  it('reads the incidents again without ladder_restarted_at when the database has no such column (42703)', async () => {
    let reads = 0;
    const { db, calls } = fakeDb({
      'incidents.select': () =>
        ++reads === 1
          ? { error: { message: 'column incidents.ladder_restarted_at does not exist', code: '42703' } }
          : { data: [{ id: 'inc-1', severity: 'problem', sites: { name: 'Site', tier: 1 } }] },
    });
    const facts = await loadFacts(db, [row], new Date('2026-12-09T07:00:00Z'));
    expect(calls.filter((c) => c.table === 'incidents')).toHaveLength(2);
    expect(facts.incidents.get('inc-1')?.severity).toBe('problem');
  });

  it('any other read error still fails the batch', async () => {
    const { db } = fakeDb({ 'incidents.select': { error: { message: 'boom' } } });
    await expect(loadFacts(db, [row], new Date('2026-12-09T07:00:00Z'))).rejects.toThrow('incidents: boom');
  });
});
