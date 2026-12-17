import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { StatusPage } from '@/features/status-page';
import { loadStatusPage, statusClient, statusParams } from '@/features/status-page/server';

type Props = {
  params: Promise<{ clientSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const client = await statusClient((await params).clientSlug);
  const th = client !== null && statusParams(await searchParams, client.language) === 'th';
  const words = th ? 'สถานะเว็บไซต์' : 'Website status';
  return {
    title: { absolute: client ? `${client.name} · ${words}` : 'Website status' },
    robots: { index: false, follow: false },
  };
}

/**
 * `/status/[clientSlug]` — the public client status page (S21, FR-16, boards StatusPage / MStatusPage,
 * D-084). No session: the proxy counts 60 requests a minute per IP before this runs, and every read
 * goes through the client the slug names. An unknown slug, a page taken down and an internal client
 * give the same 404.
 */
export default async function ClientStatusPage({ params, searchParams }: Props) {
  const { clientSlug } = await params;
  const view = await loadStatusPage(clientSlug, await searchParams);
  if (!view) notFound();
  return <StatusPage view={view} />;
}
