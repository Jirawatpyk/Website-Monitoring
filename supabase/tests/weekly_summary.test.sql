-- D-080: the weekly summary's extra recipients. set_weekly_summary (an Admin, a note, one audit row,
-- an active person of any role); a deactivation takes the flag with its own audit row; nobody writes
-- the column directly.
begin;
\ir _helpers.psql
select plan(13);

-- ── Fixtures (as postgres) ───────────────────────────────────────────────
update public.profiles set is_active = false where true;
create temp table ids (name text primary key, id uuid) on commit drop;
grant select on ids to anon, authenticated, service_role;
insert into ids values
  ('tao', tests.create_user('tao@pgtap.test', 'admin')),
  ('arm', tests.create_user('arm@pgtap.test', 'responder')),
  ('mint', tests.create_user('mint@pgtap.test', 'viewer')),
  ('gone', tests.create_user('gone@pgtap.test', 'viewer'));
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

-- ── Remove ───────────────────────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('tao'));
select lives_ok(format($$select public.set_weekly_summary(%L, false, 'Left the group')$$, pg_temp.uid('mint')),
  'removed');
reset role;
select is((select gets_weekly_summary from public.profiles where id = pg_temp.uid('mint')), false, 'Mint no longer gets it');

-- ── A deactivation takes the flag ────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('tao'));
select lives_ok(format($$select public.set_weekly_summary(%L, true, 'Again')$$, pg_temp.uid('mint')), 'added again');
select public.deactivate_user(pg_temp.uid('mint'));
reset role;
select results_eq(
  $$select p.gets_weekly_summary, (select a.after ->> 'reason' from public.audit_log a
      where a.action = 'user.weekly_summary' and a.entity_id = p.id and a.after ? 'reason')
    from public.profiles p where p.id = pg_temp.uid('mint')$$,
  $$values (false, 'deactivated')$$,
  'the deactivation cleared it, saying why');

select * from finish();
rollback;
