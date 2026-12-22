# Sites, monitors, checks and engine state

## Sites, monitors and clients (D-025)

- **Audit by trigger:** every insert / update / delete on `sites`, `monitors` and `clients` writes one `audit_log` row (trigger `private.audit_row_change`, actor = the signed-in person or null for a script; a no-op update writes nothing).
- **The UI writes through** `create_site` / `update_site` / `set_site_monitoring` / `save_monitors` / `delete_site` (security invoker, Admin only).
- **Owners:** signed-in writes (the session's `role` setting is `authenticated`, not JWT claims) must name owners who are active Admins / Responders with a Google Chat id (`sites_require_linked_owners`, after D-012's guard).
- **A live site** (`is_active`) must stay complete — checked at commit by deferred constraint triggers through `private.site_start_problems`. A Draft = `is_active = false`.
- **A monitor with history** is soft-removed (`removed_at`, `enabled = false`); probes and the engine skip it. One site per primary URL (`monitors_primary_url_key`).
- **Clients and AMs per environment:** `access/clients.template.sql`.

## `check_results`

Constraint, column, index and read rules: `CLAUDE.md` → `check_results`.

- **Partitions:** monthly, in the `private` schema (never reachable except through the parent and its RLS), created and dropped (90 days) by `private.manage_check_results_partitions()` on a nightly pg_cron job.
- **BRIN:** that job also sets `autosummarize = on` on each partition's BRIN index (`check_results_checked_at_brin`'s children — Postgres refuses it on the partitioned parent), and `private.summarize_check_results_brin()` (nightly job `check-results-brin-summarize`) summarizes what autosummarize missed.
- **Covering indexes**, so the pages' day reads are index-only: `check_results_monitor_cover_idx` (monitor, newest first, INCLUDE outcome, error, response_ms) and `check_results_checked_at_location_idx` (checked_at INCLUDE location, for Probes). `error` is capped at 500 characters (`check_results_error_length`, `capError`), because it sits in index rows.
- **Autovacuum:** every partition is vacuumed after 10 k inserts (`autovacuum_vacuum_insert_*`, set by `manage_check_results_partitions` on each new partition), so the visibility map stays current and those scans skip the table.
- **Rollups:** `check_rollups` keeps hours 90 days and days 2 years.
- **Columns with a meaning of their own:**
  - `final_url`, `keyword_missing`, `keyword_forbidden`: null = not checked (D-022).
  - `waf`: a blocked check's header-level WAF signature, text + check like `location` — mirrors `WAF_VENDORS` (D-027).
  - `control_ok`, `akamai_ok`: BKK only — the VPS's control check and its Akamai control for that batch (D-027 rule 2b, D-028).
  - `confirm`: true on a Tier 2–3 confirm check and its recheck, null otherwise. A core column — never dropped on schema lag, since a confirm stored without it would count as the round's own check (D-051).

## Engine state

- Monitoring tables are written only by the service role; staff only read (`is_staff()`), and `system_alerts`, `notifications` and `notification_attempts` only Admins.
- **`monitor_status`** (one row per monitor) holds the engine's carry state: last verdict, trigger and cause, slow streak, per-location failing-since, `blips` (the primary's timeout blips of the last 30 min, ≤ 20, D-050). Written only through `engine_write_monitors`, which keeps the stored `blips` when an entry has no such key.
- **`engine_note_site`** writes the site note of the latest judged round.
- **Read RPCs for the engine:** `engine_checks` (keyset on checked_at, id), `engine_monitor_status`, `engine_verify_jobs` — active sites only, service role only.
- **`agent_heartbeats`:** each job's last beat. BKK is active; the engine expects a location only while it beats. `engine_sweep_minutes` (minute primary key, a natural key like D-014; staff read; kept 35 days, pg_cron `engine-sweep-minutes-retention`) records each `engine-sweep` beat's minute via the trigger on `agent_heartbeats` (invoker; a beat set back records nothing). Read the gaps through `engine_sweep_gaps(from, to)` (service role), never the rows: a week is ~10k minutes, past PostgREST's 1,000.

