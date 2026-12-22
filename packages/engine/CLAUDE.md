# packages/engine

The status engine as pure functions: no I/O, no clock (`now` is always a parameter), no database. The cron route loads state, calls these, and writes the result (`apps/web/src/server/CLAUDE.md`).

Decisions (D-xxx) cited here are settled: don't change one without a new record in `docs/decisions.md`. Writing here: a bullet opens with its subject and states only the rule as it is now; a slice that changes a rule changes that bullet (`docs/workflow.md` → Guides for Claude).

## Rounds and DOWN (`round.ts`, `monitor.ts`, `site.ts`)

- **DOWN rule** (spec §6): ≥ 2 of 3 locations hard-fail on two checks in a row (a timeout alone: two rounds in a row, `firstTimeoutRound` in `hard-fail.ts`, D-049); blocked → browser verifier; faulty-location exclusion (spec §15.3); regional PROBLEM.
- **`isHardFail(check)`** (`hard-fail.ts`) is the one rule for a hard-fail vote (D-029): a certificate-chain error (`isTlsChainError`) is never one, so never part of a DOWN. The regional and faulty-location rules use `failsHere`, which does count it. ESLint refuses `outcome === 'fail'` elsewhere in `src`.
- **Rounds** are interval buckets (`floor(checkedAt / interval)`), judged oldest first, once each (`roundAt` = bucket start), when every active location reported and every failure was rechecked, or `ROUND_DEADLINE_MS` after the round ends. A round where two locations failed the check and the recheck is judged without waiting for the third, and past an older round still incomplete. Staging cron offsets (probe-tyo :02, probe-sin :46, engine :39) are in the tests.
- **DOWN** needs both checks hard-failing (rechecks only vote in the second: `evaluateRound({ …, after: <first failing check time> })`) and starts at the first failed check, walking back through consecutive failures. An OK round needs a majority of reporting locations to pass. Recover → Monitoring on the first OK round, settle on the second.
- **Confirm checks** (D-051): a Tier 2–3 primary's first-timeout round (timeouts confirmed at 2+ locations) is judged with them (`StoredCheck.confirm`, `confirmOf` in `monitor.ts`, `confirmRound` in `site.ts`): confirm + its recheck hard-failing at 2 locations → DOWN from the first timeout; enough still to come → `PENDING` until `ROUND_DEADLINE_MS`; else a blip. They never make a round, never stand in for a round's own check (`buildRound`, `firstTimeoutRound`) and stay out of faulty / slow minutes (runner). Cases in `timeout.test.ts`.
- **`decideSite`** (`site.ts`, D-022) is the step the runner calls: every monitor of a site judged on the same round, each to a verdict (OK, PROBLEM with its trigger and `ProblemDetail`, or — the primary only — DOWN; a key page caps at PROBLEM `key_page`).
  - Site status = the worst verdict, never below the severity of the drop in progress (`episodeSeverity`) until the second OK round. When a drop ends: Incident lifecycle below.
  - Carry state between rounds (`MonitorCarry`: slow streak, per-location failing-since, last verdict, blips) comes from `monitor_status` and goes back in each decision's `monitors`.
  - Every judged decision carries the site's `note` (none clears it). `decideMonitor` is the one-primary-monitor view kept for the round tests.

## Blocked rounds and the verifier (D-001, D-019, D-020)

- A round with no pass or hard-fail majority and a blocked location asks the runner for a verify job (`verify`) and waits while it runs. Loaded → an OK round with `BLOCKED_NOTE`; failed → DOWN from the first blocked check (`verifyJobId`); blocked in the browser too, or the verifier unavailable (no poll 2 min, not picked up in 30 s, lease ran out) → `unverified` (PROBLEM, note `UNVERIFIED_NOTE`).
- **Verifier unavailable on a blocked round** → PROBLEM (unverified) at once, Admin told, retried every round. No 10-min grace (D-001).
- Hard fails never wait for the verifier: a later round that confirms DOWN is judged past a blocked round still waiting for its verdict.
- A blocked round the verifier can't decide while the incident is in Monitoring is a PROBLEM AGAIN (`relapse`).

## PROBLEM triggers (`triggers.ts`)

