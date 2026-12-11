import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@dxt/db';
import { isSweepStale } from '@dxt/engine';
import type { ClientLang, Tier } from '@dxt/shared';
import { maintenanceSpansBySite } from '@/features/sites/server';
import { loadIncidents } from '@/features/reports/server';
import { bangkokWindow, type Span } from '@dxt/engine';
import type { StatusInput, StatusSiteRow } from './model';

/**
 * The public status page's reads (S21, D-084), as the service role — the page has no session. One
 * call scopes everything: `status_page_client(slug)` returns the client and only its own live sites
 * (null for an unknown slug, a page taken down or an internal client), and every read after it is
 * filtered on those site ids. Nothing of another client's is ever loaded into the page.
 */

const siteSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  monitoring_started_at: z.string().nullable(),
  created_at: z.string(),
  url: z.string().nullable(),
});

const clientSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  language: z.enum(['en', 'th']),
  sites: z.array(siteSchema),
});

export type StatusClient = z.infer<typeof clientSchema>;

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};

/** A slug as it may appear in a URL: anything else can't match a client, so it never reaches the database. */
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export async function loadStatusClient(db: DbClient, slug: string): Promise<StatusClient | null> {
  const s = slug.toLowerCase();
  if (s.length < 3 || s.length > 40 || !SLUG.test(s)) return null;
  const data = must(await db.rpc('status_page_client', { p_slug: s }), 'status_page_client');
  if (data === null) return null;
  return clientSchema.parse(data);
}

/** When monitoring was stopped on these sites (D-073 item 12), read for these sites only. */
async function loadStoppedOf(
  db: DbClient,
  ids: string[],
  from: Date,
  to: Date,
): Promise<Map<string, Span[]>> {
  const rows = must(
    await db.rpc('status_page_stopped_spans', {
      p_site_ids: ids,
      p_from: from.toISOString(),
      p_to: to.toISOString(),
    }),
    'status_page_stopped_spans',
  );
  const out = new Map<string, Span[]>();
  for (const r of rows ?? []) {
    const span = { start: new Date(r.stopped_at), end: r.started_at ? new Date(r.started_at) : to };
    out.set(r.site_id, [...(out.get(r.site_id) ?? []), span]);
  }
  return out;
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** Everything `buildStatusPage` needs for one client, over the last 90 days. */
export async function loadStatusInput(
  db: DbClient,
  client: StatusClient,
  now: Date,
  lang: ClientLang,
): Promise<StatusInput> {
  const ids = client.sites.map((s) => s.id);
  const { from } = bangkokWindow(90, now); // both windows come from the longer one
  const mine = new Set(ids);
  const [status, incidents, maintenance, stopped, beats, locations] = await Promise.all([
    ids.length
      ? db.from('site_status').select('site_id, status, last_evaluated_at').in('site_id', ids)
      : Promise.resolve({ data: [], error: null }),
    ids.length ? loadIncidents(db, ids, from, now) : Promise.resolve([]),
    ids.length ? maintenanceSpansBySite(db, ids, from) : Promise.resolve(new Map()),
    ids.length ? loadStoppedOf(db, ids, from, now) : Promise.resolve(new Map<string, Span[]>()),
    db.from('agent_heartbeats').select('last_seen_at').eq('name', 'engine-sweep').maybeSingle(),
    db.from('probe_locations').select('code').eq('is_active', true),
  ]);
  const statusRows = must(status, 'site_status') ?? [];
  const byId = new Map(statusRows.map((r) => [r.site_id, r] as const));
  const sweepAt = must(beats, 'agent_heartbeats')?.last_seen_at ?? null;

  const sites: StatusSiteRow[] = client.sites.map((s) => {
    const st = byId.get(s.id);
    const started = s.monitoring_started_at ?? s.created_at;
    return {
      id: s.id,
      name: s.name,
      tier: s.tier as Tier,
      monitoringStartedAt: new Date(started),
      host: hostOf(s.url),
      status: (st?.status as StatusSiteRow['status']) ?? null,
      lastCheckedAt: st?.last_evaluated_at ? new Date(st.last_evaluated_at) : null,
    };
  });

  return {
    now,
    lang,
    clientName: client.name,
    sites,
    incidents: incidents.filter((i) => mine.has(i.siteId)),
    maintenance,
    stopped,
    engineFault: isSweepStale(sweepAt ? new Date(sweepAt) : null, now),
    locations: (must(locations, 'probe_locations') ?? []).map((l) => l.code),
  };
}
