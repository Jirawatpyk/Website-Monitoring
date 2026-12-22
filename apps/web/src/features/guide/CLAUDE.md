# User guide (`/guide`)

Decisions: D-070, boards Guide, MGuide, spec §18. For every staff role. A slice that changes what the guide describes updates its topic (plan, `Guide (D-070)`).

- **Content:** `content.ts` builds the topics from `GuideFacts` (`queries.ts`: hours, escalation steps, reminders, on-call now and next, Tier 1 count, Admins). Never write a value that can change as a literal there; a guard test fails on retired words and sample names.
- **Rules:** `model.ts` — the chips, `defaultChip` (On-call during the viewer's live shift), search over each topic's whole text, `nextSelection`. `model.test.ts` holds the §18 matrix as a hand-copied literal.
- **Layout:** one client component, both trees: from xl the list beside the article; below xl the list and a drill-in at `?topic=` (opened with `history.pushState`, no server round trip; the `@bar` page's back goes to the list), with the Admin topic split in two.
