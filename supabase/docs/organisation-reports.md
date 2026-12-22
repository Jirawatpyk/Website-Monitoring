# Organisation settings, reports and the status page

## Response hours and holidays (D-034, D-069, spec §41)

- **`organisation_settings`** (one row): the response hours, the reminder intervals, the report switches. Staff read; each group has its own audited RPC (`save_response_hours`, `save_escalation_policies`, `set_scheduled_report`).
- **`company_holidays`:** audited by the row trigger (`holiday.create` / `.update` / `.delete`, the Admin as actor). `kind` is `public` / `company` (mirrors `HOLIDAY_KINDS`; seeded rows are public).
- **Admins change holidays only through** `add_company_holiday` / `rename_company_holiday` / `remove_company_holiday` (security definer, `private.require_admin`, today in Bangkok to 31 Dec next year, one per day, a name of 1–100, past days untouched).
- Readers that the engine and notifier use select `day` only, so `kind` never matters to timers.

## Forbidden phrases (D-069)

- **`forbidden_phrases`:** five groups mirroring `FORBIDDEN_GROUP_IDS`; one entry per phrase as the matcher sees it (`forbidden_phrases_match_key` on `lower(regexp_replace(phrase, '\s+', ' ', 'g'))`); at most 60 characters. Seeded from the code list; `forbidden-list.test.ts` holds the seed equal to `FORBIDDEN_GROUPS`. Admins read it.
- **Admins change it only through** `add_forbidden_phrase` / `remove_forbidden_phrase` (security definer, `private.require_admin`, a note ≤ 500, one audit row each with the note, an advisory lock for the cap of 300 and the last-of-group rule).
- **Adding runs every rule the page shows:** the length, `private.phrase_is_short` (Thai vowel and tone marks don't count), the duplicate through `private.phrase_needle`, and a hit on a live primary's stored page at its current URL (`private.phrase_hits`, also behind `check_forbidden_phrase` for Admins: counts and at most five snippets, never a page). The stored pages: `docs/checks.md` → `crawler_clean_pages`.

## Daily digest and weekly summary (FR-12, D-056)

- **`reports`:** one row per kind daily / weekly and Bangkok `period_start`, unique; the Chat card and the weekly email as rendered at 09:00; Admin read.
- **`queue_report(kind, period, chat, email, recipients)`** (service role) writes the report and its rows: one Chat row and one email per active person in `recipients`. The weekly passes one, because it is one email whose To / Cc sit in the report's `email` (D-081). It returns null when that period was queued already.
- Who gets the weekly: the CEO rule and `profiles.gets_weekly_summary` (`docs/access.md`).
- **Switches:** `organisation_settings.daily_digest_on` / `weekly_summary_on` / `client_reports_on` through `set_scheduled_report` (Admin).

## Monthly client reports (FR-15, D-072, D-073, D-083)

- **`client_reports`:** one draft per client and Bangkok month (`month` is its first day), `figures` jsonb as the PDF printed them. Staff read, the service role writes; kept forever (D-073 item 11). A regenerating upsert sets `generated_at` itself.
- **Files:** the private bucket `client-reports` (PDF only, 5 MB, no storage policies — the app serves a file after its own staff check). `storage_path` is bound by CHECK to `<client_id>/<YYYY-MM>.pdf` or `<client_id>/<YYYY-MM>/<name>.pdf`; the drafts cron writes a file per print (`<client>/<YYYY-MM>/<epoch ms>.pdf`), and the older one-file form stays valid.
- **The drafts cron writes through** `save_client_report_draft` (never a frozen row; null when nothing was written).
- **Settings:** `client_report_contacts` (≤ 5 per client; read by an Admin or the client's AM while Responder / Stakeholder, never a Viewer) and `clients.report_delivery` / `report_auto_since` (automatic only for months that close after it). Written only by `set_client_report_settings` (Admin, a note, one `client.report_settings` row; the row audit stays quiet through `dxt.report_settings_write`; a direct signed-in write of the two columns is refused by `clients_guard_report_fields`).
- **`client_report_sends`:** one per send, the contacts frozen; staff read without `to_emails` / `storage_path`; one `auto` per report. Its `delivered_at` / `failed_at` follow its email row (trigger `notifications_client_report_outcome`).
- **Sending:** both go through `private.queue_client_report_send` (freeze, send row, notification, audit):
  - `send_client_report`: an Admin or the client's AM, the closed month, the root-cause gate on the stored figures, contacts, the draft version, one send per 10 min unless the last failed, a note only with its printed file.
  - `engine_auto_send_client_report` (service role).

`tests.clear_sites()` empties `reports`, `client_reports` (before `clients`) and `account_events`.

## Public status page (D-084)

- **`clients.status_slug`:** null = no public page; lower-case kebab 3–40, unique; never on an internal client — CHECKs, so a direct write holds too. Set through `set_client_status_page(client, slug)` (Admin; `bad_slug` / `internal_client` / `slug_taken`; the clients row trigger audits it as `client.update`).
- **The page reads as the service role only:** `status_page_client(slug)` returns the client and its live sites or null (unknown, taken down, internal — one 404), and `status_page_stopped_spans(site_ids, from, to)` is `site_stopped_spans` scoped to those sites.
- **Rate limit:** `status_page_hits` (natural key: SHA-256 of the IP + minute; RLS on, no policies, service role only) counts requests through `status_page_hit(key)` for the proxy's 60-a-minute limit; pg_cron `status-page-hits-purge` keeps 10 min.
