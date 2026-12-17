import type { BrowserContext } from '@playwright/test';
import { createServerClient } from '@supabase/ssr';

/**
 * Signed-in e2e flows against the LOCAL Supabase stack only (`pnpm db:start`, seeded by
 * `pnpm db:reset`). Google can't be scripted, so a test user gets a throwaway password through the
 * local admin API and the session cookies are put into the browser — what /auth/callback would set.
 * Enabled with E2E_LOCAL_SUPABASE=1, and only for a local Supabase URL.
 */
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
// The Supabase CLI's well-known local demo keys — not secrets, and never sent to a non-local URL.
const PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const SECRET_KEY = process.env.E2E_SUPABASE_SECRET_KEY ?? 'sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz';
const PASSWORD = 'e2e-local-only-Password-1';

export const localSupabaseEnabled =
  process.env.E2E_LOCAL_SUPABASE === '1' && /^http:\/\/(127\.0\.0\.1|localhost):/.test(SUPABASE_URL);

/** Every helper refuses to run unless the target is the local stack — never send these keys elsewhere. */
function assertLocal(): void {
  if (!localSupabaseEnabled)
    throw new Error('local Supabase only: set E2E_LOCAL_SUPABASE=1 and a localhost URL');
}

async function admin(path: string, init: RequestInit = {}): Promise<unknown> {
  assertLocal();
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    ...init,
    headers: {
      apikey: SECRET_KEY,
      Authorization: `Bearer ${SECRET_KEY}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Whether `email` signs in with the test password (a throwaway session; nothing else changes). */
async function passwordWorks(email: string): Promise<boolean> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) {
    // Only a wrong password means "set it"; anything else (a rate limit, a 5xx) must not fall through to
    // the reset that signs the person out everywhere.
    const body = (await res.json().catch(() => ({}))) as { error_code?: string; error?: string };
    if (res.status === 400 && (body.error_code === 'invalid_credentials' || body.error === 'invalid_grant'))
      return false;
    throw new Error(`password check for ${email}: ${res.status} ${JSON.stringify(body)}`);
  }
  // End just this check's session, so the person's device list doesn't grow with every run.
  const { access_token } = (await res.json()) as { access_token: string };
  await fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${access_token}` },
  });
  return true;
}

/** The auth user for `email` (created without an allowlist row if missing), with the test password. */
export async function ensureUser(email: string): Promise<string> {
  const list = (await admin('/auth/v1/admin/users?per_page=1000')) as {
    users: { id: string; email: string }[];
  };
  const found = list.users.find((u) => u.email === email);
  if (found) {
    // Setting a password ends every session the person has (GoTrue), and since S16 a session that's gone
    // is refused at once (`my_access` → ended): resetting it on each call signed out the same person's
    // tests running alongside (S16 PR 3 code review). Only set it when the test password doesn't work yet.
    if (await passwordWorks(email)) return found.id;
    await admin(`/auth/v1/admin/users/${found.id}`, {
      method: 'PUT',
      body: JSON.stringify({ password: PASSWORD }),
    });
    return found.id;
  }
  const created = (await admin('/auth/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }),
  })) as { id: string };
  return created.id;
}

/**
 * A person of a spec's own (S16 PR 3): added to the access list by the seeded Admin through
 * `invite_user`, then signed up, so the sign-up trigger makes the profile. Specs that sign a person out
 * everywhere use one of these, never a seeded person other specs are signed in as at the same time.
 */
export async function ensurePerson(email: string, role: string): Promise<{ id: string; name: string }> {
  const tao = await clientFor('tao@example.test');
  const { error } = await tao.rpc('invite_user', { p_email: email, p_role: role });
  if (error && !['already_member', 'already_invited'].includes(error.hint ?? ''))
    throw new Error(`invite_user ${email}: ${error.message}`);
  const id = await ensureUser(email);
  const [p] = (await admin(`/rest/v1/profiles?select=display_name&id=eq.${id}`)) as {
    display_name: string;
  }[];
  if (!p) throw new Error(`no profile for ${email}`);
  return { id, name: p.display_name };
}

