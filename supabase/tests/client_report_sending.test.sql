-- S20b PR 2 (D-083): sending a client's monthly report. send_client_report (Send / Resend, an Admin
-- or the client's AM), engine_auto_send_client_report (from 09:00 on the 1st, months that closed after
-- the client turned automatic), the root-cause gate (D-073 item 7, Done-when 2), the frozen draft, the
-- email row and the audit rows.
begin;
\ir _helpers.psql
select plan(47);

select tests.clear_sites();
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

insert into public.clients (name, am_user_id) values ('Acme pgTAP', pg_temp.uid('bua')), ('Beta pgTAP', pg_temp.uid('arm'));
create function pg_temp.cid(p text) returns uuid language sql as $$ select id from public.clients where name = p $$;
grant execute on function pg_temp.cid(text) to anon, authenticated, service_role;
insert into public.client_report_contacts (client_id, email) values
  (pg_temp.cid('Acme pgTAP'), 'ops@acme.test'), (pg_temp.cid('Acme pgTAP'), 'cto@acme.test'),
  (pg_temp.cid('Beta pgTAP'), 'it@beta.test');

-- October (closed) for both; Acme's incidents all have a root cause, Beta's outage has none.
insert into public.client_reports (client_id, month, figures, storage_path, generated_at)
select pg_temp.cid('Acme pgTAP'), '2026-10-01'::date,
       '{"incidents":[{"kind":"outage","rootCauseCategory":"hosting"}]}'::jsonb,
       pg_temp.cid('Acme pgTAP') || '/2026-10/1764000000000.pdf', '2026-11-01T00:00:00Z'::timestamptz
union all
select pg_temp.cid('Beta pgTAP'), '2026-10-01'::date,
       '{"incidents":[{"kind":"outage","rootCauseCategory":null}]}',
       pg_temp.cid('Beta pgTAP') || '/2026-10.pdf', '2026-11-01T00:00:00Z';
-- And Acme's running month.
insert into public.client_reports (client_id, month, figures, storage_path)
select pg_temp.cid('Acme pgTAP'), date_trunc('month', now() at time zone 'Asia/Bangkok')::date, '{"incidents":[]}',
       pg_temp.cid('Acme pgTAP') || '/' || to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM') || '.pdf';
create function pg_temp.rid(p text, m date default '2026-10-01') returns uuid language sql as $$
  select r.id from public.client_reports r join public.clients c on c.id = r.client_id where c.name = p and r.month = m $$;
grant execute on function pg_temp.rid(text, date) to anon, authenticated, service_role;
-- The printed file of a manual send with a note.
insert into storage.objects (bucket_id, name) values ('client-reports', pg_temp.cid('Acme pgTAP') || '/2026-10/sent-1765000000000.pdf');

-- ── Who may send ─────────────────────────────────────────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('mint'));
select throws_ok(format($$select public.send_client_report(%L, 'manual')$$, pg_temp.rid('Acme pgTAP')),
  '42501', 'Only an Admin or the client''s AM can send its report', 'a Viewer can''t');
select tests.authenticate_as(pg_temp.uid('arm'));
select throws_ok(format($$select public.send_client_report(%L, 'manual')$$, pg_temp.rid('Acme pgTAP')),
  '42501', 'Only an Admin or the client''s AM can send its report', 'another client''s AM can''t');

-- ── Refusals (D-073 item 7: Done-when 2, by hand) ────────────────────────────────────────────────
select throws_ok(format($$select public.send_client_report(%L, 'manual')$$, pg_temp.rid('Beta pgTAP')),
  '22023', 'Can''t send: an incident still needs a root cause', 'a client-visible incident without a root cause blocks a send');
select tests.authenticate_as(pg_temp.uid('bua'));
select throws_ok(format($$select public.send_client_report(%L, 'manual')$$,
  pg_temp.rid('Acme pgTAP', date_trunc('month', now() at time zone 'Asia/Bangkok')::date)),
  '22023', 'Month still running — the report drafts on the 1st', 'the running month can''t be sent');
