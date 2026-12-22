# Notifications

One queue for every Chat post and email: SQL queues a row in the same transaction as the change, the notifier (`apps/web/src/server/notifier/CLAUDE.md`) sends it. Admin read only.

## Subjects

Each row names exactly one subject (CHECK `notifications_one_subject`).

| Subject column          | What                       | Unique index (non-cancelled rows)      | `claim_notifications` flag | Rules                          |
| ----------------------- | -------------------------- | -------------------------------------- | -------------------------- | ------------------------------ |
| `incident_id`           | an incident's messages     | `notifications_once_per_incident`      | always                     | this file, `docs/incidents.md` |
| `system_alert_id`       | Admin alerts               | `notifications_once_per_system_alert`  | always                     | `docs/checks.md`               |
| `maintenance_window_id` | a window, thread `mw-<id>` | `notifications_once_per_window`        | always                     | `docs/maintenance.md`          |
| `maintenance_series_id` | a series, thread `ms-<id>` | `notifications_once_per_series`        | `p_series`                 | `docs/maintenance.md`          |
| `oncall_event_id`       | on-call and test alerts    | `notifications_once_per_oncall_event`  | `p_oncall`                 | `docs/escalation-oncall.md`    |
| `report_id`             | digest and weekly summary  | `notifications_once_per_report`        | `p_reports`                | `docs/organisation-reports.md` |
| `account_event_id`      | account emails             | `notifications_once_per_account`       | `p_account`                | `docs/access.md`               |
| `client_report_send_id` | a client's monthly PDF     | `notifications_once_per_client_report` | `p_client_reports`         | `docs/organisation-reports.md` |

- **A new subject** adds its column to the CHECK, a partial unique index, an ordering rule and a `p_*` flag (default false), so a notifier that can't render it yet never claims it.
- **Unique per** channel / template / person, plus `dedupe_key` where a subject repeats a template. That keeps repeated engine runs harmless and lets ack → Undo → ack queue fresh messages: a cancelled row doesn't count. On an incident the key lets RECOVERED / AGAIN / summary repeat per round (the fallback email keeps the key).

## Claiming

- `claim_notifications(channel, limit, incident?, flags…)`: `for update skip locked` + a 90 s lease. Incidents and system alerts first, so a burst of anything else never delays a DOWN.
- **Order:** a row waits while an older one of the same incident, window, series, on-call thread or person's account emails is queued, per channel and person, so a thread stays in order. System alerts, reports and client reports have no such rule. A held alert email or flap summary doesn't block later ones. A window's or series' Chat rows go behind their opening line; its emails go in order per person. Those rows are stamped with `clock_timestamp()`, so the line opens the thread.
- After a failure the notifier sets the backoff in `next_retry_at`, or hands an unsent row back. Each attempt is logged in `notification_attempts` (append-only by convention like `audit_log`: `at`, no `updated_at`; delivery records are kept, no retention job).

## Holds

- **Undo:** an undoable action's rows wait 10 s in `hold_until`; its Undo is refused once a row was claimed.
- **Response hours:** a Tier 2–3 PROBLEM or PROBLEM AGAIN outside them is queued with `hold_until` (`p_hold_until` on open / relapse), never blocks its thread, and is cancelled (`engine_cancel_held_problem`) on recovery, D-021 or an ack (Undo restores it) (D-034).
- **Email grace** (D-047): the incident's alert email is queued with `hold_until` = queue time + 5 min (or a later response-hours hold). It covers L0's DOWN / PROBLEM from open, escalate and the late alert, and a relapse's AGAIN email for an L0 person not emailed yet.
  - A grace row is one with `hold_until <= created_at + 5 min`; `engine_cancel_held_problem` leaves those alone.
  - `engine_recover_incident` cancels it when the site came back before the hold ended and the drop's Chat card was sent ('Recovered within 5 min — no email (D-047)'), so no RECOVERED / RESOLVED email follows.
  - `ack_incident` releases it to the ack's own 10-s hold and `undo_ack` restores the grace; `queue_fallback_emails` releases it at once.

## Who is emailed about an incident

- Email rows go only to active profiles, except an account email (`docs/access.md`) and a client report (its contacts, `docs/organisation-reports.md`).
- DOWN / PROBLEM to everyone L0 names (`docs/escalation-oncall.md`); RECOVERED and RESOLVED to everyone already emailed.
- On a PROBLEM drop after a relapse (`episode_severity = 'problem'`), `engine_recover_incident` emails RECOVERED only to people with an email row created since the drop began (`v_since`: the latest `incident.relapsed` audit row) — normally nobody, so Chat only (D-038).
- The flap summary emails only the L0 people already emailed at any point in the incident (D-039), plus anyone the Tier 1 FYI step emailed who hasn't had an "it's back" email since (D-078).
- `queue_fallback_emails` (service role) emails a failed Chat alert to the active backup and Admins, never for a DOWN the incident has moved past, never for a reminder.
