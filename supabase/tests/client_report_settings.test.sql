-- S20b PR 1 (D-083): report contacts and the per-client delivery setting (set_client_report_settings),
-- who can read the addresses, and the scheduled-report switches (set_scheduled_report).
begin;
\ir _helpers.psql
select plan(35);

-- ── Fixtures (as postgres) ───────────────────────────────────────────────
update public.profiles set is_active = false where true;
create temp table ids (name text primary key, id uuid) on commit drop;
grant select on ids to anon, authenticated, service_role;
insert into ids values
  ('tao', tests.create_user('tao@pgtap.test', 'admin')),
  ('bua', tests.create_user('bua@pgtap.test', 'stakeholder')),
  ('arm', tests.create_user('arm@pgtap.test', 'responder')),
  ('mint', tests.create_user('mint@pgtap.test', 'viewer'));
create function pg_temp.uid(p text) returns uuid language sql as $$ select id from ids where name = p $$;
grant execute on function pg_temp.uid(text) to anon, authenticated, service_role;

insert into public.clients (name, am_user_id, language) values
  ('Acme pgTAP', pg_temp.uid('bua'), 'en'),
  ('Other pgTAP', pg_temp.uid('arm'), 'th');
insert into public.clients (name, is_internal) values ('Internal pgTAP', true);
create function pg_temp.cid(p text) returns uuid language sql as $$ select id from public.clients where name = p $$;
grant execute on function pg_temp.cid(text) to anon, authenticated, service_role;

-- ── Defaults ─────────────────────────────────────────────────────────────
select is((select report_delivery from public.clients where id = pg_temp.cid('Acme pgTAP')), 'am',
  'every client starts as "Draft, AM sends"');
select is((select report_auto_since from public.clients where id = pg_temp.cid('Acme pgTAP')), null,
  'and has no automatic start');
select results_eq($$select daily_digest_on, weekly_summary_on, client_reports_on from public.organisation_settings$$,
  $$values (true, true, true)$$, 'the three switches start on');

-- ── Who may change it ────────────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('bua'));
select throws_ok(format($$select public.set_client_report_settings(%L, 'am', 'en', '{a@acme.test}', 'x')$$,
  pg_temp.cid('Acme pgTAP')), '42501', 'Only an Admin can change who gets client reports', 'the AM can''t');
select throws_ok(format($$insert into public.client_report_contacts (client_id, email) values (%L, 'x@acme.test')$$,
  pg_temp.cid('Acme pgTAP')), '42501', null, 'nobody writes contacts directly');

select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok(format($$select public.set_client_report_settings(%L, 'am', 'en', '{}', ' ')$$,
  pg_temp.cid('Acme pgTAP')), '22023', 'Add a short note — it goes in the audit log', 'a note is required');
select throws_ok(format($$select public.set_client_report_settings(%L, 'auto', 'en', '{}', 'Go')$$,
  pg_temp.cid('Acme pgTAP')), '22023', 'Add a report contact before sending automatically',
  'automatic needs a contact');
select throws_ok(format($$select public.set_client_report_settings(%L, 'am', 'en', '{not-an-address}', 'Go')$$,
  pg_temp.cid('Acme pgTAP')), '22023', 'That isn''t an email address: not-an-address', 'a bad address is named');
select throws_ok(format($$select public.set_client_report_settings(%L, 'am', 'en',
  '{a@x.test,b@x.test,c@x.test,d@x.test,e@x.test,f@x.test}', 'Go')$$, pg_temp.cid('Acme pgTAP')),
  '22023', 'A client can have up to 5 report contacts', 'six contacts are refused');
select throws_ok(format($$select public.set_client_report_settings(%L, 'am', 'de', '{}', 'Go')$$,
  pg_temp.cid('Acme pgTAP')), '22023', 'Choose English or Thai', 'only en / th');
select throws_ok(format($$select public.set_client_report_settings(%L, 'am', 'en', '{}', 'Go')$$,
  pg_temp.cid('Internal pgTAP')), '22023', 'Internal clients get no report', 'an internal client has no report');

select lives_ok(format($$select public.set_client_report_settings(%L, 'auto', 'th',
  '{ Ops@Acme.test ,cto@acme.test,ops@acme.test}', 'Signed contract')$$, pg_temp.cid('Acme pgTAP')),
  'an Admin sets Acme to automatic with two contacts');
select lives_ok(format($$select public.set_client_report_settings(%L, 'auto', 'th',
  '{cto@acme.test,ops@acme.test}', 'Again')$$, pg_temp.cid('Acme pgTAP')), 'the same settings again');

reset role;
select results_eq($$select email from public.client_report_contacts where client_id = pg_temp.cid('Acme pgTAP') order by email$$,
  $$values ('cto@acme.test'::text), ('ops@acme.test')$$, 'addresses are trimmed, lower-cased and de-duplicated');
