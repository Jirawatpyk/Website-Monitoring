-- D-080: the weekly summary's extra recipients. set_weekly_summary (an Admin, a note, one audit row,
-- an active person of any role); a deactivation takes the flag with its own audit row; nobody writes
-- the column directly.
begin;
\ir _helpers.psql
select plan(19);

-- ── Fixtures (as postgres) ───────────────────────────────────────────────
update public.profiles set is_active = false where true;
create temp table ids (name text primary key, id uuid) on commit drop;
grant select on ids to anon, authenticated, service_role;
insert into ids values
  ('tao', tests.create_user('tao@pgtap.test', 'admin')),
  ('arm', tests.create_user('arm@pgtap.test', 'responder')),
  ('mint', tests.create_user('mint@pgtap.test', 'viewer')),
  ('gone', tests.create_user('gone@pgtap.test', 'viewer')),
  ('cli', tests.create_user('cli@pgtap.test', 'client'));
create function pg_temp.uid(p text) returns uuid language sql as $$ select id from ids where name = p $$;
grant execute on function pg_temp.uid(text) to anon, authenticated, service_role;
update public.profiles set is_active = false where id = pg_temp.uid('gone');

-- ── Who may change it, and on whom ───────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('arm'));
select throws_ok(format($$select public.set_weekly_summary(%L, true, 'Group')$$, pg_temp.uid('mint')),
  '42501', 'Only an Admin can change who gets the weekly summary', 'a Responder can''t');
select throws_ok(format($$update public.profiles set gets_weekly_summary = true where id = %L$$, pg_temp.uid('arm')),
  '42501', null, 'nobody writes the column directly');

select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok(format($$select public.set_weekly_summary(%L, true, '  ')$$, pg_temp.uid('mint')),
  '22023', 'Add a short note — it goes in the audit log', 'a note is required');
select throws_ok(format($$select public.set_weekly_summary(%L, true, %L)$$, pg_temp.uid('mint'), repeat('x', 501)),
  '22023', 'Keep the note under 500 characters', 'the note is 500 characters at most');
select throws_ok(format($$select public.set_weekly_summary(%L, true, 'Group')$$, pg_temp.uid('gone')),
  'P0002', 'That person doesn''t have access any more', 'an inactive person can''t be added');

select throws_ok(format($$select public.set_weekly_summary(%L, null, 'Group')$$, pg_temp.uid('mint')),
  '22023', 'Say whether to add or remove', 'the direction is required');
select throws_ok(format($$select public.set_weekly_summary(%L, true, 'Group')$$, pg_temp.uid('cli')),
  '22023', 'Only staff can get the weekly summary', 'a client login can''t get it (it covers every client)');
select lives_ok(format($$select public.set_weekly_summary(%L, true, 'Group company')$$, pg_temp.uid('mint')),
  'an Admin adds a Viewer');
select lives_ok(format($$select public.set_weekly_summary(%L, true, 'Group company')$$, pg_temp.uid('mint')),
  'adding again is a no-op');

reset role;
select is((select gets_weekly_summary from public.profiles where id = pg_temp.uid('mint')), true, 'Mint gets it');
select results_eq(
  $$select before ->> 'weekly_summary', after ->> 'weekly_summary', after ->> 'note' from public.audit_log
    where action = 'user.weekly_summary' and entity_id = pg_temp.uid('mint')$$,
  $$values ('false', 'true', 'Group company')$$,
  'one audit row with the note (the no-op wrote none)');

-- ── Independent of role (D-080) ─────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('tao'));
select lives_ok(format($$select public.change_user_role(%L, 'responder')$$, pg_temp.uid('mint')), 'Mint becomes a Responder');
reset role;
select is((select gets_weekly_summary from public.profiles where id = pg_temp.uid('mint')), true, 'a role change keeps it');

-- ── Remove ───────────────────────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('tao'));
select lives_ok(format($$select public.set_weekly_summary(%L, false, 'Left the group')$$, pg_temp.uid('mint')),
  'removed');
reset role;
select is((select gets_weekly_summary from public.profiles where id = pg_temp.uid('mint')), false, 'Mint no longer gets it');

-- ── A deactivation takes the flag ────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('tao'));
select lives_ok(format($$select public.set_weekly_summary(%L, true, 'Again')$$, pg_temp.uid('mint')), 'added again');
select lives_ok(format($$select public.deactivate_user(%L)$$, pg_temp.uid('mint')), 'Mint is deactivated');
reset role;
select results_eq(
  $$select p.gets_weekly_summary, a.before ->> 'weekly_summary', a.after ->> 'reason', a.actor_id
    from public.profiles p join public.audit_log a on a.entity_id = p.id
      and a.action = 'user.weekly_summary' and a.after ? 'reason'
    where p.id = pg_temp.uid('mint')$$,
  $$values (false, 'true', 'deactivated', pg_temp.uid('tao'))$$,
  'the deactivation cleared it, saying why');

-- ── Escalation never reads it: a person added here is never paged (D-080) ─
select ok(pg_get_functiondef('public.escalation_people(uuid, jsonb)'::regprocedure) !~ 'gets_weekly_summary',
  'escalation_people doesn''t read the weekly flag');

select * from finish();
rollback;
