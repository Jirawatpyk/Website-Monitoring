-- S20c (D-067 as amended 9 Dec 2026): a new cause restarts the PROBLEM ladder from L0.
--   · an SSL incident whose L1 paged the backup and was acknowledged takes a keyword as its new cause →
--     Unacked at L0, `ladder_restarted_at` set, the queued ladder set aside;
--   · `engine_fire_step(L1, restart + 60 s)` pages the backup again under a key of its own, the first
--     L1's rows untouched; a level due before the restart is refused;
--   · an unacknowledged SSL incident restarts too; no restart for: the same cause again inside 30 min,
--     a mute (p_notify false), a DOWN incident. (An ack that stands: new_cause.test.sql.)
begin;
\ir _helpers.psql
select plan(67);

select tests.clear_sites();
update public.profiles set is_active = false where role = 'admin';
create temp table ids (name text primary key, id uuid) on commit drop;
grant select on ids to anon, authenticated, service_role;
insert into ids values
  ('tao',  tests.create_user('tao@pgtap.test', 'admin')),
  ('arm',  tests.create_user('arm@pgtap.test', 'responder')),
  ('ploy', tests.create_user('ploy@pgtap.test', 'responder'));
update public.profiles set google_chat_user_id = '100000000000000000001' where id = (select id from ids where name = 'arm');
update public.profiles set google_chat_user_id = '100000000000000000002' where id = (select id from ids where name = 'ploy');

insert into public.clients (id, name) values ('00000000-0000-0000-0000-0000000000c1', 'Client A');
-- P (Tier 1, so no response hours): Arm owns, Ploy backs up. D: the same, for the DOWN case.
insert into public.sites (id, client_id, name, tier, primary_owner_id, backup_owner_id) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'Site P', 1,
   (select id from ids where name = 'arm'), (select id from ids where name = 'ploy')),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1', 'Site D', 1,
   (select id from ids where name = 'arm'), (select id from ids where name = 'ploy'));

