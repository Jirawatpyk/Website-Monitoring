# Settings › Users & access

Decisions: D-062, D-078, spec §34, §43. SQL: `supabase/docs/access.md`. The other settings pages are `features/organisation` and `features/channels`.

- **Settings tabs** (every settings page): a select below md (four pages don't fit the segmented control at 390).
- **Dialogs:** they say "{name} gets an email saying what changed" only when email is set up (`UsersData.emailOn`). The words of the role diff live in `@dxt/shared` `roles.ts`, shared with the account email (`src/server/notifier/CLAUDE.md` → Account emails).
- **"No Chat id"** is what the Users table and the phone card keep of the Alert channels column when it doesn't fit (`UserRow.noChatId`, D-085).