## Verifier and system alerts (D-019, D-020)

- **`verification_jobs`** is the verifier's queue: `claim_verification_jobs` (SKIP LOCKED, 60 s lease), `complete_verification_job` (only while the lease holds; an evidence screenshot joins the timeline), `expire_verification_jobs`. One verify job per monitor and round, one evidence job per incident (`engine_open_incident` queues it for a hard-fail DOWN, or links the verify job when the browser decided).
- **Bucket `verifier-screenshots`:** private, JPEG ≤ 1 MB, no policies — signed URLs only.
- **`system_alerts`** holds Admin alerts that aren't about one incident: `open_system_alert` opens one per kind and queues an email per active Admin in the same transaction, `clear_system_alert` closes it. Kinds: `verifier_unavailable`, `verifier_backlog`, `probe_locations_low`, `bkk_control_failing`, `probe_location_missing`.

## Crawler and page baselines (D-041, D-042, D-046)

- **`crawler_checks`:** monitor, `view` (googlebot / google_referer, mirrors `CRAWLER_VIEWS`; `plain` = the probe's own User-Agent, mirrors `FINGERPRINT_VIEW`), outcome, `usable`, status, final URL, `forbidden`, `scan_complete`, `fingerprint` (jsonb, plain rows only). Staff read, service-role write, no partitions, kept 30 days by the pg_cron job `crawler-checks-retention`.
- **`engine_crawler_checks(p_since)`** (service role) returns one row per live primary monitor with `facts` (jsonb: the two newest usable fetches per view); a later unusable row never hides them.
- **`page_baselines`:** one per primary monitor, staff read. Written by `crawler_set_baseline` (service role: the first usable plain fetch, again when the monitor's URL changes, `page_baseline.auto`), `accept_page_baseline` / `undo_page_baseline` (Admin, security definer, a reason to accept, `page_baseline.accept` / `.undo`, timeline `baseline_accepted` / `baseline_undone`) and `resolve_incident`'s `p_accept_check_id`.
- **An accept** keeps the previous baseline in `undo_before` until `undo_until`; `engine_page_fingerprints(p_now, p_since)` returns that one (and `pending_until`) while the window is open.
- **`crawler_clean_pages`:** one row per monitor and crawler view, the newest clean fetch, stored as the matcher reads it, with the URL it came from (D-069).
  - It is client page content, so RLS is on with no policy and grants go to the service role only.
  - Its body check uses `octet_length`, which doesn't decompress a 3 MB page on a `checked_at`-only update.
  - `crawler_prune_clean_pages()` (service role, exempt in the audit coverage) deletes every row that isn't a live primary at its current URL.

## TLS chain "Since": `check_chain_streaks`

- **What it holds:** one row per monitor and location while its newest checks are chain errors (`since` = the first of them; staff read; D-029).
- **Who writes it:** only the trigger `check_results_chain_streak` (`private.track_chain_streak`), on every insert, so every writer is covered. The engine doesn't, because it skips some checks (engine-reviewer).
- **What it computes:** the answer of a walk over the streak, kept by `checked_at`, so out-of-order arrivals land right. Each insert reads only the checks newer than itself (normally none). It costs about +10 µs per row.
- **Concurrency:** one (monitor, location) at a time, through an advisory lock, so two transactions inserting for the same pair can't each miss the other's row. Proved with two sessions; without the lock both of engine-reviewer's races go wrong.
- **Failure:** any error is caught as a warning and never fails the probes' insert.
- **Backstop:** `private.reconcile_chain_streaks()` recomputes the walk per pair under the same lock, hourly (pg_cron `check-chain-streaks-reconcile`, :17).
- **Tests:** `chain_streaks.test.sql` compares it with the walk over shuffled, generated sequences.
- **Overview** reads one row per warned site, never walks the streak. A database without the table answers `PGRST205`, and the page then shows no Since.
