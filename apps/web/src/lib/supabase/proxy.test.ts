// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubServerEnv } from '../../../test/env';
import { updateSession } from './proxy';

// Supabase is replaced by a fake whose session we control.
const auth = vi.hoisted(() => ({ getClaims: vi.fn(), signOut: vi.fn() }));
vi.mock('@supabase/ssr', () => ({ createServerClient: () => ({ auth }) }));

const signedInAs = (email: string | null) =>
  auth.getClaims.mockResolvedValue({ data: email === null ? null : { claims: { email } } });

const visit = (path: string) => updateSession(new NextRequest(`http://localhost:3500${path}`));

beforeEach(() => {
  stubServerEnv();
  auth.signOut.mockResolvedValue({ error: null });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('updateSession (auth proxy)', () => {
  it('sends signed-out people to /login and keeps where they were going', async () => {
    signedInAs(null);
    const response = await visit('/incidents/INC-1?ack=1');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'http://localhost:3500/login?next=%2Fincidents%2FINC-1%3Fack%3D1',
    );
  });

  it('turns an OAuth refusal sent to the Site URL into the refusal card', async () => {
    signedInAs(null);
    const response = await visit(
      "/?error=access_denied&error_description=You're+not+on+the+DxT+Monitor+access+list+yet.",
    );
    expect(response.headers.get('location')).toBe('http://localhost:3500/login?error=access');
  });

  it('lets public paths through without a session', async () => {
    signedInAs(null);
    const response = await visit('/api/cron/engine');
    expect(response.headers.get('location')).toBeNull();
  });

  it('the status page skips the session and goes through the rate limit (S21, D-084)', async () => {
    const rateLimit = vi.fn().mockResolvedValue(null);
    const response = await updateSession(new NextRequest('http://localhost:3500/status/acme'), { rateLimit });
    expect(response.headers.get('location')).toBeNull();
    expect(rateLimit).toHaveBeenCalledOnce();
    expect(auth.getClaims).not.toHaveBeenCalled();
  });

  it('the status page answers the limiter’s 429', async () => {
    const rateLimit = vi.fn().mockResolvedValue(new Response('slow down', { status: 429 }));
    const response = await updateSession(new NextRequest('http://localhost:3500/status/acme'), { rateLimit });
    expect(response.status).toBe(429);
  });

  it.each(['POST', 'PUT', 'DELETE'])(
    'the status page refuses %s with 405 before counting',
    async (method) => {
      const rateLimit = vi.fn();
      const response = await updateSession(new NextRequest('http://localhost:3500/status/acme', { method }), {
        rateLimit,
      });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET, HEAD');
      expect(rateLimit).not.toHaveBeenCalled();
    },
  );

  it('HEAD on the status page is counted like GET', async () => {
    const rateLimit = vi.fn().mockResolvedValue(null);
    await updateSession(new NextRequest('http://localhost:3500/status/acme', { method: 'HEAD' }), {
      rateLimit,
    });
    expect(rateLimit).toHaveBeenCalledOnce();
  });

  it('a page that only starts with "status" is not the status page', async () => {
    signedInAs(null);
    const rateLimit = vi.fn();
    const response = await updateSession(new NextRequest('http://localhost:3500/statusX'), { rateLimit });
    expect(rateLimit).not.toHaveBeenCalled();
    expect(response.status).toBe(307);
  });

  it('lets a company account through', async () => {
    signedInAs('arm@dxt.example');
    const response = await visit('/incidents');
    expect(response.headers.get('location')).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('signs out and rejects an account from another domain', async () => {
    signedInAs('someone@gmail.com');
    const response = await visit('/incidents');
    expect(response.headers.get('location')).toBe('http://localhost:3500/login?error=domain');
    expect(auth.signOut).toHaveBeenCalledOnce();
    const cookie = response.cookies.get('dxt_refused_email');
    expect(cookie?.value).toBe('someone@gmail.com');
    expect(cookie).toMatchObject({ httpOnly: true, path: '/login', maxAge: 60 });
  });

  it('rejects everyone when ALLOWED_EMAIL_DOMAIN is not set (fail closed)', async () => {
    stubServerEnv({ ALLOWED_EMAIL_DOMAIN: '' });
    signedInAs('arm@dxt.example');
    const response = await visit('/');
    expect(response.headers.get('location')).toBe('http://localhost:3500/login?error=domain');
  });
});
