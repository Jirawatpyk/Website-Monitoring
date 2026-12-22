# apps/web

Next.js 16 App Router (Turbopack) on Vercel Pro. UI + every Vercel function.

This file holds the rules for the whole app. A topic's rules sit beside its code and load when you open a file there. Files outside those folders (`src/app/**`, `src/lib/**`, `next.config.ts`, `vercel.json`) don't load them: open the topic's guide first.

| Topic                                                                                   | Guide                                                                                                                                                                               |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cron and API background work: probes, engine runner, ingest, jobs, crawler, expiry read | `src/server/CLAUDE.md`                                                                                                                                                              |
| Delivering Chat and email                                                               | `src/server/notifier/CLAUDE.md`                                                                                                                                                     |
| The daily digest and weekly summary                                                     | `src/server/reports/CLAUDE.md`                                                                                                                                                      |
| A page or feature                                                                       | `src/features/<area>/CLAUDE.md` — incidents, sites, escalation, maintenance, overview, probes, audit, expiry, organisation, channels, settings (users), guide, reports, status-page |
| The database functions behind them                                                      | `supabase/CLAUDE.md` → its topic table                                                                                                                                              |

Writing here: a bullet opens with its subject, states only the rule as it is now, and cites its decision (D-xxx) or spec section at the end. When a slice changes a rule, change that bullet; don't add one for the slice (`docs/workflow.md` → Guides for Claude).

## Routes, sessions and env

