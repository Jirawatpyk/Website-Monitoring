-- S21 (D-084): the client status page — who sets it up (set_client_status_page and its audit row),
-- the slug rules, the one read that scopes a page (status_page_client: never another client's sites)
-- and the per-IP counter (status_page_hit).
begin;
\ir _helpers.psql
select plan(36);

-- ── Fixtures (as postgres) ───────────────────────────────────────────────
select tests.clear_sites();
update public.profiles set is_active = false where true;
create temp table ids (name text primary key, id uuid) on commit drop;
grant select on ids to anon, authenticated, service_role;
insert into ids values
  ('tao', tests.create_user('tao@pgtap.test', 'admin')),
  ('bua', tests.create_user('bua@pgtap.test', 'stakeholder')),
  ('mint', tests.create_user('mint@pgtap.test', 'viewer'));
create function pg_temp.uid(p text) returns uuid language sql as $$ select id from ids where name = p $$;
grant execute on function pg_temp.uid(text) to anon, authenticated, service_role;

insert into public.clients (id, name, am_user_id, language) values
  ('00000000-0000-0000-0000-0000000000c1', 'Acme pgTAP', pg_temp.uid('bua'), 'th'),
  ('00000000-0000-0000-0000-0000000000c2', 'Other pgTAP', null, 'en');
insert into public.clients (id, name, is_internal) values ('00000000-0000-0000-0000-0000000000c3', 'Internal pgTAP', true);
insert into public.sites (id, client_id, name, tier, is_active) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'Acme shop', 1, true),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1', 'Acme draft', 2, false),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c2', 'Other site', 1, true),
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c3', 'Internal site', 1, true);
insert into public.monitors (site_id, type, is_primary, url) values
  ('00000000-0000-0000-0000-0000000000a1', 'http', true, 'https://shop.acme.test/'),
  ('00000000-0000-0000-0000-0000000000b1', 'http', true, 'https://other.test/');

-- ── Defaults and the slug rules ──────────────────────────────────────────
select is((select count(*) from public.clients where status_slug is not null), 0::bigint,
  'no client has a page until an Admin sets one up');
select throws_ok($$update public.clients set status_slug = 'Bad Slug' where name = 'Acme pgTAP'$$,
  '23514', null, 'a slug is lower-case kebab (direct write too)');
select throws_ok($$update public.clients set status_slug = 'internal-co' where name = 'Internal pgTAP'$$,
  '23514', null, 'an internal client never has a page (direct write too)');

-- ── Who may set it up ────────────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('bua'));
select throws_ok($$select public.set_client_status_page('00000000-0000-0000-0000-0000000000c1', 'acme')$$,
  '42501', 'Only an Admin can set up a client status page', 'the AM can''t');
select tests.authenticate_as(pg_temp.uid('mint'));
select throws_ok($$select public.set_client_status_page('00000000-0000-0000-0000-0000000000c1', 'acme')$$,
  '42501', 'Only an Admin can set up a client status page', 'a Viewer can''t');
select tests.as_anon();
select throws_ok($$select public.set_client_status_page('00000000-0000-0000-0000-0000000000c1', 'acme')$$,
  '42501', null, 'anon can''t');
reset role;

select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok($$select public.set_client_status_page('00000000-0000-0000-0000-0000000000c1', 'a')$$,
  '22023', 'Use 3–40 lower-case letters, digits and single hyphens, like bangkok-airways', 'too short');
select throws_ok($$select public.set_client_status_page('00000000-0000-0000-0000-0000000000c1', 'acme--shop')$$,
  '22023', 'Use 3–40 lower-case letters, digits and single hyphens, like bangkok-airways', 'a double hyphen');
select throws_ok($$select public.set_client_status_page('00000000-0000-0000-0000-0000000000c3', 'internal-co')$$,
  '22023', 'Internal clients get no status page', 'an internal client is refused by name');
select is(public.set_client_status_page('00000000-0000-0000-0000-0000000000c1', '  Acme-Shop '), 'acme-shop',
  'an Admin sets Acme up; the slug is trimmed and lower-cased');
select throws_ok($$select public.set_client_status_page('00000000-0000-0000-0000-0000000000c2', 'acme-shop')$$,
  '23505', 'Another client already uses that address', 'a slug is one client''s');
select is(public.set_client_status_page('00000000-0000-0000-0000-0000000000c2', 'other'), 'other',
  'Other gets its own page');
reset role;

