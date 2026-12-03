set local lock_timeout = '5s';

-- D-080: the weekly summary email goes to the CEO rule (active Stakeholders who aren't a client's AM,
-- D-032 / D-056) plus the people an Admin adds on Settings › Organisation. The flag is independent of
-- role and only touches the weekly email: the escalation `ceo` token, the L3 FYI and the "site back"
-- emails keep the CEO rule alone.

-- Catalog-only on Postgres 11+ (a non-volatile default), so no table rewrite.
alter table public.profiles add column gets_weekly_summary boolean not null default false;

-- ── A deactivation takes the flag with it ────────────────────────────────────────────────────────
-- So a person who comes back doesn't start getting it again unasked. Its own audit row says why.
create function private.weekly_summary_follows_active()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.gets_weekly_summary and not new.is_active then
    new.gets_weekly_summary := false;
    insert into public.audit_log (actor_id, action, entity, entity_id, before, after)
    values (auth.uid(), 'user.weekly_summary', 'user', new.id, jsonb_build_object('weekly_summary', true),
            jsonb_build_object('weekly_summary', false, 'reason', 'deactivated'));
  end if;
  return new;
end;
$$;
revoke execute on function private.weekly_summary_follows_active() from public, anon, authenticated;

create trigger profiles_weekly_summary_follows
  before update of is_active on public.profiles
  for each row execute function private.weekly_summary_follows_active();

-- ── set_weekly_summary: Settings › Organisation "Add person…" / "Remove…" ───────────────────────
create function public.set_weekly_summary(p_user_id uuid, p_on boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  -- one change to people at a time (S16 review M1); no on-call row is touched
  perform private.lock_people('Only an Admin can change who gets the weekly summary', false);
  if p_on is null then
    raise exception 'Say whether to add or remove' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'Add a short note — it goes in the audit log' using errcode = '22023', hint = 'note_required';
  end if;
  if length(v_note) > 500 then
    raise exception 'Keep the note under 500 characters' using errcode = '22023', hint = 'note_too_long';
  end if;
  select * into v from public.profiles where id = p_user_id for update;
  if not found or not v.is_active then
    raise exception 'That person doesn''t have access any more' using errcode = 'P0002';
  end if;
  if v.gets_weekly_summary = p_on then
    return;
  end if;
  -- The summary covers every client: staff only (a client login sees its own sites, PRD §3).
  if p_on and v.role not in ('admin', 'responder', 'stakeholder', 'viewer') then
    raise exception 'Only staff can get the weekly summary' using errcode = '22023', hint = 'not_staff';
  end if;

  update public.profiles set gets_weekly_summary = p_on where id = p_user_id;
  insert into public.audit_log (actor_id, action, entity, entity_id, before, after)
  values (auth.uid(), 'user.weekly_summary', 'user', p_user_id, jsonb_build_object('weekly_summary', not p_on),
          jsonb_build_object('weekly_summary', p_on, 'note', v_note));
end;
$$;
revoke execute on function public.set_weekly_summary(uuid, boolean, text) from public, anon;
grant execute on function public.set_weekly_summary(uuid, boolean, text) to authenticated;
