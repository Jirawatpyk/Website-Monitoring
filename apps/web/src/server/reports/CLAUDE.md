# Daily digest and weekly summary (`src/server/reports/`)

FR-12, D-056, board WeeklySummary. Delivery: `../notifier/CLAUDE.md` → Reports. The clients' monthly PDF is another thing: `src/features/reports/CLAUDE.md`.

- **Cron:** `/api/cron/reports` at 02:00 UTC (09:00 Bangkok, `vercel.json`) runs `run-reports.ts`. It queues the digest every day and, on a Bangkok Monday, the weekly summary for the week before. Each report is rendered once, by `@dxt/notifier` `digestModel` / `weeklyModel` → `reportChat` / `weeklyEmail`, stored by `queue_report` (once per kind and period), then sent at once.
- **Switches** (D-083): read each run (`loadScheduledReports`; a failed read counts as on). An off digest still pings its check.
- **The weekly is one email** (D-081, `loadWeeklyAddressing`): To the people added on Settings › Organisation (D-080), Cc the CEOs (`loadCeoIds`: active stakeholders who manage no client); nobody added → To the CEO. The addressing (user ids) is stored in the report's email and queued as one row.
- **Facts:** `facts.ts` reads the data and `assemble.ts` holds the pure rules (`reportIncident`: down time clipped to the period, a DOWN counted once with its drops; `roundsOf`). The weekly MTTA comes from `mttaByTier` (`@dxt/engine`). A line whose data doesn't exist yet stays out (D-056).
- **Uptime by site** (D-059): `loadWeeklyFacts` reads 30 days of drops and maintenance and gives each active site its 30-day uptime (`siteUptimeOver`) against `TIER_CONFIG[tier].uptimeTarget` as `WeeklyFacts.sites`; `weeklyModel` words the UPTIME BY SITE section and the "sites on target" count.
- **Coming up:** a repeating series is listed once, at its next window (`ReportWindow.series`); expiries come from `expiringOf` → `@dxt/notifier` `expiryLine`.
