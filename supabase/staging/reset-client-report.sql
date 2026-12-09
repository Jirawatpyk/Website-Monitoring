-- DxT Monitor · put the staging "DxT test" client's monthly report back to an unsent draft (S20b). STAGING ONLY.
-- A report is sent once (frozen); a second first-send — the automatic one after a manual run — needs
-- this. It removes the report's sends and their email rows (the audit rows stay: append-only),
-- unfreezes it, and empties its stored figures so the next drafts run (every 10 min) prints a clean
-- draft with no AM note under a new path. Set the month below. Run it in the staging SQL editor.

begin;

create temp table reset_report on commit drop as
select cr.id
from public.client_reports cr
join public.clients c on c.id = cr.client_id
where c.name = 'DxT test' and cr.month = date '2026-11-01';

delete from public.notifications
where client_report_send_id in (
  select s.id from public.client_report_sends s where s.report_id in (select id from reset_report)
);

delete from public.client_report_sends where report_id in (select id from reset_report);

update public.client_reports
set frozen_at = null, am_note = null, figures_changed_at = null, figures = '{}'::jsonb
where id in (select id from reset_report);

select cr.month, cr.frozen_at, cr.storage_path,
  (select count(*) from public.client_report_sends s where s.report_id = cr.id) as sends
from public.client_reports cr
where cr.id in (select id from reset_report);

commit;
