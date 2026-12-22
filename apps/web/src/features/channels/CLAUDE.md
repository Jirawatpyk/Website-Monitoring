# Settings › Alert channels (`/settings/alert-channels`)

Decisions: D-069, board AlertChannels.

- **Page:** Admins only (the log reads `notifications`, Admin-only by RLS); view only below md except the test buttons (§22.4). Channel cards from env booleans and `notifications`; "Who gets what" read-only from the escalation policies (`ladderLine`); the Reminders / Flapping (engine `FLAP_*`) / Response hours cards; the delivery log (`logRows`).
- **Test alert:** `sendChannelTest` → `send_channel_test` (any active person, one a minute per channel) writes an on-call event of kind `channel_test`, which the notifier sends as a TEST card or email. Profile uses it for Stakeholders and Viewers.
