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
         i.acked_at, i.acked_by, i.escalation_level
    into v_site_id, v_was, v_state, v_severity, v_column, v_expiry_ack, v_acked_at, v_acked_by, v_level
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
  v_restart := p_notify and not v_recent_chat and v_severity = 'problem'
               and v_state in ('unacked', 'escalated');
  if v_restart then
    update public.incidents
      set escalation_level = 0, ladder_restarted_at = p_round_at, state = 'unacked'
      where id = p_incident_id;
    perform public.engine_cancel_ladder(p_incident_id, 'Superseded: ladder restarted on a new cause');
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
            || case when v_restart then jsonb_build_object('ladderRestarted', true, 'fromLevel', v_level)
               else '{}'::jsonb end
            -- Who it told at night (their later emails say why they get them).
            || case when exists (select 1 from public.profiles p where p.id = v_oncall and p.is_active)
                    then jsonb_build_object('mention', jsonb_build_object('id', v_oncall)) else '{}'::jsonb end,
          p_round_at);

  insert into public.audit_log (action, entity, entity_id, before, after)
  values ('incident.new_cause', 'incident', p_incident_id,
          -- The column as it was and is (a DOWN incident keeps hard_fail / manual), and the cause.
          jsonb_build_object('trigger', v_column, 'cause', v_was,
                             'state', case when v_expiry_ack then 'acknowledged' else v_state::text end)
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
  -- S20c: likewise a level due before the ladder restarted (a run that read the old clock).
  if v_inc.ladder_restarted_at is not null and p_due_at < v_inc.ladder_restarted_at then
    return false;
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
    -- S20c: the ladder this step belongs to (null before any restart).
    'restart', v_inc.ladder_restarted_at)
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
     -- S20c: a reminder due before the ladder restarted belongs to the old clock.
     or (v_inc.ladder_restarted_at is not null and p_due_at < v_inc.ladder_restarted_at) then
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