select throws_ok(format($$select public.send_client_report(%L, 'resend')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'It hasn''t been sent yet', 'resend needs a send first');
select throws_ok(format($$select public.send_client_report(%L, 'manual', null, '2026-11-02T00:00:00Z')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'The draft changed a moment ago — check it again', 'a draft refreshed since it was looked at');
select throws_ok(format($$select public.send_client_report(%L, 'manual')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'The draft changed a moment ago — check it again', 'a first send names the draft it sends (db review M4)');
select throws_ok(format($$select public.send_client_report(%L, 'manual', 'Hi', '2026-11-01T00:00:00Z', null)$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'A note needs its printed file', 'a note comes with its printed file');
select throws_ok(format($$select public.send_client_report(%L, 'manual', 'Hi', '2026-11-01T00:00:00Z', %L)$$, pg_temp.rid('Acme pgTAP'),
  pg_temp.cid('Beta pgTAP') || '/2026-10/sent-1765000000000.pdf'),
  '22023', 'The printed file isn''t there', 'another client''s path is refused');

-- ── The AM sends Acme's October with a note ──────────────────────────────────────────────────────
select lives_ok(format($$select public.send_client_report(%L, 'manual', ' ขอบคุณที่ไว้วางใจ ', '2026-11-01T00:00:00Z', %L)$$,
  pg_temp.rid('Acme pgTAP'), pg_temp.cid('Acme pgTAP') || '/2026-10/sent-1765000000000.pdf'),
  'the AM sends with a note');
reset role;
select results_eq(
  $$select kind, to_emails, cc_user_id, sent_by, storage_path, delivered_at is null from public.client_report_sends$$,
  format($$values ('manual'::text, '{cto@acme.test,ops@acme.test}'::text[], %L::uuid, %L::uuid, %L::text, true)$$,
    pg_temp.uid('bua'), pg_temp.uid('bua'), pg_temp.cid('Acme pgTAP') || '/2026-10/sent-1765000000000.pdf'),
  'one send: the contacts now, the AM copied in, the printed file');
select results_eq(
  $$select frozen_at is not null, am_note, storage_path from public.client_reports where id = pg_temp.rid('Acme pgTAP')$$,
  format($$values (true, 'ขอบคุณที่ไว้วางใจ'::text, %L::text)$$, pg_temp.cid('Acme pgTAP') || '/2026-10/sent-1765000000000.pdf'),
  'the report is frozen, keeps the note and points at the sent file');
select results_eq(
  $$select channel::text, template, user_id, status::text from public.notifications where client_report_send_id is not null$$,
  $$values ('email'::text, 'client_report'::text, null::uuid, 'queued'::text)$$,
  'one email row for the send');
select results_eq(
  $$select actor_id, action, after -> 'to', after ->> 'note' from public.audit_log where entity = 'client_report'$$,
  format($$values (%L::uuid, 'client_report.send'::text, '["cto@acme.test", "ops@acme.test"]'::jsonb, 'ขอบคุณที่ไว้วางใจ'::text)$$, pg_temp.uid('bua')),
  'one audit row: who, to whom, the note');

select tests.authenticate_as(pg_temp.uid('bua'));
select throws_ok(format($$select public.send_client_report(%L, 'resend')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'It is being sent now — wait a minute', 'nothing while the first is in flight');

-- Delivered: the email row sent marks the send, in the same transaction (db review M2).
reset role;
set local role service_role;
select lives_ok($$update public.notifications set status = 'sent', sent_at = now() where client_report_send_id is not null$$,
  'the notifier sends the email row');
reset role;
select ok((select delivered_at is not null from public.client_report_sends), 'the send is delivered with it');
select tests.authenticate_as(pg_temp.uid('bua'));
select throws_ok(format($$select public.send_client_report(%L, 'resend')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'It was sent a few minutes ago — try again later', 'one send every 10 minutes (security review L1)');
reset role;
update public.client_report_sends set created_at = now() - interval '1 hour';
select tests.authenticate_as(pg_temp.uid('bua'));
select throws_ok(format($$select public.send_client_report(%L, 'manual')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'It was sent already — resend it instead', 'a second first-send is refused');
select throws_ok(format($$select public.send_client_report(%L, 'resend', 'Again')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'A resend sends the same file', 'a resend takes no note');
select lives_ok(format($$select public.send_client_report(%L, 'resend')$$, pg_temp.rid('Acme pgTAP')),
  'a resend after delivery');
reset role;
select results_eq(
  $$select kind, storage_path from public.client_report_sends order by created_at, kind$$,
  format($$values ('manual'::text, %1$L::text), ('resend', %1$L)$$, pg_temp.cid('Acme pgTAP') || '/2026-10/sent-1765000000000.pdf'),
  'the resend attaches the same file');
select is((select count(*)::int from public.audit_log where action = 'client_report.resend'), 1, 'the resend is audited');

-- ── Who reads the sends ──────────────────────────────────────────────────────────────────────────
select tests.authenticate_as(pg_temp.uid('mint'));
select is((select count(*)::int from public.client_report_sends where delivered_at is not null), 1,
  'every staff role reads whether a report went (a Viewer too)');
select throws_ok($$select to_emails from public.client_report_sends$$, '42501', null,
  'but not the addresses');
select throws_ok($$select storage_path from public.client_report_sends$$, '42501', null,
  'nor the file');
select throws_ok($$insert into public.client_report_sends (report_id, kind, to_emails, storage_path, sent_by)
  select id, 'manual', '{x@y.test}', 'x', auth.uid() from public.client_reports limit 1$$,
  '42501', null, 'nobody writes sends directly');
reset role;

-- ── The drafts cron never rewrites a frozen report ───────────────────────────────────────────────
set local role service_role;
select is(public.save_client_report_draft(pg_temp.cid('Acme pgTAP'), '2026-10-01', '{"incidents":[]}',
  pg_temp.cid('Acme pgTAP') || '/2026-10/1766000000000.pdf', now()), null, 'a frozen draft isn''t rewritten');
select is(public.save_client_report_draft(pg_temp.cid('Beta pgTAP'), '2026-10-01', '{"incidents":[]}',
  pg_temp.cid('Beta pgTAP') || '/2026-10/1766000000000.pdf', '2026-11-02T00:00:00Z'),
  pg_temp.cid('Beta pgTAP') || '/2026-10.pdf', 'an open draft is refreshed; the old file is returned to delete');
select is(public.save_client_report_draft(pg_temp.cid('Beta pgTAP'), '2026-09-01', '{"incidents":[]}',
  pg_temp.cid('Beta pgTAP') || '/2026-09/1766000000000.pdf', now()), '', 'a new draft returns no old file');
select lives_ok($$select public.note_client_report_change((select id from public.client_reports
  where storage_path like '%sent-%'), true)$$, 'the cron notes changed figures on a frozen report');
reset role;
select ok((select figures_changed_at is not null from public.client_reports where id = pg_temp.rid('Acme pgTAP')),
  'figures_changed_at is set');
-- Put Beta's outage back without a root cause for the automatic cases.
update public.client_reports set figures = '{"incidents":[{"kind":"outage","rootCauseCategory":"unknown"}]}'
  where id = pg_temp.rid('Beta pgTAP');

-- ── Automatic (D-083 items 2, 4) ─────────────────────────────────────────────────────────────────
set local role service_role;
select is(public.engine_auto_send_client_report(pg_temp.rid('Beta pgTAP'), now()), 'not_automatic',
  '"Draft, AM sends" never goes by itself');
reset role;
update public.clients set report_delivery = 'auto', report_auto_since = '2026-11-15T00:00:00Z'
  where id = pg_temp.cid('Beta pgTAP');
set local role service_role;
select is(public.engine_auto_send_client_report(pg_temp.rid('Beta pgTAP'), now()), 'before_automatic',
  'October closed before Beta turned automatic: never sent by itself');
reset role;
update public.clients set report_auto_since = '2026-10-20T00:00:00Z' where id = pg_temp.cid('Beta pgTAP');
set local role service_role;
select is(public.engine_auto_send_client_report(pg_temp.rid('Beta pgTAP'), now()), 'held',
  'held while an incident has no root cause (Done-when 2, on the 1st)');
select is((select count(*)::int from public.client_report_sends s join public.client_reports r on r.id = s.report_id
  where r.client_id = pg_temp.cid('Beta pgTAP')), 0, 'nothing queued while held');
select is(public.engine_auto_send_client_report(pg_temp.rid('Beta pgTAP'), '2026-10-31T16:00:00Z'), 'month_running',
  'before the month is over in Bangkok');
reset role;
update public.client_reports set figures = '{"incidents":[{"kind":"outage","rootCauseCategory":"hosting"}]}'
  where id = pg_temp.rid('Beta pgTAP');
set local role service_role;
select is(public.engine_auto_send_client_report(pg_temp.rid('Beta pgTAP'), now()), 'queued',
  'once the root cause is in, it goes');
select is(public.engine_auto_send_client_report(pg_temp.rid('Beta pgTAP'), now()), 'sent_already',
  'a second run sends nothing');
reset role;
select results_eq(
  $$select s.kind, s.sent_by, s.to_emails from public.client_report_sends s join public.client_reports r on r.id = s.report_id
    where r.client_id = pg_temp.cid('Beta pgTAP')$$,
  $$values ('auto'::text, null::uuid, '{it@beta.test}'::text[])$$, 'one automatic send, from nobody');
select results_eq(
  $$select actor_id, action from public.audit_log where action = 'client_report.auto_send'$$,
  $$values (null::uuid, 'client_report.auto_send'::text)$$, 'the automatic send is audited with no actor');
select throws_ok(format($$insert into public.client_report_sends (report_id, kind, to_emails, storage_path)
  values (%L, 'auto', '{x@y.test}', 'x')$$, pg_temp.rid('Beta pgTAP')), '23505', null, 'one automatic send per report');
select ok((select frozen_at is not null from public.client_reports where id = pg_temp.rid('Beta pgTAP')),
  'an automatic send freezes the report too');

-- A send that failed for good can be tried again at once ("Send failed — try again"), by the AM, a Responder.
set local role service_role;
update public.notifications set status = 'failed'
  where client_report_send_id = (select s.id from public.client_report_sends s where s.report_id = pg_temp.rid('Beta pgTAP'));
reset role;
select ok((select failed_at is not null from public.client_report_sends where report_id = pg_temp.rid('Beta pgTAP')),
  'the failed email row fails the send');
select tests.authenticate_as(pg_temp.uid('arm'));
select lives_ok(format($$select public.send_client_report(%L, 'manual')$$, pg_temp.rid('Beta pgTAP')),
  'the AM (a Responder) sends it again straight away');
reset role;

-- No contacts: never sent.
update public.client_report_sends set delivered_at = now(), created_at = now() - interval '1 hour' where delivered_at is null;
delete from public.client_report_contacts where client_id = pg_temp.cid('Acme pgTAP');
select tests.authenticate_as(pg_temp.uid('tao'));
select throws_ok(format($$select public.send_client_report(%L, 'resend')$$, pg_temp.rid('Acme pgTAP')),
  '22023', 'Add a report contact on Settings › Organisation first', 'no contacts, no send');

-- A Viewer set as AM by mistake is never copied in (security re-review L2).
reset role;
update public.profiles set role = 'viewer' where id = pg_temp.uid('bua');
select is((select r.am from private.report_recipients(pg_temp.cid('Acme pgTAP')) r), null::uuid,
  'a Viewer AM is never the Cc');

select * from finish();
rollback;
