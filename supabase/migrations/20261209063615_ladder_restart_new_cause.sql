set local lock_timeout = '5s';

-- S20c (D-067 as amended 9 Dec 2026): a new cause restarts the PROBLEM ladder from L0.
--
-- Before: a more urgent PROBLEM on an incident open for an SSL / domain expiry took it as its cause
-- and kept the ladder's level and clock, so a backup paged at L1 for the expiry was never paged for
-- the new cause, and the Escalation card still read that L1 as Sent. Tao, 18 Nov / 9 Dec:
--   · the ladder restarts from L0 — only when the thread is told of the new cause (the same cause
--     again inside 30 min posts nothing and restarts nothing), only on a PROBLEM incident (a DOWN
--     incident keeps its ladder clock and client-update minutes), and only when the incident waits
--     for an ack afterwards (an ack that stands keeps everything);
--   · the incident is Unacked until the new L1 pages someone;
--   · the earlier steps stay in the timeline.
--
-- `incidents.ladder_restarted_at` is the restart: the ladder's clock starts there (as `alerted_at`
-- after a mute, `ladderClockStart`), and every `step_fired` stamps the restart it belongs to
-- (`payload.restart`). "Told already" and the reminder's people read only the steps whose `restart`
-- equals the incident's — an equality, not a time comparison, so a step an overlapping run fired just
-- before the restart (`now()` later than the round) doesn't count for the new cause (advisor, 9 Dec).
-- The step's rows get `:r<restart>` on their key, so the second L1 doesn't collide with the first.
--
-- Bodies as their latest definitions (20261119013841 engine_new_cause_incident, 20261029070216
-- engine_fire_step + engine_remind) plus the marked changes (`S20c`).

alter table public.incidents add column ladder_restarted_at timestamptz;

comment on column public.incidents.ladder_restarted_at is
  'S20c: the PROBLEM ladder restarted from L0 here on a new cause (D-067); the ladder clock starts at the latest of detected_at, alerted_at and this.';