/** A Node client signed in as `email` (the local stack only), for set-up calls made as that person. */
async function clientFor(email: string) {
  assertLocal();
  await ensureUser(email);
  const c = createServerClient(SUPABASE_URL, PUBLISHABLE_KEY, {
    cookies: { getAll: () => [], setAll: () => {} },
  });
  const { error } = await c.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`sign-in failed for ${email}: ${error.message}`);
  return c;
}

/** A seeded site's id (layout checks of the pages under /sites). */
export async function anySiteId(): Promise<string> {
  // A live seed site: an "E2E …" site another spec makes (and retires) in parallel sorts first by name and
  // may be gone or hidden from the list by the time the page loads (CI #212: phone-bar timed out on it).
  const [site] = (await admin(
    '/rest/v1/sites?select=id&is_active=eq.true&name=not.like.E2E*&order=name&limit=1',
  )) as { id: string }[];
  return site!.id;
}

/**
 * A live site with an incident whose cause is worded (Site detail's fullest page: its incident list,
 * long causes) — the seed's MuvMi; any live site when there is none.
 */
export async function busySiteId(): Promise<string> {
  const [i] = (await admin(
    '/rest/v1/incidents?select=site_id,sites!inner(is_active)&sites.is_active=eq.true&order=started_at.desc&limit=1',
  )) as { site_id: string }[];
  return i?.site_id ?? anySiteId();
}

/** Set a profile's is_active through the local service role. */
export async function setActive(userId: string, isActive: boolean): Promise<void> {
  await admin(`/rest/v1/profiles?id=eq.${userId}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ is_active: isActive }),
  });
}

/** Take a person off the weekly summary email (D-080): a run that stopped half way left them on it. */
export async function clearWeekly(userId: string): Promise<void> {
  await admin(`/rest/v1/profiles?id=eq.${userId}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ gets_weekly_summary: false }),
  });
}

/** Put a seeded person's role back (S16 users.spec: a run that stopped half way). */
export async function setRole(email: string, role: string): Promise<void> {
  await admin(`/rest/v1/profiles?email=eq.${encodeURIComponent(email)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ role }),
  });
}

/** Stamp an `agent_heartbeats` row (S12a): an aged `engine-sweep` puts the Overview in its fault state. */
export async function setBeat(name: string, at: Date): Promise<void> {
  await admin('/rest/v1/agent_heartbeats?on_conflict=name', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ name, last_seen_at: at.toISOString() }),
  });
}

/** The n-th live seeded site by name: specs running in both projects at once each take their own. */
export async function nthLiveSiteId(n: number): Promise<string> {
  const [site] = (await admin(
    `/rest/v1/sites?select=id&is_active=eq.true&name=not.like.E2E*&order=name&offset=${n}&limit=1`,
  )) as { id: string }[];
  return site!.id;
}

/** Write a site's `site_expiry` row (S13): the Expiry page, the Sites column and Check now's 60 s guard read it. */
export async function setSiteExpiry(siteId: string, row: Record<string, string | null>): Promise<void> {
  await admin('/rest/v1/site_expiry?on_conflict=site_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ site_id: siteId, host: 'e2e.example.test', ...row }),
  });
}

/** Remove a site's `site_expiry` row: the seed has none, so the page reads "not checked yet" again. */
export async function clearSiteExpiry(siteId: string): Promise<void> {
  await admin(`/rest/v1/site_expiry?site_id=eq.${siteId}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=minimal' },
  });
}

/**
 * Set or clear a site's mute end (`sites.muted_until`, what the Overview and Sites read). A mute that ends on a
 * later Bangkok day has the longest Muted badge ("until Wed 30 Dec 23:59"); a spec pins one so the run doesn't
 * depend on the hour CI starts (a 4 h mute crossed midnight on main, 17 Dec 2026).
 */
export async function setMutedUntil(siteId: string, until: Date | null): Promise<void> {
  await admin(`/rest/v1/sites?id=eq.${siteId}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      muted_until: until?.toISOString() ?? null,
      mute_reason: until ? 'E2E later-day mute' : null,
      muted_at: until ? new Date().toISOString() : null,
    }),
  });
}

/** Remove a beat: a sweep that never ran is no fault (the seed state; a fresh stamp would age into one). */
export async function clearBeat(name: string): Promise<void> {
  await admin(`/rest/v1/agent_heartbeats?name=eq.${encodeURIComponent(name)}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=minimal' },
  });
}

