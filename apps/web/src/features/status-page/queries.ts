import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@dxt/db';
import { isSweepStale } from '@dxt/engine';
import type { ClientLang, Tier } from '@dxt/shared';
import { maintenanceSpansBySite } from '@/features/sites/server';
import { loadIncidents, loadStopped } from '@/features/reports/server';
import { bangkokWindow } from '@dxt/engine';
import type { StatusInput, StatusSiteRow, StatusWindow } from './model';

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

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** Everything `buildStatusPage` needs for one client, over the window. */
export async function loadStatusInput(
  db: DbClient,
  client: StatusClient,
  now: Date,
  days: StatusWindow,
  lang: ClientLang,
): Promise<StatusInput> {
  const ids = client.sites.map((s) => s.id);
  const { from } = bangkokWindow(days, now);
  const mine = new Set(ids);
  const [status, incidents, maintenance, stopped, beats, locations] = await Promise.all([
    ids.length
      ? db.from('site_status').select('site_id, status, last_round_at').in('site_id', ids)
      : Promise.resolve({ data: [], error: null }),
    ids.length ? loadIncidents(db, ids, from, now) : Promise.resolve([]),
    ids.length ? maintenanceSpansBySite(db, ids, from) : Promise.resolve(new Map()),
    ids.length ? loadStopped(db, from, now) : Promise.resolve(new Map()),
    db.from('agent_heartbeats').select('last_seen_at').eq('name', 'engine-sweep').maybeSingle(),
    db.from('probe_locations').select('code').eq('is_active', true),
  ]);
  const statusRows = must(status, 'site_status') ?? [];
  const byId = new Map(statusRows.map((r) => [r.site_id, r] as const));
  // site_stopped_spans reads every site: keep only this client's before anything else sees it.
  const stoppedMine = new Map([...stopped].filter(([id]) => mine.has(id)));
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
      lastRoundAt: st?.last_round_at ? new Date(st.last_round_at) : null,
    };
  });

  return {
    now,
    days,
    lang,
    clientName: client.name,
    sites,
    incidents: incidents.filter((i) => mine.has(i.siteId)),
    maintenance,
    stopped: stoppedMine,
    engineFault: isSweepStale(sweepAt ? new Date(sweepAt) : null, now),
    locations: (must(locations, 'probe_locations') ?? []).map((l) => l.code),
  };
}
