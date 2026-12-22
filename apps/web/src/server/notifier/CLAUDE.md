# Notifier (`src/server/notifier/`)

Sends what SQL queued in `notifications`. Who is told, holds and the claim order are SQL's (`supabase/docs/notifications.md`); the words are `@dxt/notifier`'s.

## Delivery (`dispatch.ts`)

- **One dispatch:** claims queued Chat and email messages, loads their facts, renders them with `@dxt/notifier`, posts in the subject's Chat thread or emails each person through Resend, and logs every attempt in `notification_attempts`. Chat and email run side by side under a deadline; what it didn't start is handed back. One thread leaves in order (`claim_notifications`).
- **Retries:** 30 s / 2 min / 8 min from when the message was due, then it is marked failed — an incident's Chat message then queues the fallback emails (D-016), except a `muted` line (mutes are Chat only, §24.5) and CLIENT UPDATE DUE.
- **Superseded, Chat only:** a DOWN or PROBLEM card that hasn't left by the time the incident moved on is dropped (`superseded`); its email still goes, as each person's record (PRD §7). Not inside the ack's Undo window, nor a DOWN raised from a PROBLEM that was acked (D-021).
- **Who dispatches:** any engine run that queued something (`engine/engine-and-deliver.ts`), the reports cron, the action or route that queued the message (an ack sends its incident's held messages right after the 10 s window, `after()`), and the notifier cron, which sweeps twice a minute (`runNotifierSweep`).
- **Settings:** `deps.ts` builds them from env; email is on only with both `RESEND_API_KEY` and `ALERT_EMAIL_FROM`.
- **A new kind of row** is claimed with its own `p_*` flag. If the database doesn't have the parameter yet (PGRST202, a deploy ahead of `migrate-production`), it claims without it, so outage alerts never wait: write that fallback for each new flag.

## Incident messages (`render.ts`, `facts.ts`, `ladder-facts.ts`)

- `render.ts` words the drops from the timeline (`episodesOf`) and RECOVERED from its own `recoveredAt`.
- **The ladder:** `step_fired` (ESCALATED · L1 / STILL PROBLEM, and the step's emails) and `reminder` (STILL DOWN / STILL PROBLEM) go to the people the SQL named. The first cards, ACKNOWLEDGED, DOWN AGAIN and the flap summary carry the ladder's words from the plan the incident opened with (none for an incident without a plan). `ladder-facts.ts` reads the same clock as the runner (`ladderClockOf`, `ladder_restarted_at`, retried without it on 42703).
- **After a mute:** DOWN / PROBLEM cards read `afterMute` / `heldUntil` for the "Held by a mute until …" line.
- **By hand** (D-055): `manual` on the DOWN card and email, `byHand` on steps and the client-update reminder. DOWN AGAIN says who reported it and what they saw.
- **Client update** (D-052): `client_update_due` is the CLIENT UPDATE DUE reply @mentioning the AM (or the Admins, `noAm`) plus the AM's email with "Open draft" (`#client-update`), built by `client-update-alerts.ts` and `buildClientUpdateDueEmail`. A failed Chat post gets no email fallback, because the people it names were emailed already. `facts.ts` loads the record, so the ACKNOWLEDGED / RECOVERED / L3 FYI emails carry a "Client update" row and the RECOVERED card says who marked it.
- **Admin alerts** (`system_alerts`): emails rendered by `renderSystemAlertEmail`.

## Maintenance windows and series (D-037, D-057, spec §24, §32.10–11)

- **Windows** (`render-window.ts` over `maintenance-alerts.ts`): `mw_line` in the window's own Space thread, `mw_dm` replies @mentioning one person (no Chat app yet), `mw_email` in one mail thread per window. `facts.ts` loads the window, its people, every active Admin and the response hours. A series' window carries "· series every Tue" on its first line (`WindowFactsRow.series`).
- **Series** (claimed with `p_series`): `series-facts.ts` loads the series, its people and the Admins; `render-series.ts` words them through `series-alerts.ts`. Each series has a Chat thread `ms-<id>` and its own mail thread.
- No email fallback for a failed window or series line.

## On-call and test alerts (D-048, D-069)

- `oncall-facts.ts` and `render-oncall.ts` word on-call events. An event of kind `channel_test` posts `buildOncallChat`'s TEST card in thread `test-<event>` or emails `buildOncallEmail`'s TEST email.

## Reports

- **Digest and weekly** (claimed with `p_reports`): it posts the stored card to `GOOGLE_CHAT_REPORTS_WEBHOOK_URL` — never the Alerts Space; a report needs both webhooks set, since the Chat claim waits for the Alerts one — and emails the stored weekly email (`deliverReport` reads the active addresses at send time, `addressesOf`). It pings `HEALTHCHECKS_PING_URL_REPORTS` when the digest's post went, and sends `/fail` when a report's post fails for good. The cron route itself pings nothing.
- **Client reports** (`client-report.ts`, `deliverClientReport`, D-083): the stored PDF attached (base64), To the frozen contacts, Cc / Reply-To the AM, From `REPORT_EMAIL_FROM` (without it the row waits); words from `clientReportEmail` (TH / EN).

## Account emails (spec §34, D-062 item 13)

- **Facts** (claimed with `p_account`): `account-facts.ts` loads the event and its own person, active or not. `deliverAccount` renders `buildAccountEmail` (sections added to `emailLayout`) and sends one unthreaded email.
- **The gate:** an account event, email only, template `account_email`, and the row's person is the event's person. Access removed goes only while that person is still inactive; every other account email only while they are active. `Facts.recipients` stays active-only, so it is the only email that can reach an inactive person.
- **Refused:** a row more than 24 h old (email was off) or one that can't be rendered fails that row only.
