set local lock_timeout = '5s';

-- S20b PR 1 (D-083): who gets a client's monthly report and how it goes, plus the three
-- scheduled-report switches. Sending itself comes in the next migration.

-- ── Report contacts ──────────────────────────────────────────────────────────────────────────────
-- Up to 5 addresses per client (D-083 item 1). Client addresses: only an Admin or the client's AM
-- reads them, never a Viewer. Nobody writes them but set_client_report_settings.
create table public.client_report_contacts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  email text not null
    check (email = lower(email) and length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_report_contacts_once unique (client_id, email)
);

create trigger client_report_contacts_set_updated_at
  before update on public.client_report_contacts
  for each row execute function private.set_updated_at();

alter table public.client_report_contacts enable row level security;

create policy client_report_contacts_select on public.client_report_contacts
  for select to authenticated using (
    (select public.current_app_role()) = 'admin'
    or ((select public.current_app_role()) in ('responder', 'stakeholder') and exists (
      select 1 from public.clients c where c.id = client_id and c.am_user_id = (select auth.uid()))));

revoke all on public.client_report_contacts from public, anon, authenticated;
grant select on public.client_report_contacts to authenticated;
grant all on public.client_report_contacts to service_role;

-- PRD §11's single address becomes the first contact, then the column goes (below).
insert into public.client_report_contacts (client_id, email)
select c.id, c.contact_email from public.clients c
where c.contact_email is not null and not c.is_internal
  and c.contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
on conflict do nothing;
-- …and the column goes: `clients` is staff-read (Viewers too), the addresses aren't (security review M1).
alter table public.clients drop column contact_email;

-- ── Delivery per client ──────────────────────────────────────────────────────────────────────────
-- 'am' = "Draft, AM sends" (every existing client); 'auto' = "Sent monthly". report_auto_since is
-- when it became automatic: only a month that closes after it is sent by itself (D-083 item 2).
alter table public.clients
  add column report_delivery text not null default 'am' check (report_delivery in ('auto', 'am')),
  add column report_auto_since timestamptz,
  add constraint clients_report_auto_since check ((report_delivery = 'auto') = (report_auto_since is not null));

-- Only set_client_report_settings changes delivery (its rules: contacts, the note, report_auto_since now).
-- A signed-in session writing the columns directly is refused (security review L3), as sites' mute fields.
create function private.clients_guard_report_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and coalesce(current_setting('dxt.report_settings_write', true), '') <> 'on'
     and (tg_op = 'INSERT' and (new.report_delivery <> 'am' or new.report_auto_since is not null)
          or tg_op = 'UPDATE' and (new.report_delivery is distinct from old.report_delivery
                                   or new.report_auto_since is distinct from old.report_auto_since)) then
    raise exception 'Change report delivery on Settings › Organisation' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.clients_guard_report_fields() from public, anon, authenticated;
create trigger clients_guard_report_fields
  before insert or update on public.clients
  for each row execute function private.clients_guard_report_fields();

-- ── Scheduled-report switches (D-083 item 8) ─────────────────────────────────────────────────────
-- Read by the crons; a database without them counts every switch as on.
alter table public.organisation_settings
  add column daily_digest_on boolean not null default true,
  add column weekly_summary_on boolean not null default true,
  add column client_reports_on boolean not null default true;

-- ── The row audit stays quiet for a report-settings write ────────────────────────────────────────
-- set_client_report_settings writes one client.report_settings row with the contacts in it; the
-- clients row trigger would add a second, contact-less client.update for the same change.
create or replace function private.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity text := tg_argv[0];
  v_before jsonb;
  v_after jsonb;
  v_action text;
begin
  if tg_op = 'INSERT' then
    v_after := to_jsonb(new);
    v_action := v_entity || '.create';
  elsif tg_op = 'UPDATE' then
    v_before := to_jsonb(old);
    v_after := to_jsonb(new);
    if (v_before - 'updated_at') = (v_after - 'updated_at') then
      return null;
    end if;
    if v_entity = 'site' and current_setting('dxt.window_write', true) = 'on'
       and (v_before - 'muted_until' - 'mute_reason' - 'muted_at' - 'updated_at')
           = (v_after - 'muted_until' - 'mute_reason' - 'muted_at' - 'updated_at') then
      return null;
    end if;
    -- S20b: only the report fields changed, under set_client_report_settings (it audits them itself).
    if v_entity = 'client' and current_setting('dxt.report_settings_write', true) = 'on'
       and (v_before - 'report_delivery' - 'report_auto_since' - 'language' - 'updated_at')
           = (v_after - 'report_delivery' - 'report_auto_since' - 'language' - 'updated_at') then
      return null;
    end if;
    v_action := v_entity || '.update';
  else
    v_before := to_jsonb(old);
    v_action := v_entity || '.delete';
  end if;

  insert into public.audit_log (actor_id, action, entity, entity_id, before, after)
  values (
    (select p.id from public.profiles p where p.id = auth.uid()),
    v_action, v_entity, coalesce(v_after ->> 'id', v_before ->> 'id')::uuid, v_before, v_after
  );
  return null;
end;
$$;

