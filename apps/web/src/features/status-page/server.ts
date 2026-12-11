import 'server-only';
import { cache } from 'react';
import { serviceDb } from '@/server/db';
import { buildStatusPage, statusParams, type StatusInput, type StatusPageView } from './model';
import { loadStatusClient, loadStatusInput } from './queries';

export { statusParams } from './model';

/** The client a slug names, once per request (the page and its metadata share it). Null = 404. */
export const statusClient = cache((slug: string) => loadStatusClient(serviceDb(), slug));

/**
 * A client's loaded rows, kept 20 s per instance (db review M1): many visitors of one client cost one
 * set of reads, whatever the traffic. The page is still built per request with the request's own time,
 * so staleness (D-084 item 6) is judged fresh every time; a status change shows within 20 s, well inside
 * the open tab's one-minute refresh.
 */
const INPUT_TTL_MS = 20_000;
type Rows = Omit<StatusInput, 'now' | 'lang'>;
const inputs = new Map<string, { at: number; rows: Promise<Rows> }>();

export function forgetStatusInputs(): void {
  inputs.clear();
}

/** The public status page for a slug (S21, D-084), or null for the one 404 (D-084 item 4). */
export async function loadStatusPage(
  slug: string,
  params: { lang?: string | string[] },
  now = new Date(),
): Promise<StatusPageView | null> {
  const client = await statusClient(slug);
  if (!client) return null;
  const lang = statusParams(params, client.language);
  let hit = inputs.get(client.id);
  if (!hit || now.getTime() - hit.at > INPUT_TTL_MS || now.getTime() < hit.at) {
    // The promise is kept, so requests arriving together share one load (security re-review);
    // a failed load is dropped at once, so the next request tries again.
    const rows = loadStatusInput(serviceDb(), client, now, lang).then(({ now: _n, lang: _l, ...r }) => r);
    hit = { at: now.getTime(), rows };
    if (inputs.size > 200) inputs.clear();
    inputs.set(client.id, hit);
    rows.catch(() => {
      if (inputs.get(client.id) === hit) inputs.delete(client.id);
    });
  }
  return buildStatusPage({ ...(await hit.rows), now, lang });
}