create temp table inc (name text primary key, id uuid) on commit drop;
grant select on inc to anon, authenticated, service_role;
insert into inc values
  ('p', public.engine_open_incident('00000000-0000-0000-0000-0000000000a1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
-- The first card went (the thread is live).
update public.notifications set status = 'sent', sent_at = now() - interval '2 hours'
  where incident_id = (select id from inc where name = 'p') and channel = 'google_chat';

-- ── The first ladder: L1 pages the backup, then the SSL is acknowledged ─────
select ok(public.engine_fire_step((select id from inc where name = 'p'), 1::smallint, now() - interval '1 hour', '{}'),
  'L1 fires for the SSL expiry');
select is(
  (select payload -> 'notified' = to_jsonb(array[(select id from ids where name = 'ploy')])
          and payload ->> 'restart' is null
   from public.incident_events where incident_id = (select id from inc where name = 'p') and type = 'step_fired'),
  true, 'the backup was paged; the step belongs to the first ladder (no restart)');
select is(
  (select dedupe_key from public.notifications
   where incident_id = (select id from inc where name = 'p') and template = 'step_fired' and channel = 'email'),
  'problem:L1', 'the first L1 keeps the plain key');

-- The L1 went out an hour ago (a queued one would be set aside by the restart).
update public.notifications set status = 'sent', sent_at = now() - interval '1 hour'
  where incident_id = (select id from inc where name = 'p') and template = 'step_fired';
update public.incidents set state = 'acknowledged', acked_at = now() - interval '30 minutes',
                            acked_by = (select id from ids where name = 'arm')
  where id = (select id from inc where name = 'p');
select is((select acked_cause::text from public.incidents where id = (select id from inc where name = 'p')), 'ssl',
  'the ack is for the SSL expiry');
-- A reminder still queued for the SSL (it would read the old ladder).
insert into public.notifications (incident_id, channel, template, thread_key, context, dedupe_key)
  values ((select id from inc where name = 'p'), 'google_chat', 'reminder', (select id from inc where name = 'p')::text,
          '{}', 'problem:old-reminder');

-- ── The new cause restarts the ladder ────────────────────────────────────
set local role service_role;
select ok(
  public.engine_new_cause_incident((select id from inc where name = 'p'), null, 'keyword', now(),
    '{"cause": "Found “บาคาร่า” on / (as Googlebot)", "summary": "Forbidden words"}', true),
  'a keyword is the new cause');
reset role;
select is(
  (select state::text || ' L' || escalation_level || ' ' || (ladder_restarted_at = now())::text
   from public.incidents where id = (select id from inc where name = 'p')),
  'unacked L0 true', 'Unacked at L0, restarted at the round');
select is(
  (select (payload ->> 'ladderRestarted')::boolean and (payload ->> 'fromLevel')::int = 1
   from public.incident_events where incident_id = (select id from inc where name = 'p') and type = 'new_cause'),
  true, 'the timeline row says the ladder restarted, and from L1');
select is(
  (select (before ->> 'escalation_level')::int || ' → ' || (after ->> 'escalation_level')::int
   from public.audit_log where entity_id = (select id from inc where name = 'p') and action = 'incident.new_cause'),
  '1 → 0', 'the audit row records the level going back to 0');
select is(
  (select status::text from public.notifications where dedupe_key = 'problem:old-reminder'),
  'cancelled', 'a reminder queued for the old cause is set aside');

-- ── L1 again, after its delay from the restart ───────────────────────────
select ok(not public.engine_fire_step((select id from inc where name = 'p'), 1::smallint, now() - interval '1 second', '{}'),
  'a level due before the restart is refused (a run that read the old clock)');
select ok(not public.engine_fire_step((select id from inc where name = 'p'), 1::smallint, now() + interval '59 minutes', '{}'),
  'and one due before its delay on the restarted ladder (an overlapping run''s old-clock time, db review)');
select ok(public.engine_fire_step((select id from inc where name = 'p'), 1::smallint, now() + interval '60 minutes', '{}'),
  'L1 fires again on the restarted ladder, 60 min after the restart');
select is(
  (select payload -> 'l0Person' ->> 'id' from public.incident_events
   where incident_id = (select id from inc where name = 'p') and type = 'step_fired' and payload ? 'restart'
     and payload ->> 'restart' is not null),
  (select id from ids where name = 'arm')::text,
  'the step names who the new cause @mentioned (Arm, the acker set aside) as its L0');
select is(
  (select count(*)::int from public.incident_events
   where incident_id = (select id from inc where name = 'p') and type = 'step_fired'
     and payload -> 'notified' = to_jsonb(array[(select id from ids where name = 'ploy')])),
  2, 'the backup is paged again — the first L1 told them about another cause');
select is(
  (select (payload ->> 'restart')::timestamptz = now()
   from public.incident_events where incident_id = (select id from inc where name = 'p') and type = 'step_fired'
   order by at desc, (payload ->> 'restart') nulls last limit 1),
  true, 'the new step names the ladder it belongs to');
select is(
  (select array_agg(dedupe_key order by dedupe_key) from public.notifications
   where incident_id = (select id from inc where name = 'p') and template = 'step_fired' and channel = 'email'
     and user_id = (select id from ids where name = 'ploy') and status <> 'cancelled'),
  array['problem:L1', 'problem:L1:r' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')],
  'the second L1 email has a key of its own; the first is kept');
select is(
  (select count(*)::int from public.notifications
   where incident_id = (select id from inc where name = 'p') and template = 'step_fired' and channel = 'google_chat'
     and status <> 'cancelled'),
  2, 'and a second Chat reply');
select is((select state::text || ' L' || escalation_level from public.incidents where id = (select id from inc where name = 'p')),
  'escalated L1', 'Escalated again once L1 paged someone');
select ok(not public.engine_fire_step((select id from inc where name = 'p'), 1::smallint, now() + interval '61 minutes', '{}'),
  'still once per level');
select ok(not public.engine_remind((select id from inc where name = 'p'), now() - interval '1 second', '{}'),
  'a reminder due before the restart is refused');

-- ── The same cause again inside 30 min restarts nothing ──────────────────
-- An SSL incident nobody acknowledged (Escalated at L1) restarts on its first keyword…
insert into inc values
  ('n', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.incidents set escalation_level = 1, state = 'escalated' where id = (select id from inc where name = 'n');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'n'), null, 'keyword', now(),
  '{"summary": "Forbidden words"}', true), 'an unacknowledged SSL incident takes a keyword');
reset role;
select is(
  (select state::text || ' L' || escalation_level from public.incidents where id = (select id from inc where name = 'n')),
  'unacked L0', 'nobody had acknowledged it: it restarts too, Unacked at L0');
select is(
  (select before ->> 'state' || ' → ' || (after ->> 'state') from public.audit_log
   where entity_id = (select id from inc where name = 'n') and action = 'incident.new_cause'),
  'escalated → unacked', 'the audit row keeps the state it had (engine review L1)');
-- Escalate now (engine stopped) may send L1 at once on the restarted ladder.
select ok(public.engine_fire_step((select id from inc where name = 'n'), 1::smallint, now(), '{"byHand": true}'),
  'by hand, L1 isn''t held to its delay');
-- …its reply posts and its new L1 goes; the keyword clears (a reply still queued would be cancelled
-- then) and comes back within 30 min with the same words.
update public.notifications set status = 'sent', sent_at = now()
  where incident_id = (select id from inc where name = 'n') and template = 'problem_again';
update public.incidents set escalation_level = 1, state = 'escalated' where id = (select id from inc where name = 'n');
set local role service_role;
select ok(public.engine_cause_back_incident((select id from inc where name = 'n'), null, 'ssl', now(), '{}'),
  'the keyword clears: back to the SSL');
select ok(public.engine_new_cause_incident((select id from inc where name = 'n'), null, 'keyword',
  now() + interval '1 minute', '{"summary": "Forbidden words"}', true), 'the same keyword again');
reset role;
select is(
  (select state::text || ' L' || escalation_level || ' ' || (ladder_restarted_at = now())::text
   from public.incidents where id = (select id from inc where name = 'n')),
  'escalated L1 true', 'not posted again inside 30 min, so the ladder carries on (no second restart)');
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'n');

