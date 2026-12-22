# Public client status page (`/status/[clientSlug]`)

FR-16, D-084, boards StatusPage / MStatusPage. Anyone can open it, so nothing internal may reach it. SQL: `supabase/docs/organisation-reports.md` → Public status page.

- **Route:** `src/app/status/`, outside the app shell; its own `not-found.tsx`. No session: `src/lib/supabase/proxy.ts` skips `getClaims` for `/status/*`, answers anything but GET / HEAD with 405, and runs `statusRateLimit`.
- **Rate limit** (`src/lib/status-rate-limit.ts`): `x-real-ip`, an HMAC keyed by the service-role key — IPv6 by its /64 —, `status_page_hit` as the service role with a 300 ms limit. The 61st in a minute gets the self-reloading 429 page + Retry-After, and the instance remembers the IP until the minute ends. A failed count lets the page through and logs `status_rate_limit_failed`.
- **Data:** `queries.ts` (service role; `status_page_client` scopes every read to the client's site ids; incidents through the reports' `loadIncidents`), `model.ts` (`buildStatusPage`: both 30- and 90-day windows from one read, everything already in words; the view carries no incident number, person, note, root cause, tier or row id), `copy.ts` (EN / TH; the event words are generic per type). A client's loaded rows are shared for 20 s per instance (`server.ts`, one load for requests arriving together).
- **Page:** `components/status-page.tsx` — from lg the board's bars with roving tabindex and a day popover; below lg the phone's (one button per site, its days in a sheet). An open tab `router.refresh()`es every minute and shows the stale state by itself after 5 min without a fresh copy. No "Get updates" (a later slice).
- **Set-up:** Organisation › Clients (`features/organisation`).