create or replace function public.engine_new_cause_incident(
  p_incident_id uuid,
  p_monitor_id uuid,
  p_trigger public.incident_trigger,
  p_round_at timestamptz,
  p_context jsonb,
  p_notify boolean,
  p_monitors jsonb default null,
  p_status public.site_state default null,
  p_hold_until timestamptz default null,
  -- The runner's response-hours verdict (SQL never works out hours): a Tier 1 new cause at night
  -- @mentions the person on call (Tao, 17 Nov).
  p_outside_hours boolean default false
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_site_id uuid;
  v_was public.incident_trigger;
  v_state public.incident_state;
  v_severity public.severity;
  v_column public.incident_trigger;
  v_expiry_ack boolean;
  v_acked_at timestamptz;
  v_acked_by uuid;
  v_oncall uuid;
  v_recent_chat boolean;
  v_recent_mail boolean;
  v_hold timestamptz := case when p_hold_until > now() then p_hold_until end;
  v_key text := 'new_cause:' || to_char(p_round_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_ctx jsonb;
  v_acker boolean := false;
  -- S20c
  v_level smallint;
  v_restart boolean := false;
  v_state_before public.incident_state;
  v_prev_restart timestamptz;
  v_l1_delay int;
begin
  -- An incident on a PROBLEM drop whose cause is an expiry (a DOWN incident back up on SSL too, Tao
  -- 17 Nov), and only for a cause that isn't one.
  select i.site_id, coalesce(i.cause_trigger, i.trigger), i.state, i.severity, i.trigger,
         coalesce(p_notify and i.acked_at is not null and i.acked_cause in ('ssl', 'domain'), false)
           -- …and only when the thread is told: the same cause again inside 30 min keeps the ack.
           and not exists (
             select 1 from public.notifications n
             where n.incident_id = p_incident_id and n.channel = 'google_chat' and n.template = 'problem_again'
               and coalesce((n.context ->> 'newCause')::boolean, false) and n.context ->> 'trigger' = p_trigger::text
               and n.context ->> 'monitorUrl' is not distinct from p_context ->> 'monitorUrl'
               and n.context ->> 'summary' is not distinct from p_context ->> 'summary'
               and n.status <> 'cancelled' and n.created_at > now() - interval '30 minutes'),
         i.acked_at, i.acked_by, i.escalation_level, i.ladder_restarted_at,
         -- The first step after L0 (a PROBLEM policy may have none: then its reminder interval).
         coalesce(
           (select (s ->> 'delayMin')::int from jsonb_array_elements(i.escalation_plan -> 'steps') s
            where (s ->> 'level')::int > 0 order by (s ->> 'level')::int limit 1),
           (i.escalation_plan ->> 'reminderMin')::int)
    into v_site_id, v_was, v_state, v_severity, v_column, v_expiry_ack, v_acked_at, v_acked_by, v_level,
         v_prev_restart, v_l1_delay
  from public.incidents i
  where i.id = p_incident_id
    and p_trigger not in ('ssl', 'domain')
    and coalesce(i.episode_severity, i.severity) = 'problem'
    and i.state in ('unacked', 'escalated', 'acknowledged')
    and coalesce(i.cause_trigger, i.trigger) in ('ssl', 'domain')
  for update;

  if v_site_id is null then
    return false;
  end if;

  update public.incidents i
    set trigger = case when v_severity = 'problem' then p_trigger else i.trigger end,
        expiry_left = true,
        cause_trigger = p_trigger,
        monitor_id = case when v_severity = 'problem' then coalesce(p_monitor_id, i.monitor_id) else i.monitor_id end,
        -- Tao, 17–18 Nov: an ack given for the expiry doesn't cover the new cause — it is set aside.
        -- (S20c: the ladder restarts below when the thread is told, a DOWN incident's carries on.)
        acked_at = case when v_expiry_ack then null else i.acked_at end,
        acked_by = case when v_expiry_ack then null else i.acked_by end,
        state = case when not v_expiry_ack then i.state
                     when i.escalation_level > 0 then 'escalated'::public.incident_state
                     else 'unacked'::public.incident_state end
    where i.id = p_incident_id;
  -- After the trigger (which clears them on any acked_at change): the ack set aside, to give back.
  if v_expiry_ack then
    update public.incidents set expiry_ack_at = v_acked_at, expiry_ack_by = v_acked_by where id = p_incident_id;
  end if;

  if v_expiry_ack then
    v_state := (select state from public.incidents where id = p_incident_id);
    -- Its ACKNOWLEDGED still held or retrying never posts after the reply; a sent one stays the record.
    update public.notifications
      set status = 'cancelled', error = 'Superseded: new cause', next_retry_at = null
      where incident_id = p_incident_id and template = 'acknowledged' and status = 'queued'
        and attempts = (select count(*) from public.notification_attempts a where a.notification_id = public.notifications.id);
    update public.notifications
      set dedupe_key = coalesce(dedupe_key, '') || ':expiry-ack:' || to_char(p_round_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      where incident_id = p_incident_id and template = 'acknowledged' and status <> 'cancelled'
        and coalesce(dedupe_key, '') not like '%:expiry-ack:%';
  end if;

  -- Tao, 17 Nov: a Tier 1 new cause at night that nobody acknowledged is told to whoever is on call now.
  -- Only this reply and its email name them: the incident's L0 (the owner's emails, RECOVERED) is kept.
  if p_outside_hours and v_state <> 'acknowledged'
     and (select s.tier from public.sites s where s.id = v_site_id) = 1 then
    v_oncall := public.oncall_person_at(p_round_at);
  end if;
  -- D-068 item 3 (Tao, 19 Nov; EmailAlert "New cause · acknowledged"): the ack of the expiry set aside
  -- names its acker — they were on it, at any hour. The reply @mentions them and only they get the
  -- email ("because you acknowledged this incident"), which keeps the Acknowledge button.
  -- Someone who can still act on it (security review M1: a demoted acker falls back to L0 / on call).
  if v_expiry_ack and exists (select 1 from public.profiles p where p.id = v_acked_by and p.is_active
                                and p.role in ('admin', 'responder')) then
    v_oncall := v_acked_by;
    v_acker := true;
  end if;

  -- S20c: worked out before the event, which records the restart (body unchanged otherwise).
  v_ctx := coalesce(p_context, '{}') || jsonb_build_object('trigger', p_trigger, 'was', v_was, 'newCause', true,
    'afterDown', v_severity = 'down')
    || coalesce((select jsonb_build_object('mention', jsonb_build_object(
                  'id', p.id, 'name', p.display_name, 'chatUserId', p.google_chat_user_id)
                  || case when v_acker then jsonb_build_object('acked', true, 'ackedAt', v_acked_at) else '{}'::jsonb end)
                 from public.profiles p where p.id = v_oncall and p.is_active), '{}');

  -- A cause that comes and goes (a key page flipping) is told once per 30 min, per channel: the same
  -- trigger, page and words with a reply (or an L0 email) not cancelled is not posted (or emailed) again.
  -- Another page, word or domain is news (engine re-review M-b).
  v_recent_chat := exists (
    select 1 from public.notifications n
    where n.incident_id = p_incident_id and n.channel = 'google_chat' and n.template = 'problem_again'
      and coalesce((n.context ->> 'newCause')::boolean, false) and n.context ->> 'trigger' = p_trigger::text
      and n.context ->> 'monitorUrl' is not distinct from p_context ->> 'monitorUrl'
      and n.context ->> 'summary' is not distinct from p_context ->> 'summary'
      and n.context -> 'mention' ->> 'id' is not distinct from v_ctx -> 'mention' ->> 'id'
      and n.status <> 'cancelled' and n.created_at > now() - interval '30 minutes');
  v_recent_mail := exists (
    select 1 from public.notifications n
    where n.incident_id = p_incident_id and n.channel = 'email' and n.template = 'problem_again'
      and coalesce((n.context ->> 'newCause')::boolean, false) and n.context ->> 'trigger' = p_trigger::text
      and n.context ->> 'monitorUrl' is not distinct from p_context ->> 'monitorUrl'
      and n.context ->> 'summary' is not distinct from p_context ->> 'summary'
      and n.context -> 'mention' ->> 'id' is not distinct from v_ctx -> 'mention' ->> 'id'
      and n.status <> 'cancelled' and n.created_at > now() - interval '30 minutes');

  -- S20c (D-067 as amended, Tao 18 Nov / 9 Dec): the PROBLEM ladder restarts from L0 when the thread is
  -- told of the new cause and the incident waits for an ack — Unacked until the new L1 pages someone.
  -- A step or reminder still queued for the old cause is set aside.
  -- Tao, 9 Dec (engine review H1): at most one restart per L1 delay — a cause that comes and goes can't
  -- hold L1 off for ever; it fires within L1's delay of the first restart.
  v_restart := p_notify and not v_recent_chat and v_severity = 'problem'
               and v_state in ('unacked', 'escalated')
               and (v_prev_restart is null
                    -- …and only once the current ladder's first step has gone (engine re-review R1, R2:
                    -- a restart at exactly the due minute, or overnight while Tier 2–3 timers wait).
                    or (p_round_at >= v_prev_restart + make_interval(mins => coalesce(v_l1_delay, 0))
                        -- A cause that cleared before L1 and comes back doesn't restart again, even when
                        -- its return sets aside an ack given back meanwhile: L1 then goes at once on the
                        -- first restart's clock (Tao, 9 Dec, engine re-review M-a — a cause clearing one
                        -- round an hour must never hold the backup's page off).
                        and (v_level >= 1 or not exists (
                          select 1 from jsonb_array_elements(
                            (select escalation_plan -> 'steps' from public.incidents where id = p_incident_id)) s
                          where (s ->> 'level')::int > 0))));
  if v_restart then
    update public.incidents
      set escalation_level = 0, ladder_restarted_at = p_round_at, state = 'unacked'
      where id = p_incident_id;
    perform public.engine_cancel_ladder(p_incident_id, 'Superseded: ladder restarted on a new cause');
    -- The audit's `before` keeps the state it had (engine review L1).
    v_state_before := v_state;
    v_state := 'unacked';
  end if;

  insert into public.incident_events (incident_id, type, payload, at)
  values (p_incident_id, 'new_cause',
          coalesce(p_context, '{}') || jsonb_build_object('trigger', p_trigger, 'was', v_was)
            || case when v_expiry_ack then jsonb_build_object('ackCleared', true,
                 -- §40.5's own timeline row, "Acknowledgement set aside" (D-068).
                 'setAside', jsonb_build_object('at', v_acked_at,
                   'by', (select p.display_name from public.profiles p where p.id = v_acked_by)))
               else '{}'::jsonb end
            -- S20c: the timeline row says the ladder started again, and from which level.
            -- …and what to put back if its reply never goes (engine review M2, Tao 9 Dec).
            || case when v_restart then jsonb_build_object('ladderRestarted', true, 'fromLevel', v_level,
                 'fromState', v_state_before, 'prevRestart', v_prev_restart)
               else '{}'::jsonb end
            -- Who it told at night (their later emails say why they get them).
            || case when exists (select 1 from public.profiles p where p.id = v_oncall and p.is_active)
                    then jsonb_build_object('mention', jsonb_build_object('id', v_oncall)) else '{}'::jsonb end,
          p_round_at);

  insert into public.audit_log (action, entity, entity_id, before, after)
  values ('incident.new_cause', 'incident', p_incident_id,
          -- The column as it was and is (a DOWN incident keeps hard_fail / manual), and the cause.
          jsonb_build_object('trigger', v_column, 'cause', v_was,
                             'state', case when v_expiry_ack then 'acknowledged'
                                           else coalesce(v_state_before, v_state)::text end)
            || case when v_expiry_ack then jsonb_build_object('expiry_ack_cleared', true,
                 'acked_at', v_acked_at, 'acked_by', v_acked_by) else '{}'::jsonb end
            || case when v_restart then jsonb_build_object('escalation_level', v_level) else '{}'::jsonb end,
          jsonb_build_object('trigger', case when v_severity = 'problem' then p_trigger else v_column end,
                             'cause', p_trigger, 'state', v_state)
            || case when v_restart then jsonb_build_object('escalation_level', 0, 'ladder_restarted_at', p_round_at)
               else '{}'::jsonb end);

  if p_notify and not v_recent_chat then
    -- The thread's first card may still be held for response hours (an SSL PROBLEM at night): it goes
    -- no later than this reply, or the reply would wait behind it (claim_notifications keeps order).
    update public.notifications
      set hold_until = coalesce(v_hold, now())
      where incident_id = p_incident_id and template in ('problem', 'problem_again') and status = 'queued'
        and channel = 'google_chat' and hold_until > coalesce(v_hold, now());

    insert into public.notifications (incident_id, channel, template, thread_key, context, dedupe_key, hold_until)
    values (p_incident_id, 'google_chat', 'problem_again', p_incident_id::text, v_ctx, v_key, v_hold)
    on conflict do nothing;
  end if;

  if p_notify and not v_recent_mail and v_ctx ? 'mention' then
    -- At night the person on call, or the acker of the expiry set aside, as the reply (D-047 grace kept).
    insert into public.notifications (incident_id, user_id, channel, template, thread_key, context, dedupe_key, hold_until)
    values (p_incident_id, v_oncall, 'email', 'problem_again', p_incident_id::text, v_ctx, v_key,
            greatest(v_hold, now() + interval '5 minutes'))
    on conflict do nothing;
  elsif p_notify and not v_recent_mail then
    perform public.engine_queue_l0_emails(
      p_incident_id, 'problem_again', v_ctx,
      greatest(v_hold, now() + interval '5 minutes'), v_key, false);
  end if;

  -- The site's round moves on with the monitors', as every other incident writer does (engine re-review
  -- H1: otherwise the next run's skew guard skips the site for good).
  update public.site_status
    set ok_rounds = 0, last_evaluated_at = now(), last_round_at = p_round_at
    where site_id = v_site_id and (last_round_at is null or last_round_at <= p_round_at);

  perform public.engine_write_monitors(v_site_id, p_round_at, p_monitors, p_status);
  return true;
end;
$$;


create or replace function public.engine_fire_step(
  p_incident_id uuid,
  p_level smallint,
  p_due_at timestamptz,
  p_context jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_inc public.incidents%rowtype;
  v_step jsonb;
  v_is_fyi boolean;
  v_told uuid[];
  v_new uuid[];
  v_mention uuid[];
  v_fyi uuid[];
  v_others boolean;
  v_reminder boolean := false;
  v_state public.incident_state;
  v_payload jsonb;
  v_acker text;
  v_sent boolean;
  -- S20c
  v_key text;
  v_restart_mention uuid;
  v_restart_person jsonb;
begin
  -- An FYI step goes once per drop severity (the event says so, not the level): answered before the
  -- lock, as every run asks while an acknowledged Tier 1 DOWN stays open. S20c: of the current ladder.
  select exists (
    select 1 from public.incident_events e join public.incidents i on i.id = e.incident_id
    where e.incident_id = p_incident_id and e.type = 'step_fired'
      and (e.payload ->> 'fyiStep')::boolean and (e.payload ->> 'level')::smallint = p_level
      and e.payload ->> 'severity' = i.severity::text
      and (e.payload ->> 'restart')::timestamptz is not distinct from i.ladder_restarted_at
  ) into v_sent;

  select * into v_inc from public.incidents where id = p_incident_id for update;
  if not found or p_level < 1 then
    return false;
  end if;

  select s into v_step
  from jsonb_array_elements(v_inc.escalation_plan -> 'steps') s
  where (s ->> 'level')::smallint = p_level;
  if v_step is null then
    return false;
  end if;
  v_is_fyi := coalesce((v_step ->> 'fyi')::boolean, false);

  -- While it waits for an ack the levels go one at a time, once each. After an ack only the FYI goes,
  -- whatever level a PROBLEM ladder reached before a D-021 raise (engine review M2).
  if v_inc.state in ('unacked', 'escalated') and v_inc.escalation_level >= p_level then
    return false;
  end if;
  if v_is_fyi and v_sent then
    -- Sent while Acknowledged, then the ack was undone: the ladder moves past it without a second FYI.
    if v_inc.state in ('unacked', 'escalated') then
      update public.incidents set escalation_level = p_level where id = p_incident_id;
    end if;
    return false;
  end if;

  if not (v_inc.state in ('unacked', 'escalated')
          or (v_is_fyi and v_inc.state = 'acknowledged')) then
    return false;
  end if;
  -- The FYI says "still DOWN": not on a drop that is only a PROBLEM now (D-023).
  if v_is_fyi and coalesce(v_inc.episode_severity, v_inc.severity) <> 'down' then
    return false;
  end if;
  -- A level due before the incident's first alert went (a run that read it before a late alert after a
  -- mute was stamped, D-036): the ladder counts from that alert, so this one isn't due yet.
  if v_inc.alerted_at is not null and p_due_at < v_inc.alerted_at then
    return false;
  end if;
  -- S20c: likewise a level due before its delay on the restarted ladder — a run that read the old
  -- clock (db review: an overlapping run's old-clock due time can fall after the round). Response hours
  -- only push a due time later, so this never refuses a level really due.
  if v_inc.ladder_restarted_at is not null
     and p_due_at < v_inc.ladder_restarted_at + make_interval(mins => coalesce((v_step ->> 'delayMin')::int, 0))
     -- Escalate now (engine stopped, D-055) sends the next level on purpose, at `now()`.
     and not coalesce((p_context ->> 'byHand')::boolean, false) then
    return false;
  end if;
  -- S20c (message-checker H1): whoever the new cause @mentioned — the set-aside acker, or on call at
  -- night — was told at the restart, as L0 is: not paged again, and named as the one told / asked.
  -- Only on the PROBLEM ladder: after a D-021 raise the DOWN ladder pages the backup for the outage
  -- whoever heard of the new cause (engine re-review N1).
  if v_inc.ladder_restarted_at is not null and v_inc.escalation_plan ->> 'severity' = 'problem' then
    select p.id, jsonb_build_object('id', p.id, 'name', p.display_name, 'chatUserId', p.google_chat_user_id)
      into v_restart_mention, v_restart_person
    from public.incident_events e
    join public.profiles p on p.id = (e.payload -> 'mention' ->> 'id')::uuid and p.is_active
    where e.incident_id = p_incident_id and e.type = 'new_cause'
      and coalesce((e.payload ->> 'ladderRestarted')::boolean, false)
      and e.at = v_inc.ladder_restarted_at
    limit 1;
  end if;

  -- The thread needs its first alert: none for an incident opened while muted (mute stops new
  -- alerts, §15.1), and none yet while a PROBLEM card waits for response hours (§19.2).
  if not public.engine_thread_live(p_incident_id) then
    return false;
  end if;

  -- Told already: everyone the earlier steps name (L0 = the owner) and every person a fired step of
  -- the current ladder told (S20c: the steps before a restart told them about another cause).
  select coalesce(array_agg(distinct u), '{}') into v_told
  from (
    select pe.user_id as u
    from jsonb_array_elements(v_inc.escalation_plan -> 'steps') s,
         public.escalation_people(p_incident_id, s -> 'targets') pe
    where (s ->> 'level')::smallint = 0
    union
    select (jsonb_array_elements_text(e.payload -> 'notified'))::uuid
    from public.incident_events e
    where e.incident_id = p_incident_id and e.type = 'step_fired'
      and e.payload ->> 'severity' = v_inc.severity::text
      and (e.payload ->> 'restart')::timestamptz is not distinct from v_inc.ladder_restarted_at
    union
    select v_restart_mention where v_restart_mention is not null
  ) t;

  if v_is_fyi then
    select coalesce(array_agg(pe.user_id), '{}') into v_new
    from public.escalation_people(p_incident_id, v_step -> 'targets') pe;
    v_mention := v_new;
    v_fyi := '{}';
  else
    select coalesce(array_agg(pe.user_id), '{}'),
           coalesce(bool_or(pe.token <> 'admins'), false)
      into v_new, v_others
    from public.escalation_people(p_incident_id, v_step -> 'targets') pe
    where pe.user_id <> all (v_told);

    if cardinality(v_new) = 0 and p_level >= 2 then
      -- Everyone this step names heard already: remind them (Tier 2–3 L2, "REMINDER · L2" to Tao).
      -- L1 keeps S08's rule (nobody new → the level passes quietly).
      select coalesce(array_agg(pe.user_id), '{}') into v_new
      from public.escalation_people(p_incident_id, v_step -> 'targets') pe;
      v_reminder := cardinality(v_new) > 0;
      v_mention := v_new;
      v_fyi := '{}';
    else
      select coalesce(array_agg(pe.user_id) filter (where not (v_others and pe.token = 'admins')), '{}'),
             coalesce(array_agg(pe.user_id) filter (where v_others and pe.token = 'admins'), '{}')
        into v_mention, v_fyi
      from public.escalation_people(p_incident_id, v_step -> 'targets') pe
      where pe.user_id = any (v_new);
    end if;
  end if;

  -- Escalated only when someone new was paged while it waits for an ack (spec §14.3).
  v_state := case
    when v_inc.state in ('unacked', 'escalated') and cardinality(v_new) > 0 and not v_reminder
      then 'escalated'::public.incident_state
    else v_inc.state end;
  -- An FYI after an ack doesn't move the level: an Undo puts the ladder back where it was, so L2 can
  -- still page the CEO (engine review M1).
  update public.incidents
    set state = v_state,
        escalation_level = case when v_inc.state = 'acknowledged' then escalation_level else p_level end
    where id = p_incident_id;

  if v_inc.acked_by is not null then
    select display_name into v_acker from public.profiles where id = v_inc.acked_by;
  end if;

  v_payload := jsonb_build_object(
    'level', p_level, 'severity', v_inc.severity, 'dueAt', p_due_at,
    'notified', case when v_reminder then '[]'::jsonb else to_jsonb(v_new) end,
    'reminded', case when v_reminder then to_jsonb(v_new) else '[]'::jsonb end,
    'mentioned', to_jsonb(v_mention), 'fyi', to_jsonb(v_fyi),
    'channels', v_step -> 'channels', 'fyiStep', v_is_fyi, 'reminder', v_reminder,
    -- S20c: the ladder this step belongs to (null before any restart), and who its L0 was when the new
    -- cause @mentioned someone other than the owner (the words name them, not the owner).
    'restart', v_inc.ladder_restarted_at)
    || case when v_restart_person is not null then jsonb_build_object('l0Person', v_restart_person)
            else '{}'::jsonb end
    || case when v_inc.state = 'acknowledged'
         then jsonb_build_object('ackedBy', v_acker, 'ackedAt', v_inc.acked_at) else '{}'::jsonb end;

  insert into public.incident_events (incident_id, type, payload, at)
  values (p_incident_id, 'step_fired', v_payload, now());

  insert into public.audit_log (action, entity, entity_id, before, after)
  values (case when v_state is distinct from v_inc.state or v_inc.state <> 'acknowledged' and not v_reminder
               then 'incident.escalated' else 'incident.step_sent' end,
          'incident', p_incident_id,
          jsonb_build_object('state', v_inc.state, 'escalation_level', v_inc.escalation_level),
          jsonb_build_object('state', v_state, 'escalation_level',
                             case when v_inc.state = 'acknowledged' then v_inc.escalation_level else p_level end));

  -- S20c: a restarted ladder's steps get their own key, beside the first ladder's rows.
  v_key := v_inc.severity || ':L' || p_level
           || coalesce(':r' || to_char(v_inc.ladder_restarted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '');

  if cardinality(v_new) > 0 and v_step -> 'channels' ?| array['chat', 'space'] then
    insert into public.notifications (incident_id, channel, template, thread_key, context, dedupe_key)
    values (p_incident_id, 'google_chat', 'step_fired', p_incident_id::text,
            p_context || v_payload, v_key)
    on conflict do nothing;
  end if;

  -- Voice is configured on the Tier 1 L2 step but never sent until approved (D-009): no row for it.
  if v_step -> 'channels' ? 'email' then
    insert into public.notifications (incident_id, user_id, channel, template, thread_key, context, dedupe_key)
    select p_incident_id, u, 'email', 'step_fired', p_incident_id::text,
           p_context || v_payload || jsonb_build_object('asFyi', u = any (v_fyi)), v_key
    from unnest(v_new) u
    on conflict do nothing;
  end if;

  return true;
end;
$$;


create or replace function public.engine_remind(
  p_incident_id uuid,
  p_due_at timestamptz,
  p_context jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_inc public.incidents%rowtype;
  v_mention uuid[];
  v_id uuid;
  v_key text;
begin
  -- Most calls find the reminder already queued (every engine run asks): answer from the index
  -- before taking the incident's lock (db review).
  select i.severity || ':' || to_char(p_due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') into v_key
  from public.incidents i where i.id = p_incident_id;
  if v_key is null or exists (
    select 1 from public.notifications
    where incident_id = p_incident_id and channel = 'google_chat' and template = 'reminder'
      and dedupe_key = v_key and status <> 'cancelled'
  ) then
    return false;
  end if;

  select * into v_inc from public.incidents where id = p_incident_id for update;
  if not found or v_inc.state not in ('unacked', 'escalated') or v_inc.escalation_plan is null
     or not public.engine_thread_live(p_incident_id)
     or (v_inc.alerted_at is not null and p_due_at < v_inc.alerted_at)
     -- S20c: a reminder due before the first reminder minute of the restarted ladder (an old clock's).
     or (v_inc.ladder_restarted_at is not null
         and p_due_at < v_inc.ladder_restarted_at
                        + make_interval(mins => coalesce((v_inc.escalation_plan ->> 'reminderMin')::int, 0))) then
    return false;
  end if;

  -- The people asked to act: L0's (not the Admins) and everyone a fired step of the current ladder
  -- @mentioned (S20c) — except the CEO and the site's AM, who are told once at L2 / L3 and never asked
  -- to acknowledge (spec §8, §18).
  select coalesce(array_agg(distinct u), '{}') into v_mention
  from (
    select pe.user_id as u
    from jsonb_array_elements(v_inc.escalation_plan -> 'steps') s,
         public.escalation_people(p_incident_id, s -> 'targets') pe
    where (s ->> 'level')::smallint = 0 and pe.token <> 'admins'
    union
    select (jsonb_array_elements_text(e.payload -> 'mentioned'))::uuid
    from public.incident_events e
    where e.incident_id = p_incident_id and e.type = 'step_fired'
      and e.payload ->> 'severity' = v_inc.severity::text
      and (e.payload ->> 'restart')::timestamptz is not distinct from v_inc.ladder_restarted_at
    union
    -- S20c: whoever the new cause @mentioned is asked to act too (the set-aside acker, on call at night).
    select (e.payload -> 'mention' ->> 'id')::uuid
    from public.incident_events e
    where v_inc.ladder_restarted_at is not null and v_inc.escalation_plan ->> 'severity' = 'problem'
      and e.incident_id = p_incident_id and e.type = 'new_cause'
      and coalesce((e.payload ->> 'ladderRestarted')::boolean, false)
      and e.at = v_inc.ladder_restarted_at and e.payload -> 'mention' ->> 'id' is not null
  ) t
  where not exists (
    select 1 from public.escalation_people(p_incident_id, '["ceo", "site_am"]') pe where pe.user_id = t.u);

  insert into public.notifications (incident_id, channel, template, thread_key, context, dedupe_key)
  values (p_incident_id, 'google_chat', 'reminder', p_incident_id::text,
          p_context || jsonb_build_object('dueAt', p_due_at, 'severity', v_inc.severity,
                                          'mentioned', to_jsonb(v_mention)),
          v_inc.severity || ':' || to_char(p_due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"'))
  on conflict do nothing
  returning id into v_id;

  return v_id is not null;
end;
$$;

-- S20c review (db-reviewer M, engine): a relapse comes back Escalated only when a step of the CURRENT
-- ladder paged someone — a restarted PROBLEM incident at L0 relapses Unacked (D-067 as amended). Body as
-- 20261119013841 plus the marked line.
create or replace function public.engine_relapse_incident(
  p_incident_id uuid,
  p_severity public.severity,
  p_trigger public.incident_trigger,
  p_started_at timestamptz,
  p_detected_at timestamptz,
  p_round_at timestamptz,
  p_context jsonb,
  p_flapping boolean,
  p_notify boolean,
  p_monitors jsonb default null,
  p_status public.site_state default null,
  p_hold_until timestamptz default null
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_site_id uuid;
  v_from public.incident_state;
  v_before public.severity;
  v_to public.incident_state;
  v_after public.severity;
  v_expiry_ack boolean;
  v_acked_at timestamptz;
  v_acked_by uuid;
begin
  select site_id, state, severity,
         coalesce(p_severity = 'down' and acked_at is not null and acked_cause in ('ssl', 'domain'), false),
         acked_at, acked_by
    into v_site_id, v_from, v_before, v_expiry_ack, v_acked_at, v_acked_by
  from public.incidents
  where id = p_incident_id
    -- A DOWN never relapses a PROBLEM incident: that is engine_escalate_incident (D-021), which
    -- writes the escalated_to_down event (S06 engine-review L2).
    and not (p_severity = 'down' and severity = 'problem')
    and (state in ('monitoring', 'needs_root_cause')
         -- D-023: the DOWN ended, a key page carried on as a PROBLEM, and the home page fails again.
         or (p_severity = 'down' and severity = 'down' and episode_severity = 'problem'
             and state not in ('resolved', 'in_review', 'closed')))
  for update;

  if v_site_id is null then
    return false;
  end if;

  update public.incidents
    set severity = case when p_severity = 'down' then 'down'::public.severity else severity end,
        episode_severity = p_severity,
        -- D-067: the trigger is the cause the incident carries now, and a DOWN AGAIN keeps it (a DOWN by
        -- hand passes 'manual', which the reports read as true of the whole incident).
        -- Only on a PROBLEM incident (engine re-review M2: a DOWN incident keeps hard_fail / manual).
        trigger = case when p_severity = 'problem' and severity = 'problem' then p_trigger else trigger end,
        -- A new drop brings its own cause: nothing to go back to.
        expiry_left = false,
        expiry_ack_at = null,
        expiry_ack_by = null,
        cause_trigger = p_trigger,
        recovered_at = null,
        is_flapping = is_flapping or coalesce(p_flapping, false),
        -- Tao, 17 Nov: an ack of the expiry never silences a real outage (DOWN AGAIN as D-021).
        acked_at = case when v_expiry_ack then null else acked_at end,
        acked_by = case when v_expiry_ack then null else acked_by end,
        state = case when acked_at is not null and not v_expiry_ack then 'acknowledged'::public.incident_state
                     -- Escalated only when a step of this severity really paged someone (D-034).
                     when exists (select 1 from public.incident_events e
                                  where e.incident_id = p_incident_id and e.type = 'step_fired'
                                    and e.payload ->> 'severity' = severity::text
                                    -- S20c: a step of the current ladder (a restart started a new one).
                                    and (e.payload ->> 'restart')::timestamptz is not distinct from ladder_restarted_at
                                    and jsonb_array_length(e.payload -> 'notified') > 0)
                       then 'escalated'::public.incident_state
                     else 'unacked'::public.incident_state end
    where id = p_incident_id
    returning state, severity into v_to, v_after;

  -- The cleared ack's ACKNOWLEDGED: one still held is cancelled (it would post after the DOWN — message-
  -- checker); one sent stays as the record under its own key, so the next ack posts a fresh one (one live
  -- message per incident / channel / template / person / key). Undo reads only the current ack's rows.
  if v_expiry_ack then
    update public.notifications
      set status = 'cancelled', error = 'Superseded: went down', next_retry_at = null
      where incident_id = p_incident_id and template = 'acknowledged' and status = 'queued'
        and attempts = (select count(*) from public.notification_attempts a where a.notification_id = public.notifications.id);
    update public.notifications
      set dedupe_key = coalesce(dedupe_key, '') || ':expiry-ack:' || to_char(p_detected_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      where incident_id = p_incident_id and template = 'acknowledged' and status <> 'cancelled'
        and coalesce(dedupe_key, '') not like '%:expiry-ack:%';
  end if;

  insert into public.incident_events (incident_id, type, payload, at)
  values (p_incident_id, 'relapsed',
          coalesce(p_context, '{}') || jsonb_build_object(
            'severity', p_severity, 'trigger', p_trigger, 'startedAt', p_started_at,
            'flapping', coalesce(p_flapping, false))
            || case when v_expiry_ack then jsonb_build_object('ackCleared', true) else '{}'::jsonb end,
          p_detected_at);

  insert into public.audit_log (action, entity, entity_id, before, after)
  values ('incident.relapsed', 'incident', p_incident_id,
          jsonb_build_object('state', v_from, 'severity', v_before)
            || case when v_expiry_ack then jsonb_build_object('expiry_ack_cleared', true,
                 'acked_at', v_acked_at, 'acked_by', v_acked_by) else '{}'::jsonb end,
          jsonb_build_object('state', v_to, 'severity', v_after, 'episode', p_severity));

  update public.site_status
    set ok_rounds = 0, last_evaluated_at = p_detected_at, last_round_at = p_round_at
    where site_id = v_site_id and (last_round_at is null or last_round_at <= p_round_at);

  -- D-068 (engine review H1): back up on the expiry the DOWN joined, the incident goes back to it in
  -- the round its RECOVERED recorded an OK change — the site answered, so that one stands.
  if not coalesce((p_context ->> 'stillExpiry')::boolean, false) then
    perform public.engine_record_flip(v_site_id, p_round_at, false);
  end if;
  perform public.engine_cancel_flap_summary(p_incident_id);

  if p_notify then
    insert into public.notifications (incident_id, channel, template, thread_key, context, dedupe_key, hold_until)
    values (p_incident_id, 'google_chat', p_severity::text || '_again', p_incident_id::text,
            p_context, to_char(p_round_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            case when p_severity = 'problem' and p_hold_until > p_detected_at then p_hold_until end)
    on conflict do nothing;

    -- D-047: an L0 person who hasn't been emailed about this incident (every earlier drop came back inside
    -- its grace): this drop's email waits out its own 5 min, as the first alert's did.
    perform public.engine_queue_l0_emails(
      p_incident_id, p_severity::text || '_again', p_context,
      greatest(case when p_severity = 'problem' and p_hold_until > p_detected_at then p_hold_until end,
               now() + interval '5 minutes'),
      to_char(p_round_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), true);
  end if;

  perform public.engine_write_monitors(v_site_id, p_round_at, p_monitors, p_status);
  return true;
end;
$$;

-- S20c (Tao, 9 Dec; engine review M2): going back to the expiry undoes a restart whose new-cause reply
-- never went (held for response hours, then cancelled here). Body as 20261119013841 plus the marked parts.
create or replace function public.engine_cause_back_incident(
  p_incident_id uuid,
  p_monitor_id uuid,
  p_trigger public.incident_trigger,
  p_round_at timestamptz,
  p_context jsonb,
  p_monitors jsonb default null,
  p_status public.site_state default null
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_site_id uuid;
  v_was public.incident_trigger;
  v_state public.incident_state;
  v_back jsonb;
  -- S20c
  v_restart_event jsonb;
  v_undo boolean := false;
begin
  select site_id, coalesce(cause_trigger, trigger), state
    into v_site_id, v_was, v_state
  from public.incidents
  where id = p_incident_id
    and p_trigger in ('ssl', 'domain')
    and coalesce(episode_severity, severity) = 'problem'
    and state in ('unacked', 'escalated', 'acknowledged')
    and (
      -- Its cause was taken from an expiry (engine re-review H3: one that never had one recovers instead)…
      (coalesce(cause_trigger, trigger) not in ('ssl', 'domain') and expiry_left)
      -- …or it moves from one expiry to the other (Tao, 17 Nov: SSL renewed, the domain still due).
      or (coalesce(cause_trigger, trigger) in ('ssl', 'domain') and coalesce(cause_trigger, trigger) <> p_trigger))
  for update;

  if v_site_id is null then
    return false;
  end if;

  -- The ack of the expiry about to be given back (spec §40.5: "Acknowledgement given back").
  select jsonb_build_object('at', i.expiry_ack_at, 'by', p.display_name)
    into v_back
  from public.incidents i
  left join public.profiles p on p.id = i.expiry_ack_by
  where i.id = p_incident_id and i.expiry_ack_at is not null and i.acked_at is null;

  -- S20c (Tao, 9 Dec; engine review M2): the ladder restarted for the cause now clearing, and its reply
  -- never went (still queued — held for response hours, or waiting for a retry; it is cancelled below).
  -- The team never heard of that cause, so the restart is undone: level, state and clock as before it.
  select e.payload into v_restart_event
  from public.incident_events e
  join public.incidents i on i.id = e.incident_id
  where e.incident_id = p_incident_id and e.type = 'new_cause'
    and coalesce((e.payload ->> 'ladderRestarted')::boolean, false)
    and e.at = i.ladder_restarted_at
  limit 1;
  v_undo := v_restart_event is not null and exists (
    select 1 from public.notifications n
    join public.incidents i on i.id = n.incident_id
    where n.incident_id = p_incident_id and n.channel = 'google_chat' and n.template = 'problem_again'
      and coalesce((n.context ->> 'newCause')::boolean, false)
      and n.dedupe_key = 'new_cause:' || to_char(i.ladder_restarted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      and n.status = 'queued'
      and n.attempts = (select count(*) from public.notification_attempts a where a.notification_id = n.id))
    -- …and nobody was told by email either (engine re-review: the L0 / acker email may have gone)…
    and not exists (
      select 1 from public.notifications n
      join public.incidents i on i.id = n.incident_id
      where n.incident_id = p_incident_id and n.template = 'problem_again'
        and coalesce((n.context ->> 'newCause')::boolean, false)
        and n.dedupe_key = 'new_cause:' || to_char(i.ladder_restarted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
        and n.status = 'sent')
    -- …and nobody acknowledged since, on a PROBLEM incident still waiting (engine re-review N2: an ack
    -- given after the restart stands).
    and exists (
      select 1 from public.incidents i
      where i.id = p_incident_id and i.acked_at is null and i.state in ('unacked', 'escalated')
        and i.severity = 'problem');

  update public.incidents
    set trigger = case when severity = 'problem' then p_trigger else trigger end,
        escalation_level = case when v_undo
                                then coalesce((v_restart_event ->> 'fromLevel')::smallint, escalation_level)
                                else escalation_level end,
        ladder_restarted_at = case when v_undo then (v_restart_event ->> 'prevRestart')::timestamptz
                                   else ladder_restarted_at end,
        expiry_left = false,
        cause_trigger = p_trigger,
        -- Tao, 18 Nov: the ack of the expiry a new cause set aside comes back with the expiry.
        acked_at = case when expiry_ack_at is not null and acked_at is null then expiry_ack_at else acked_at end,
        acked_by = case when expiry_ack_at is not null and acked_at is null then expiry_ack_by else acked_by end,
        state = case when expiry_ack_at is not null and acked_at is null then 'acknowledged'::public.incident_state
                     -- S20c: an undone restart puts back the state it had (Escalated if L1 had paged).
                     when v_undo then coalesce((v_restart_event ->> 'fromState')::public.incident_state, state)
                     else state end,
        monitor_id = case when severity = 'problem' then coalesce(p_monitor_id, monitor_id) else monitor_id end
    where id = p_incident_id;

  insert into public.incident_events (incident_id, type, payload, at)
  values (p_incident_id, 'new_cause',
          coalesce(p_context, '{}') || jsonb_build_object('trigger', p_trigger, 'was', v_was, 'back', true)
            || case when v_back is not null then jsonb_build_object('ackBack', v_back) else '{}'::jsonb end
            || case when v_undo then jsonb_build_object('restartUndone', true) else '{}'::jsonb end,
          p_round_at);

  insert into public.audit_log (action, entity, entity_id, before, after)
  values ('incident.cause_back', 'incident', p_incident_id,
          jsonb_build_object('trigger', v_was, 'state', v_state),
          (select jsonb_build_object('trigger', p_trigger, 'state', i.state, 'acked_by', i.acked_by,
                                     'acked_at', i.acked_at)
                  || case when v_undo then jsonb_build_object('restart_undone', true,
                       'escalation_level', i.escalation_level, 'ladder_restarted_at', i.ladder_restarted_at)
                     else '{}'::jsonb end
           from public.incidents i where i.id = p_incident_id));

  update public.notifications
    set status = 'cancelled', error = 'Superseded: the new cause cleared', next_retry_at = null
    where incident_id = p_incident_id and status = 'queued'
      -- Held or waiting for a retry, never one in flight (db review).
      and attempts = (select count(*) from public.notification_attempts a where a.notification_id = public.notifications.id)
      and template = 'problem_again' and coalesce((context ->> 'newCause')::boolean, false);

  -- The site's round moves on with the monitors', as every other incident writer does (engine re-review
  -- H1: otherwise the next run's skew guard skips the site for good).
  update public.site_status
    set ok_rounds = 0, last_evaluated_at = now(), last_round_at = p_round_at
    where site_id = v_site_id and (last_round_at is null or last_round_at <= p_round_at);

  perform public.engine_write_monitors(v_site_id, p_round_at, p_monitors, p_status);
  return true;
end;
$$;
