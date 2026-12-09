set local lock_timeout = '5s';

-- S20b PR 2 (D-083): sending a client's monthly report. Send / Resend (an Admin or the client's AM),
-- the automatic send from 09:00 on the 1st, the frozen draft, and the email as an eighth
-- notification subject.

-- ── The report row: frozen once sent ─────────────────────────────────────────────────────────────
-- frozen_at: the first send. The drafts cron never reprints a frozen row (D-083 item 6).
-- am_note: the note printed on a manual send (spec §16.12).
-- figures_changed_at: the live figures differ from the frozen ones (the page says so).
alter table public.client_reports
  add column frozen_at timestamptz,
  add column am_note text check (am_note is null or length(am_note) between 1 and 1000),
  add column figures_changed_at timestamptz;

-- A file per print (D-083): `<client>/<YYYY-MM>/<name>.pdf`, so a frozen row points at a file no
-- later run rewrites. The S20 form `<client>/<YYYY-MM>.pdf` stays valid for existing rows. The row
-- still can't point at another client's file (security review L1).
-- (S20's inline check took the generated name client_reports_check.)
alter table public.client_reports drop constraint client_reports_check;
alter table public.client_reports add constraint client_reports_storage_path_check check (
  storage_path = client_id::text || '/' || to_char(month, 'YYYY-MM') || '.pdf'
  or storage_path ~ ('^' || client_id::text || '/' || to_char(month, 'YYYY-MM') || '/[a-z0-9-]{1,40}\.pdf$')
);

-- ── One row per send ─────────────────────────────────────────────────────────────────────────────
-- Who it went to is frozen here, from the contacts at the moment of sending. Every staff role reads
-- whether and when a report went (the Reports page status), but not the addresses or the file: those
-- columns aren't granted to signed-in sessions (the addresses are the client's, D-083 item 1).
create table public.client_report_sends (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.client_reports (id) on delete restrict,
  kind text not null check (kind in ('auto', 'manual', 'resend')),
  to_emails text[] not null check (cardinality(to_emails) between 1 and 5),
  cc_user_id uuid references public.profiles (id) on delete restrict,
  sent_by uuid references public.profiles (id) on delete restrict,
  -- The file attached: the report's file when it was sent.
  storage_path text not null,
  delivered_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind = 'auto' or sent_by is not null)
);
create index client_report_sends_report_idx on public.client_report_sends (report_id, created_at);
-- Overlapping cron runs send a report automatically once.
create unique index client_report_sends_one_auto on public.client_report_sends (report_id) where kind = 'auto';

create trigger client_report_sends_set_updated_at before update on public.client_report_sends
  for each row execute function private.set_updated_at();

alter table public.client_report_sends enable row level security;
create policy client_report_sends_select_staff on public.client_report_sends
  for select to authenticated using ((select public.is_staff()));
revoke all on public.client_report_sends from public, anon, authenticated;
grant select (id, report_id, kind, cc_user_id, sent_by, delivered_at, failed_at, created_at, updated_at)
  on public.client_report_sends to authenticated;
grant all on public.client_report_sends to service_role;

-- ── notifications: a client report send is an eighth subject ─────────────────────────────────────
alter table public.notifications
  add column client_report_send_id uuid references public.client_report_sends (id) on delete restrict;
create index notifications_client_report_idx on public.notifications (client_report_send_id)
  where client_report_send_id is not null;
alter table public.notifications drop constraint notifications_one_subject;
alter table public.notifications
  add constraint notifications_one_subject
  check (num_nonnulls(incident_id, system_alert_id, maintenance_window_id, oncall_event_id, report_id,
                      maintenance_series_id, account_event_id, client_report_send_id) = 1)
  not valid;
create unique index notifications_once_per_client_report
  on public.notifications (client_report_send_id, channel, template)
  where status <> 'cancelled' and client_report_send_id is not null;