select results_eq($$select report_delivery, language, report_auto_since is not null from public.clients where id = pg_temp.cid('Acme pgTAP')$$,
  $$values ('auto'::text, 'th'::text, true)$$, 'automatic, Thai, with a start time');
select results_eq(
  $$select action, before ->> 'delivery', after ->> 'delivery', after -> 'contacts', after ->> 'note' from public.audit_log
    where entity_id = pg_temp.cid('Acme pgTAP') and action <> 'client.create'$$,
  $$values ('client.report_settings'::text, 'am'::text, 'auto'::text, '["cto@acme.test", "ops@acme.test"]'::jsonb, 'Signed contract'::text)$$,
  'one client.report_settings row (no client.update beside it; the no-op wrote none)');

-- Staying automatic keeps the start; going back clears it.
update public.clients set report_auto_since = '2026-11-15T00:00:00Z' where id = pg_temp.cid('Acme pgTAP');
select tests.authenticate_as(pg_temp.uid('tao'));
select lives_ok(format($$select public.set_client_report_settings(%L, 'auto', 'th', '{ops@acme.test}', 'Drop CTO')$$,
  pg_temp.cid('Acme pgTAP')), 'a contact removed');
reset role;
select is((select report_auto_since from public.clients where id = pg_temp.cid('Acme pgTAP')), '2026-11-15T00:00:00Z'::timestamptz,
  'staying automatic keeps report_auto_since');
select results_eq($$select email from public.client_report_contacts where client_id = pg_temp.cid('Acme pgTAP')$$,
  $$values ('ops@acme.test'::text)$$, 'the removed contact is gone');
select tests.authenticate_as(pg_temp.uid('tao'));
select lives_ok(format($$select public.set_client_report_settings(%L, 'am', 'th', '{ops@acme.test}', 'AM sends')$$,
  pg_temp.cid('Acme pgTAP')), 'back to the AM');
reset role;
select is((select report_auto_since from public.clients where id = pg_temp.cid('Acme pgTAP')), null,
  'back to the AM clears report_auto_since');
select throws_ok(format($$update public.clients set report_delivery = 'auto' where id = %L$$, pg_temp.cid('Other pgTAP')),
  '23514', null, 'automatic always has a start time (CHECK)');

-- ── Who reads the addresses ──────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('bua'));
select is((select count(*)::int from public.client_report_contacts), 1, 'the AM reads their client''s contacts');
select tests.authenticate_as(pg_temp.uid('arm'));
select is((select count(*)::int from public.client_report_contacts), 0, 'another client''s AM reads none of them');
select tests.authenticate_as(pg_temp.uid('mint'));
select is((select count(*)::int from public.client_report_contacts), 0, 'a Viewer reads none');
select tests.authenticate_as(pg_temp.uid('tao'));
select is((select count(*)::int from public.client_report_contacts), 1, 'an Admin reads them');

-- ── Delivery changes only through the function (security review L3, M1, L2) ──────────────────────
select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok(format($$update public.clients set report_delivery = 'auto', report_auto_since = '2020-01-01' where id = %L$$,
  pg_temp.cid('Other pgTAP')), '42501', 'Change report delivery on Settings › Organisation',
  'an Admin can''t backdate automatic delivery directly');
reset role;
select hasnt_column('public', 'clients', 'contact_email', 'the old single address is gone (staff-read, Viewers too)');
update public.profiles set role = 'viewer' where id = pg_temp.uid('arm');
insert into public.client_report_contacts (client_id, email) values (pg_temp.cid('Other pgTAP'), 'it@other.test');
select tests.authenticate_as(pg_temp.uid('arm'));
select is((select count(*)::int from public.client_report_contacts), 0, 'a Viewer set as AM by mistake reads no addresses');
reset role;

-- ── Switches ─────────────────────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('bua'));
select throws_ok($$select public.set_scheduled_report('daily', false)$$, '42501', 'Only an Admin can change this',
  'a Stakeholder can''t switch reports');
select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok($$select public.set_scheduled_report('hourly', false)$$, '22023', 'Unknown report', 'an unknown kind');
select lives_ok($$select public.set_scheduled_report('monthly', false)$$, 'an Admin turns monthly reports off');
select lives_ok($$select public.set_scheduled_report('monthly', false)$$, 'off again is a no-op');
reset role;
select results_eq($$select daily_digest_on, weekly_summary_on, client_reports_on from public.organisation_settings$$,
  $$values (true, true, false)$$, 'only monthly is off');
select results_eq(
  $$select before ->> 'on', after ->> 'report', after ->> 'on' from public.audit_log where action = 'organisation.scheduled_report'$$,
  $$values ('true'::text, 'monthly'::text, 'false'::text)$$, 'one audit row');

select * from finish();
rollback;
