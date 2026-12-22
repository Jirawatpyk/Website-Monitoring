# Audit log (`/audit`)

FR-13, D-061, boards AuditLog / MAuditLog, spec §16.11, §33. Admins only.

- **Model:** `model.ts` holds the words for every action code (`model.test.ts` fails on a migration code without them), the categories, the Bangkok ranges, and Before → After (`sidesOf`: a row-trigger update shows the fields that changed, `escalationSides` the steps that changed).
- **Reads:** `queries.ts` loads the newest 500 for the page and every row for `GET /audit/export` (`fetchAllPages`, pinned at `now`), with names for the Entity column.
- **Layout:** below md `components/audit-cards.tsx` shows cards and a sheet, 25 at a time; from md, the table.