-- ── The backup acknowledged the SSL: told at the restart, not paged again ─
insert into inc values
  ('q', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.notifications set status = 'sent', sent_at = now() - interval '2 hours'
  where incident_id = (select id from inc where name = 'q');
select ok(public.engine_fire_step((select id from inc where name = 'q'), 1::smallint, now() - interval '1 hour', '{}'),
  'Site D: L1 pages the backup for the SSL');
update public.notifications set status = 'sent', sent_at = now() - interval '1 hour'
  where incident_id = (select id from inc where name = 'q') and template = 'step_fired';
update public.incidents set state = 'acknowledged', acked_at = now() - interval '30 minutes',
                            acked_by = (select id from ids where name = 'ploy')
  where id = (select id from inc where name = 'q');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'q'), null, 'slow', now(),
  '{"summary": "Slow"}', true), 'a slow page takes over; the reply @mentions Ploy, who acked the SSL');
select ok(public.engine_fire_step((select id from inc where name = 'q'), 1::smallint, now() + interval '60 minutes', '{}'),
  'L1 comes due on the restarted ladder');
reset role;
select is(
  (select count(*)::int from public.notifications
   where incident_id = (select id from inc where name = 'q') and template = 'step_fired' and dedupe_key like 'problem:L1:r%'),
  0, 'Ploy was told at the restart, so L1 pages nobody again (nobody new: the level passes quietly)');
