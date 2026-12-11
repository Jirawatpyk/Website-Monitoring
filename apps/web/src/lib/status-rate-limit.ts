import { NextResponse } from 'next/server';
import { createServiceClient } from '@dxt/db/service';
import { serverEnv } from '@/lib/env';

/**
 * The public status page's rate limit (S21, D-084 item 11): 60 requests a minute per IP, a fixed
 * one-minute window counted in Postgres (`status_page_hit`), checked in the proxy before the page
 * reads anything. An in-memory count would be per instance and not limit at all in production.
 *
 * Reviews (security M1, db M1–M2): once an IP is over, this instance answers 429 from memory until the
 * minute ends, so a flood costs no database write per request; the count gets a short time limit, so
 * a slow database never holds the proxy. The IP is kept only as an HMAC keyed by a server secret (an
 * unsalted hash of an IPv4 address can be reversed), and an IPv6 address counts by its /64.
 */

export const STATUS_LIMIT_PER_MINUTE = 60;
const COUNT_TIMEOUT_MS = 300;
const MEMO_MAX = 5_000;

/** Vercel sets `x-real-ip` (and overwrites `x-forwarded-for`); null when neither is there (local runs). */
export function clientIp(headers: Headers): string | null {
  const real = headers.get('x-real-ip')?.trim();
  if (real) return real;
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first || null;
}

/** What is counted: an IPv4 address, or an IPv6 address's /64 (one host gets a whole /64). */
export function ipBucket(ip: string): string {
  const a = ip
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]!;
  if (!a.includes(':')) return a;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return mapped[1]!;
  const [head = '', tail] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups =
    tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g || '0', 16).toString(16))
    .join(':')}::/64`;
}

export async function ipKey(ip: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ipBucket(ip)));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export type CountHit = (key: string) => Promise<number>;

/**
 * The 429 page (D-084 item 13). An open tab's minute refresh that hits the limit makes Next load the
 * address in full, so the answer is a page that reloads itself when the minute is over — the tab comes
 * back on its own (code review: a plain-text 429 left it stuck). Both languages: no client is known here.
 */
const LIMITED_PAGE = (retry: number) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta http-equiv="refresh" content="${retry}">
<title>Website status</title></head>
<body style="margin:0;font-family:system-ui,sans-serif;line-height:1.5;padding:3rem 1rem;max-width:36rem;margin-inline:auto">
<h1 style="font-size:1.25rem;margin:0 0 .5rem">Too many requests — please try again in a minute.</h1>
<p style="margin:0 0 1rem">This page reloads by itself.</p>
<p lang="th" style="margin:0">มีการเรียกหน้านี้บ่อยเกินไป หน้านี้จะโหลดใหม่เองในอีกหนึ่งนาที</p>
</body></html>
`;

/** The real counter, as the service role (server only: the proxy). */
export const countHit: CountHit = async (key) => {
  const env = serverEnv();
  const db = createServiceClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await db
    .rpc('status_page_hit', { p_key: key })
    .abortSignal(AbortSignal.timeout(COUNT_TIMEOUT_MS));
  if (error) throw new Error(error.message);
  if (typeof data !== 'number') throw new Error('status_page_hit returned no count');
  return data;
};

/** IPs this instance already refused this minute, with when the minute ends (not a counter). */
const blocked = new Map<string, number>();

export function forgetBlocked(): void {
  blocked.clear();
}

function limited(now: number): NextResponse {
  const retry = Math.max(1, 60 - Math.floor((now % 60_000) / 1000));
  return new NextResponse(LIMITED_PAGE(retry), {
    status: 429,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'retry-after': String(retry),
      'cache-control': 'no-store',
    },
  });
}

/**
 * A 429 when this IP is over the limit this minute, else null. A counter that can't be reached (or
 * takes over 300 ms) lets the page through and logs it: the status page staying up matters more
 * (D-084 item 11).
 */
export async function statusRateLimit(
  headers: Headers,
  { count = countHit, now = Date.now(), secret }: { count?: CountHit; now?: number; secret?: string } = {},
): Promise<NextResponse | null> {
  const ip = clientIp(headers);
  if (!ip) return null;
  let key: string;
  let hits: number;
  try {
    key = await ipKey(ip, secret ?? serverEnv().SUPABASE_SERVICE_ROLE_KEY);
    const until = blocked.get(key);
    if (until !== undefined) {
      if (now < until) return limited(now);
      blocked.delete(key);
    }
    hits = await count(key);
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
  if (blocked.size >= MEMO_MAX) blocked.clear();
  blocked.set(key, Math.floor(now / 60_000) * 60_000 + 60_000);
  return limited(now);
}
