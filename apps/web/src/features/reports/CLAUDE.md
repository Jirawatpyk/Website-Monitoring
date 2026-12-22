# Uptime reports and the monthly client PDF (`/reports`)

FR-15, D-072, D-073, D-083, boards Reports, MReports, ReportPDF, spec §42. SQL: `supabase/docs/organisation-reports.md`. The daily digest and weekly summary are another thing: `src/server/reports/CLAUDE.md`.

## Figures

- **`figures.ts`** builds a client's month from the rows through `siteMonth` / `clientMonth` (`@dxt/engine`); `ReportFigures` is versioned and stored in `client_reports.figures` (kept forever). `words.ts` holds every word the page and the PDF print.
- **Stored versus live** (D-073 item 13): a closed month's page and PDF read the stored draft; the running month is worked out on demand and never stored.
- **Drafts cron** (`/api/cron/report-drafts`, every 10 min, service role): makes the last complete month's drafts from 06:00 on the 1st and re-makes one whose figures changed (`stableJson` compare, key-order free). A template change doesn't re-make stored PDFs. It starts no print after 240 s (`DRAFTS_BUDGET_MS`), leaving the rest `deferred` to the next run.

## PDF

- **Route:** `GET /api/reports/[clientId]/[month]` — Admin, Responder, Stakeholder (an allow-list; a Viewer sees figures only), the closed or running month only, the stored file via its own row's `storage_path`, a printed preview limited per person (`takePreview`, before the reads).
- **Template:** `pdf/document.ts` is an HTML string template — every value through `esc`; Next 16 refuses `react-dom/server` in app code.
- **Printing:** `pdf/render.ts` prints with `playwright-core` (+ `@sparticuz/chromium` on Vercel), JS off, every non-`data:` request aborted, AURA's `aura.css` and fonts inlined.
  - Chromium's header / footer templates are separate documents without the page's fonts: nothing that can be Thai goes in them (the running head is the page table's `<thead>`).
  - `pdfPrinter()` gives each PDF its own browser on Vercel (`@sparticuz/chromium` runs `--single-process`, where a second page in one browser hangs) and reuses one locally; every Chromium step has a deadline (`withTimeout`).
- **Vercel:** the report routes read files by path at run time — `outputFileTracingIncludes` in `next.config.ts` lists AURA's css and fonts, the Chromium binary and all of `playwright-core`; a new run-time file goes there too. `vercel.json` gives the report routes and the drafts cron 2 GB.

## Page

- From xl the table (no fixed widths, cells wrap only at 1280); below xl a card per client opening a sheet; the month switch is full width under the header on phones. Phones reach the page from the foot of the Sites list (`ReportsLink`).
- **Scheduled reports card** (`components/scheduled-reports.tsx`, `scheduled.ts`, `setScheduledReport`): Admin only. The digest / weekly cron and the drafts cron read the switches each run (`loadScheduledReports`; a failed read counts as on).

## Sending (D-083)

- **State:** `send-state.ts` (`sendView`, `sentTile`) words each row's pill, Send / Resend and the reason; `page-data.ts` loads deliveries, sends (no addresses) and the contacts the person may read. Contacts and automatic sending are set in `features/organisation`.
- **Send:** `POST /api/reports/[clientId]/[month]/send` (`send-route.ts`): an Admin or the client's AM, checked before any print; a first Send with a note prints it under its own name (`pdfModel(f, { amNote, by })`, the preview limit), then `send_client_report`, then dispatches at once; `delivered` says whether the email went. `components/send-dialog.tsx` is the confirm.
- **Automatic:** the drafts cron, from 09:00 on the 1st, calls `engine_auto_send_client_report` for each unfrozen draft it didn't fail or defer this run; a frozen draft is never reprinted, only compared (`note_client_report_change`).
- **The email:** `src/server/notifier/CLAUDE.md` → Reports.