-- It recovers and drops again before anyone new was paged: Unacked, not Escalated (db review M).
update public.incidents set state = 'monitoring', recovered_at = now()
  where id = (select id from inc where name = 'q');
set local role service_role;
select ok(public.engine_relapse_incident((select id from inc where name = 'q'), 'problem', 'slow',
  now(), now(), now(), '{}', false, false), 'the slow page relapses');
reset role;
select is((select state::text from public.incidents where id = (select id from inc where name = 'q')), 'unacked',
  'Unacked: the only step that paged anyone (the SSL L1) belongs to the first ladder');
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'q');

-- ── At most one restart per L1 delay (Tao, 9 Dec; engine review H1) ───────
insert into inc values
  ('r', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.incidents set escalation_level = 1, state = 'escalated' where id = (select id from inc where name = 'r');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'r'), null, 'slow', now(),
  '{"summary": "slow, p50 4.2 s"}', true), 'slow takes over: restart');
reset role;
update public.notifications set status = 'sent', sent_at = now()
  where incident_id = (select id from inc where name = 'r') and template = 'problem_again';
set local role service_role;
select ok(public.engine_cause_back_incident((select id from inc where name = 'r'), null, 'ssl', now() + interval '4 minutes', '{}'),
  'one fast round: back to the SSL');
select ok(public.engine_new_cause_incident((select id from inc where name = 'r'), null, 'slow', now() + interval '5 minutes',
  '{"summary": "slow, p50 4.8 s"}', true), 'slow again 5 min later, other words (its reply goes)');
reset role;
select is(
  (select ladder_restarted_at = now() from public.incidents where id = (select id from inc where name = 'r')),
  true, 'no second restart inside L1''s 60 min: L1 still comes due 60 min after the first');
update public.notifications set status = 'sent', sent_at = now()
  where incident_id = (select id from inc where name = 'r') and template = 'problem_again';
set local role service_role;
select ok(public.engine_cause_back_incident((select id from inc where name = 'r'), null, 'ssl', now() + interval '6 minutes', '{}'),
  'back to the SSL');
select ok(public.engine_new_cause_incident((select id from inc where name = 'r'), null, 'slow', now() + interval '61 minutes',
  '{"summary": "slow, p50 5.1 s"}', true), 'slow again an hour later, but L1 hasn''t gone yet (Tier 2–3 night, a slow tick)');
reset role;
select is(
  (select ladder_restarted_at = now() from public.incidents where id = (select id from inc where name = 'r')),
  true, 'no restart before the restarted ladder''s L1 went (engine re-review R1, R2)');
-- L1 of the restarted ladder goes; the cause clears and comes back later.
update public.incidents set escalation_level = 1, state = 'escalated' where id = (select id from inc where name = 'r');
update public.notifications set status = 'sent', sent_at = now()
  where incident_id = (select id from inc where name = 'r') and template = 'problem_again';
set local role service_role;
select ok(public.engine_cause_back_incident((select id from inc where name = 'r'), null, 'ssl', now() + interval '62 minutes', '{}'),
  'back to the SSL');
select ok(public.engine_new_cause_incident((select id from inc where name = 'r'), null, 'slow', now() + interval '70 minutes',
  '{"summary": "slow, p50 5.3 s"}', true), 'slow again after L1 went');
reset role;
select is(
  (select ladder_restarted_at = now() + interval '70 minutes' from public.incidents where id = (select id from inc where name = 'r')),
  true, 'past L1''s delay and with L1 gone it may restart again');
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'r');

-- ── The reply never went: going back to the expiry undoes the restart (Tao, 9 Dec; engine review M2) ─
insert into inc values
  ('u', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.incidents set escalation_level = 1, state = 'escalated' where id = (select id from inc where name = 'u');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'u'), null, 'keyword', now(),
  '{"summary": "Forbidden words"}', true, p_hold_until => now() + interval '8 hours'),
  'a keyword at night: the reply is held for the opening, the ladder restarts');