- **Signed-in pages:** `src/app/(app)/`, inside `AppShell` + `SideNav` (`src/components/app-shell/`); the layout reads `getAccess()` (`src/lib/auth/session.ts`) and sends a session without an active profile to `/auth/refused`.
- **Sign-in:** `src/app/(auth)/` (`features/auth`); `/auth/sign-in` starts Google OAuth, `/auth/callback` finishes it (D-007, D-011).
- **Public:** besides sign-in, `/status/[clientSlug]` is the only page anyone can open; the proxy handles it before any session (`src/features/status-page/CLAUDE.md`, D-084).
- **Proxy:** `src/proxy.ts` (Next 16's renamed middleware) refreshes the Supabase session and redirects signed-out people to `/login?next=…`. It covers `/api/*` too: a route works without a session only when it is listed in `PUBLIC_PATHS` (`src/lib/auth/public-paths.ts`), and the API ones (cron, ingest, jobs) check their own token. A session route still checks the role itself (`getAccess()`).
- **Crons:** `src/app/api/cron/*` — Vercel Cron; each route's schedule is in `vercel.json` (probes, engine and notifier run every minute). Wrap handlers with `cronHandler`. Regions are pinned in `vercel.json` `functions` (sin1, hnd1), **not** with `preferredRegion` (deprecated, and it doesn't pin Node functions).
- **Supabase clients:** `src/lib/supabase/server.ts` (Server Components / actions / routes, RLS as the user), `client.ts` (browser, Realtime). The service role only via `createServiceClient` from `@dxt/db/service` (server-only), in cron / ingest code; in server-only feature code after its own access check, through `serviceDb()` (`src/server/db.ts`: sending what an action just queued, a read RLS can't give); and in the public status page and its proxy limit (no session; every read scoped by `status_page_client(slug)`, D-084).
- **Env:** server values through `serverEnv()` (`src/lib/env.ts`, validated on first use); add every new variable to `.env.example` too.
- **Actions that hold messages:** the RPC returns when they post, the action flushes them after the 10 s Undo window (`after()`), so the page that calls it sets `maxDuration = 60`.
- **Response hours in copy** always come from the stored setting (`src/features/organisation/CLAUDE.md`); never write "Mon–Fri 09:00–18:00" in product copy (D-069).
- **Uptime** anywhere passes `maintenanceSpansBySite` (`features/sites`) to `siteUptimeOver` (D-036).
- **Audit coverage:** every new server action or route goes in `audit-coverage.json` (`pnpm audit:check`), and a direct table write needs the audit trigger or a `file#table` reason.

## Folder structure

```
src/
  app/                      routes only, kept thin: page, layout, route, loading, error
    (app)/<route>/page.tsx  loads data through a feature and renders its components
    (auth)/  api/  auth/callback/
  features/<area>/          one folder per domain: overview, sites, incidents, escalation, maintenance,
                            oncall, expiry, audit, settings, reports, guide …
    index.ts                public entry, client-safe: components and types other code may use
    server.ts               public entry, server-only (`import 'server-only'`): queries and actions
    components/             the feature's UI — one component tree serves desktop and mobile
    queries.ts              server data loaders (RLS as the signed-in user)
    actions.ts              Server Actions: zod → role check → an audited SQL function (writes audit_log, holds messages)
    schemas.ts              zod input schemas
    *.test.ts(x)            tests next to the code
  components/               UI shared by several features (app-shell, status badges, empty states, time)
  lib/                      infrastructure: supabase clients, auth, env
  server/                   background work the cron / API routes call: engine runner, notifier dispatch,
                            probe runner (service-role, never imported by UI)
  proxy.ts
```

Rules — enforced by `dxt/feature-boundaries` in ESLint (`scripts/eslint/feature-boundaries.mjs`):

- Another feature is reached only through `@/features/<name>` or `@/features/<name>/server`; never a deep path into its folders.
- Layers point one way: `app` → `features` → `components` / `lib`. `components/` and `lib/` never import `features/` or `app/`; `features/` and `server/` never import `app/`.
- Inside a feature, import its own files relatively or by alias — anything goes.
- Something two features both need moves down to `components/` (UI), `lib/` (infrastructure) or a workspace package (domain rules → `@dxt/engine`, formats → `@dxt/shared`), never sideways.
- Create a feature folder when its first slice needs it; no empty folders or `.gitkeep`.

## Building a screen

1. Find the board in `docs/design/screens.md`; read its `.dc.html` and every spec section listed.
2. Start the page with AURA's `PageHeader` (eyebrow, h1, meta line, actions; also from `/server`). A breadcrumb replaces the eyebrow: pass AURA `Breadcrumb` in `PageHeader`'s `breadcrumb` slot (AURA 5.33; never inside `eyebrow`, which is a `<p>`), and the 4 px gaps hold on every page even where a board draws 6 / 10 / 12 px (D-018). AURA AppShell already pads the page (32 px on desktop, as the boards' `main`); don't add top padding of your own. The route's `page.tsx` (Server Component) calls the feature's `server.ts` for data and renders components from its `index.ts`; interactive parts (anything passing functions: `onClick`, DataTable `render`) are small `'use client'` components in `features/<area>/components/`.
   Below lg the phone top bar carries the title (spec §22.1, D-045): add the page to the `@bar` slot (`app/(app)/@bar/<route>/page.tsx` rendering `PhoneBar`, title and back target in `components/app-shell/phone-bar-routes.ts`; `loading-coverage.test.ts` fails a page without one), and pass `titleHideBelow="lg"` to its `PageHeader` (AURA 5.41) so the header drops what the bar repeats — `phoneHeader` in `components/phone-header.ts` covers the partial cases; its skeleton takes `phoneBar`. A route's own `loading.tsx` goes in a route group beside its page (`sites/(list)/loading.tsx`), never in a folder with a dynamic route under it, so a missing record answers 404 (`loading-coverage.test.ts`).
3. AURA components only. Display components and `formatDate` can come from `@jirawatpyk/aura-react/server`.
4. Styling: AURA props first, then Tailwind utilities that map to AURA tokens (`text-fg-secondary`, `bg-bg-surface`, `p-aura-4`). No hard-coded colours, spacing, sizes, radii, shadows or z-index — enforced by `dxt/no-hardcoded-design-values` (`scripts/eslint/design-tokens.mjs`).
5. Empty, loading (Skeleton) and no-access states per the EmptyStates board. The route gets its own `loading.tsx` in the page's layout (same grid and cards), built from `PageSkeleton` / `PageHeaderSkeleton` / `CardSkeleton` in `src/components/states` — `src/app/loading-coverage.test.ts` fails a page without one. No dead controls: a button works or is disabled with its reason (spec §14.16).
6. Check 390 / 820 / 1440 px, light and dark (`pnpm dev`, then the preview browser).
7. When the slice that owns the page is done, flip its item to `live: true` in `src/components/app-shell/nav.tsx` (each item names its slice). Screens are built inside a slice — start with `/slice <ID>`, not on their own.

## Testing

- Unit / component tests: `src/**/*.test.ts(x)` with Vitest + Testing Library in jsdom (`vitest.config.ts`, `test/setup.ts` stubs `matchMedia`, `ResizeObserver` and `server-only`). Run `pnpm --filter @dxt/web test`.
- E2E: `e2e/*.spec.ts` with Playwright, projects `desktop` (1440) and `mobile` (390). `pnpm test:e2e` starts `pnpm dev` on :3500 (or reuses it) with placeholder Supabase values — enough for signed-out flows. Signed-in flows (auth, sites, ack, incident, escalation, maintenance, layout-consistency) run against the local stack: `pnpm db:start`, `pnpm db:reset`, start the app as CI does with `pnpm dev:e2e` (launch config `web-local-e2e`: `next build` + `next start` on :3500 with the local stack's values), then `E2E_LOCAL_SUPABASE=1 pnpm test:e2e`; they're skipped otherwise. Not against `pnpm dev`: under parallel specs the dev server drops the stream a server action returns, so the action saves but the page never updates (23 Nov 2026). One spec while building is fine on `web-local-db`. The CI `db` job runs every spec with `E2E_LOCAL_SUPABASE=1` on a fresh stack — a new signed-in spec runs there with no list to update. A spec that changes shared state (escalation policies) puts it back and copes with a run that stopped half way.
- Coverage (`pnpm --filter @dxt/web test:coverage`) measures the logic layers — `lib/`, `features/`, `server/`, `components/` — with thresholds 80 lines / 75 branches / 70 functions. Tests that need Node APIs such as `NextRequest` start with `// @vitest-environment node`; server env comes from `test/env.ts` (`stubServerEnv`).
- `e2e/layout-consistency.spec.ts` (signed in as the seeded Admin, CI `db` job) checks every live nav page at 390 / 820 / 1024 / 1280 / 1440, with real scrollbars from lg (15 px, as on Windows): header 4 px rhythm, phone top bar, 44 px tap areas, no sideways scroll (D-018), and below md the header actions spanning the row (`shortPhoneActions`; pass `actionsFullWidthBelow="md"` on PageHeader with the buttons as direct children, AURA 5.37). A page that flips `live` must pass it. A table column that doesn’t fit steps aside and its words go on a line in the row: `hideBelow` and the line’s class ask the same named container for the same px (`hideBelow` measures the table, not the screen; a rem breakpoint moves with the browser font). `e2e/narrow-tables.spec.ts` reads such words exactly once per width. A column hidden by a viewport breakpoint (Overview’s Owner, below xl) gives its line the opposite breakpoint (`xl:hidden`), never a container query. Users’ Alert channels keeps only "No Chat id" as its line (`UserRow.noChatId`, the phone card's rule, D-085). Overview’s Response 24h still drops below xl; its p50 is in the All sites tiles.
- Signed-in e2e that need an incident (`e2e/ack.spec.ts`) create their own `E2E …` site through `openTestIncident`; `pnpm db:reset` clears them, and `e2e/global-teardown.ts` retires them after a run.
- A spec that puts the monitor into a fault (it ages `agent_heartbeats`: `probes.spec.ts`) runs in the `fault-desktop` / `fault-mobile` projects. These depend on `desktop` / `mobile`, so they run after every other spec and no other page sees a fault it didn't ask for. The beats are cleared in the global teardown. To run one alone: `playwright test e2e/probes.spec.ts --no-deps`.
- `src/components/app-shell/nav.test.ts` fails if a nav item links to a page that doesn't exist — flip `live` only with the page.
- Focus moves (after a dialog closes, after Undo, after a save) get a component test asserting `toHaveFocus`: reading the code is not enough (S05 `/verify`). Move focus after React has rendered the target (a ref read in `useEffect`), never in a `requestAnimationFrame` from the click.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