select is((select count(*) from public.audit_log
           where entity = 'client' and entity_id = '00000000-0000-0000-0000-0000000000c1'
             and action = 'client.update' and actor_id = pg_temp.uid('tao')
             and before ->> 'status_slug' is null and after ->> 'status_slug' = 'acme-shop'), 1::bigint,
  'one audit row, by the Admin, with the slug before and after');

select tests.authenticate_as(pg_temp.uid('tao'));
select is(public.set_client_status_page('00000000-0000-0000-0000-0000000000c1', 'acme-shop'), 'acme-shop',
  'setting the same slug again…');
reset role;
select is((select count(*) from public.audit_log
           where entity_id = '00000000-0000-0000-0000-0000000000c1' and action = 'client.update'), 1::bigint,
  '…writes nothing');

-- ── status_page_client: one client's live sites, nobody else's ───────────
select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok($$select public.status_page_client('acme-shop')$$, '42501', null,
  'a signed-in session can''t call the public read');
select tests.as_anon();
select throws_ok($$select public.status_page_client('acme-shop')$$, '42501', null, 'neither can anon');
reset role;

set local role service_role;
select is(public.status_page_client('acme-shop') ->> 'name', 'Acme pgTAP', 'the slug finds its client');
select is(public.status_page_client(' ACME-SHOP ') ->> 'id', '00000000-0000-0000-0000-0000000000c1',
  'trimmed and case-insensitive');
select is(public.status_page_client('acme-shop') ->> 'language', 'th', 'with its language');
select results_eq($$select s ->> 'name' from jsonb_array_elements(public.status_page_client('acme-shop') -> 'sites') s$$,
  $$values ('Acme shop')$$, 'only Acme''s live sites: not its Draft, never Other''s');
select is(public.status_page_client('acme-shop') -> 'sites' -> 0 ->> 'url', 'https://shop.acme.test/',
  'with the primary monitor''s URL');
select results_eq($$select s ->> 'id' from jsonb_array_elements(public.status_page_client('other') -> 'sites') s$$,
  $$values ('00000000-0000-0000-0000-0000000000b1')$$, 'Other''s page holds only Other''s site');
select is(public.status_page_client('nobody-here'), null, 'an unknown slug is null');
reset role;

-- A page taken down is the same null as an unknown slug.
select tests.authenticate_as(pg_temp.uid('tao'));
select is(public.set_client_status_page('00000000-0000-0000-0000-0000000000c2', ''), null,
  'an empty slug takes the page down');
reset role;
set local role service_role;
select is(public.status_page_client('other'), null, 'and the old address is gone');

-- ── status_page_stopped_spans: only the sites asked for ──────────────────
reset role;
update public.sites set is_active = false where id in ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1');
set local role service_role;
select results_eq(
  $$select site_id::text from public.status_page_stopped_spans('{00000000-0000-0000-0000-0000000000a1}', now() - interval '1 day', now() + interval '1 day')$$,
  $$values ('00000000-0000-0000-0000-0000000000a1')$$, 'a stop on Acme''s site is read; Other''s stop is not');
reset role;
select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok($$select * from public.status_page_stopped_spans('{}', now(), now())$$, '42501', null,
  'a signed-in session can''t call it');
reset role;
select tests.as_anon();
select throws_ok($$select * from public.status_page_stopped_spans('{}', now(), now())$$, '42501', null, 'neither can anon');
reset role;
set local role service_role;

-- ── The per-IP counter ───────────────────────────────────────────────────
select is(public.status_page_hit(repeat('a', 64)), 1, 'the first request of the minute counts 1');
select is((select max(n) from (select public.status_page_hit(repeat('a', 64)) n from generate_series(1, 60)) x), 61,
  'the 61st in the same minute counts 61 (the proxy refuses it)');
select is(public.status_page_hit(repeat('a', 64)), 61, 'past 61 it answers 61 without writing again');
select is((select hits from public.status_page_hits where key = repeat('a', 64)), 61, 'the row stops at 61');
reset role;
select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok($$select public.status_page_hit(repeat('b', 64))$$, '42501', null, 'a signed-in session can''t count');
select throws_ok($$select * from public.status_page_hits$$, '42501', null, 'or read the counter');
reset role;
select tests.as_anon();
select throws_ok($$select public.status_page_hit(repeat('b', 64))$$, '42501', null, 'neither can anon');
reset role;

select * from finish();
rollback;