reset role;
select is((select state::text || ' L' || escalation_level from public.incidents where id = (select id from inc where name = 'u')),
  'unacked L0', 'restarted');
set local role service_role;
select ok(public.engine_cause_back_incident((select id from inc where name = 'u'), null, 'ssl', now() + interval '30 minutes', '{}'),
  'the keyword clears before the opening');
reset role;
select is(
  (select state::text || ' L' || escalation_level || ' ' || coalesce(ladder_restarted_at::text, 'none')
   from public.incidents where id = (select id from inc where name = 'u')),
  'escalated L1 none', 'the team never heard of it: the restart is undone (level, state and clock as before)');
select is(
  (select (payload ->> 'restartUndone')::boolean from public.incident_events
   where incident_id = (select id from inc where name = 'u') and type = 'new_cause' and (payload ->> 'back')::boolean),
  true, 'the timeline row says so');
select is(
  (select status::text from public.notifications
   where incident_id = (select id from inc where name = 'u') and template = 'problem_again' and channel = 'google_chat'),
  'cancelled', 'and the held reply never goes');
select is(
  (select (after ->> 'restart_undone')::boolean and (after ->> 'escalation_level')::int = 1
          and after ->> 'ladder_restarted_at' is null
   from public.audit_log where entity_id = (select id from inc where name = 'u') and action = 'incident.cause_back'),
  true, 'the cause-back audit row records the undo: level 1 again, no restart');
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'u');

-- ── After a raise to DOWN, the DOWN ladder pages the backup for the outage (engine re-review N1) ─
insert into inc values
  ('w', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.notifications set status = 'sent', sent_at = now() - interval '2 hours'
  where incident_id = (select id from inc where name = 'w');
update public.incidents set state = 'acknowledged', acked_at = now() - interval '30 minutes',
                            acked_by = (select id from ids where name = 'ploy')
  where id = (select id from inc where name = 'w');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'w'), null, 'keyword', now(),
  '{"summary": "Forbidden words"}', true), 'Ploy (backup) acked the SSL; a keyword restarts the ladder, @mentioning her');
select ok(public.engine_escalate_incident((select id from inc where name = 'w'), now() + interval '1 minute',
  now() + interval '1 minute', '{}', true), 'the site goes DOWN: raised (D-021)');
select ok(public.engine_fire_step((select id from inc where name = 'w'), 1::smallint, now() + interval '16 minutes', '{}'),
  'DOWN L1 at raise + 15');
reset role;
select is(
  (select (payload -> 'notified') ? (select id from ids where name = 'ploy')::text and not payload ? 'l0Person'
   from public.incident_events where incident_id = (select id from inc where name = 'w') and type = 'step_fired'
     and payload ->> 'severity' = 'down'),
  true, 'the backup is paged for the outage; the keyword''s @mention isn''t the DOWN ladder''s L0');
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'w');

-- ── An ack after the restart stands when its unsent reply is cancelled (engine re-review N2) ─
insert into inc values
  ('x', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.incidents set escalation_level = 1, state = 'escalated' where id = (select id from inc where name = 'x');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'x'), null, 'keyword', now(),
  '{"summary": "Forbidden words"}', true), 'restart; its Chat reply is still queued (retrying)');
reset role;
update public.incidents set state = 'acknowledged', acked_at = now(), acked_by = (select id from ids where name = 'arm')
  where id = (select id from inc where name = 'x');
set local role service_role;
select ok(public.engine_cause_back_incident((select id from inc where name = 'x'), null, 'ssl', now() + interval '3 minutes', '{}'),
  'the keyword clears');
reset role;
select is(
  (select state::text || ' L' || escalation_level from public.incidents where id = (select id from inc where name = 'x')),
  'acknowledged L0', 'the ack stands: no undo');
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'x');

