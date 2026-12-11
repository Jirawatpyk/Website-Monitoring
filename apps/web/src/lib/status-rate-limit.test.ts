// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STATUS_LIMIT_PER_MINUTE,
  clientIp,
  forgetBlocked,
  ipBucket,
  ipKey,
  statusRateLimit,
} from './status-rate-limit';

const SECRET = 'test-secret-not-real';
beforeEach(() => forgetBlocked());

/** A counter like `status_page_hit`: per key, in one minute. */
function counter() {
  const hits = new Map<string, number>();
  return {
    keys: hits,
    count: vi.fn(async (key: string) => {
      const n = (hits.get(key) ?? 0) + 1;
      hits.set(key, n);
      return n;
    }),
  };
}

const from = (ip: string) => new Headers({ 'x-real-ip': ip });

describe('status page rate limit (S21, D-084 item 11)', () => {
  it('the 60th request in a minute is served, the 61st gets 429 with Retry-After', async () => {
    const c = counter();
    const now = Date.parse('2026-12-11T05:00:15Z');
    for (let i = 0; i < STATUS_LIMIT_PER_MINUTE; i++) {
      expect(await statusRateLimit(from('203.0.113.7'), { count: c.count, now, secret: SECRET })).toBeNull();
    }
    const r = await statusRateLimit(from('203.0.113.7'), { count: c.count, now, secret: SECRET });
    expect(r?.status).toBe(429);
    expect(r?.headers.get('retry-after')).toBe('45');
    const html = await r!.text();
    expect(html).toContain('try again in a minute');
    expect(html).toContain('<meta http-equiv="refresh" content="45">');
    expect(r?.headers.get('content-type')).toContain('text/html');
  });

  it('another IP is not affected', async () => {
    const c = counter();
    for (let i = 0; i < 61; i++)
      await statusRateLimit(from('203.0.113.7'), { count: c.count, secret: SECRET });
    expect(await statusRateLimit(from('198.51.100.2'), { count: c.count, secret: SECRET })).toBeNull();
  });

  it('only a keyed hash of the IP reaches the counter', async () => {
    const c = counter();
    await statusRateLimit(from('203.0.113.7'), { count: c.count, secret: SECRET });
    const [key] = [...c.keys.keys()];
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).toBe(await ipKey('203.0.113.7', SECRET));
    expect(key).not.toBe(await ipKey('203.0.113.7', 'another-secret'));
    expect(key).not.toContain('203');
  });

  it('a counter that fails lets the page through and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await statusRateLimit(from('203.0.113.7'), {
      count: vi.fn().mockRejectedValue(new Error('down')),
      secret: SECRET,
    });
    expect(r).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('status_rate_limit_failed'));
    log.mockRestore();
  });

  it('with no IP (a local run) nothing is counted', async () => {
    const c = counter();
    expect(await statusRateLimit(new Headers(), { count: c.count, secret: SECRET })).toBeNull();
    expect(c.count).not.toHaveBeenCalled();
  });

  it('once refused, the rest of the minute is answered from memory: no database write', async () => {
    const c = counter();
    const now = Date.parse('2026-12-11T05:00:15Z');
    for (let i = 0; i < 61; i++)
      await statusRateLimit(from('203.0.113.7'), { count: c.count, now, secret: SECRET });
    expect(c.count).toHaveBeenCalledTimes(61);
    const again = await statusRateLimit(from('203.0.113.7'), {
      count: c.count,
      now: now + 30_000,
      secret: SECRET,
    });
    expect(again?.status).toBe(429);
    expect(c.count).toHaveBeenCalledTimes(61);
    // the next minute counts again
    await statusRateLimit(from('203.0.113.7'), { count: c.count, now: now + 60_000, secret: SECRET });
    expect(c.count).toHaveBeenCalledTimes(62);
  });

  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['2001:db8:85a3:12:8a2e:370:7334:1', '2001:db8:85a3:12::/64'],
    ['2001:DB8:85a3:12::1', '2001:db8:85a3:12::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8:1::1', '2001:db8:1:0::/64'],
    ['2001:db8:1:0:1:2:3:4', '2001:db8:1:0::/64'],
    ['2001:0db8:0001:0000::9', '2001:db8:1:0::/64'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
  ])('ipBucket %s → %s (an IPv6 host counts by its /64)', (ip, bucket) => {
    expect(ipBucket(ip)).toBe(bucket);
  });

  it.each([
    [{ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '1.1.1.1' }, '203.0.113.7'],
    [{ 'x-forwarded-for': '198.51.100.2, 10.0.0.1' }, '198.51.100.2'],
    [{}, null],
  ])('clientIp %j → %s', (h, ip) => {
    expect(clientIp(new Headers(h))).toBe(ip);
  });
});
