# Incidents (`/incidents`, `/incidents/[incidentId]`)

SQL: `supabase/docs/incidents.md`. Runner and messages: `src/server/CLAUDE.md`, `src/server/notifier/CLAUDE.md`.

- **Boards:** Incident from lg, MIncident with MobileAck's acknowledge parts below (D-016).
- **Acknowledge / Undo** are Server Actions over `ack_incident` / `undo_ack`, which check who may act and write state, timeline and audit in one transaction; the page only mirrors that rule (`canAcknowledge`) to choose what to show.

## Escalation card

- `escalation-card.ts` (`escalationCardOf`): the ladder from `escalation_plan` plus `step_fired`, only the current ladder's steps (`ofCurrentLadder`), the clock from `restartedAt`, and `restartLine` "Restarted HH:MM on a new cause — earlier steps are in the timeline." under the rows (D-067). It reads `ladder_restarted_at` and retries without it on 42703, and the same clock as the runner (`ladderClockOf`, D-058).
- `components/escalation-card.tsx`: the card, Escalate now and its confirm, the reminder box and the pre-fire Client update card.

## Client update (FR-20, D-052, spec §9, §16.6)

- `ClientUpdateCard` (Incident / MIncident) and the warning banner show once the track fired. The card has the TH / EN draft (`clientUpdateDraft`; its default language is the client's), Copy, Mark client updated (optional note) and Not needed… (a reason). Both go through the `markClientUpdate` action and `mark_client_update`.
- `canMarkClientUpdate` mirrors `private.can_client_update` for what the page shows. The Resolve condition gets its words per tier.

## By hand while the engine is stopped (D-053 item 5, D-055, spec §30, §31)

- **When:** Escalate now and the client-update reminder by hand show, and their SQL accepts them, only while the `engine-run` beat is ≥ 3 min old (`isEngineStopped`). The hand check follows the sweep fault (`features/overview`).
- **Actions** (`hand-actions.ts`): each calls `record_hand_check` / `open_manual_incident` / `escalate_now` / `send_client_update_reminder`, then `flushAfter` (`flush.ts`) sends what they queued from the request. The manual DOWN's emails keep D-047's grace. The response-hours verdict for L0 is worked out here.
- **Down again** (D-055 item 7): `reportDownByHand` calls `report_down_by_hand`, which relapses through `engine_relapse_incident` (DOWN AGAIN, the ladder kept) or raises a PROBLEM through `engine_escalate_incident`, both with `manual` in the context, and stamps `incidents.manual_at`.
- **Words:** the manual wording covers the header, facts, evidence and timeline. An `engine_back` event reads "Status engine back — automatic escalation running again".
