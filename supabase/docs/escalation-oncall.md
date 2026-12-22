# Escalation and on-call

## Policies (D-034, D-048, D-078)

- **Tables:** `escalation_policies` (Tier 1 / 2 / 3 DOWN, PROBLEM · all tiers), `escalation_steps` (level, delay, role tokens, channels `chat` / `space` / `email` / `voice`, `fyi`) and the reminder intervals in `organisation_settings`. Staff read; the Admin writes only through `save_escalation_policies`, which runs every guardrail again and writes one `escalation.update` audit row with the note.
- **Who a token names** (`escalation_people`; `engine_l0_people(incident)` for L0). Never read `sites.primary_owner_id` for an incident's L0.

  | Token         | People                                                                                                                                        |
  | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
  | `owner`       | "Owner / on-call": the incident's frozen `l0_user_id` while active, else the owner                                                            |
  | `backup`      | the backup owner                                                                                                                              |
  | `admins`      | active Admins without the Management tag                                                                                                      |
  | `management`  | active Admins with the tag                                                                                                                    |
  | `site_am`     | the client's AM                                                                                                                               |
  | `ceo`         | every active stakeholder who manages no client (D-032)                                                                                        |
  | `every_admin` | every active Admin. Internal, never in a policy: the client-update `noAm` mention (`engine_client_update_due`, `send_client_update_reminder`) |

- **What a save allows:** L0–L3, L0 pinned (at once, `owner`, Chat and the Alerts Space; the L0 pencil adds people and email).
  - `ceo`: only on Tier 1 DOWN, from L2.
  - `management`: only on Tier 1 DOWN, from L2, without voice, with someone tagged (`management_not_allowed` / `management_too_early` / `voice_not_here` / `nobody_management`).
  - Voice: only on a CEO step that isn't the FYI. It is never sent (D-009), and voice alone notifies nobody.
  - Tier 1 DOWN keeps exactly one FYI step naming CEO + Site AM; it doesn't count as the step a DOWN policy needs after L0.
- **The plan is frozen:** `incidents.escalation_plan` keeps the policy an incident opened with (`escalation_plan_for`, `fyi` included). D-021 swaps in the DOWN policy and resets the level when nobody acked. An incident without a plan never escalates.

## The ladder (service role only)

- **`engine_fire_step`:**
  - Fires while Unacked / Escalated, for a level not yet fired, once the thread's first alert is out (`engine_thread_live`). An FYI step also fires while Acknowledged, only on a DOWN drop, and tells everyone it names.
  - Tells the step's people minus anyone told; an Admin beside someone new is FYI. Escalated only when someone new was told. From L2 a step whose people were all told reminds them (`reminder`, not Escalated).
  - Writes a `step_fired` event (payload `fyiStep`, `reminder`, `ackedBy` / `ackedAt`, `restart`) and Chat + email keyed `<severity>:L<n>`.
- **`engine_remind`:** Chat only, keyed by severity + due minute; never @mentions the CEO or the AM. `queue_fallback_emails` never emails a reminder.
- **`engine_cancel_ladder`:** an ack or a recovery sets aside a step or reminder still waiting; an ack leaves a queued FYI alone.
- **After a mute:** `incidents.alerted_at` restarts the clock. `engine_thread_live` / `engine_fire_step` / `engine_remind` count only the current drop's alert and never fire a level due before `alerted_at`.
- **After a new cause** (D-067 as amended): `engine_new_cause_incident` restarts a PROBLEM incident's ladder from L0 when its reply is queued and the incident waits for an ack (`incidents.ladder_restarted_at`, level 0, Unacked, `engine_cancel_ladder`). At most once per L1 delay, and again only after the current ladder's first step went, so a cause that comes and goes can't hold L1 off.
  - `engine_fire_step` stamps `payload.restart` on every `step_fired` and counts "told" (and the FYI's once) only from steps whose `restart` equals the incident's — an equality, never a time comparison. `engine_remind` reads the same steps.
  - A restarted step's rows are keyed `<severity>:L<n>:r<restart>`; a level due before the restart plus that step's own delay is refused.
  - A new reader of `step_fired` filters with `ofCurrentLadder` (`@dxt/engine`).

## L0 and who may act (D-048)

- **Frozen when the ladder clock starts:** `engine_open_incident`, `engine_escalate_incident` (unless acknowledged) and `engine_post_late_alert` take `p_outside_hours` (the runner's response-hours verdict) and set `incidents.l0_user_id` to the person on call on a Tier 1 site, else null. A relapse keeps it.
- **L0's emails** go through `engine_queue_l0_emails` to everyone L0 names, when the L0 step has the email channel.
- **`private.can_ack`** also lets a Responder act on a Tier 1 site while on call or as the L0 person of its open incident (`private.oncall_acts_on`). `owns_site` stays owner / backup, because it also lets them edit the site.
- **`private.can_pause`** is narrower (owner / backup / Admin only); the on-call person may only mute (`private.can_mute_oncall`, in `mute_site`) and end or shorten a mute they set.

## On-call (D-048, spec §27)

- **Tables:** `oncall_rotation`, `oncall_shifts` (Monday 09:00 Bangkok weeks, `slot` = the rotation position the week was made for, no overlap by an exclusion constraint), `oncall_swaps`, `oncall_checklist`, `oncall_events`.
- **Read by column:** staff read, but reasons and notes (`reason`, `response_note`, `decision_note`, `handover_reason`), an event's `payload` and `test_token` aren't granted. Reasons come from `oncall_notes(swap, shift)` (the people involved and Admins), so a query must list its columns (`select('*')` is refused).
- **Written only through security definer RPCs** : the rotation, the swaps and hand over write an audit row and an event; the checklist, the test alert and its confirm are audit-exempt (`tests/audit_coverage.test.sql`).
- **`oncall_extend_shifts`** (service role: the cron and the rotation save) adds weeks and expires open swaps whose week started. **`oncall_person_at(at)`** is the person on call (active Admin / Responder; a signed-in session must be staff).
- **Messages:** `private.oncall_event` writes the event and queues through `private.queue_oncall_messages`: one `oncall` Chat row per event in the subject's thread (`oncall-swap-<id>`, `oncall-handover-<shift>`, `oncall-reminder-<shift>`, `oncall-test-<user>`, `oncall-rotation-<event>`), with `context.people` = whoever it tells (`private.oncall_recipients`: active Admins / Responders only), plus an `oncall` email each — none for a rotation change or a test alert.
- **`context` never carries** a reason, a note or the test token. The notifier reads them as the service role.
- **`engine_oncall_reminders(now)`** writes the day-before `shift_reminder` once per shift and person.
- **Delete order:** notifications → events → swaps → shifts; each refers to the next with `on delete restrict`.