/**
 * After a run: the `E2E …` sites the specs made stop being monitored, so the next local run doesn't
 * render (and the engine doesn't judge) a hundred leftover sites and incidents (S12b retro). Each spec
 * makes its own sites, so none relies on an earlier run's.
 */
export async function retireE2ESites(): Promise<void> {
  await admin('/rest/v1/sites?name=like.E2E*&is_active=eq.true', {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ is_active: false }),
  });
}

/** Sign `email` in and copy the session cookies into the browser context. */
export async function signIn(context: BrowserContext, baseURL: string, email: string): Promise<void> {
  assertLocal();
  const jar = new Map<string, string>();
  const supabase = createServerClient(SUPABASE_URL, PUBLISHABLE_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => cookies.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  const { error } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`sign-in failed for ${email}: ${error.message}`);
  await context.addCookies([...jar].map(([name, value]) => ({ name, value, url: baseURL })));
}

/**
 * Opens a DOWN incident (Chat + owner email queued, as the engine would) on a new site whose
 * primary owner is `ownerEmail`, so tests never compete for seeded sites. Returns the incident id.
 * `ageMinutes` backdates it: an incident left unacked for hours ("since yesterday 14:10", "11 h 34 min
 * unacked") is the longest copy a page has to fit.
 */
export async function openTestIncident(ownerEmail: string, { ageMinutes = 2 } = {}): Promise<string> {
  const [owner] = (await admin(`/rest/v1/profiles?select=id&email=eq.${encodeURIComponent(ownerEmail)}`)) as {
    id: string;
  }[];
  const [client] = (await admin('/rest/v1/clients?select=id&limit=1')) as { id: string }[];
  const [site] = (await admin('/rest/v1/sites?select=id', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      client_id: client!.id,
      name: `E2E ${crypto.randomUUID().slice(0, 8)}`,
      tier: 1,
      primary_owner_id: owner!.id,
    }),
  })) as { id: string }[];
  const now = Date.now();
  return (await admin('/rest/v1/rpc/engine_open_incident', {
    method: 'POST',
    body: JSON.stringify({
      p_site_id: site!.id,
      p_monitor_id: null,
      p_trigger: 'hard_fail',
      p_severity: 'down',
      p_started_at: new Date(now - ageMinutes * 60_000).toISOString(),
      p_detected_at: new Date(now - (ageMinutes - 1) * 60_000).toISOString(),
      p_round_at: new Date(now - ageMinutes * 60_000).toISOString(),
      p_context: { cause: 'HTTP 500 (SIN, TYO)', confirmingLocations: 2 },
      p_notify: true,
    }),
  })) as string;
}

/**
 * S11: the client-update track fires on the incident (as the engine runner would once it was due), on
 * a client whose AM is `amEmail`. Returns the client's name.
 */
export async function fireClientUpdate(incidentId: string, amEmail: string): Promise<string> {
  const [am] = (await admin(`/rest/v1/profiles?select=id&email=eq.${encodeURIComponent(amEmail)}`)) as {
    id: string;
  }[];
  const [inc] = (await admin(`/rest/v1/incidents?select=site_id&id=eq.${incidentId}`)) as {
    site_id: string;
  }[];
  const name = `E2E client ${crypto.randomUUID().slice(0, 8)}`;
  const [client] = (await admin('/rest/v1/clients?select=id', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ name, am_user_id: am!.id, language: 'th' }),
  })) as { id: string }[];
  await admin(`/rest/v1/sites?id=eq.${inc!.site_id}`, {
    method: 'PATCH',
    body: JSON.stringify({ client_id: client!.id }),
  });
  await admin('/rest/v1/rpc/engine_client_update_due', {
    method: 'POST',
    body: JSON.stringify({
      p_incident_id: incidentId,
      p_due_at: new Date(Date.now() - 60_000).toISOString(),
    }),
  });
  return name;
}

/** The incident's ACKNOWLEDGED messages: channel and status. */
export async function ackMessages(incidentId: string): Promise<{ channel: string; status: string }[]> {
  return (await admin(
    `/rest/v1/notifications?select=channel,status&incident_id=eq.${incidentId}&template=eq.acknowledged&order=channel`,
  )) as { channel: string; status: string }[];
}

