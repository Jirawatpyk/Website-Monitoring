# Incidents

Messages an incident queues follow `docs/notifications.md`; its ladder follows `docs/escalation-oncall.md`.

## Engine writes

- **One transaction each, `service_role` only:** `engine_open_incident`, `engine_recover_incident`, `engine_settle_incident`, `engine_record_round`, `engine_escalate_incident`, `engine_relapse_incident`. Engine runs overlap (a probe whose recheck failed runs one), so every function is state-guarded and `site_status` never moves back to an older round.
- **One open incident per site** (`incidents_one_open_per_site`).
- **Carry state goes with the change:** the functions above, and the two of a new cause, take the optional `p_monitors` / `p_status` and write them through `engine_write_monitors` in the same transaction; a monitor row never moves back or counts a round twice (D-022, `docs/checks.md`).
- **Escalate:** `engine_escalate_incident` raises an open PROBLEM to DOWN and queues its DOWN alert (D-021).
- **Relapse:** `engine_relapse_incident` joins a new drop to a recovered incident: Acknowledged / Escalated / Unacked, severity only up, a DOWN AGAIN / PROBLEM AGAIN Chat reply (D-024). It refuses a DOWN on a PROBLEM incident: that is `engine_escalate_incident`. `incidents.episode_severity` is the drop in progress.
- **Recover:** `engine_recover_incident` takes `p_flip_ok`, `p_auto_resolve` (→ Resolved, `auto_resolved`; a PROBLEM never acked only) and `p_hold_summary` (a `flap_summary` held 15 min instead of RECOVERED; `engine_cancel_flap_summary` on any new drop). RECOVERED goes only when an alert really went.
- **Settle:** `engine_settle_incident` writes `ok_two_rounds` on every settle; Resolve needs it.
- **Flapping:** `site_status.flips` / `flip_ok` are written by `engine_record_flip` inside the engine functions.
- **New cause:** `engine_new_cause_incident` moves an open incident whose drop is a PROBLEM caused by an SSL / domain expiry to a more urgent cause; an incident that opened as DOWN keeps its `trigger`, only `cause_trigger` changes. `engine_cause_back_incident` is the way back (D-067). When the ladder restarts: `docs/escalation-oncall.md`.
- **Naming:** the enum of site states is `site_state`; `site_status` is the table.

## What people do

People change an incident only through audited security definer RPCs. Who may: `private.can_ack` (the client update: `private.can_client_update`) — an Admin anywhere, a Responder on own sites, and on a Tier 1 site while on call or as the L0 person of its open incident (D-016, D-048).

- **Ack:** `ack_incident` holds ACKNOWLEDGED 10 s in `hold_until`; `undo_ack` is for the person who acknowledged, and is refused once the window closed or the notifier claimed a message.
- **Note:** `add_incident_note` writes the event and a Chat NOTE at once (`dedupe_key` = event id).
- **Root cause:** `save_root_cause`, any time before Resolved. The nine categories are in `incidents_root_cause_category_check`, mirrored by `ROOT_CAUSE_CATEGORIES`. `p_prevent` → `incidents.preventive_action` (≤ 500, internal): in the event and audit payloads as `prevent`, never in a notification's context (D-077).
- **Resolve:** `resolve_incident` checks three conditions in SQL (D-033): an `ok_two_rounds` event since `recovered_at`, the client update not required or marked, a category other than `unknown`. RESOLVED is held 10 s to Chat and everyone already emailed; a held flap summary is set aside. `p_accept_check_id` (Admin only, a `content_change` incident, category `client_change`) accepts the page as the new baseline instead of waiting for the 2 OK rounds (`docs/checks.md`).
- **Undo resolve:** `undo_resolve` — own resolve, inside 10 s, back to the state it came from.
- **Resolve on a stopped site** (D-079): the 2-OK-rounds condition is waived when `sites.is_active` is false. An incident still in a drop gets `monitoring_stopped` at the latest stop (the `site` audit row that set `is_active` false), clamped to [started_at, now], after cancelling the ladder and a held PROBLEM; the resolved event carries `monitoring_stopped: true` and `undo_resolve` refuses such a resolve. `episodesOf` ends a drop there.
- **By hand** (D-055), two gates: `record_hand_check`, `open_manual_incident` and `report_down_by_hand` need the `engine-sweep` beat missed and a live Tier 1 site; `escalate_now` and `send_client_update_reminder` need the `engine-run` beat missed — `apps/web/src/features/incidents/CLAUDE.md`.
- **Reading drops:** every reader that selects drop events uses `DROP_EVENT_TYPES` (`@dxt/engine`), never a list of its own.

## Client update (FR-20, D-052, spec §9, §16.6)

- **When it fires:** the runner calls `engine_client_update_due(incident, due_at, context)` (service role) once the track is due. The due time comes from `@dxt/engine`.
- **What it checks:** the incident is DOWN and still open (one that recovered at or after `due_at` counts), the site is Tier 1–2, the client isn't internal, `due_at` ≥ `started_at` + 15 min (at millisecond precision), and the thread has a live DOWN / DOWN AGAIN Chat row from any drop (T09: a muted site keeps it). Not `engine_thread_live`, which looks for the current drop's severity, so a held PROBLEM AGAIN would hold the track back.
- **What it writes:** `client_update_required` / `client_update_due_at`; a Chat reply in the thread @mentioning the active AM, or every active Admin with `noAm` (token `every_admin`); an email to each of them (`dedupe_key` `client_update`); the `client_update_due` event stamped at `due_at`; and `incident.client_update_due` in the audit log.
- **Fired after the recovery** (an incident already in Monitoring / Needs root cause after a DOWN drop): also that recovery's RECOVERED email to the same people, copied from its Chat reply and stamped after the client-update email (D-052 item 7). Never for a PROBLEM drop (D-038).
- **Marking:** `mark_client_update(incident, not_needed, note)`, guarded by `private.can_client_update`: an Admin, a Responder on own sites (not on call), or the client's AM (Stakeholder or Responder). A reason is required for Not needed; a note is ≤ 500 characters. Either mark stamps `client_updated_at` / `_by` / `_note` (+ `client_update_not_needed`), which is what `resolve_incident`'s gate reads. It writes a `client_update_marked` / `client_update_not_needed` event and an `incident.client_update` audit row.
