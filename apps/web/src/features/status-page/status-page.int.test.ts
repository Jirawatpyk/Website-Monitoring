// @vitest-environment node
/**
 * S21 Done-when 2 (D-084): one client's status page never returns another client's sites. Real
 * tables and `status_page_client` on the LOCAL Supabase stack, through the same loaders the page
 * uses. Run with `pnpm --filter @dxt/web test:int` (CI: the `db` job). Refuses any non-local URL.
 */
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database, DbClient } from '@dxt/db';
import { buildStatusPage } from './model';
import { loadStatusClient, loadStatusInput } from './queries';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
// The Supabase CLI's well-known local demo key — not a secret, and never sent to a non-local URL.
const SECRET_KEY = process.env.E2E_SUPABASE_SECRET_KEY ?? 'sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_))
  throw new Error('integration tests run on the local stack only');

const db: DbClient = createClient<Database>(URL_, SECRET_KEY, { auth: { persistSession: false } });
const run = crypto.randomUUID().slice(0, 8);
const NOW = new Date();
const minAgo = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const DAY = 1440;

async function must<T>(
  p: PromiseLike<{ data: T; error: { message: string } | null }>,
): Promise<NonNullable<T>> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  if (data === null || data === undefined) throw new Error('no data');
  return data;
}

const made = {
  clients: [] as string[],
  sites: [] as string[],
  monitors: [] as string[],
  incidents: [] as string[],
};

async function clientWithSite(name: string, slug: string | null, site: string) {
  const c = await must(db.from('clients').insert({ name }).select('id').single());
  made.clients.push(c.id);
  if (slug) await must(db.from('clients').update({ status_slug: slug }).eq('id', c.id).select('id'));
  const s = await must(
    db
      .from('sites')
      .insert({ client_id: c.id, name: site, tier: 1, monitoring_started_at: minAgo(60 * DAY) })
      .select('id')
      .single(),
  );
  made.sites.push(s.id);
  const m = await must(
    db
      .from('monitors')
      .insert({
        site_id: s.id,
        type: 'http',
        is_primary: true,
        url: `https://${site.replace(/\W/g, '')}.example.test/`,
      })
      .select('id')
      .single(),
  );
  made.monitors.push(m.id);
  // The page lists live sites only; a direct write skips the registration checklist's people.
  await must(db.from('sites').update({ is_active: true }).eq('id', s.id).select('id'));
  return { clientId: c.id, siteId: s.id, monitorId: m.id };
}

async function downIncident(
  siteId: string,
  monitorId: string,
  startMin: number,
  minutes: number,
  rootCause = 'hosting',
) {
  const inc = await must(
    db
      .from('incidents')
      .insert({
        site_id: siteId,
        monitor_id: monitorId,
        trigger: 'hard_fail',
        severity: 'down',
        episode_severity: 'down',
        state: 'resolved',
        started_at: minAgo(startMin),
        detected_at: minAgo(startMin - 0.5),
        recovered_at: minAgo(startMin - minutes),
        resolved_at: minAgo(startMin - minutes - 10),
        root_cause_category: rootCause,
        root_cause: `Internal note ${run}`,
      })
      .select('id')
      .single(),
  );
  made.incidents.push(inc.id);
  await must(
    db
      .from('incident_events')
      .insert([
        { incident_id: inc.id, type: 'detected', at: minAgo(startMin - 0.5), payload: {} },
        { incident_id: inc.id, type: 'recovered', at: minAgo(startMin - minutes), payload: {} },
      ])
      .select('id'),
  );
}

let a: Awaited<ReturnType<typeof clientWithSite>>;
let b: Awaited<ReturnType<typeof clientWithSite>>;

beforeAll(async () => {
  a = await clientWithSite(`Acme ${run}`, `acme-${run}`, `Acme shop ${run}`);
  b = await clientWithSite(`Other ${run}`, `other-${run}`, `Other site ${run}`);
  await downIncident(a.siteId, a.monitorId, 10 * DAY, 11);
  await downIncident(b.siteId, b.monitorId, 5 * DAY, 47);
  await downIncident(a.siteId, a.monitorId, 3 * DAY, 30, 'false_alarm');
});

afterAll(async () => {
  await db.from('incident_events').delete().in('incident_id', made.incidents);
  await db.from('incidents').delete().in('id', made.incidents);
  await db.from('monitors').delete().in('id', made.monitors);
  await db.from('sites').delete().in('id', made.sites);
  await db.from('clients').delete().in('id', made.clients);
});

describe('one client’s page, never another’s (S21 Done-when 2)', () => {
  it('the slug finds its client with only its own site', async () => {
    const c = await loadStatusClient(db, `ACME-${run}`);
    expect(c?.name).toBe(`Acme ${run}`);
    expect(c?.sites.map((s) => s.id)).toEqual([a.siteId]);
  });

  it('the page data holds Acme’s outage and nothing of Other’s', async () => {
    const c = (await loadStatusClient(db, `acme-${run}`))!;
    const input = await loadStatusInput(db, c, NOW, 'en');
    expect(new Set(input.incidents.map((i) => i.siteId))).toEqual(new Set([a.siteId]));
    const json = JSON.stringify(buildStatusPage(input));
    expect(json).not.toContain(`Other site ${run}`);
    expect(json).not.toContain(b.siteId);
    expect(json).not.toContain(`Internal note ${run}`);
    // the 11-min outage is listed; the false alarm is left out (D-073 item 4)
    const events = buildStatusPage(input).windows[90].events;
    expect(events.map((e) => e.kind)).toEqual(['outage']);
    expect(events[0]!.when).toMatch(/· 11 min$/);
  });

  it('an unknown slug, a malformed one and a page taken down are all null (one 404)', async () => {
    expect(await loadStatusClient(db, `nobody-${run}`)).toBeNull();
    expect(await loadStatusClient(db, `../${run}`)).toBeNull();
    await must(db.from('clients').update({ status_slug: null }).eq('id', b.clientId).select('id'));
    expect(await loadStatusClient(db, `other-${run}`)).toBeNull();
  });

  it('counts requests per hashed IP in the current minute', async () => {
    const key = 'f'.repeat(56) + run;
    const first = await must(db.rpc('status_page_hit', { p_key: key }));
    const second = await must(db.rpc('status_page_hit', { p_key: key }));
    expect(second).toBe(first + 1);
    await db.from('status_page_hits').delete().eq('key', key);
  });
});
