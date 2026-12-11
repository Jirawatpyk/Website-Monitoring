set local lock_timeout = '5s';

-- S21 (FR-16, D-084): the public client status page at /status/<slug>.

-- ── Which client has a page ──────────────────────────────────────────────────────────────────────
-- null = no page ("Not set up"). An internal client never has one (D-084 item 4). The row audit
-- trigger (clients_audit) records every change as client.update with the slug before and after.
alter table public.clients
  add column status_slug text,
  add constraint clients_status_slug_format
    check (status_slug is null or (length(status_slug) between 3 and 40
                                   and status_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')),
  add constraint clients_status_slug_external check (status_slug is null or not is_internal),
  add constraint clients_status_slug_key unique (status_slug);

-- ── set_client_status_page: Organisation › Clients "Status page" ─────────────────────────────────
-- p_slug null or '' takes the page down. Admin only; the constraints above hold for a direct write too.
create function public.set_client_status_page(p_client_id uuid, p_slug text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.clients%rowtype;
  v_slug text := nullif(lower(btrim(coalesce(p_slug, ''))), '');
begin
  perform private.require_admin('Only an Admin can set up a client status page');
  if v_slug is not null and (length(v_slug) not between 3 and 40 or v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$') then
    raise exception 'Use 3–40 lower-case letters, digits and single hyphens, like bangkok-airways'
      using errcode = '22023', hint = 'bad_slug';
  end if;

  select * into v from public.clients where id = p_client_id for update;
  if not found then
    raise exception 'That client no longer exists' using errcode = 'P0002';
  end if;
  if v.is_internal and v_slug is not null then
    raise exception 'Internal clients get no status page' using errcode = '22023', hint = 'internal_client';
  end if;
  if v.status_slug is not distinct from v_slug then
    return v_slug;
  end if;
  if v_slug is not null and exists (select 1 from public.clients c where c.status_slug = v_slug and c.id <> p_client_id) then
    raise exception 'Another client already uses that address' using errcode = '23505', hint = 'slug_taken';
  end if;

  update public.clients set status_slug = v_slug where id = p_client_id;
  return v_slug;
end;
$$;

revoke execute on function public.set_client_status_page(uuid, text) from public, anon;
grant execute on function public.set_client_status_page(uuid, text) to authenticated;

-- ── status_page_client: the one read that scopes a public page ───────────────────────────────────
-- Service role only (the page's server code). Returns the client and only its own live sites, or
-- null for an unknown slug, a client without a page or an internal client (the same 404, D-084 item 4).
-- Every later read of the page filters on these site ids.
create function public.status_page_client(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'language', c.language,
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id,
               'name', s.name,
               'tier', s.tier,
               'monitoring_started_at', s.monitoring_started_at,
               'created_at', s.created_at,
               'url', (select m.url from public.monitors m
                       where m.site_id = s.id and m.is_primary and m.removed_at is null
                       order by m.created_at limit 1))
             order by s.name)
      from public.sites s
      where s.client_id = c.id and s.is_active), '[]'::jsonb))
  from public.clients c
  where c.status_slug = lower(btrim(p_slug)) and not c.is_internal
$$;

revoke execute on function public.status_page_client(text) from public, anon, authenticated;
grant execute on function public.status_page_client(text) to service_role;

-- ── Rate limit: 60 requests a minute per IP (D-084 item 11) ──────────────────────────────────────
-- A fixed one-minute window. `key` is an HMAC-SHA-256 of the IP (an IPv6 address by its /64) keyed
-- by a server secret, never the IP. Kept 10 min.
-- A counter row has no id / updated_at on purpose: a natural key, written only by status_page_hit
-- (like engine_sweep_minutes, D-014). Unlogged: a crash may only reset the counts, and every page
-- view writes here, so no WAL for it; fillfactor 50 keeps the increments HOT updates (db review).
-- The minute leads the key, so the purge reads a range, not the whole table.
create unlogged table public.status_page_hits (
  window_start timestamptz not null,
  key text not null check (key ~ '^[0-9a-f]{64}$'),
  hits integer not null default 1,
  primary key (window_start, key)
) with (fillfactor = 50);

alter table public.status_page_hits enable row level security;
revoke all on public.status_page_hits from public, anon, authenticated;
grant all on public.status_page_hits to service_role;

-- Counts one request and returns the count in this minute (the caller refuses above 60). Past 61 the
-- row isn't written again (db review: a refused request costs no update); it still answers 61.
create function public.status_page_hit(p_key text)
returns integer
language sql
volatile
set search_path = ''
as $$
  with u as (
    insert into public.status_page_hits as h (window_start, key)
    values (date_trunc('minute', now()), p_key)
    on conflict (window_start, key) do update set hits = h.hits + 1 where h.hits <= 60
    returning h.hits
  )
  select coalesce((select hits from u), 61)
$$;

revoke execute on function public.status_page_hit(text) from public, anon, authenticated;
grant execute on function public.status_page_hit(text) to service_role;

select cron.schedule(
  'status-page-hits-purge',
  '*/10 * * * *',
  $$delete from public.status_page_hits where window_start < now() - interval '10 minutes'$$
);

-- ── The page's stopped stretches, for its own sites only ─────────────────────────────────────────
-- As site_stopped_spans (D-073 item 12), but scoped to the client's site ids, so a public hit reads
-- only that client's audit rows (through audit_log_entity_idx: entity, entity_id, at).
create function public.status_page_stopped_spans(p_site_ids uuid[], p_from timestamptz, p_to timestamptz)
returns table (site_id uuid, stopped_at timestamptz, started_at timestamptz)
language sql
stable
set search_path = ''
as $$
  with t as (
    select a.entity_id as site_id, a.at, (a.after ->> 'is_active')::boolean as on_
    from public.audit_log a
    where a.entity = 'site' and a.entity_id = any(p_site_ids)
      and a.before ? 'is_active' and a.after ? 'is_active'
      and (a.before ->> 'is_active') is distinct from (a.after ->> 'is_active')
  ), s as (
    select site_id, at, on_,
      lead(at) over (partition by site_id order by at) as next_at,
      lead(on_) over (partition by site_id order by at) as next_on
    from t
  )
  select site_id, at, case when next_on then next_at end
  from s
  where not on_ and at < p_to and coalesce(case when next_on then next_at end, 'infinity') > p_from
$$;

revoke execute on function public.status_page_stopped_spans(uuid[], timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.status_page_stopped_spans(uuid[], timestamptz, timestamptz) to service_role;
