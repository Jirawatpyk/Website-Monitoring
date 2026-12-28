# supabase

Local stack: `pnpm db:start` (Docker). Migrations in `migrations/`, applied in filename order; `pnpm db:reset` rebuilds from scratch and runs `seed.sql`.

This file holds the rules for every migration. The rules of one topic live in `docs/`. **Before you change a table or function, read its topic file: it isn't loaded by itself.**

| You are changing                                                                                                    | Read first                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Sign-up, roles, users, sessions, Management, account events                                                         | `docs/access.md`               |
| Incidents: open, recover, relapse, ack, notes, root cause, resolve, client update                                   | `docs/incidents.md`            |
| Escalation policies, the ladder, reminders, L0, on-call shifts and swaps                                            | `docs/escalation-oncall.md`    |
| `notifications`: a new message, subject, hold, claim or fallback (almost every change that tells someone something) | `docs/notifications.md`        |
| Maintenance windows, mutes, series and their Undo                                                                   | `docs/maintenance.md`          |
| Sites, monitors, check results, the verifier, the crawler, page baselines, chain streaks, system alerts, heartbeats | `docs/checks.md`               |
| Response hours, holidays, forbidden phrases, digest and weekly summary, client reports, the client status page      | `docs/organisation-reports.md` |

Writing here: a bullet opens with its subject, states only the rule as it is now, and cites its decision (D-xxx) or spec section at the end. When a slice changes a rule, change that bullet; don't add one for the slice (`docs/workflow.md` → Guides for Claude).

## Migrations

- One concern per migration: `pnpm exec supabase migration new <name>`. Never edit a migration that has been pushed; add a new one.
- Every table: `id uuid primary key default gen_random_uuid()`, `created_at`, `updated_at` (trigger), **RLS enabled in the same migration** with policies per role (PRD §3): admin all; responder own sites (+ Tier 1 while on call); stakeholder read + client updates for own clients; viewer read-only. A log table is append-only like `audit_log`: `at` or `created_at`, no `updated_at`, no UPDATE / DELETE policies, both revoked from `authenticated`.
- `auto_expose_new_tables = false`: every new table needs explicit `grant … to authenticated` (and RLS) or the API can't see it.
- Enums mirror `packages/shared/src/domain.ts` — change both together. A new enum value goes in a migration of its own: it can't be used in the file that adds it.
- After a schema change run `pnpm db:types` and commit `packages/db/src/database.types.ts`.
- `seed.sql` is dev sample data from the design spec; never production data.
- Deleting is restricted on purpose: a profile that owns a site, is a client's AM or has audit history can't be deleted (deactivate instead); a site with monitors or a client with sites can't be deleted by accident. Revisit if an erasure request ever needs a hard delete.

## Policies and audit

- RLS helpers: `current_app_role()` (null without an active profile), `is_staff()`, `owns_site(site_id)`, `my_access()`. In policies wrap the row-independent ones as `(select public.is_staff())` / `(select public.current_app_role()) = 'admin'` so Postgres runs them once per statement, not per row (`owns_site(id)` stays per row).
- Every change writes its own `audit_log` row inside the function that makes it. There is no function a session could call to write one: any session could forge a row.
- People write through audited RPCs or the audited tables of `docs/checks.md`; the monitoring tables are written only by the service role.

## Functions

- What the service role calls (`engine_*`, `claim_notifications`, …) runs as the invoker unless it is declared security definer, and an invoker function can't reach the `private` schema: keep its SQL inline. pgTAP runs as `postgres` and won't notice — the integration tests (`pnpm --filter @dxt/web test:int`) will. A function that a CHECK calls runs as the writer too, so it lives in `public`.
- A read function with optional filters (a keyset cursor) is plpgsql `return query execute … using`: a `language sql` function with `set search_path` isn't inlined and gets one generic plan that can't use the index or prune the partitions (`engine_checks`).
- PostgREST answers at most 1,000 rows (`max_rows`), silently: a set-returning read RPC returns at most one row per entity (sites, monitors — aggregate buckets into arrays, as `overview_response_24h`), or its caller pages with `fetchAllPages` (retro S06, S06b).
- A guard that compares a time the runner passed in (a JS Date: milliseconds) with a column SQL wrote (`now()`: microseconds) truncates the column first (`date_trunc('milliseconds', …)`), or an exact boundary is refused forever (retro S11).
- SQL never works out response hours: the runner passes its verdict or the due time in.