-- ── claim_notifications: client report rows only for a notifier that sends them ──────────────────
drop function public.claim_notifications(public.notification_channel, integer, uuid, boolean, boolean, boolean, boolean);
create function public.claim_notifications(
  p_channel public.notification_channel,
  p_limit integer default 20,
  p_incident_id uuid default null,
  p_oncall boolean default false,
  p_reports boolean default false,
  p_series boolean default false,
  p_account boolean default false,
  p_client_reports boolean default false
)
returns setof public.notifications
language sql
set search_path = ''
as $$
  with due as (
    select id from public.notifications
    where status = 'queued'
      and channel = p_channel
      and (p_incident_id is null or incident_id = p_incident_id)
      -- On-call rows only for a notifier that renders them (S10 B2b), report, series, account and
      -- client report rows likewise.
      and (p_oncall or oncall_event_id is null)
      and (p_reports or report_id is null)
      and (p_series or maintenance_series_id is null)
      and (p_account or account_event_id is null)
      and (p_client_reports or client_report_send_id is null)
      and (hold_until is null or hold_until <= now())
      and (next_retry_at is null or next_retry_at <= now())
      and not exists (
        select 1 from public.notifications older
        where older.incident_id = notifications.incident_id and older.channel = notifications.channel
          and older.user_id is not distinct from notifications.user_id
          and older.status = 'queued' and older.created_at < notifications.created_at
          and not (older.template in ('flap_summary', 'down', 'problem', 'down_again', 'problem_again')
                   and coalesce(older.hold_until > now(), false))
      )
      and not exists (
        select 1 from public.notifications older
        where older.maintenance_window_id = notifications.maintenance_window_id
          and older.channel = notifications.channel
          -- Chat: behind the action's own line and anything of an earlier action, one action's mention
          -- replies go together (db review M4). Email: in order per person.
          and (case when older.channel = 'google_chat'
                    then older.template = 'mw_line' or older.dedupe_key <> notifications.dedupe_key
                    else older.user_id is not distinct from notifications.user_id end)
          and older.status = 'queued' and older.created_at < notifications.created_at
      )
      -- A series' thread as a window's (S14 PR 2b): Chat behind its line and earlier actions, email per person.
      and not exists (
        select 1 from public.notifications older
        where older.maintenance_series_id = notifications.maintenance_series_id
          and older.channel = notifications.channel
          and (case when older.channel = 'google_chat'
                    then older.template = 'ms_line' or older.dedupe_key <> notifications.dedupe_key
                    else older.user_id is not distinct from notifications.user_id end)
          and older.status = 'queued' and older.created_at < notifications.created_at
      )
      -- An on-call subject's thread goes in order (S10): a swap's request before its accept.
      and not exists (
        select 1 from public.notifications older
        where notifications.oncall_event_id is not null and older.oncall_event_id is not null
          and older.channel = notifications.channel and older.thread_key = notifications.thread_key
          and older.user_id is not distinct from notifications.user_id
          and older.status = 'queued' and older.created_at < notifications.created_at
      )
      -- One person's account emails in order (S16 PR 4, db review M3): two quick changes arrive as made.
      and not exists (
        select 1 from public.notifications older
        where notifications.account_event_id is not null and older.account_event_id is not null
          and older.channel = notifications.channel
          and older.user_id is not distinct from notifications.user_id
          and older.status = 'queued' and older.created_at < notifications.created_at
      )
    -- Incidents and system alerts first (security review B2a): a burst of on-call, window, report,
    -- account or client report rows never delays a DOWN.
    order by (incident_id is null and system_alert_id is null), created_at
    limit p_limit
    for update skip locked
  )
  update public.notifications n
    set attempts = n.attempts + 1, next_retry_at = now() + interval '90 seconds'
    from due
    where n.id = due.id
  returning n.*;
$$;