/** The audit rows of a site and its monitors, oldest first: action and actor email (S05 Done-when 3). */
export async function siteAudit(siteId: string): Promise<{ action: string; actor: string | null }[]> {
  const monitors = (await admin(`/rest/v1/monitors?select=id&site_id=eq.${siteId}`)) as { id: string }[];
  const ids = [siteId, ...monitors.map((m) => m.id)].join(',');
  const rows = (await admin(
    `/rest/v1/audit_log?select=action,actor:profiles(email)&entity_id=in.(${ids})&order=at`,
  )) as { action: string; actor: { email: string } | null }[];
  return rows.map((r) => ({ action: r.action, actor: r.actor?.email ?? null }));
}

/** How many escalation saves the audit log holds (S08: one row per save, with the note). */
export async function escalationAudit(): Promise<number> {
  const rows = (await admin(`/rest/v1/audit_log?select=id&action=eq.escalation.update`)) as unknown[];
  return rows.length;
}

/**
 * Recovers the test incident and settles it (two OK rounds), as the engine would: it reaches Needs
 * root cause (or stays in Monitoring when a root cause was written first) and Resolve opens (S07).
 */
export async function settleTestIncident(incidentId: string): Promise<void> {
  const now = Date.now();
  await admin('/rest/v1/rpc/engine_recover_incident', {
    method: 'POST',
    body: JSON.stringify({
      p_incident_id: incidentId,
      p_from: 'unacked',
      p_to: 'monitoring',
      p_recovered_at: new Date(now - 60_000).toISOString(),
      p_round_at: new Date(now - 60_000).toISOString(),
      p_context: { okLocations: 3 },
      p_notify: false,
    }),
  });
  await admin('/rest/v1/rpc/engine_settle_incident', {
    method: 'POST',
    body: JSON.stringify({
      p_incident_id: incidentId,
      p_from: 'monitoring',
      p_to: 'needs_root_cause',
      p_at: new Date(now - 30_000).toISOString(),
      p_round_at: new Date(now - 30_000).toISOString(),
    }),
  });
}

/** The incident's messages of one template: channel and status (NOTE, RESOLVED — S07). */
export async function incidentMessages(
  incidentId: string,
  template: string,
): Promise<{ channel: string; status: string }[]> {
  return (await admin(
    `/rest/v1/notifications?select=channel,status&incident_id=eq.${incidentId}&template=eq.${template}&order=channel,created_at`,
  )) as { channel: string; status: string }[];
}

/** The site an incident is on: its id and name (S09 maintenance flows). */
export async function siteOf(incidentId: string): Promise<{ id: string; name: string }> {
  const [i] = (await admin(`/rest/v1/incidents?select=site_id,sites(name)&id=eq.${incidentId}`)) as {
    site_id: string;
    sites: { name: string };
  }[];
  return { id: i!.site_id, name: i!.sites.name };
}
/**
 * S09d: a live `E2E …` site whose home page differs from its baseline by a new script domain and a title
 * — a baseline from a plain fetch 90 min ago (recording backdated past its 14 days), the injected fetch
 * 10 min ago, and the Page change incident the engine would open. Returns the ids.
 */