-- ── A cause that cleared before L1 comes back: no second restart, L1 goes at once (Tao, 9 Dec) ─
-- (engine re-review M-a: a restart here would let a cause clearing one round an hour hold L1 off.)
insert into inc values
  ('y', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.notifications set status = 'sent', sent_at = now() - interval '2 hours'
  where incident_id = (select id from inc where name = 'y');
update public.incidents set state = 'acknowledged', acked_at = now() - interval '1 hour',
                            acked_by = (select id from ids where name = 'arm')
  where id = (select id from inc where name = 'y');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'y'), null, 'keyword', now(),
  '{"summary": "Forbidden words"}', true), 'Arm acked the SSL; a keyword restarts the ladder');
reset role;
update public.notifications set status = 'sent', sent_at = now()
  where incident_id = (select id from inc where name = 'y') and template = 'problem_again';
set local role service_role;
select ok(public.engine_cause_back_incident((select id from inc where name = 'y'), null, 'ssl', now() + interval '10 minutes', '{}'),
  'the keyword clears before L1: back to the SSL, the ack given back');
reset role;
select is((select state::text || ' L' || escalation_level from public.incidents where id = (select id from inc where name = 'y')),
  'acknowledged L0', 'acknowledged, the restarted ladder never reached L1');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'y'), null, 'slow', now() + interval '70 minutes',
  '{"summary": "slow, p50 4.2 s"}', true), 'a slow page 70 min after the restart');
reset role;
select is(
  (select state::text || ' L' || escalation_level || ' ' || (ladder_restarted_at = now())::text
   from public.incidents where id = (select id from inc where name = 'y')),
  'unacked L0 true', 'the ack is set aside again, but no second restart: the first restart''s clock stands');
select ok(public.engine_fire_step((select id from inc where name = 'y'), 1::smallint, now() + interval '70 minutes', '{}'),
  'so L1 is overdue and goes on the next tick');
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'y');

-- ── A mute, a DOWN incident ──────────────────────────────────────────────
-- p_notify false (a mute with no alert out yet): the cause switches silently, nothing restarts.
insert into inc values
  ('m', public.engine_open_incident('00000000-0000-0000-0000-0000000000b1', null, 'ssl', 'problem',
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '{}', true));
update public.incidents set escalation_level = 1, state = 'escalated' where id = (select id from inc where name = 'm');
set local role service_role;
select ok(public.engine_new_cause_incident((select id from inc where name = 'm'), null, 'slow', now(), '{}', false),
  'a new cause during a mute');
reset role;
select is(
  (select escalation_level || ' ' || coalesce(ladder_restarted_at::text, 'none')
   from public.incidents where id = (select id from inc where name = 'm')),
  '1 none', 'nothing told, nothing restarted');

-- A DOWN incident back up on SSL keeps its ladder (its clock and client-update minutes).
update public.incidents set state = 'resolved', resolved_at = now() where id = (select id from inc where name = 'm');
insert into public.incidents (id, site_id, trigger, cause_trigger, severity, episode_severity, state, escalation_level,
                              started_at, detected_at, escalation_plan)
  values ('00000000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000000b1', 'hard_fail', 'ssl',
          'down', 'problem', 'escalated', 1, now() - interval '3 hours', now() - interval '3 hours',
          public.escalation_plan_for(1::smallint, 'down'));
set local role service_role;
select ok(public.engine_new_cause_incident('00000000-0000-0000-0000-0000000000e9', null, 'keyword', now(),
  '{"summary": "x"}', true), 'a DOWN incident back up on SSL takes a new cause');
reset role;
select is(
  (select state::text || ' L' || escalation_level || ' ' || coalesce(ladder_restarted_at::text, 'none')
   from public.incidents where id = '00000000-0000-0000-0000-0000000000e9'),
  'escalated L1 none', 'its ladder carries on — no restart on a DOWN incident');

select * from finish();
rollback;
