import { NextResponse } from 'next/server';
import { createServiceClient } from '@dxt/db/service';

/**
 * The public status page's rate limit (S21, D-084 item 11): 60 requests a minute per IP, a fixed
 * one-minute window counted in Postgres (`status_page_hit`), checked in the proxy before the page
 * reads anything. An in-memory count would be per instance and not limit at all in production.
 * The IP is never stored: only its SHA-256.
 */

export const STATUS_LIMIT_PER_MINUTE = 60;

/** Vercel sets `x-real-ip` (and overwrites `x-forwarded-for`); null when neither is there (local runs). */
export function clientIp(headers: Headers): string | null {
  const real = headers.get('x-real-ip')?.trim();
  if (real) return real;
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first || null;
}

export async function ipKey(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export type CountHit = (key: string) => Promise<number>;

/** The real counter, as the service role (server only: the proxy). */
export const countHit: CountHit = async (key) => {
  const db = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );
  const { data, error } = await db.rpc('status_page_hit', { p_key: key });
  if (error) throw new Error(error.message);
  return data;
};

/**
 * A 429 when this IP is over the limit this minute, else null. A counter that can't be reached lets
 * the page through and logs it: the status page staying up matters more (D-084 item 11).
 */
export async function statusRateLimit(
  headers: Headers,
  { count = countHit, now = Date.now() }: { count?: CountHit; now?: number } = {},
): Promise<NextResponse | null> {
  const ip = clientIp(headers);
  if (!ip) return null;
  let hits: number;
  try {
    hits = await count(await ipKey(ip));
  } catch (e) {
    console.error(
      JSON.stringify({
        event: 'status_rate_limit_failed',
        message: e instanceof Error ? e.message : String(e),
      }),
    );
    return null;
  }
  if (hits <= STATUS_LIMIT_PER_MINUTE) return null;
  const retry = Math.max(1, 60 - Math.floor((now % 60_000) / 1000));
  return new NextResponse(
    'Too many requests — please try again in a minute.\nมีการเรียกหน้านี้บ่อยเกินไป กรุณาลองใหม่ในอีกหนึ่งนาที\n',
    {
      status: 429,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'retry-after': String(retry),
        'cache-control': 'no-store',
      },
    },
  );
}