export async function openPageChangeIncident(ownerEmail: string): Promise<{
  incidentId: string;
  siteId: string;
  monitorId: string;
  checkId: string;
}> {
  const [owner] = (await admin(`/rest/v1/profiles?select=id&email=eq.${encodeURIComponent(ownerEmail)}`)) as {
    id: string;
  }[];
  const [client] = (await admin('/rest/v1/clients?select=id&limit=1')) as {
    id: string;
  }[];
  const tag = crypto.randomUUID().slice(0, 8);
  const [site] = (await admin('/rest/v1/sites?select=id', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      client_id: client!.id,
      name: `E2E ${tag}`,
      tier: 1,
      primary_owner_id: owner!.id,
    }),
  })) as { id: string }[];
  const url = `https://e2e-${tag}.example.test/`;
  const [monitor] = (await admin('/rest/v1/monitors?select=id', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      site_id: site!.id,
      type: 'http',
      is_primary: true,
      url,
    }),
  })) as { id: string }[];
  const now = Date.now();
  const base = {
    title: `E2E ${tag}`,
    description: 'Fly to Taipei',
    robots: 'index, follow',
    canonical: url,
    h1: 'Welcome',
    scripts: ['static-cdn.example', 'tag-manager.example'],
    links: [`e2e-${tag}.example.test`, 'booking.example'],
  };
  const injected = {
    ...base,
    title: `E2E ${tag} | Lucky Deals`,
    scripts: [...base.scripts, 'evil-cdn.example'],
  };
  const plain = async (minAgo: number, fingerprint: object) =>
    (
      (await admin('/rest/v1/crawler_checks?select=id', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          monitor_id: monitor!.id,
          view: 'plain',
          checked_at: new Date(now - minAgo * 60_000).toISOString(),
          outcome: 'pass',
          usable: true,
          status_code: 200,
          scan_complete: true,
          fingerprint,
        }),
      })) as { id: string }[]
    )[0]!.id;
  const first = await plain(90, base);
  await admin('/rest/v1/rpc/crawler_set_baseline', {
    method: 'POST',
    body: JSON.stringify({ p_check_id: first }),
  });
  await admin(`/rest/v1/page_baselines?monitor_id=eq.${monitor!.id}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      first_set_at: new Date(now - 15 * 86_400_000).toISOString(),
    }),
  });
  const checkId = await plain(10, injected);
  const detail = {
    kind: 'content_change',
    path: '/',
    changes: [
      { field: 'title', was: base.title, now: injected.title },
      { field: 'scripts', added: ['evil-cdn.example'], removed: [] },
    ],
    newScriptDomains: ['evil-cdn.example'],
    newLinkDomains: [],
    firstSeenAt: new Date(now - 10 * 60_000).toISOString(),
    held: 1,
    checkId,
    checkedAt: new Date(now - 10 * 60_000).toISOString(),
  };
  const incidentId = (await admin('/rest/v1/rpc/engine_open_incident', {
    method: 'POST',
    body: JSON.stringify({
      p_site_id: site!.id,
      p_monitor_id: monitor!.id,
      p_trigger: 'content_change',
      p_severity: 'problem',
      p_started_at: new Date(now - 10 * 60_000).toISOString(),
      p_detected_at: new Date(now - 9 * 60_000).toISOString(),
      p_round_at: new Date(now - 9 * 60_000).toISOString(),
      p_context: {
        cause: '/ · new script domain evil-cdn.example',
        summary: '2 changes · new script domain evil-cdn.example',
        detail,
      },
      p_notify: true,
    }),
  })) as string;
  return { incidentId, siteId: site!.id, monitorId: monitor!.id, checkId };
}

/**
 * S12b: a live Tier 1 `E2E HC …` site with a home page monitor (a manual incident needs one), on its own
 * client whose AM is `amEmail`, owned by `ownerEmail` — for the hand check. Returns its name.
 */
export async function newHandCheckSite(ownerEmail: string, amEmail: string): Promise<string> {
  const idOf = async (email: string) =>
    (
      (await admin(`/rest/v1/profiles?select=id&email=eq.${encodeURIComponent(email)}`)) as { id: string }[]
    )[0]!.id;
  const insert = async (table: string, row: object) =>
    (
      (await admin(`/rest/v1/${table}?select=id`, {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(row),
      })) as { id: string }[]
    )[0]!.id;
  const tag = crypto.randomUUID().slice(0, 8);
  const client = await insert('clients', { name: `E2E HC client ${tag}`, am_user_id: await idOf(amEmail) });
  const name = `E2E HC ${tag}`;
  const site = await insert('sites', {
    client_id: client,
    name,
    tier: 1,
    primary_owner_id: await idOf(ownerEmail),
  });
  await insert('monitors', {
    site_id: site,
    type: 'http',
    is_primary: true,
    url: `https://hc-${tag}.example.test/`,
  });
  return name;
}

/**
 * D-055 item 7: the hand-check site `name` had a probes DOWN 40 min ago that recovered 20 min ago, as
 * the engine would have recorded it (Monitoring). Returns the incident id.
 */
