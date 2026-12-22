# Background work (`src/server/`)

What the cron, ingest and job routes run. Delivery is in `notifier/CLAUDE.md`, the digest and weekly summary in `reports/CLAUDE.md`, the SQL behind it in `supabase/CLAUDE.md` → its topic table, the rules themselves in `packages/engine/CLAUDE.md`.

## Rules for every runner

- Every cron route wraps its job in `runCronJob`: one JSON log line with the region, the Healthchecks ping, the summary response, and its `beat` when it has one.
- Runners take the db client as a parameter; unit tests use `test/fake-db.ts`, which keeps the read RPCs out of `rpcCalls` (`readCalls`). `*.int.test.ts` run against the local stack with `pnpm --filter @dxt/web test:int` (CI `db` job) — not part of `pnpm check`, so run it after touching `src/server/`.
- A deploy's crons run before `migrate-production`: a read or call that needs new schema copes without it (a retry on 42703 / PGRST202 / PGRST205).
- Never an unbounded list of monitor ids in a query string (the gateway's limit is 8 KB): the engine reads checks, carries and verify jobs through `engine_checks` (keyset) / `engine_monitor_status` / `engine_verify_jobs`; the confirm-check read sends 50 ids at most (`IDS_PER_READ`).
- One failing incident or site never stops the others.

## Probes (`probe/`)

- `run-probe.ts`: due monitors (`due-monitors.ts`), check + one recheck in the same run, `check_results` attempt 1 / 2; it refuses a wrong `VERCEL_REGION`. Every monitor of an active site is checked, key pages too, storing the final URL and keyword result (D-022).
- **Confirm checks** (D-051): `loadDueMonitors(…, { location })` adds a Tier 2–3 home page between its ticks whose round timed out at 2+ locations and that location hasn't confirmed; the check and its recheck are stored with `check_results.confirm`.
- **Custom headers** reach every probe through `probeRequestHeaders` (refused names dropped, the secret header wins). The browser verifier doesn't send them: Playwright would carry them across redirects to another host (D-025).
- **DOWN leaves within 30 s of the confirm** (`incidents.detected_at` = the last confirming recheck, PRD §9): a probe whose recheck failed runs the engine and sends at once (`probe-job.ts` → `engine/engine-and-deliver.ts`). A delivery failure never fails the engine's or a probe's Healthchecks ping.
- **The shared forbidden list** (`forbidden-list.ts`, `loadForbiddenList`, D-069) is read from `forbidden_phrases` each run and passed to `runHttpCheck` as `sharedForbidden` by the probes, the crawler and the Test check; the Ingest GET hands it to the agent as `forbidden`. A failed read is the bundled `FORBIDDEN_PHRASES`, logged as `forbidden_phrases_read_failed`; it never throws.

## Engine runner (`engine/run-engine.ts`)

- **What a run does:** loads facts, calls `decideSite` (`@dxt/engine`) per site, records through the `engine_*` SQL functions. Every monitor's verdict and the site status go along as `p_monitors` / `p_status`, one transaction with the incident change (D-022). The cron is the sweep for deadline-judged rounds and recoveries.
- **Blocked rounds:** with `verifier-state.ts` it queues a verify job, notes the site, opens PROBLEM (unverified) and the Admin alerts (`system_alerts`, D-019), and clears "verifier unavailable" once the verifier works again (≥ 10 min after it opened).
- **PROBLEM:** opens with its worded cause and short summary (`formatProblemCause` / `formatProblemSummary` from `@dxt/notifier`) and queues the `problem` card + the L0 email. A Tier 2–3 PROBLEM outside response hours is held (`holdFor` → `p_hold_until`); `escalation/response-hours.ts` loads the hours and holidays live for the runner and the notifier (`loadResponseHours`, holidays by `day` only), so a change counts from the next run, open incidents too.
- **Relapse and flapping** (D-004, D-023, D-024): a new drop on a recovered incident goes through `engine_relapse_incident` (state-guarded, so overlapping runs send one DOWN AGAIN / PROBLEM AGAIN). `site_status.flips` / `flip_ok` feed the flapping rule; a flapping recovery queues `flap_summary` (Chat, and an email to the L0 people already emailed and the Tier 1 FYI's) held 15 min instead of RECOVERED. A short unacknowledged PROBLEM auto-resolves. A D-023 partial recovery calls recover then relapse from the same round.
- **The ladder** (`ladder.ts`: `ladderDue` → `engine_fire_step` / `engine_remind`) reads the incident's drops through `drops.ts` — shared with the client-update tick — and passes `ladderClockOf`, so a relapse resumes the clock instead of finding every level overdue (D-058). It reads `ladder_restarted_at` and retries without it on 42703 (D-067).
- **Client update** (`client-update.ts`, `clientUpdateTick`, after the ladder; D-052): for each open Tier 1–2 DOWN on a client site whose track hasn't fired, it takes `clientUpdateDueAt` over the incident's drops and calls `engine_client_update_due` once that time has come.
- **Windows** (`windows.ts`, D-036) are judged by the round's own time: inside one, with nothing open or only a recovered or SSL / domain expiry incident (`windowHides`, D-067 item 3), it records the round as Maintenance and opens nothing; after it, an incident starts at the window's end. `lateAlerts` posts the first alert of an incident a mute silenced. Each run calls `engine_window_reminders`.
- **By hand** (D-055): a manual incident is judged only on rounds after it opened (`judgedFrom`; from `manual_at` for "Down again", so older OK rounds can't recover it). The stored `last_round_at` stays the engine's. Every run stamps the `engine-run` beat, whoever started it, unless the ladder or the client-update tick failed (that is what lets Escalate now show); the first run after it was ≥ 3 min old calls `engine_mark_engine_back(previous beat)`, which writes one `engine_back` event per open incident someone acted on by hand during the stop.
- **Expiry causes** (D-067, D-068): a more urgent cause on an expiry incident goes through `engine_new_cause_incident`, and the way back through `engine_cause_back_incident` (`incidents.cause_trigger`, `acked_cause`). A DOWN that came from the expiry (`incidents.down_from_expiry`, kept by a trigger) and comes back with it still due is `recover` + `then.stillExpiry` — the runner relapses silently and the RECOVERED reads "back up, still SSL expiring"; the set-aside ack's acker gets the new-cause reply and email.
- **A found word that isn't the site's own** counts as a shared one (`storedFor`), whatever today's list says.

## Bangkok and the verifier (`ingest/`, `verifier/`)

`src/app/api/ingest` and `src/app/api/jobs` are for the VPS agent, bearer `INGEST_TOKEN` (`apps/vps-agent/CLAUDE.md`).

- **Ingest `GET`:** the monitors due for Bangkok (`?confirm=1`: also the confirm checks), the shared forbidden list, and `engineSweepAt` + `onCall` (`loadWatchFacts`) for the VPS watchdog; it stamps `vps-watchdog`.
- **Ingest `POST`:** a batch stored as BKK (location fixed here, results > 5 min off refused), and Bangkok's beat; every batch then runs the engine after the response (`engineAfterReport`) — any Bangkok result can complete a round.
- **Jobs `GET`:** beats the verifier (`agent_heartbeats`), expires stale jobs and leases up to 3 for 60 s with a signed upload URL each.
- **Jobs `POST`:** takes a verdict only inside the lease (409 after) and judges the round at once.
- **Housekeeping** (`/api/cron/housekeeping`, daily 20:30 UTC) removes screenshots and job rows older than 30 days through the Storage API.

## Crawler (`crawler/run-crawler.ts`, D-041, D-042, D-046)

- **Cron:** `/api/cron/crawler`, every 30 min, pinned to sin1; Healthchecks `HEALTHCHECKS_PING_URL_CRAWLER`. No fetch starts after 95 s; lanes grow with the sites.
- **Views:** each live site's primary URL as Googlebot and as a mobile browser from Google search (`CRAWLER_CLIENTS`, whole body up to 3 MB, the site's `must_not_contain` + the shared list), one `crawler_checks` row per view as each fetch ends (`usable`: `isUsable`). A third, `plain` fetch goes as the monitor itself (no client, `fingerprint: true`) and stores its fingerprint (`isUsablePlain`), then `crawler_set_baseline` sets the first baseline.
- **Defacement gate:** the engine runner reads `engine_crawler_checks` (the two newest usable fetches per view of the last day, one row per monitor) and, with env `DEFACEMENT_ALERTS=on`, hands the facts to the engine. `off` (the default; production is on) strips shared-list hits from the checks and logs them with the crawler findings as `defacementHeld`. A site's own words always alert.
- **Page-change gate:** it reads `engine_page_fingerprints` and, with env `PAGE_CHANGE_ALERTS=on`, hands them to the engine (`pageChangeFor`); `off` (the default; production is on) and a site still recording log what would alert as `pageChangeHeld`.
- **Clean pages** (`clean-pages.ts`, D-069): the crawler keeps each view's newest clean page (usable, on the site, no forbidden hit, read whole; `keepText`). The text is stored as the matcher reads it, sent only when its hash changed, into `crawler_clean_pages` (service role only), after the row and only while the run is inside its 95 s fetch budget. After the run, `crawler_prune_clean_pages` drops pages nobody reads: a stopped site, a removed monitor, an old URL. A store failure is `cleanPagesFailed` in the summary, never fatal.

## Expiry read (`expiry/run-expiry.ts`, D-066)

- `/api/cron/expiry` (hourly, pinned to sin1): at 06:00 Bangkok it reads every live site; otherwise only new, failed, day-old or open ones. One `site_expiry` row per site; a failed half keeps its last good dates.
- A site without TLS has no SSL half, and a hosting platform's subdomain (`isHostedSubdomain`) has no domain half. Neither is a failure.
- `@dxt/engine` opens PROBLEM `ssl` (< 14 d) / `domain` (< 30 d) inside response hours only, last in the PROBLEM order.

## Monitor fault and beats (`heartbeats.ts`, D-053, spec §14.4, §15.3)

- The engine, notifier and crawler crons stamp `agent_heartbeats` (`engine-sweep`, `notifier`, `crawler`) through `runCronJob`'s `beat` (best effort). Only the engine **cron** stamps `engine-sweep`; the engine run after a BKK ingest doesn't count.
- The engine runner opens / clears `probe_location_missing`, one location silent over 3 min, through `probeMissing(faultState(…))` from `@dxt/engine`. It never does so during an engine fault or with ≥ 2 missing. Fewer than 2 beating locations opens the `probe_locations_low` Admin alert.