-- ── set_client_report_settings: Organisation › Clients "Edit report settings" ────────────────────
create function public.set_client_report_settings(
  p_client_id uuid,
  p_delivery text,
  p_language text,
  p_emails text[],
  p_note text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.clients%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_emails text[];
  v_bad text;
  v_before jsonb;
  v_after jsonb;
begin
  perform private.require_admin('Only an Admin can change who gets client reports');
  if v_note is null then
    raise exception 'Add a short note — it goes in the audit log' using errcode = '22023', hint = 'note_required';
  end if;
  if length(v_note) > 500 then
    raise exception 'Keep the note under 500 characters' using errcode = '22023', hint = 'note_too_long';
  end if;
  if p_delivery is null or p_delivery not in ('auto', 'am') then
    raise exception 'Choose how the report goes out' using errcode = '22023', hint = 'bad_delivery';
  end if;
  if p_language is null or p_language not in ('en', 'th') then
    raise exception 'Choose English or Thai' using errcode = '22023', hint = 'bad_language';
  end if;

  select array_agg(distinct e order by e) into v_emails
  from (select lower(btrim(x)) as e from unnest(coalesce(p_emails, '{}'::text[])) x) s
  where e <> '';
  v_emails := coalesce(v_emails, '{}'::text[]);
  select e into v_bad from unnest(v_emails) e
  where length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' limit 1;
  if v_bad is not null then
    raise exception 'That isn''t an email address: %', v_bad using errcode = '22023', hint = 'bad_email';
  end if;
  if cardinality(v_emails) > 5 then
    raise exception 'A client can have up to 5 report contacts' using errcode = '22023', hint = 'too_many';
  end if;
  if p_delivery = 'auto' and cardinality(v_emails) = 0 then
    raise exception 'Add a report contact before sending automatically' using errcode = '22023', hint = 'no_contacts';
  end if;

  select * into v from public.clients where id = p_client_id for update;
  if not found then
    raise exception 'That client no longer exists' using errcode = 'P0002';
  end if;
  if v.is_internal then
    raise exception 'Internal clients get no report' using errcode = '22023', hint = 'internal_client';
  end if;

  v_before := jsonb_build_object('delivery', v.report_delivery, 'language', v.language,
    'contacts', coalesce((select jsonb_agg(c.email order by c.email) from public.client_report_contacts c
                          where c.client_id = p_client_id), '[]'::jsonb));
  v_after := jsonb_build_object('delivery', p_delivery, 'language', p_language, 'contacts', to_jsonb(v_emails));
  if v_before = v_after then
    return;
  end if;

  perform set_config('dxt.report_settings_write', 'on', true);
  update public.clients
    set report_delivery = p_delivery,
        language = p_language,
        -- Switching to automatic starts the clock, staying automatic keeps it (D-083 item 2).
        report_auto_since = case when p_delivery = 'am' then null
                                 when v.report_delivery = 'auto' then v.report_auto_since
                                 else now() end
    where id = p_client_id;
  perform set_config('dxt.report_settings_write', 'off', true);

  delete from public.client_report_contacts c where c.client_id = p_client_id and c.email <> all (v_emails);
  insert into public.client_report_contacts (client_id, email)
  select p_client_id, e from unnest(v_emails) e
  on conflict do nothing;

  insert into public.audit_log (actor_id, action, entity, entity_id, before, after)
  values (auth.uid(), 'client.report_settings', 'client', p_client_id, v_before,
          v_after || jsonb_build_object('note', v_note));
end;
$$;
revoke execute on function public.set_client_report_settings(uuid, text, text, text[], text) from public, anon;
grant execute on function public.set_client_report_settings(uuid, text, text, text[], text) to authenticated;

-- ── set_scheduled_report: the Reports page switches ──────────────────────────────────────────────
-- Takes effect at once (the next cron run reads it); no note, as the boards draw bare switches.
create function public.set_scheduled_report(p_kind text, p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.organisation_settings%rowtype;
  v_was boolean;
begin
  perform private.require_admin('Only an Admin can change this');
  if p_kind is null or p_kind not in ('daily', 'weekly', 'monthly') then
    raise exception 'Unknown report' using errcode = '22023', hint = 'bad_kind';
  end if;
  if p_on is null then
    raise exception 'Say whether to turn it on or off' using errcode = '22023';
  end if;
  select * into v from public.organisation_settings o where o.singleton for update;
  v_was := case p_kind when 'daily' then v.daily_digest_on when 'weekly' then v.weekly_summary_on
                       else v.client_reports_on end;
  if v_was = p_on then
    return;
  end if;
  update public.organisation_settings
    set daily_digest_on = case when p_kind = 'daily' then p_on else daily_digest_on end,
        weekly_summary_on = case when p_kind = 'weekly' then p_on else weekly_summary_on end,
        client_reports_on = case when p_kind = 'monthly' then p_on else client_reports_on end
    where singleton;
  insert into public.audit_log (actor_id, action, entity, before, after)
  values (auth.uid(), 'organisation.scheduled_report', 'organisation',
          jsonb_build_object('report', p_kind, 'on', v_was), jsonb_build_object('report', p_kind, 'on', p_on));
end;
$$;
revoke execute on function public.set_scheduled_report(text, boolean) from public, anon;
grant execute on function public.set_scheduled_report(text, boolean) to authenticated;
