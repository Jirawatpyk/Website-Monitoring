# Settings › Organisation (`/settings/organisation`)

Decisions: D-069, boards Organisation, OrganisationLists, spec §41. SQL: `supabase/docs/organisation-reports.md`.

- **Page:** Admins only; view only below md (`ViewOnlyLine`). The tier cards (`TIER_CONFIG` + live sites), the one response-hours setting, the clients (AM, language), what is kept (`organisation_storage` for the database size) and the budget as the PRD records it. An "On this page" line sits under the tabs.

## Response hours

- `saveResponseHours` → `save_response_hours` (Admin, a note, 30-min grid 06:00–22:00, Mon–Fri / Mon–Sat / every day, one `organisation.response_hours` audit row). The engine and notifier read them live, so the next run uses them, open incidents too.
- The same setting is Tier 1's owner / on-call hand-over (D-048 item 10); the on-call week still turns at Monday 09:00.
- **Words that follow the setting:** Add site / Edit site (`RegistrationOptions.hoursText`, `tierSummary`), Site detail (`SiteDetail.hoursText`), the Escalation timer line. Never write "Mon–Fri 09:00–18:00" in product copy.

## Clients

- **"Monthly report"** column and Edit report settings (`components/clients-section.tsx`, `setReportSettings` → `set_client_report_settings`, D-083). Sending: `features/reports/CLAUDE.md`.
- **"Status page"** column and `StatusPageDialog` (`setStatusPage` → `set_client_status_page`, D-084).

## Company holidays

- **Section:** `components/holidays-section.tsx` below Clients; this year from today and next year (`holidayYears` in `holidays.ts`, words that follow the stored hours); Add (date, kind, name) / Rename / Remove, one at a time in a dialog, no note.
- **Writes:** `addHoliday` / `renameHoliday` / `removeHoliday` → `add_company_holiday` / `rename_company_holiday` / `remove_company_holiday` (Admin; today in Bangkok to 31 Dec next year, `lastHolidayDay`; one per day; the row trigger audits). The next engine run uses the change.

## Forbidden words (§41 items 4–8)

- **Section:** `components/forbidden-section.tsx` below the holidays. Groups are collapsed with a count (`phraseGroups` in `phrases.ts`), and Show opens one. From md each chip is an AURA `Tag` with `onRemove`; phones show them read-only.
- **Add:** Group, Phrase, Note. `phraseRefusal` (`@dxt/shared`) refuses a short word or a duplicate before any check. "Check phrase" runs `checkPhrase` → `check_forbidden_phrase`, and `checkWords` gives the found box (snippet) or the clear box (what was checked). "Add and log" runs `addPhrase` → `add_forbidden_phrase`, which runs every rule again.
- **Remove:** a note, then `removePhrase` → `remove_forbidden_phrase`, which keeps the last phrase of a group.
- **After a change** a result line under the heading takes focus.

## Weekly summary email (D-080, D-081)

- `components/weekly-section.tsx`, `weekly.ts`, below the forbidden words: the CEO rule and the added people, each marked To / Cc (`fieldOf`); Add person / Remove with a note → `setWeeklySummary` → `set_weekly_summary`.
- Add waits (disabled) while the database lacks the flag (`loadWeeklyRecipients`, 42703).