## `check_results`, the big partitioned table

- **Constraints:** a new CHECK or FK goes in `not valid`, and `alter table … validate constraint` goes in the **next** migration file (each file is one transaction: validating in the same file holds the ACCESS EXCLUSIVE lock through the scan), with `set local lock_timeout = '5s'` at the top of each. The same two files for any other busy table (`notifications`).
- **Columns:** nullable without a default (catalog-only). A new one also goes into `LAG_TOLERANT_COLUMNS` (`apps/web/src/server/check-results.ts`) or its core list — a deploy's crons run before `migrate-production` (`docs/workflow.md`), and a test fails until it is classified.
- **Indexes:** build it on each partition in one file (current month last); the parent `create index` (which then only attaches) goes in a file of its own. In one file the parent's lock would come after the partition's, the reverse of an insert's order, and a probe insert deadlocks it (db-reviewer reproduced it). A drop goes in its own small file too.
- **Reads:** a new page read over a day of checks gets a covering index. Production is a micro compute, where a cold read of a day can pass the `authenticated` 8 s statement_timeout. Measure at production volume with `EXPLAIN (ANALYZE, BUFFERS)` as `authenticated` after a VACUUM; buffers are the metric, not warm time.

## Tests

- Every table's policies get pgTAP tests in `tests/`: allowed and refused access per role. Run `pnpm db:test`.
- Each file starts with `begin; \ir _helpers.psql` (`tests.create_user`, `tests.authenticate_as`, `tests.as_anon`) and ends with `rollback`.
- A new table with a foreign key to `incidents` or `sites` is emptied in `tests.clear_sites()` in the same PR, before the rows it references, or pgTAP fails on a local stack that e2e has used (retro S12b, `hand_checks`).
- One pgTAP transaction has one `now()`: move earlier rows back (`problem_relapse_recovered.test.sql` does, an hour before each relapse) when order in time matters. `tests.grace_elapsed(incident)` stands in for the 5-minute email grace. Deferred constraint triggers fire with `set constraints all immediate` (`pg_temp.run` in `sites_registration.test.sql`).

## Hosted projects and staging data

- **Staging** only through `pnpm db:push:staging` / `pnpm db:reset:staging` (connection string from `.env.staging.local`, template `scripts/db-staging.env.example`; they refuse the production project). **Production** only through the CI job `migrate-production` on `main`. Never run `supabase link`, and never run `supabase db push` / `db reset` against a hosted project by hand — `.claude/settings.json` denies both, and any `db` / `migration` command with `--remote` (`docs/workflow.md` → Environments).
- Real addresses, clients, AMs and Chat ids go into each database from the `access/` templates (`allowlist`, `clients`, `chat-ids`); they are never committed.
- `staging/test-target.sql` (placeholders only, staging only) adds the "Test target" site and primary monitor pointing at `apps/test-target`. Staging resets don't seed, so run it again after `pnpm db:reset:staging`. The monitor looks for "Test target" (`must_contain`), so the target's `keyword-missing` mode gives PROBLEM · Keyword.
- `staging/reset-test-incident.sql` resolves its open incident for a clean start: a repeat DOWN on an open incident is a relapse (DOWN AGAIN), not a new incident.
- `staging/escalation-people.sql` adds two fixture people as the Test target's owner and backup for an L1 run (D-035), with an Undo. Tao runs it; Claude can't — it inserts `auth.users` rows. `staging/escalation-people-s10.sql` adds the L2 / L3 people; Claude runs it on staging (D-048).
