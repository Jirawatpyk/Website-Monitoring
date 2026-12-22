# Maintenance (`/maintenance`)

Decisions: D-036, D-037, D-057, spec §23, §24, §32. SQL: `supabase/docs/maintenance.md`. How the runner judges windows: `src/server/CLAUDE.md`. The messages: `src/server/notifier/CLAUDE.md`.

- **Boards:** MaintenancePage from xl, MMaintenanceList row cards + sheet below xl: the table's fixed columns would crowd or scroll at 820.
- **The Maintenance / Mute dialog** is one component at every width, opened from Site detail `PauseActions`, the Sites ⋯ menu and `/maintenance` with the site empty.
- **Files:** `model.ts` is the dialog (guard words, durations, `planOf` over `checkWindow` from `@dxt/engine`), `page-model.ts` the page, the Overview card (`overviewOf`, no buttons, every line opens `/maintenance`) and the Recent events lines; `mutations.ts` maps the RPC hints to words (an overlap names the other window).
- **Undo:** approve, decline, end now, change end, cancel and withdraw return `postsAt`: `window-dialogs.tsx` shows the shared `UndoLine` toast (`src/components/undo-line.tsx`, also Acknowledge's) and `undoWindowAction` takes it back; `actions.ts` flushes the window's messages after the 10 s (`after()`, so `/maintenance`, `/sites` and Site detail set `maxDuration = 60`).

## Repeating series (§32.2–9, 7a, 7b)

- **Loading:** `loadSeriesRows` — live ones and those ended in 30 days, their windows from 30 days back. The section items mix windows and series (`SectionItem`).
- **Words:** `series-model.ts` holds the pure ones: the row and its sheet facts, the dialogs' effect lines, the 7a toasts. `series-form.ts` holds the Schedule dialog's Repeat: the rule, the summary, the success line.
- **Dialogs:** `components/series-dialogs.tsx` is Approve / Decline / Cancel / Withdraw, each with the 10 s Undo through `window-dialogs.tsx` (`Held.series`, `late`). `components/repeat-fields.tsx` holds the repeating fields, placed per width with `order-*`.
- **Preview:** the engine's `seriesMatches` / `nextOccurrences` preview what SQL will make; SQL stays the truth.
