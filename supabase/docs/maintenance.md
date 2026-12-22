# Maintenance windows, mutes and series

Decisions: D-012 as amended by D-036, D-037, D-057; spec §23, §24, §32.

## Windows and mutes

- **Table:** `maintenance_windows` holds maintenance windows and mutes (`kind`); staff read, nobody writes directly. It is in the Realtime publication.
- **What people call** — security definer, a reason every time (`private.require_reason`) except an approval, one audit row and one `log` line (`private.window_log`, never replaced) in the same transaction:
  - `create_maintenance` / `mute_site` / `end_window_early` / `edit_window_end` / `cancel_window`: owner / backup / Admin (`private.can_pause`; on call may only mute, `docs/escalation-oncall.md`).
  - `withdraw_request`: the asker or the site's owner / backup, never an Admin.
  - `approve_maintenance` / `decline_maintenance`: Admin. An approval passes the end time it saw and is refused (`changed`) if the request moved.
- **Audit names** (§23.11): maintenance.request / create / approve / decline / withdraw / edit / cancel / start / end / end_early / undo, site.mute / mute_end.
- **State:** `window_state(w, at)` = waiting / scheduled / active / ended / cancelled / withdrawn / declined / not_approved / didnt_start (`outcome` holds the last four; mirrored by `windowState` in `@dxt/engine`).
- **A mute** starts now, ≤ 24 h from its start, one at a time, never during the site's maintenance.
  - It mirrors itself into `sites.muted_until` / `mute_reason` / `muted_at`. Nobody writes the mute fields directly (trigger `sites_guard_update`): writers set `dxt.window_write` so the row-change audit stays quiet, and a direct write from a signed-in session is refused (`current_user = 'authenticated'`), a muted insert too.
- **Maintenance:**
  - Not now on a site that is DOWN or has an incident that hasn't recovered (`private.site_busy`: unacked / escalated / acknowledged), except on a PROBLEM drop caused by an SSL / domain expiry (D-067 item 3).
  - One per site at a time (`private.assert_no_overlap`, detail "<site>|<start>|<end>"); an end ≥ 5 min away (`private.assert_end`).
  - Over 24 h (chained, `private.chained_minutes`) waits for an Admin unless an Admin made it.
  - Starting ends a running mute.

## What the engine does (service role)

- **`engine_log_windows`:** unapproved at start → not_approved; a start on a busy site → didnt_start; else maintenance.start and the mute ends; ran its course → maintenance.end / site.mute_end. It clears mute rows with no running mute, and queues started / ended / mute_ended / didnt_start / not_approved. It waits out a window's Undo.
- **`engine_window_reminders`:** the 12 h / 1 h reminders (stamped `reminded_12h_at` / `reminded_1h_at`), series too. Only a series' reminders and deadline wait out an Undo.
- **`engine_silent_incidents` + `engine_post_late_alert`:** an incident a mute silenced gets its first alert once the mute is over; a person-ended mute's Undo is waited out; the alert's context carries `heldUntil`. `incidents.alerted_at` restarts its ladder clock (`docs/escalation-oncall.md`).

## Window messages

- **`engine_queue_window_messages(window, kind, actor, hold, key, extra)`** (security definer, service role + the RPCs) queues one action's messages, minus the actor, active people only:
  - `mw_line`: the line in the window's Space thread (`thread_key` `mw-<id>`).
  - `mw_dm`: replies @mentioning each person a DM would reach (`context.dm`; no Chat app yet). MUTED is one `mw_dm` with `user_id` null naming owner and backup in `context.mention`.
  - `mw_email`: per owner / backup (`context.role`). The Admins get one only while it is a request (requested / request_changed / withdrawn / not_approved) plus the 12 h reminder; the approver (`role 'approver'`) on didn't start.
- Mutes and the 1 h reminder are Chat only. A mute on a site with an open incident whose thread exists adds a `muted` line there.

## Undo (10 s)

- **Windows:** approve, decline, end now, edit end, cancel and withdraw save the window with `private.window_undo_begin` and hold their rows 10 s. `undo_window_action` (the actor, inside 10 s, nothing claimed) restores it, cancels the rows (`error = 'Undone'`), adds a log line and `maintenance.undo`. `post_window_action_now` (the actor, inside the 10 s) releases the rows at once, ends the Undo and stamps the log line's `posts_at`.
- **Series:** approve, decline, cancel and withdraw hold their rows under `maintenance_series.undo_key`; an approval's SKIPPED rows use `<key>:<start>`. `private.series_undo_begin` saves the series; `undo_series_action` (same rule) restores it: an approval's windows are deleted and its skips leave the log; a cancel's windows come back (`undo_overlap`, `site_not_live`). `post_series_action_now` releases the rows at once.

## Repeating series (FR-10b, D-057)

- **Table:** `maintenance_series` — the rule as jsonb checked by `public.valid_series_rule` (weekly ISO weekdays, monthly day N or the 1st–4th weekday), Bangkok `start_time`, `duration_min` 5–1440, `starts_on` / `until_on` Bangkok days, reason, approved / declined / cancelled, `log`. Staff read; in the Realtime publication.
- **Its occurrences are ordinary `maintenance_windows` rows** (`series_id`, unique with `starts_at`) made in SQL from the rule by `private.expand_series`: approved, uncancelled series only, 14 days ahead, none in the next 5 min, an overlap skipped and logged once.
- **When they are made:** at `create_maintenance_series` (Admin: approved on create; a Responder's waits), at `decide_maintenance_series` (Admin) and nightly (pg_cron `maintenance-series-expand`, `engine_expand_series`).
- **`cancel_maintenance_series`** cancels the occurrences that haven't started, with no per-window message.
- **A waiting series' deadline** is `first_starts_at`: `engine_window_reminders` sends its 12 h / 1 h reminders and marks it `outcome = 'not_approved'` at that start, and `decide_maintenance_series` refuses a later approval.

## Series messages

- **`engine_queue_series_messages(series, kind, actor, hold, key, extra)`** (security definer, service role + the RPCs) queues `ms_line` / `ms_dm` / `ms_email` in thread `ms-<id>`, as the window function does. Kinds: scheduled / requested / approved / declined / withdrawn / cancelled / skipped / not_approved / reminders.
- Owner + backup are emailed on scheduled / approved / declined / cancelled, the Admins while it is a request. A series' window sends no STARTED / ENDED email.
- Create, decide and cancel queue their kind. `private.expand_series(…, p_notify)` queues SKIPPED for an overlap; create / approve pass false and post the skips after their own line (`private.queue_series_skips_at`).
