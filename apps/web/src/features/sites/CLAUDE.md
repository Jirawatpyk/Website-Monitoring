# Sites (`/sites`)

Decisions: D-025. SQL: `supabase/docs/checks.md` → Sites, monitors and clients.

- **Pages:** `/sites` (list), `/sites/new` (AddSite), `/sites/[siteId]/edit` (Edit site: the same form, Start / Stop monitoring, Delete a never-started Draft) and `/sites/[siteId]/monitors` (EditMonitors) — Admin-only writes.
- **Writes:** `mutations.ts` holds the logic (zod → `assertPublicTarget` on every URL → one SQL function, refusals in words; tests pass a fake db and DNS), `actions.ts` the thin Server Actions.
- **Registration checklist:** `registrationChecklist` in `@dxt/shared`; the SQL re-checks at Start.
- **Test check:** `POST /api/monitor-test/{sin,tyo}` (pinned to sin1 / hnd1 in `vercel.json`, session + Admin, the real `runHttpCheck` with the SSRF guard, the shared forbidden list and the custom headers, nothing stored). The WAF secret header goes only to a host the team already monitors, so a test of a new address can't read it off someone else's server (`test-check.ts`).
- **Uptime** everywhere passes `maintenanceSpansBySite` (exported here) to `siteUptimeOver`.
- **Response hours in words:** `RegistrationOptions.hoursText`, `tierSummary`, `SiteDetail.hoursText` follow the stored setting (`features/organisation`).
- **Expiry column:** `expiryOf` over `expiryCounts` (`@dxt/shared`).
- **Phone list foot:** the "SSL & domains" (`ExpiryLink`) and "Uptime reports" (`ReportsLink`) rows are how phones reach those pages (MSites).
