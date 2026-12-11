import 'server-only';
import { cache } from 'react';
import { serviceDb } from '@/server/db';
import { buildStatusPage, statusParams, type StatusPageView } from './model';
import { loadStatusClient, loadStatusInput } from './queries';

/** The client a slug names, once per request (the page and its metadata share it). Null = 404. */
export const statusClient = cache((slug: string) => loadStatusClient(serviceDb(), slug));

/** The public status page for a slug (S21, D-084), or null for the one 404 (D-084 item 4). */
export async function loadStatusPage(
  slug: string,
  params: { lang?: string | string[] },
  now = new Date(),
): Promise<StatusPageView | null> {
  const client = await statusClient(slug);
  if (!client) return null;
  const lang = statusParams(params, client.language);
  return buildStatusPage(await loadStatusInput(serviceDb(), client, now, lang));
}