export async function recoveredIncidentOn(name: string): Promise<string> {
  const [site] = (await admin(
    `/rest/v1/sites?select=id,monitors(id)&name=eq.${encodeURIComponent(name)}`,
  )) as { id: string; monitors: { id: string }[] }[];
  const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const id = (await admin('/rest/v1/rpc/engine_open_incident', {
    method: 'POST',
    body: JSON.stringify({
      p_site_id: site!.id,
      p_monitor_id: site!.monitors[0]?.id ?? null,
      p_trigger: 'hard_fail',
      p_severity: 'down',
      p_started_at: ago(40),
      p_detected_at: ago(39),
      p_round_at: ago(40),
      p_context: { cause: 'HTTP 500 (SIN, TYO)', confirmingLocations: 2 },
      p_notify: true,
    }),
  })) as string;
  await admin('/rest/v1/rpc/engine_recover_incident', {
    method: 'POST',
    body: JSON.stringify({
      p_incident_id: id,
      p_from: 'unacked',
      p_to: 'monitoring',
      p_recovered_at: ago(20),
      p_round_at: ago(20),
      p_context: {},
      p_notify: true,
      p_flip_ok: true,
    }),
  });
  return id;
}

/** The page_baseline.* audit rows of a monitor, oldest first (S09d Done-when 2). */
export async function baselineAudit(monitorId: string): Promise<string[]> {
  const rows = (await admin(
    `/rest/v1/audit_log?select=action&entity_id=eq.${monitorId}&action=like.page_baseline.*&order=at`,
  )) as { action: string }[];
  return rows.map((r) => r.action);
}

/**
 * Empties the on-call tables (S10), in the order their foreign keys allow: messages → events → swaps →
 * shifts, then the rotation. A spec that seeds a rotation calls it again when it ends.
 */
export async function resetOncall(): Promise<void> {
  await admin('/rest/v1/notifications?oncall_event_id=not.is.null', { method: 'DELETE' });
  for (const table of ['oncall_events', 'oncall_swaps', 'oncall_shifts', 'oncall_rotation']) {
    await admin(`/rest/v1/${table}?id=not.is.null`, { method: 'DELETE' });
  }
}

/**
 * A rotation of `emails` and four weekly shifts in that order from this week's Monday 09:00 Bangkok —
 * the first is live now (what `oncall_extend_shifts` makes after a save). Returns the user ids.
 */
export async function ensureRotation(emails: string[]): Promise<string[]> {
  await resetOncall();
  const ids: string[] = [];
  for (const email of emails) {
    const [p] = (await admin(`/rest/v1/profiles?select=id&email=eq.${encodeURIComponent(email)}`)) as {
      id: string;
    }[];
    if (!p) throw new Error(`no profile for ${email}`);
    ids.push(p.id);
  }
  await admin('/rest/v1/oncall_rotation', {
    method: 'POST',
    body: JSON.stringify(ids.map((user_id, i) => ({ user_id, position: i + 1 }))),
  });
  const hour = 3_600_000;
  const local = new Date(Date.now() + 7 * hour);
  const dow = local.getUTCDay() === 0 ? 7 : local.getUTCDay();
  let start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - (dow - 1), 2);
  if (start > Date.now()) start -= 7 * 24 * hour;
  await admin('/rest/v1/oncall_shifts', {
    method: 'POST',
    body: JSON.stringify(
      Array.from({ length: 4 }, (_, i) => ({
        user_id: ids[i % ids.length],
        starts_at: new Date(start + i * 7 * 24 * hour).toISOString(),
        ends_at: new Date(start + (i + 1) * 7 * 24 * hour).toISOString(),
        slot: (i % ids.length) + 1,
      })),
    ),
  });
  return ids;
}

/** After a run: every `e2e-…` status page address comes off its client (S21; the global teardown). */
export async function clearE2EStatusSlugs(): Promise<void> {
  await admin('/rest/v1/clients?status_slug=like.e2e-*', {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ status_slug: null }),
  });
}

/** Give a seeded client a status page address, or take it down with null (S21, D-084). */
export async function setStatusSlug(clientName: string, slug: string | null): Promise<void> {
  await admin(`/rest/v1/clients?name=eq.${encodeURIComponent(clientName)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ status_slug: slug }),
  });
}