- **Order, the first one wins** (`site.ts`): across a site, the primary's problem, then the key pages', an expiry last of all. Within one monitor's round (`problemOf`): key-page 4xx (key pages only), keyword, redirect, the crawler views, page change, slow, regional; then the holds; then expiry. Unverified, TLS chain and intermittent are decided before these, in `judgeMonitor`.
- **Rules:** slow (p50 of passing checks over the limit 3 rounds in a row), keyword (majority of the locations that checked), redirect (majority ending outside the monitor's base host / allowlist), key page 4xx, regional (one location failing ≥ 5 min while the round passes), faulty location per probe minute (`faultyLocations`, only with ≥ 3 monitors from that location).
- **TLS chain** (D-029): a majority of the reporting locations failing, at least one of them on the chain, with no hard-fail majority → PROBLEM `tls_chain` in one round (`key_page` on a key page). On the primary the browser verifier is asked first: an outage there too (no answer, timeout, 5xx, connection error) → DOWN; anything else, or no verifier → the PROBLEM. Cases in `tls-chain.test.ts`.
- **Intermittent** (D-050): a D-049 first-timeout round on the primary is a blip kept in `MonitorCarry.blips` (`liveBlips(…, intervalSec)`: 30 min, each round once, ≤ 20, aged by their round; every `judgeMonitor` path carries them, a DOWN clears them in `stateOf`). The 3rd in the window is PROBLEM `intermittent` from the 1st (`BLIP_ROUNDS`, `BLIP_WINDOW_MS`), and `intermittentHolds` keeps an open PROBLEM drop (any trigger — keyed on the drop, engine review H1) through OK rounds while a blip is in the window. Cases in `intermittent.test.ts`.
- **Slow location** (D-039): `slowLocationsByMinute` — the only location over 3 s (`SLOW_LOCATION_MS`, or a site's own lower limit) on more than half of its 3+ timed sites in a minute, and so on 3+ sites another location timed while that one wasn't — goes to `SiteSnapshot.slowLocations`; `judgeMonitor` leaves its times out of the round's p50 (only the slow rule; an open slow PROBLEM holds), so the Bangkok VPS slowing down never makes a WAF site slow. The runner reports recent slow-location minutes in its summary (`slowLocations`, logged with the run).

## Sites behind a WAF, and Bangkok's control check (D-027, D-028, D-038)

The sit-out rules apply only to sites flagged `behindWaf`; the Admin alert (`bkkControlFailing`) covers every Bangkok check. Cases in `waf.test.ts`.

- **Who sits out:** `evaluateRound({ wafSite })` lets a WAF-signed block (`waf` set) and a Bangkok result whose control check failed (`controlOk: false`) sit the round out (`abstainsOnWafSite`). Rule 2b: `bkkUntrusted(r, akamaiSite)` also sits out a BKK failure whose Akamai control failed (`akamaiOk: false`) on a site whose checks carry `waf: 'akamai'`.
- **The locations left decide, and one is enough:** a pass → OK with `wafNote` ("Verified from BKK; SIN, TYO blocked by bot protection"); a hard fail confirmed by that location's recheck (`minReporting: 1`) → DOWN.
- **When a location really sat out** (`wafRound` in `judgeMonitor`) the voters' verdict stands: one passing voter makes an OK round, and its keyword / redirect / slow / key-page evidence counts — `roundP50`, `keywordIssue`, `redirectIssue`, `statusIssue` take `min` 1. `regionalIssue(…, true)` judges the one failing; an abstaining location's failing-since clock restarts. The WAF note comes from the home page only.
- **Nobody left:** the control down → `untrusted` → PROBLEM (unverified, `control_failed`), never DOWN; everyone WAF-blocked → the verifier as before. The control check is read before the faulty-location exclusion and outranks the verifier (same VPS): nobody left + control down → `untrusted`, also on the recheck.
- **`SiteSnapshot.bkkControlDown`** gates that `untrusted` → PROBLEM step (D-038): the runner's `bkkControlDown` over every BKK batch — a minute fails when any batch failed the control, 3 such minutes in a row; the open alert only with no control reported or no passing minute. Without it such a round is `insufficient` — no data, the status and OK-round count hold, the slow streak resets. `SiteSnapshot.bkkControlDown` may be a function of the round's time and whether the site is behind Akamai.
- **Rule 2c:** the DOWN's start walks back only through failures the controls vouched for. A WAF DOWN carries `wafBlocked` for "Confirmed by" (`formatConfirmedBy` in `@dxt/shared`).
- **`bkkControlFailing`** (`control.ts`, D-028) says whether the BKK control check failed its last 3 probe minutes — the runner's Admin alert.

## Crawler and page change (D-041, D-042, D-046)

The production gates (`DEFACEMENT_ALERTS`, `PAGE_CHANGE_ALERTS`) are the runner's, never the engine's.

- **Crawler facts:** `SiteMonitor.crawler` holds the primary's recent usable crawler fetches (Googlebot, Google search); `crawlerFacts` (`site.ts`) takes per view the latest one before the round ended, fresh ≤ 65 min (`CRAWLER_FRESH_MS`) or stale. Key pages ignore it.
- **`crawlerIssue`** (`triggers.ts`) raises keyword (a forbidden word) or redirect (off the allowlist) from one fresh fetch, with `detail.view` and no locations, after the round's own keyword / redirect and before slow — also on a verifier-"loaded" round. The start is clamped to the round after the last judged one.
- **A stale hit holds** an open PROBLEM incident that hasn't recovered — whatever its trigger now, also on verifier-loaded rounds, never a DOWN drop (`crawlerHolds`, `insufficient`) — until a clean fetch. Cases in `crawler.test.ts`.
- **`pageChangeState`** (`page-change.ts`) compares the primary's newest usable plain crawler fetches (`PageFact`: hash, fingerprint only when it differs) with its baseline: a new script / iframe domain (not the site's own — `ownDomains`, registrable — nor `TRACKING_DOMAINS`) alerts on that fetch, any other change once the last 3 usable fetches each differ (`PAGE_CHANGE_HOLD_FETCHES`), removed domains never. The newest must be fresh (65 min) or it is `no_data`; an accept inside its Undo window is `pending`.
- **`SiteMonitor.pageChange`** feeds `problemOf` after the crawler views, before slow (`pageIssue`, never during `isRecording` — 14 days from `firstSetAt`). An open `content_change` stays while the page differs at all, holds through no data / pending (`pageHolds`) and recovers at the matching fetch. `pageStateOf` is exported for the pages. Cases in `page-change.test.ts`.

## Incident lifecycle, relapse and flapping (`lifecycle.ts`)

- **States and events** (spec §15.4), the 3-condition resolve gate (§16.2–3), PROBLEM auto-resolve (§16.1).
- **A PROBLEM** passes through Monitoring and Needs root cause like DOWN, and ends at Resolved (never In review / Closed) (D-003).
- **Relapse** (D-004, spec §19.3–19.7): a new DOWN / PROBLEM on a recovered incident (Monitoring / Needs root cause), or a DOWN during a DOWN incident's PROBLEM drop, re-enters the same incident as `relapse` (DOWN AGAIN / PROBLEM AGAIN); `relapseState`: back to Acknowledged if acked, else Unacked / Escalated. A DOWN on a PROBLEM incident, recovered or not, is `escalate` (D-021).
- **Recovery and the status floor** follow `episodeSeverity`: a DOWN drop ends when the home page answers again (D-023, `recover` with `allOk: false` and `then` = the PROBLEM AGAIN from the same round), a PROBLEM drop when every monitor is OK.
- **Flapping** (D-004, D-024): `isFlapping(flips, flipOk, at)` — flips are OK ↔ not-OK changes at incident steps, kept by the SQL functions; the 3rd change in 30 min tags `is_flapping`. A flapping incident's `recover` has `holdSummary`.
- **`recover.autoResolve`:** a PROBLEM nobody acknowledged, cleared < 5 min after it was flagged, counted from `detectedAt` to its first OK check (`autoResolves`, §19.6).
- **Drops** (`episodesOf`): the drops of an incident. A drop ends at `monitoring_stopped` as at `recovered` (D-079: the resolve of an incident on a stopped site writes it at the stop); a `relapsed` on an open drop of its severity starts a new one. `DROP_EVENT_TYPES` lists every event type it reads — callers select those, never a list of their own.
- **How long it was down** (D-033): `outageMinutes` / `settledOutageMinutes` — DOWN drops only for a DOWN incident, whole clock minutes (VOCA 41 min) — the one number every page, MTTR and message uses. The VOCA timeline end to end is in `relapse.test.ts`.

## Escalation and response hours (`escalation.ts`, `response-hours.ts`; D-034, D-048)

- **Response hours:** minutes inside the organisation's response hours (days, start and end come in as `ResponseHours`, D-069; Mon–Fri 09:00–18:00 Bangkok is only the default) minus company holidays (`isInsideHours`, `nextOpening`, `addInsideMinutes`, `minutesInsideHours`; [start, end)).
- **`ladderDue`:** the next level once its time came, the latest reminder due, `pausedUntil`; one level per call, a reminder every `reminderMin` skipped on a step minute. Only while Unacked / Escalated — except the plan's `fyi` step, which also comes due while Acknowledged (the Tier 1 CEO + AM FYI, §14.1), with no reminders. Also `scheduleOf`, `problemHoldUntil`. Who is told is SQL (`engine_fire_step` / `engine_remind`).
- **The clock** starts at Confirmed down, or at `alertedAt` for an incident a mute silenced (`ladderClockStart`, D-036): Tier 1 24/7, Tier 2–3 in response-hours minutes, only the minutes the incident is down. It pauses while the site is up and a relapse resumes it, fired levels kept (D-058): `ladderClockOf` / `incidentLadderClock` over the drops → `detectedAt` = the latest drop's confirm (`Episode.confirmedAt`) + `carriedMin`, `upSince` once that drop is over — `ladderDue` then fires nothing.
- **A new cause restarts the PROBLEM ladder** (D-067 as amended): `ladderClockStart` takes the latest of `detectedAt`, `alertedAt` and `restartedAt` (`incidentLadderClock` reads `ladder_restarted_at`), and `ofCurrentLadder(restartedAt, payload)` says whether a `step_fired` belongs to the current ladder.
- Cases in `escalation.test.ts`: INC-0142 L2 10:18:41, L3 10:48:41 acked or not; INC-0139 L2 Fri 09:30.

## Client update (`clientUpdateDueAt` in `lifecycle.ts`; FR-20, D-002, D-052, spec §9, §16.2)

- The clock starts at the first DOWN drop's first failed check (escalation counts from "Confirmed down" instead). Tier 1 fires at +15 min (`>=`), Tier 2 at +60 min counted inside response hours (`addInsideMinutes`), Tier 3 never.
- The minutes are the DOWN drops added up (D-052 item 5): a recovery pauses the count, a relapse goes on with it, and a drop that ends exactly when the count reaches the threshold still fires. After a mute it counts from `alertedAt` (item 6). The ack isn't an input.
- The runner's tick is `apps/web/src/server/engine/client-update.ts`, and who is told is decided in SQL (`engine_client_update_due`). INC-0142 / INC-0139 / INC-0133 cases are in `lifecycle.test.ts`.

## Expiry (`expiry.ts`; D-066, D-067, D-068)

- `expiryIssue` (SSL < 14 days, domain < 30, Bangkok days, a good read ≤ 36 h), `expiryUnknown`.
- In `site.ts` the expiry is the last PROBLEM, opens only inside response hours (`expiryOpens`), takes a new cause and goes back (`new_cause` / `cause_back`), and a DOWN that came from it recovers into it at once (`backUpOnExpiry`, `then.stillExpiry`). Cases in `expiry.test.ts`.

## Uptime and the public status page (`uptime.ts`, `status-page.ts`)

- **Uptime:** 1 − DOWN minutes / (window − maintenance), time-weighted across sites (spec §5). `siteUptime` expects `downMinutes` already excluding minutes inside maintenance windows.
- **Status page** (D-084): `bangkokWindow(days, now)` (the last N Bangkok days as a running `ReportMonth`, so `siteMonth` counts the page as the report does), `siteIsStale` / `staleAfterMs` (a site's last judged round, `site_status.last_evaluated_at`, older than max(5 min, interval + `ROUND_DEADLINE_MS` + 90 s): Tier 1 5 min, Tier 2 5 min 45 s, Tier 3 7 min 45 s), `publicStateOf` (§12 from the open incident's current cause through `clientKindOf`, never `site_status.status` alone) and `statusBanner` (stale > outage > degraded > maintenance > operational). Cases in `status-page.test.ts`.

## Tests

- Every rule change needs a table-driven test built from the spec's worked examples (INC-0142 MuvMi, INC-0133 VOCA, INC-0139 ORCA). Cite the spec section in a comment. Ask `engine-reviewer` to check non-trivial changes.
- Round tests use minute-aligned timelines (probe ticks) and include a newer, still-incomplete round and split results, not just one clean round.