revoke execute on function public.claim_notifications(public.notification_channel, integer, uuid, boolean, boolean, boolean, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.claim_notifications(public.notification_channel, integer, uuid, boolean, boolean, boolean, boolean, boolean)
  to service_role;

-- ── Shared checks ────────────────────────────────────────────────────────────────────────────────
-- The client-visible incidents a report lists all have a root cause (D-073 item 7).
create function private.report_needs_root_cause(p_figures jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1 from jsonb_array_elements(coalesce(p_figures -> 'incidents', '[]'::jsonb)) i
    where coalesce(i ->> 'rootCauseCategory', 'unknown') = 'unknown');
$$;
revoke execute on function private.report_needs_root_cause(jsonb) from public, anon, authenticated;

-- The month is over in Bangkok.
create function private.report_month_closed(p_month date, p_now timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select ((p_month + interval '1 month')::timestamp at time zone 'Asia/Bangkok') <= p_now;
$$;
revoke execute on function private.report_month_closed(date, timestamptz) from public, anon, authenticated;

-- Queues one send: the send row (contacts frozen), the freeze, the email row and the audit row.
create function private.queue_client_report_send(
  p_report public.client_reports,
  p_kind text,
  p_actor uuid,
  p_emails text[],
  p_am uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.client_reports set frozen_at = coalesce(frozen_at, now()) where id = p_report.id;
  insert into public.client_report_sends (report_id, kind, to_emails, cc_user_id, sent_by, storage_path)
  values (p_report.id, p_kind, p_emails, p_am, p_actor, p_report.storage_path)
  returning id into v_id;
  insert into public.notifications (client_report_send_id, channel, template, context, dedupe_key)
  values (v_id, 'email', 'client_report', jsonb_build_object('sendId', v_id), 'client-report-' || v_id);
  insert into public.audit_log (actor_id, action, entity, entity_id, before, after)
  values (p_actor, 'client_report.' || case p_kind when 'auto' then 'auto_send' when 'manual' then 'send' else 'resend' end,
          'client_report', p_report.id, null,
          jsonb_build_object('client_id', p_report.client_id, 'month', to_char(p_report.month, 'YYYY-MM'),
            'to', to_jsonb(p_emails), 'cc', p_am, 'note', p_report.am_note));
  return v_id;
end;
$$;
revoke execute on function private.queue_client_report_send(public.client_reports, text, uuid, text[], uuid)
  from public, anon, authenticated;

-- The contacts now, and the AM to copy in (active, with an email).
create function private.report_recipients(p_client_id uuid, out emails text[], out am uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select array_agg(email order by email) from public.client_report_contacts
                   where client_id = p_client_id), '{}'::text[]),
         (select p.id from public.clients c join public.profiles p on p.id = c.am_user_id
          where c.id = p_client_id and p.is_active and p.email is not null
            -- a Viewer set as AM by mistake is never copied in (the To line lists the contacts)
            and p.role in ('admin', 'responder', 'stakeholder'));
$$;
revoke execute on function private.report_recipients(uuid) from public, anon, authenticated;

-- ── send_client_report: Send / Resend on the Reports page ────────────────────────────────────────
-- p_kind 'manual' (a first send, with an optional AM note printed into p_sent_path) or 'resend'
-- (the same file again). p_version is the draft the person looked at (generated_at).
create function public.send_client_report(
  p_report_id uuid,
  p_kind text,
  p_note text default null,
  p_version timestamptz default null,
  p_sent_path text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.client_reports%rowtype;
  c public.clients%rowtype;
  v_role public.app_role := public.current_app_role();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_delivered boolean;
  v_pending boolean;
  v_to text[];
  v_am uuid;
begin
  if v_role is null or v_role not in ('admin', 'responder', 'stakeholder') or not private.session_alive() then
    raise exception 'Only an Admin or the client''s AM can send its report' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('manual', 'resend') then
    raise exception 'Send or resend' using errcode = '22023', hint = 'bad_kind';
  end if;
  select * into v from public.client_reports where id = p_report_id for update;
  if not found then
    raise exception 'That report no longer exists' using errcode = 'P0002';
  end if;
  select * into c from public.clients where id = v.client_id;
  if v_role <> 'admin' and c.am_user_id is distinct from auth.uid() then
    raise exception 'Only an Admin or the client''s AM can send its report' using errcode = '42501';
  end if;
  if c.is_internal then
    raise exception 'Internal clients get no report' using errcode = '22023', hint = 'internal_client';
  end if;
  if not private.report_month_closed(v.month, now()) then
    raise exception 'Month still running — the report drafts on the 1st' using errcode = '22023', hint = 'month_running';
  end if;
  if private.report_needs_root_cause(v.figures) then
    raise exception 'Can''t send: an incident still needs a root cause' using errcode = '22023', hint = 'needs_root_cause';
  end if;

  select exists (select 1 from public.client_report_sends s where s.report_id = v.id and s.delivered_at is not null),
         exists (select 1 from public.client_report_sends s where s.report_id = v.id
                 and s.delivered_at is null and s.failed_at is null)
    into v_delivered, v_pending;
  if v_pending then
    raise exception 'It is being sent now — wait a minute' using errcode = '22023', hint = 'sending';
  end if;
  if exists (select 1 from public.client_report_sends s
             where s.report_id = v.id and s.failed_at is null
               and s.created_at > now() - interval '10 minutes') then
    raise exception 'It was sent a few minutes ago — try again later' using errcode = '22023', hint = 'too_soon';
  end if;
  if p_kind = 'manual' and v_delivered then
    raise exception 'It was sent already — resend it instead' using errcode = '22023', hint = 'already_sent';
  end if;
  if p_kind = 'resend' and not v_delivered then
    raise exception 'It hasn''t been sent yet' using errcode = '22023', hint = 'not_sent';
  end if;
  if p_kind = 'resend' and (v_note is not null or p_sent_path is not null) then
    raise exception 'A resend sends the same file' using errcode = '22023', hint = 'resend_same';
  end if;
  -- The draft the person reviewed (a frozen one can't move), always named on a first send.
  if v.frozen_at is null and (p_version is null
     or date_trunc('milliseconds', v.generated_at) <> date_trunc('milliseconds', p_version)) then
    raise exception 'The draft changed a moment ago — check it again' using errcode = '22023', hint = 'draft_changed';
  end if;
  if v_note is not null and length(v_note) > 1000 then
    raise exception 'Keep the note under 1,000 characters' using errcode = '22023', hint = 'note_too_long';
  end if;
  if v_note is not null and v.am_note is not null and v.am_note <> v_note then
    raise exception 'The note can''t change once printed' using errcode = '22023', hint = 'note_fixed';
  end if;
  -- A note is printed into its own file, which must be this report's.
  if (v_note is null) <> (p_sent_path is null) then
    raise exception 'A note needs its printed file' using errcode = '22023', hint = 'note_file';
  end if;
  if p_sent_path is not null and (
       p_sent_path !~ ('^' || v.client_id::text || '/' || to_char(v.month, 'YYYY-MM') || '/sent-[0-9]{10,16}\.pdf$')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'client-reports' and o.name = p_sent_path)) then
    raise exception 'The printed file isn''t there' using errcode = '22023', hint = 'note_file';
  end if;

  select r.emails, r.am into v_to, v_am from private.report_recipients(v.client_id) r;
  if cardinality(v_to) = 0 then
    raise exception 'Add a report contact on Settings › Organisation first' using errcode = '22023', hint = 'no_contacts';
  end if;

  if v_note is not null then
    update public.client_reports set am_note = v_note, storage_path = p_sent_path where id = v.id
      returning * into v;
  end if;
  return private.queue_client_report_send(v, p_kind, auth.uid(), v_to, v_am);
end;
$$;
revoke execute on function public.send_client_report(uuid, text, text, timestamptz, text) from public, anon;
grant execute on function public.send_client_report(uuid, text, text, timestamptz, text) to authenticated;

-- ── engine_auto_send_client_report: the drafts cron, from 09:00 on the 1st ───────────────────────
-- The runner decides the time window (09:00 on the 1st to the end of that month). Returns what
-- happened: queued, held (a root cause missing) or a skip reason. Never raises for a skip.
create function public.engine_auto_send_client_report(p_report_id uuid, p_now timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.client_reports%rowtype;
  c public.clients%rowtype;
  v_to text[];
  v_am uuid;
begin
  select * into v from public.client_reports where id = p_report_id for update;
  if not found then
    return 'missing';
  end if;
  select * into c from public.clients where id = v.client_id;
  if c.is_internal or c.report_delivery <> 'auto' then
    return 'not_automatic';
  end if;
  if not private.report_month_closed(v.month, p_now) then
    return 'month_running';
  end if;
  -- Only a month that closed after the client was set to automatic (D-083 item 2).
  if ((v.month + interval '1 month')::timestamp at time zone 'Asia/Bangkok') <= c.report_auto_since then
    return 'before_automatic';
  end if;
  if exists (select 1 from public.client_report_sends s where s.report_id = v.id) then
    return 'sent_already';
  end if;
  if private.report_needs_root_cause(v.figures) then
    return 'held';
  end if;
  select r.emails, r.am into v_to, v_am from private.report_recipients(v.client_id) r;
  if cardinality(v_to) = 0 then
    return 'no_contacts';
  end if;
  perform private.queue_client_report_send(v, 'auto', null, v_to, v_am);
  return 'queued';
end;
$$;
revoke execute on function public.engine_auto_send_client_report(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.engine_auto_send_client_report(uuid, timestamptz) to service_role;

-- ── save_client_report_draft: the drafts cron's write ────────────────────────────────────────────
-- Inserts or refreshes a draft unless it is frozen. Returns the file the row pointed at before (to
-- delete), '' for a new row, or null when nothing was written (frozen).
create function public.save_client_report_draft(
  p_client_id uuid,
  p_month date,
  p_figures jsonb,
  p_path text,
  p_generated_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text;
  v_frozen timestamptz;
  v_rows integer;
begin
  select storage_path, frozen_at into v_old, v_frozen
  from public.client_reports where client_id = p_client_id and month = p_month for update;
  if found and v_frozen is not null then
    return null;
  end if;
  insert into public.client_reports (client_id, month, figures, storage_path, generated_at)
  values (p_client_id, p_month, p_figures, p_path, p_generated_at)
  on conflict (client_id, month) do update
    set figures = excluded.figures, storage_path = excluded.storage_path, generated_at = excluded.generated_at
    where public.client_reports.frozen_at is null;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return null;
  end if;
  return coalesce(v_old, '');
end;
$$;
revoke execute on function public.save_client_report_draft(uuid, date, jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.save_client_report_draft(uuid, date, jsonb, text, timestamptz) to service_role;

-- ── The notifier's outcome ───────────────────────────────────────────────────────────────────────
-- A send is delivered when its email row is sent, failed when the row fails or is set aside. A trigger,
-- so both change in one transaction: a send can never stay "being sent" (db review M2).
create function private.client_report_send_outcome()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.client_report_sends
    set delivered_at = case when new.status = 'sent' then coalesce(delivered_at, now()) else delivered_at end,
        failed_at = case when new.status = 'sent' then null else coalesce(failed_at, now()) end
    where id = new.client_report_send_id;
  return null;
end;
$$;
revoke execute on function private.client_report_send_outcome() from public, anon, authenticated;
create trigger notifications_client_report_outcome
  after update of status on public.notifications
  for each row
  when (new.client_report_send_id is not null and new.status in ('sent', 'failed', 'cancelled')
        and old.status is distinct from new.status)
  execute function private.client_report_send_outcome();

-- The drafts cron's note that a frozen report's live figures changed (null = they match again).
create function public.note_client_report_change(p_report_id uuid, p_changed boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.client_reports
    set figures_changed_at = case when p_changed then coalesce(figures_changed_at, now()) end
    where id = p_report_id and frozen_at is not null
      and figures_changed_at is distinct from case when p_changed then coalesce(figures_changed_at, now()) end;
$$;
revoke execute on function public.note_client_report_change(uuid, boolean) from public, anon, authenticated;
grant execute on function public.note_client_report_change(uuid, boolean) to service_role;
