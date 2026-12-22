# SSL and domain expiry (`/expiry`)

FR-11, D-066, D-067, D-068, boards Expiry, MExpiry, Expiry820, spec §39. For staff. The read and the PROBLEMs it opens: `src/server/CLAUDE.md` → Expiry read.

- **Numbers:** `expiryCounts` (`@dxt/shared`) gives days left and tone per half. This page (`model.ts`), the Sites list column (`features/sites` `expiryOf`) and the weekly COMING UP lines (`src/server/reports/assemble.ts` `expiringOf` → `@dxt/notifier` `expiryLine`) all read it.
- **Check now** is `POST /api/expiry/check` (`check-now.ts`), pinned to sin1. It needs an active Admin or Responder and is refused for 60 s after the newest `*_checked_at`; it runs `runExpiry({ all: true })`.
- **Phone and tablet:** below xl the table becomes cards, one per row on a phone and two from md (D-066 item 9, spec §39.6–7). Phones reach the page from the foot of the Sites list (`ExpiryLink`).
