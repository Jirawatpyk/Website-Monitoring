---
name: verifier-staging
description: How to drive DxT Monitor on staging for `/verify` — deploy the slice in the right order, flip the test target's mode, read the outcome in the staging database, inbox and incident page, and reset between runs. Use when verifying a slice that changes the probes, engine, notifier, verifier or incident pages.
---

# Verify on staging

Staging = Vercel project `dxt-monitor-staging` (branch `staging`, https://monitor-staging.dxtspace.com), the staging Supabase project (ref `ctxmmrhvrjbkpodpgkqd`), `dxt-agent@staging` on the Thai VPS, and the test target (Vercel project `dxt-test-target`, https://dxt-test-target.vercel.app). Every deploy step below needs Tao's OK first (`docs/workflow.md` step 7). Never touch production.

## 1. Deploy, in this order

0. **Wake staging** — it sleeps between runs (Tao, 2 Nov 2026: its every-minute crons cost about as much as production's). `pnpm staging:resume` unpauses the Vercel project, waits until it answers, starts `dxt-agent@staging` and resumes the staging Healthchecks checks. If the staging Supabase project paused itself (a free project with no activity for 7 days), Tao restores it from the Supabase dashboard first. When the run is over and staging is reset: `pnpm staging:pause`. If the VPS doesn't answer, both commands skip only the agent step and exit 1 naming it; Vercel and Healthchecks are still done (S20c, 9 Dec). Redo the agent step once the VPS is back.
1. **Migrations first** — `pnpm db:push:staging --dry-run`, then `pnpm db:push:staging`. Code that calls new or changed `engine_*` parameters fails with "function not found" against the old database.
2. **Web** — `git push --force-with-lease origin HEAD:staging`; wait until the staging deployment is Ready.
3. **Test target** (only if `apps/test-target` changed) — the push above builds a Preview of `dxt-test-target`; promote it: `vercel --scope team_KLEKhF6PuSAbJSmgDpyEXES4 ls dxt-test-target`, then `vercel --scope team_KLEKhF6PuSAbJSmgDpyEXES4 promote <preview url> --yes`.
4. **VPS agent** (only if `apps/vps-agent` or a package it bundles changed) — `apps/vps-agent/deploy/release.sh staging`: it builds, installs into `/opt/dxt-agent/staging/` and restarts **only** `dxt-agent@staging`, then prints its journal. Production keeps its own release in `/opt/dxt-agent/production/` until `release.sh production` after the merge.

## 2. Drive: the test target's mode

The mode is the `mode` item in the test target's Global Config store (`ecfg_z2zpfqb921nns4zzby1bfaptqzo4`). Flip it with the Vercel CLI and confirm what a probe and a browser get:

```bash
echo '{"items":[{"operation":"upsert","key":"mode","value":"<mode>"}]}' > "$TEMP/mode.json"
vercel api "/v1/edge-config/ecfg_z2zpfqb921nns4zzby1bfaptqzo4/items?teamId=team_KLEKhF6PuSAbJSmgDpyEXES4" --method PATCH --input "$TEMP/mode.json"
curl -s -o /dev/null -w "%{http_code} %header{x-target-mode}\n" -A "DxT-Monitor/1.0" https://dxt-test-target.vercel.app/
```

Modes (`apps/test-target/CLAUDE.md`) and the outcome to expect (StatusModel, D-022):

| Mode                | Expect                                                                                                                                                                                                                                    | When                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `ok`                | OK                                                                                                                                                                                                                                        | next round                  |
| `error` / `timeout` | DOWN (`hard_fail`), Chat + email; `timeout` only on its second round (D-049)                                                                                                                                                              | ~1–2 min (check + recheck)  |
| `challenge`         | OK with the note "Automated check blocked by bot protection; verified via browser" (verify job `loaded`)                                                                                                                                  | ~1–2 min                    |
| `challenge-all`     | PROBLEM `blocked_unverified` ("blocked in the browser too", D-020)                                                                                                                                                                        | ~1–2 min                    |
| `keyword-missing`   | PROBLEM `keyword` (the staging monitor has `must_contain = {Test target}`)                                                                                                                                                                | the next round              |
| `slow`              | PROBLEM `slow` on the **3rd** slow round (Tier 1: ~3–4 min)                                                                                                                                                                               |                             |
| `waf-partial`       | with the site flagged Behind WAF: OK with "Verified from BKK; SIN, TYO blocked by bot protection"; `check_results.waf = 'cloudflare'` at SIN / TYO, `control_ok = true` at BKK. Flag off: the verifier path, as `challenge` (S05b, D-027) | next round                  |
| `waf-partial-down`  | with the flag on: DOWN on the Bangkok probe alone (503 + its recheck), Chat + email                                                                                                                                                       | ~1–2 min                    |
| `waf-partial-slow`  | with the flag on: PROBLEM · Slow on the 3rd slow BKK round ("p50 6.x s (BKK)"); back to `waf-partial` → RECOVERED "from 1 location". Staging has one site, so D-039's slow-location rule never applies there                              | Tier 1: ~3–4 min            |
| `defaced`           | PROBLEM · Keyword `Found “สล็อตออนไลน์”, “บาคาร่า” on / (BKK, SIN, TYO)` — the probes' shared list, no view suffix (S09c)                                                                                                                 | next round                  |
| `cloaked-ua`        | PROBLEM · Keyword `… on / (as Googlebot)` once the crawler has run; `crawler_checks` googlebot row `usable`, `forbidden` set                                                                                                              | next crawler run (≤ 30 min) |
| `cloaked-referer`   | PROBLEM · Redirect `/ → example.com · not in this site’s allowlist (from Google search)`                                                                                                                                                  | next crawler run            |
| `deep-spam`         | PROBLEM · Keyword `… (as Googlebot)` from the crawler's whole-body read; the probes' `keyword_forbidden` stays empty (256 KB sample)                                                                                                      | next crawler run            |
| `defaced-title`     | PROBLEM · Page change `/ · title “Test target” → “… \| Lucky Deals”` on the 3rd plain fetch (S09d); the Incident page's What changed shows Was / Now                                                                                      | 3rd crawler run (~1 h)      |
| `injected-script`   | PROBLEM · Page change `/ · new script domain evil-cdn.example` (S09d); Accept as new baseline (Admin) → `audit_log` `page_baseline.accept`, recovers on the next plain fetch                                                              | next crawler run            |

Start clean (`reset-test-incident.sql`): an incident left open by an earlier run swallows the page change as a relapse (S09d — INC-0041 did). It also puts the page baseline back to the newest clean plain fetch, so an Accept from an earlier run (which keeps evil-cdn.example) doesn't mute the next `injected-script` — run it with the target on `ok`. The page-change modes (S09d, D-046) open a PROBLEM only with `PAGE_CHANGE_ALERTS=on` on `dxt-monitor-staging` (a redeploy after setting it) and once the Test target's 14-day recording is over: backdate it with `update page_baselines set first_set_at = now() - interval '15 days' where monitor_id = (select id from monitors where url like '%dxt-test-target%' and is_primary)`. Back on `ok`, the next plain fetch matches and recovers it (after an accept: the fetch after the accept). Read `select view, usable, fingerprint->>'title', fingerprint->'scripts', checked_at from crawler_checks where view = 'plain' order by checked_at desc limit 3`.

The defacement modes (S09c, D-042) open a PROBLEM only with `DEFACEMENT_ALERTS=on` on `dxt-monitor-staging` (a redeploy after setting it); off, the engine summary logs `defacementHeld` instead. The crawler runs at :00 and :30; to skip the wait, press **Run** next to `/api/cron/crawler` on Vercel → `dxt-monitor-staging` → Settings → Cron Jobs (no secret needed; S09c run), or call it as Vercel Cron does — `curl -s -H "Authorization: Bearer $CRON_SECRET" https://monitor-staging.dxtspace.com/api/cron/crawler` (the staging secret, from Tao) — and read `select view, usable, status_code, forbidden, final_url, checked_at from crawler_checks order by checked_at desc limit 4`. Recovery on `ok` needs the next crawler run (a clean usable row replaces the bad one); `waf-partial` gives `usable = false` rows (no data) and no PROBLEM.

**The shared list is the table (S17 PR 3b, D-069).** The seed equals the code list, so a green run alone doesn't prove the table is read. To prove it:

- With `DEFACEMENT_ALERTS=on`, swap one of the two phrases `defaced` serves for text that can't match: `update forbidden_phrases set phrase = 'zz staging list check zz' where phrase = 'บาคาร่า' returning id`. An update keeps `id` and `created_at`, so the order holds.
- Set the mode to `defaced`. Expect `check_results.keyword_forbidden = {สล็อตออนไลน์}` from BKK, SIN and TYO, and the cause "Found “สล็อตออนไลน์” on / (BKK, SIN, TYO)" (INC-0073, 20 Nov).
- Put the phrase back by its `id`, confirm 36 rows in order, set `ok`, and run the reset.
- **Clean-up with the crawler (S17 PR 3c `/verify`).** A crawler row that holds a phrase keeps its PROBLEM until the next crawler run (at :00 and :30) fetches a clean page. That is the Remove copy, and it isn't a bug.
  - Set the mode back to `ok` before the next :00 or :30. A switch even a minute late leaves a row with the phrase for another 30 min (INC-0076).
  - Run `reset-test-incident.sql` only after a clean crawler row: `select view, forbidden, checked_at from crawler_checks where view <> 'plain' order by checked_at desc limit 2`. A reset before that leaves an incident that the crawler reopens.
- **Clean pages:** read `select view, url, length(body), checked_at, updated_at from crawler_clean_pages`. The crawler summary in the Vercel log counts `cleanPages: { written, moved, late }`: the first run after the db push writes, an unchanged page then only moves.
- **Order of a 3b-style deploy:** web first, where the log shows `forbidden_phrases_read_failed` with PGRST205 and the rounds still come from all three locations. Then the db push, a BKK round on the old agent, then `release.sh staging`.

Bangkok time: `node -e "console.log(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Bangkok', weekday: 'short', hour: '2-digit', minute: '2-digit' }))"`. In Git Bash on Windows `TZ=Asia/Bangkok date` prints UTC (S17 `/verify`, 19 Nov) — never plan a response-hours run from it.

Response hours (S17, D-069): change them on `/settings/organisation` with a note and put them back the same way afterwards (each save is an `organisation.response_hours` audit row). To see the engine follow them, set the Test target to Tier 2 (`update sites set tier = 2 where name = 'Test target'`), save hours that leave "now" outside, switch to `keyword-missing`: the PROBLEM's `problem` card and email are queued with `hold_until` = the new opening. Then mode `ok`, the reset script, tier 1, hours back.

Timeout timing (D-049, D-050, D-051): the staging Test target's timeout is 10 s, and BKK checks at about :01, TYO at :02, SIN at :46 (rechecks ~30 s after a failure). Flip the mode from a script (`until` the second hand, then the Edge Config PATCH above), never by hand.

| Run                                                                                    | Do                                                                                                                                                              | Expect                                                                                                                                                       |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Intermittent (D-050, Tier 1 as it is)                                                  | `timeout` from :54 to the next :54, `ok` for a minute, three times                                                                                              | blips at :01 each 2 min (`monitor_status.blips`), the 3rd opens PROBLEM · Intermittent from the 1st; holds through OK rounds; recovers 30 min after the last |
| Confirm (D-051): `update sites set tier = 2` on the Test target first, back to 1 after | failing: `timeout` from T−5 s to T+115 s (the confirm rechecks run to ~T+101) (T = a minute with minute % 3 = 0); passing: `timeout` T−5 s to T+55 s, then `ok` | failing: `confirm = true` rows from each location at T+60…T+106 and DOWN ~T+150 starting at the first timeout; passing: no incident, one blip                |

Relapse, flapping and auto-resolve (S04b, D-024), on one incident without a reset in between:

| Sequence                                              | Expect                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `error` → `ok` (2 rounds) → `error`                   | DOWN, RECOVERED, then DOWN AGAIN in the same thread (`down_again`), incident back to Unacked                 |
| `error` / `ok` once more after that                   | the 3rd change in 30 min: `is_flapping`; the next recovery queues `flap_summary` (held 15 min), no RECOVERED |
| leave it `ok` 15 min                                  | one RECOVERED summary in Chat + one owner email ("flapped ×n, down … in total")                              |
| fresh incident: `keyword-missing` → `ok` within 5 min | PROBLEM, then RECOVERED without a mention, "resolved automatically"; `incidents.auto_resolved`               |

A round that straddles the switch can mix outcomes (e.g. part challenged, part 500 → the browser decides).

**Client update (S11, D-052).** The track needs a client AM. Check the Test target's client first:

```sql
select c.name, c.is_internal, p.display_name, p.is_active
from sites s
join clients c on c.id = s.client_id
left join profiles p on p.id = c.am_user_id
where s.name = 'Test target';
```

- An internal client gets no track.
- With no active AM, the Admins (Tao) get the @mention, with `noAm`.

| Do                                                         | Expect                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `error` for 16 min (Tier 1)                                | At first failed check + 15:00, `incidents.client_update_due_at` is set. On the next engine tick (≤ 1 min), the thread gets `<users/…> CLIENT UPDATE DUE · Test target · DOWN 15 min · draft ready` and the AM gets a "Client update due" email (subject = the incident's). The timeline shows "Client update due — … @mentioned" at the due time. An ack before that changes nothing |
| `/incidents/<id>`                                          | The warning banner and the Client update card: Due, the TH / EN draft, Copy, Mark client updated, Not needed… The Resolve condition reads "Required — Tier 1 down 15 min · due HH:MM · not marked yet"                                                                                                                                                                               |
| Mark client updated with a note (or Not needed + a reason) | The card says Updated / Not needed with the note. `incident_events` gets `client_update_marked` / `client_update_not_needed`, and `audit_log` gets `incident.client_update`. Once it is `ok` 2 rounds and has a root cause, Resolve unlocks. The RECOVERED card says "Client update marked by … HH:MM."                                                                              |

```sql
select json_build_object(
  'inc', (select row_to_json(x) from (select number, state, client_update_required, client_update_due_at, client_updated_at, client_update_not_needed, client_update_note from incidents i join sites s on s.id = i.site_id where s.name = 'Test target' order by i.created_at desc limit 1) x),
  'msgs', (select json_agg(y) from (select n.channel, n.status, n.sent_at, n.context->>'noAm' no_am from notifications n join incidents i on i.id = n.incident_id join sites s on s.id = i.site_id where s.name = 'Test target' and n.template = 'client_update_due' order by n.created_at desc limit 4) y)
) j;
```

**Client status page (S21, D-084).** The page is public: open it signed out (a private window, or curl).

- **Set up:** the Test target's client must not be internal (`select c.name, c.is_internal, c.status_slug from sites s join clients c on c.id = s.client_id where s.name = 'Test target'`). Give it an address on `/settings/organisation` › Clients › Status page (one `client.update` audit row), then open `https://monitor-staging.dxtspace.com/status/<slug>`.
- **§12 rows:** `error` → Outage banner + "Outage" badge (~1–2 min); `keyword-missing` → PROBLEM in the app, but the page stays "All websites are operational" (internal); `slow` → "Degraded performance" on the 3rd slow round; a maintenance window on the site → "Planned maintenance in progress". Mode `ok` + `reset-test-incident.sql` after each. The reset resolves an open incident as a false alarm, so it leaves the page's history and its minutes leave the uptime (D-073 item 4): to keep a finished outage in Past incidents, resolve it on the Incident page with a real root cause instead (/verify 11 Dec, INC-0094).
- **Stale:** `update site_status set last_evaluated_at = now() - interval '6 minutes' where site_id = (select id from sites where name = 'Test target')` and reload within the minute (the next judged round writes it back): neutral "Live status temporarily unavailable", "No live data", nothing green. Never `staging:pause` for this: it takes the page down too.
- **Tier 2–3 timing:** set the Test target to Tier 2, then 3, and sample `select now() - last_evaluated_at from site_status …` over two intervals; the largest must stay under 5 min 45 s (Tier 2) and 7 min 45 s (Tier 3) or healthy sites would flicker stale. Back to Tier 1 after.
- **Rate limit:** from one machine, `for i in $(seq 1 62); do curl -s -o /dev/null -w "%{http_code} " https://monitor-staging.dxtspace.com/status/<slug>; done` → the 61st and 62nd are `429` (with `retry-after`). Start at the top of a minute (the window is a fixed minute) and keep any polling loop off that machine meanwhile: every poll counts against the same 60; `curl -sI …/status/<slug>` shows `cache-control` no-store. An unknown slug is `404`; a `POST` is `405` (`Allow: GET, HEAD`) and isn't counted.
- **Clean up:** take the address down in the same dialog ("Take down…"), so staging keeps no public page.

## 3. Observe

Typing into a field in the browser pane: read the field's value (`find` / `read_page`) before typing again. A screenshot can show a field empty after the first `type` landed (INC-0035, INC-0060, the S12b hand-check note: a doubled note was saved).

Below lg the phone top bar and the BottomNav slide away on any scroll down (an anchor jump too) and come back on the way up — intended (`headerHideOnScroll`, `hideOnScroll`), not a bug (S17 PR 3a `/verify`). With the pane hidden (`tabs_context`), layout numbers read in the page can be stale; trust screenshots.

- **Database** — the Supabase SQL editor of the staging project (browser pane, signed in by Tao): https://supabase.com/dashboard/project/ctxmmrhvrjbkpodpgkqd/sql/new. Find the editor with `find "Editor content"`, then select-all, type, `ctrl+Return`, `get_page_text`. Return one JSON value so the result isn't cut off, e.g.:

  ```sql
  select json_build_object(
    'site', (select row_to_json(x) from (select status, note, last_round_at from site_status st join sites s on s.id = st.site_id where s.name = 'Test target') x),
    'inc', (select json_agg(y) from (select number, state, severity, trigger, started_at, detected_at,
      (select json_agg(json_build_object('t', n.template, 'c', n.channel, 's', n.status, 'at', n.sent_at)) from notifications n where n.incident_id = i.id) msgs
      from incidents i join sites s on s.id = i.site_id where s.name = 'Test target' and i.created_at > now() - interval '10 min') y),
    'ms', (select json_agg(z) from (select status, trigger, cause, slow_rounds, last_round_at from monitor_status) z),
    'checks', (select json_agg(c) from (select location, checked_at, outcome, response_ms, keyword_missing from check_results where checked_at > now() - interval '3 min' order by checked_at desc limit 9) c)
  ) j;
  ```

  Delivery per attempt: `notification_attempts` (`ok`, `error`, `provider_message_id`). Verify jobs: `verification_jobs`.

- **Incident page** — https://monitor-staging.dxtspace.com/incidents/<id> in the browser pane (Tao's session): badge, "Detected" (PROBLEM) or "Confirmed down" (DOWN), cause, log.
- **Email** — Tao's inbox through the Gmail tools: `subject:("Test target" INC-00nn)`; one thread per incident.
- **Chat** — the staging Chat space is Tao's; `notification_attempts.provider_message_id` proves the post landed.

Sites screens (S05, D-025), as Tao in the browser pane on https://monitor-staging.dxtspace.com/sites:

| Do                                                                        | Expect                                                                                  |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Add site with a private URL (`http://10.0.0.5/`) → Save draft             | refused, "This address points inside a private network…", nothing saved                 |
| Add site → Test check on the test target                                  | SIN + TYO rows from the real probe code; BKK "Runs from BKK on the first round"         |
| Save draft with empty owners, then owners + credential → Start monitoring | Draft, then live; probes pick it up on the next round; one `audit_log` row per change   |
| Edit monitors → add a key page / a header → Save changes                  | "Saved — takes effect on the next round"; the next `check_results` include the key page |
| Edit site → Stop monitoring                                               | back to Draft; no new `check_results` for it                                            |

Since S16 PR 3 (14 Nov 2026) Tao and the fixture people (Staging Owner, Backup, CEO, AM, OnCall) have a Google Chat id on staging. They all share Tao's real id, so every @mention reaches Tao. Never repeat the digits (D-062 item 7). Start monitoring and Stop can be driven there now (two different owners with Chat ids, D-015); the local e2e `e2e/sites.spec.ts` covers them too.

Role changes on staging (S16 PR 4) email the fixture's own address, which goes through Resend. Read the delivery from `notification_attempts.provider_message_id` (`account_event_id` rows), and put the fixture's role back afterwards. On the production build, set form fields by typing (click the field first), not by `form_input`, which doesn't reach React state.

Incidents, notes and Resolve (S07, D-033), as Tao on https://monitor-staging.dxtspace.com/incidents — drive the Test target `error` → wait for DOWN → `ok` and wait two rounds (Needs root cause):

| Do                                                                          | Expect                                                                                                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open the incident while still down                                          | Resolve card "Resolve locked · 1 of 3 met — Test target is still down"; Resolve… disabled                                                               |
| Add note                                                                    | "Note by Tao" on the timeline at once; `notifications` row `template = 'note'`, Chat only, `hold_until` null; Chat thread `NOTE · Test target · Tao: …` |
| After two OK rounds: Resolve… → Unknown                                     | "Save, keep open"; incident stays Needs root cause                                                                                                      |
| Resolve… → a category + What happened → Resolve incident → Undo inside 10 s | "Posting to Chat and email in N s"; Undo → back to Needs root cause; every `resolved` row `cancelled`                                                   |
| Resolve again and wait                                                      | after 10 s `RESOLVED · Test target · by Tao HH:MM` in the thread, the RESOLVED email in the incident's email thread (`resolved` rows `sent`)            |
| `/incidents` (list) and the Overview                                        | the incident moves to Resolved & closed; the Overview's Next step "Add root cause" opened the Resolve dialog (`#resolve`) before it was resolved        |

```sql
select json_agg(x) from (select template, channel, status, hold_until, sent_at from notifications n join incidents i on i.id = n.incident_id join sites s on s.id = i.site_id where s.name = 'Test target' and n.created_at > now() - interval '30 min' order by n.created_at) x;
```

Maintenance messages (S09b, D-037, spec §24), as Tao on https://monitor-staging.dxtspace.com/maintenance with the Test target. Tao is an Admin, so his windows are approved on create (the Responder's request → Admins path is proved locally, D-007); with no Chat id on his profile, a mention shows as his plain name:

| Do                                                                                                      | Expect                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedule maintenance for later (1 h — the dialog offers 1 h, 4 h, 8 h, 24 h, 3 days) on the Test target | a new Space thread: `MAINTENANCE SCHEDULED · Test target · … (1 h) · “reason” · by Tao`; the owner / backup email (subject `Test target · Maintenance · <start>`) unless Tao is the only one (actor skipped)                                                                                               |
| Edit end, then cancel → **Undo** inside 10 s                                                            | toast "Posting to Chat and email in N s" with "Undo · N s"; after Undo the window is back, nothing more posts (the rows end `cancelled`, `error = 'Undone'`), the log says "Undone … — nothing was posted"                                                                                                 |
| Cancel again and wait                                                                                   | `MAINTENANCE CANCELLED · …` replies in the same thread ~12 s later                                                                                                                                                                                                                                         |
| Mute 1 h → mode `error` → DOWN (no card) → End now                                                      | `MUTED · …` line; at End now (after its 10 s) `MUTE ENDED EARLY · … · INC-00nn posted (DOWN since HH:MM)` and the DOWN card with "Held by a mute until HH:MM · escalation starts now"                                                                                                                      |
| Edit end → once the toast counts down, open another row or dialog (§24.12)                              | the toast turns "Posted to Chat and email." — **prove it in the DB, not the toast** (the same words show when the 10 s simply run out): the action's rows have `hold_until` = the moment you opened the dialog, well before created + 10 s, and the window's `undo_until` and last log `posts_at` equal it |

```sql
select json_agg(x) from (select n.template, n.channel, n.status, n.user_id is not null as to_person, n.hold_until, n.context->>'kind' kind, n.context->>'dm' dm, n.sent_at
  from notifications n join maintenance_windows w on w.id = n.maintenance_window_id join sites s on s.id = w.site_id
  where s.name = 'Test target' and n.created_at > now() - interval '1 hour' order by n.created_at) x;
```

Repeating series (S14 PR 2b, D-057, §32.10). Since PR 2c-2, drive it from /maintenance as Tao. Schedule maintenance or mute → the Test target → Repeat Weekly → a reason → **Schedule series**. Then on the Repeating series row, Cancel series… → **Undo** inside 10 s: the series is back and nothing posts. Cancel again and let it post. Without the UI (an older build), drive the RPCs from the staging SQL editor as Tao. In the editor, run `select set_config('request.jwt.claims', json_build_object('sub', '<Tao''s profile id>', 'role', 'authenticated')::text, true); set local role authenticated;` first, then `select public.create_maintenance_series(<Test target site id>, '{"freq":"weekly","days":[<tomorrow's ISO weekday>]}', '01:00', 60, current_date + 1, null, 'Series check');`. Then `select public.cancel_maintenance_series(<id>, 'Series check over');`. Since PR 2c-1 a cancel (and an approve, decline or withdraw) is held 10 s for its Undo: the line posts ~12 s later, or at once after `select public.post_series_action_now(<id>);`. Undo it inside the 10 s with `select public.undo_series_action(<id>);`: nothing posts. Once PR 2c-2 ships, drive all of it from /maintenance instead.

| Do                            | Expect                                                                                                                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create a weekly series as Tao | a new Space thread `ms-<id>`: `MAINTENANCE SCHEDULED · Test target · every <day> 01:00 → 02:00 (1 h) · from … · “Series check” · by Tao`; no email to Tao (the actor); one window row per day matched |
| Cancel it                     | `MAINTENANCE CANCELLED · Test target · series every <day> 01:00 → 02:00 · 1 not started cancelled (…) · “Series check over” · by Tao` in the same thread; no line in the window's own thread          |

The Responder → Admin path (REQUESTED, the reminders, NOT APPROVED) is proved locally: staging has one person (D-007).

```sql
select json_agg(x) from (select n.template, n.channel, n.status, n.thread_key, n.context->>'kind' kind, n.sent_at
  from notifications n where n.maintenance_series_id is not null and n.created_at > now() - interval '1 hour' order by n.created_at) x;
```

Escalation L0–L1 (S08, D-034). The Test target is Tier 1, so its ladder runs 24/7. L1 needs a backup with a Google Chat id: the test site's backup must be a second linked person, re-run `staging/test-target.sql` with one if needed. If Tao owns the site, L1 asks the backup alone, because Tao was already told at L0. Start clean (`reset-test-incident.sql`), drive `error`, and **don't acknowledge**:

| Do                                      | Expect                                                                                                                                                                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wait for DOWN                           | DOWN text line ends "· acknowledge by HH:MM or it escalates"; card rows "backup … (not notified yet)" and "Next · L1 at HH:MM if not acknowledged — <backup>, Tao"                                                                                  |
| Wait 15 min after "Confirmed down"      | `step_fired` event at +15 min; a Chat reply `<backup> ESCALATED · L1 · Test target DOWN 15 min, not acknowledged · please acknowledge · Tao FYI` (`provider_message_id` set); L1 emails to the backup (asked) and Tao (FYI); badge "Escalated · L1" |
| Wait to +30 min                         | `STILL DOWN · Test target · 30 min, not acknowledged · please acknowledge`, @mentioning the owner and the backup (Chat only)                                                                                                                        |
| Acknowledge                             | `ACKNOWLEDGED · Test target · by Tao HH:MM · L1 stopped`; no more reminders; a reminder still queued is `cancelled` (`Superseded: acknowledged first`)                                                                                              |
| `/escalation` as Tao (1440 / 820 / 390) | the editor from md (Edit L1, the save dialog with a note writes one `escalation.update` audit row); below md "View only on phones."                                                                                                                 |

```sql
select json_build_object(
  'inc', (select row_to_json(x) from (select number, state, escalation_level, detected_at, escalation_plan from incidents i join sites s on s.id = i.site_id where s.name = 'Test target' order by i.created_at desc limit 1) x),
  'steps', (select json_agg(e) from (select type, at, payload from incident_events e join incidents i on i.id = e.incident_id join sites s on s.id = i.site_id where s.name = 'Test target' and e.type = 'step_fired' and e.at > now() - interval '1 hour') e),
  'msgs', (select json_agg(n) from (select template, channel, status, sent_at, context->>'asFyi' as fyi from notifications n join incidents i on i.id = n.incident_id join sites s on s.id = i.site_id where s.name = 'Test target' and n.template in ('step_fired', 'reminder') and n.created_at > now() - interval '1 hour' order by n.created_at) n)
) j;
```

**Staging has one real person** (Tao, the only Admin) and nobody else can sign up (company domain + allowlist, D-007). For an L1 run Tao runs `supabase/staging/escalation-people.sql` (Claude can't: it inserts `auth.users` rows on a hosted project) — two fixture profiles, "Staging Owner" (no Chat id) and "Staging Backup" (Tao's own Chat id, **digits only**, so the @mention reaches Tao) as the Test target's owner and backup; its Undo puts Tao back. Then the DOWN card reads "acknowledge by HH:MM or it escalates" and "Next · L1 at HH:MM … — Staging Backup, Tao", L1 @mentions the backup with "Tao FYI", and the L1 emails go to Resend's test inbox (asked) and Tao (FYI) (S08 D-035 run, INC-0032). Without the fixtures L1 has nobody new: no "Next" row, `step_fired` with `"notified": []`, nothing posted, the state stays Unacked; STILL DOWN still lands at +30.

In the browser pane, click by `ref` (from `find` / `read_page`), not by screenshot coordinates: the pane resizes (a 1440 emulation falls back to 480 px), and coordinate clicks then miss or land elsewhere (S09b follow-up /verify). Wait until a held action's toast shows "Posting to …" before the next click — clicking while the action is still in flight tests nothing.

In the SQL editor, read the editor's text back before every `ctrl+Return` — `window.monaco.editor.getModels().map(m => m.getValue())` (the visible lines are virtualised): when the tab isn't fronted (`tabs_select` it first) or the pane's width changed, typed keys go nowhere and the **previous** query runs again (S08 run: the reset re-ran instead of a read).

Response hours (Tier 2–3 timers paused, PROBLEM held until 09:00) can't be driven on staging, because the clock can't move. The engine tests (`escalation.test.ts`, `response-hours.test.ts`) and pgTAP (`escalation.test.sql`) cover them.

On-call routing (S10 B1, D-048): outside response hours a Tier 1 DOWN pages the person on call, not the owner.

1. Run `staging/escalation-people-s10.sql` first, then `staging/oncall-routing-s10.sql`. The second one seeds "Staging OnCall", who has the backup fixture's Chat id (Tao's), and a one-person rotation.
2. Check `oncall_person_at(now())` in a **separate** query. Asked in the same statement as `oncall_extend_shifts` it reads null, because a stable function doesn't see the rows that statement made.
3. Drive it at night or at the weekend. In the daytime, set `organisation_settings.response_end` to a minute ago, then restore it.
4. Start clean, set the target to `error`, then read the query below. Expect:
   - `l0` is Staging OnCall, and the `incident.opened` audit row has its `l0_user_id`.
   - The DOWN Chat row is sent with a `provider_message_id`. The owner fixture has no Chat id, so a mention reaching Tao proves the on-call person was paged.
   - The card rows read "On call · Staging OnCall (Tier 1, outside response hours) — the person who acts" and "Owner · Staging Owner · not paged outside response hours".
   - The DOWN email is queued to Staging OnCall (D-047 grace).
   - Measured S10: INC-0051, confirmed 16:59:32Z, Chat 16:59:36Z.
5. Undo: the fixture file's last lines.

```sql
select json_build_object('inc', (select row_to_json(x) from (select i.number, i.state, i.detected_at,
    (select display_name from profiles where id = i.l0_user_id) l0
  from incidents i join sites s on s.id = i.site_id where s.name = 'Test target' order by i.created_at desc limit 1) x),
  'msgs', (select json_agg(json_build_object('t', n.template, 'c', n.channel, 'to', (select display_name from profiles where id = n.user_id),
    's', n.status, 'at', n.sent_at, 'pm', (select bool_or(a.provider_message_id is not null) from notification_attempts a where a.notification_id = n.id)) order by n.created_at)
  from notifications n where n.incident_id = (select i.id from incidents i join sites s on s.id = i.site_id where s.name = 'Test target' order by i.created_at desc limit 1))) j;
```

The SQL editor's "Potential issue detected" dialog appears for the fixture's deletes; confirm it on staging only.

The On-call page (S10 B2c, spec §27–28, D-048 item 12), as Tao on https://monitor-staging.dxtspace.com/oncall. Staging's rotation is Staging OnCall + Tao (Tao is the only Admin, so he approves even a request he was asked about — item 12.17):

| Do                                                                                                                                                                                                                            | Expect                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Edit rotation → move someone, Save                                                                                                                                                                                            | dialog closes, no refusal (the RPC runs through PostgREST with pg_safeupdate — retro 30 Oct); a `rotation_changed` Chat line |
| Request swap on your own future week (desktop Swap / phone Request swap)                                                                                                                                                      | the URL gets `?swap=<id>`; the side card "Waiting for Staging OnCall"; a `swap_requested` Chat line + email                  |
| Accept as Staging OnCall: SQL editor impersonation (`set_config('request.jwt.claims', '{"sub":"<fixture>","role":"authenticated"}', true)` + `set local role authenticated`, then `select respond_oncall_swap('<id>', true)`) | the card "Waiting for you", Approve on                                                                                       |
| Approve                                                                                                                                                                                                                       | both weeks' rows "Swapped · today HH:MM"; the card "The weeks have swapped …" with focus on it                               |
| Send test alert to me, then open `/oncall?test=<token>` from the Chat button on the phone                                                                                                                                     | "Test alert received on this phone at HH:MM"; the token leaves the address bar; the checklist ticks                          |
| Hand over… on the live row (Admin)                                                                                                                                                                                            | the dialog; after Hand over: the success alert, the row "Handed to …", the hero "COVERING …"                                 |
| 1440 / 820 / 390, light and dark                                                                                                                                                                                              | 1440: table + side card with no sideways scroll (e2e checks it); below lg: MOnCall cards, bottom nav On-call                 |
| Overview (md up)                                                                                                                                                                                                              | the On call card left of Maintenance & mutes                                                                                 |

Maintenance and mute (S09, D-036, spec §23), as Tao on https://monitor-staging.dxtspace.com — start clean (`reset-test-incident.sql`, target `ok`):

| Do                                                                   | Expect                                                                                                                                                                                |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Test target `error` → DOWN; Site detail → Schedule maintenance → Now | the guard "Test target is DOWN now (INC-…)…", Start now disabled; Mute instead → the mute sheet with "Mute stops new alerts only — INC-… keeps escalating until someone acknowledges" |
| Mute for 1 h with a reason                                           | Muted overlay on Sites / Site detail / Overview; Overview card "Test target — muted"; the incident keeps its ladder (L1 at +15, T09)                                                  |
| Back to `ok`, acknowledge / resolve; Mute again; then `error`        | DOWN opens with **no** Chat post (muted); End now on /maintenance → the DOWN card posts at once and L1 counts from then (`incidents.alerted_at`)                                      |
| /maintenance → Schedule maintenance or mute → Test target, Now, 1 h  | site status Maintenance; `error` → no incident; End now (or wait for the end) while still `error` → an incident opens, starting at the window's end                                   |
| Schedule a window 15 min ahead, then drive `error` before it starts  | at its start: Recent "Didn't start — site was DOWN (INC-…)"                                                                                                                           |
| /maintenance at 1440 / 820 / 390                                     | table from lg, row cards + sheet below lg; Admin Approve / Decline on a request (a Responder's request can't be made on one-person staging — the e2e `maintenance.spec.ts` covers it) |

```sql
select json_agg(w) from (select kind, starts_at, ends_at, approved_at, ended_at, cancelled_at, outcome, outcome_detail, log
  from maintenance_windows mw join sites s on s.id = mw.site_id where s.name = 'Test target' order by mw.created_at desc limit 5) w;
```

Turning the staging crons off and on (S12b, 4 Nov 2026; the dashboard's Settings → Cron Jobs does the same):

```bash
echo '{"enabled":false}' > "$TEMP/crons.json"   # {"enabled":true} to turn them back on
vercel api "/v1/projects/prj_WlfDfQ0sF9kWW1PtqVWYFINA2KSg/crons?teamId=team_KLEKhF6PuSAbJSmgDpyEXES4" --method PATCH --input "$TEMP/crons.json"
vercel api "/v9/projects/prj_WlfDfQ0sF9kWW1PtqVWYFINA2KSg?teamId=team_KLEKhF6PuSAbJSmgDpyEXES4"   # crons.disabledAt set = off
```

Monitor fault (S12a, D-053, test plan T02 / T04 / T11). Deploy first:

- the migration (`probe_activity`);
- the web app;
- `apps/vps-agent/deploy/release.sh staging`, which is when the agent reads `GOOGLE_CHAT_ALERTS_WEBHOOK_URL` and `HEALTHCHECKS_PING_URL_WATCHDOG` from `/etc/dxt-agent/staging.env`.

Each `staging:pause` makes the staging watchdog post one MONITOR FAULT after 3 min; that's expected. So does ageing the beat by hand to see the Overview banner: `update agent_heartbeats set last_seen_at = now() - interval '14 minutes' where name = 'engine-sweep'` holds only until the next cron sweep (~1 min), but the watchdog's next ingest GET sees it and posts to the staging Space (`/verify` 4 Nov 2026). Do it just after a minute's `:01`, or accept the one post. Before T04, wait until the journal shows a round with no `monitor_fault` line after the resume, or the fault from the pause is still "posted" and T04 posts nothing new.

| Run                  | Do                                                               | Expect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T02 one probe off    | `sudo systemctl stop dxt-agent@staging` for 5 min, then start it | No DOWN on any site. The probes check every monitor, so SIN + TYO decide. ~3 min after BKK's last beat: `system_alerts` `probe_location_missing` (`context.location = 'BKK'`) and one "PROBE MISSING" email per active Admin. Nothing in Chat. It clears once BKK beats again. Stopping the agent also stops the verifier: after 2 min `verifier_unavailable` opens too, so read only the PROBE MISSING email.                                                                                                                                                                                                                        |
| T04 / T11 engine off | Crons off (below; with Tao's OK), ~6 min, then on                | At +3 min the Healthchecks `engine` check goes down: its email to the Admins, and Chat from Healthchecks if configured. The VPS watchdog posts `<users/…> MONITOR FAULT · all sites · heartbeat missed since HH:MM · status unknown, hand-check Tier 1` once (journal: `monitor_fault` `posted`); the mention is the person on call (staging: none → no mention). The Overview shows the fault banner and "statuses as of". `/probes` shows the engine row Down. No PROBE MISSING email during it: SIN / TYO stop too (cron), so that's `probe_locations_low` instead. After Enable: the banner goes, and the watchdog posts nothing. |

By hand during the fault (S12b, D-053 item 5, D-055, spec §30), as Tao on the Test target, a Tier 1 client site. Deploy the `monitor_fault_hand_check` migration and the web app first; the agent doesn't change.

- **The hand check and Down — open incident** follow the sweep fault (crons off; the agent may run).
- **Escalate now and the reminder** need **no engine run of any kind**: `engine-run` ≥ 3 min old. With the agent up, a Bangkok batch runs the engine and the ladder every minute, so stop `dxt-agent@staging` as well.

| Run                            | Do                                                                                                                                                                                                                                                                                        | Expect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hand check (DW 1)              | Crons off ≥ 3 min → Overview → Hand check · Tier 1 → Loads OK, then Down — open incident with a note                                                                                                                                                                                      | Loads OK: "Checked OK · Tao HH:MM", `hand_checks` row, nothing sent. Down: a Manual (hand check) incident. Its `down` Chat row `sent` within seconds (`provider_message_id`), from the request, while the engine is stopped. Its L0 emails are held 5 min (D-047), sent by the next notifier run or an ack. The row reads "INC-00nn opened · Tao HH:MM".                                                                                                                                                                                                                                                                                                                                                                                      |
| Down again (D-055 item 7, §31) | With crons and the agent on: `error` → DOWN → `ok` → Needs root cause. Then crons off + `sudo systemctl stop dxt-agent@staging`, wait 3 min → Overview → the row reads "Open INC-00nn · Needs root cause" → Down again… → a note → Report down. Then start the agent and Enable the crons | Within seconds: the row "INC-00nn reported down · Tao HH:MM", status "Down · by hand HH:MM", buttons gone, focus on that line (`data-hand-line="reported"`); banner "… is DOWN — reported by hand at HH:MM"; `relapsed` (`manual`, `note`, `backSince`), `incidents.manual_at`, audit `incident.hand_down`, `down_again` Chat row `sent` with `provider_message_id`. The first engine run back writes one `engine_back` event, before any overdue step; the timeline reads "Status engine back — automatic escalation running again" / "Levels already sent won’t repeat. Next: L2 at HH:MM if still unacked." It recovers on the first full round after the restart (the round the agent restarts in can be held: run 5 Nov 2026, INC-0064). |
| Escalate now (DW 2)            | Also `sudo systemctl stop dxt-agent@staging` and wait 3 min → the incident → Escalate now · L1 → Send; then Send client-update reminder now                                                                                                                                               | `step_fired` L1 (actor Tao, `byHand`) and `ESCALATED · L1 … sent by hand by Tao` in the thread; `client_update_due` (`byHand`) with Staging AM @mentioned. Then start the agent and Enable the crons: no second `step_fired` L1 and no second `client_update_due`; L2 comes at its normal time if still unacked. The card reads "Automatic escalation is running again — levels already sent won't repeat."                                                                                                                                                                                                                                                                                                                                   |

```sql
select json_build_object(
  'beats', (select json_agg(b) from (select name, last_seen_at from agent_heartbeats order by name) b),
  'alerts', (select json_agg(a) from (select kind, context, opened_at, cleared_at from system_alerts where opened_at > now() - interval '30 min' order by opened_at) a),
  'mails', (select json_agg(n) from (select template, status, sent_at from notifications where system_alert_id is not null and created_at > now() - interval '30 min') n)
) j;
```

SSL & domain expiry (S13, D-066, D-067, spec §39), as Tao on https://monitor-staging.dxtspace.com/expiry.

- **The Test target's real row.** Its host is `*.vercel.app`, a hosting platform's subdomain, so it has a certificate and no domain half. The page reads "1 of 1 read", status OK, and Domain "—".
- **Showing the browser pane.** The page streams, and React reveals it on an animation frame, so keep the pane showing. A hidden pane stays on "Loading SSL and domains" (/verify 19 Nov).
- **Forcing a read:** press **Check now** (Admin or Responder). The meta's "last check" moves within about 1–2 s, and focus stays on the button. A second press within 60 s answers 429 "Checked less than a minute ago — try again shortly", and `x-vercel-id` reads `sin1`.
- **A PROBLEM from a fixture.** The engine reads `site_expiry`, so write a row on the Test target in the SQL editor, inside response hours (Mon–Fri 09:00–18:00):

  ```sql
  update site_expiry set ssl_expires_at = now() + interval '10 days', ssl_valid_from = now() - interval '80 days', ssl_read_at = now(), ssl_checked_at = now(), ssl_error = null
  where site_id = (select id from sites where name = 'Test target');
  ```

  - On the next round: PROBLEM `ssl`, "SSL certificate expires in 10 days (…)". For a domain fixture, an RDAP-shaped row with `domain_source = 'rdap'` (the check constraint wants the source with the date): PROBLEM `domain`.
  - Put it back with Check now, which re-reads the real certificate, and `reset-test-incident.sql`.
  - PR 2's run: INC-0067 and INC-0068, 18 Nov.

- **Back up, still SSL expiring (PR 4, spec §40.2, D-068).** With the SSL fixture's PROBLEM open, flip the target to `error` (DOWN in ~1–2 min: `incidents.down_from_expiry = true`), then back to `ok`. On the first OK round: one RECOVERED in Chat and email with `context.stillExpiry`, a `recovered` + `relapsed` event pair (`stillExpiry`), no `problem_again` row, the incident Unacked on `cause_trigger = 'ssl'` with `down_from_expiry = false`, `site_status.flip_ok = true`. The Incident timeline shows one line, "Back up · still SSL expiring". Finish before :00 — the hourly expiry read re-reads an open expiry site and puts the real certificate back (PR 4's run: INC-0069, 19 Nov 10:26–10:41).

- **A new cause restarts the PROBLEM ladder (S20c, D-067 as amended).** The run used INC-0092 on 9 Dec, from 15:32 to 16:31.
  1. On `/escalation`, set the PROBLEM policy's L1 to +15 min with a note, so a run fits in the hour. The incident keeps the plan it opened with, so do this first.
  2. Apply the SSL fixture after :00 and finish the restart before the next :00. The hourly expiry read puts the real certificate back; after the new cause that no longer matters.
  3. Wait for L1 (+15) to page the backup, and acknowledge.
  4. Set the mode to `keyword-missing`. Expect Unacked at L0, `ladder_restarted_at`, and the reply @mentioning the acker. The card reads "Restarted HH:MM on a new cause — earlier steps are in the timeline.", and L0 is "<acker> (acked earlier)".
  5. At restart + 15, expect L1 again under `problem:L1:r<restart>` with `l0Person`.
  6. To probe the one-restart rule, go back with `ok` (reapply the fixture), then use a **different** trigger such as `slow`. The same cause inside 30 min posts nothing, so it can't test the rule.
  7. Clean up in this order:
     - mode `ok`;
     - Check now, for the real certificate;
     - `reset-test-incident.sql`, which now also clears `monitor_status`;
     - L1 back to +60 with a note.

| Width            | Expect                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1440 (xl and up) | The table and the full How it alerts note with the organisation's hours. Check now on the right                                           |
| 1024 / 820       | Cards, two per row from md. The one-line How it alerts with More / Less. Check now full width below lg                                    |
| 390              | One card per row, KPIs 2 + 1. The phone bar's back link goes to Overview. On /sites, the "SSL & domains" row sits at the foot of the list |

Daily digest and weekly summary (S14, D-056). Needs on `dxt-monitor-staging`: `GOOGLE_CHAT_REPORTS_WEBHOOK_URL` (a staging Reports Space, Tao's) and `HEALTHCHECKS_PING_URL_REPORTS` (a staging check: cron `0 9 * * *` Asia/Bangkok, grace 5 min), then a redeploy.

| Do                                                                                                                   | Expect                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Press **Run** next to `/api/cron/reports` (Vercel → `dxt-monitor-staging` → Settings → Cron Jobs), or wait for 09:00 | one `reports` row (`daily`, today's Bangkok date); its Chat row `sent` with a `provider_message_id`; the card `Website status <day> 09:00 · n/n OK …` in the Reports Space (never the Alerts Space); the Healthchecks check green |
| Run it again                                                                                                         | nothing new (`queue_report` returns null; the summary says `already_queued`)                                                                                                                                                      |
| On a Monday, or run once with `now` faked in a local `test:int`                                                      | also `weekly`, the card `Website week …`, and the CEO email `DxT Monitor · Weekly summary · …` to each active stakeholder who manages no client                                                                                   |
| Skip a day: set the check's period short (e.g. 10 min, grace 1 min) and don't run it                                 | Healthchecks emails Tao that the check is down; put the schedule back after                                                                                                                                                       |

```sql
select json_build_object(
  'reports', (select json_agg(r) from (select kind, period_start, chat->>'text' as text, created_at from reports order by created_at desc limit 4) r),
  'rows', (select json_agg(n) from (select template, channel, status, sent_at, provider_message_id, error from notifications where report_id is not null order by created_at desc limit 6) n),
  'sweeps', (select count(*) from engine_sweep_minutes where minute > now() - interval '1 day')
) j;
```

- **Browser pane under width emulation** (`resize_window` 1440 / 820 / 390): clicks by coordinate can miss and screenshots can be stale or half-size (S06b `/verify`: "Acknowledge did nothing"). Check the control is on top with `document.elementFromPoint`, act with a DOM `.click()`, and read layout with `getBoundingClientRect`; screenshots at those widths come from Playwright locally (e2e helpers) or from the pane without emulation. A hidden (not fronted) tab pauses `requestAnimationFrame` and CSS transitions — front it before timing anything.

Uptime reports and the monthly PDF (S20, D-072, D-073), as Tao on https://monitor-staging.dxtspace.com/reports. Staging has one client ("DxT test") with one site, so every report is one page.

- **The draft:** `select month, generated_at, storage_path, figures->>'downMinutes' from client_reports` and the bucket object's size (`storage.objects`, bucket `client-reports`, `metadata->>'size'`). The cron (every 10 min) makes last month's draft from 06:00 on the 1st and re-makes it when the figures change — a client rename counts, so expect a new `generated_at` after one.
- **The route, in the page's console:** `fetch('/api/reports/<client id>/<YYYY-MM>')` → 200 `application/pdf`, `private, no-store`; a closed month's bytes equal the stored object's size. Bad month / unknown client / not a uuid → 404, POST → 405, `credentials: 'omit'` → a redirect to /login. Printed previews: 4 a minute per person, then 429 for the rest of that minute (so wait a minute before opening one in the viewer after a probe run).
- **Thai on Vercel:** rename the client to Thai for the check and back after (`update clients set name = … where id = …`) — the running head and the title must keep every tone mark (ติ้ง ตั๋ว น้ำ).
- **Reading the PDF in the pane:** add a fresh query and a viewer fragment so the viewer reloads and jumps — `…/2026-11?v=3#page=1&zoom=300,470,805` (zoom %, left and top in points from the page's top) — then scroll by small steps; a hash change alone doesn't reload it. Clicks inside the viewer don't reach it.
- **Widths:** 1280 is the narrowest table — read `wrap.scrollWidth - wrap.clientWidth` on `.aura-tbl-wrap` (must be 0), with a long client name too. Below xl: a card opens the sheet; Escape returns focus to the card. A hidden pane leaves the page on its skeleton until a screenshot fronts it.

Sending the monthly report (S20b, D-083). Real email goes out, so: staging only, and the only contact is Tao's test mailbox (staging DB only, never in the repo, never echoed). `REPORT_EMAIL_FROM` must be set on `dxt-monitor-staging` on the alert sender's domain (`notify.dxtspace.com`): `reports@dxtspace.com` was refused by Resend (HTTP 403, 10 Dec) and the row went "Send failed — try again". Without the variable the email row waits, then fails. Read delivery in Tao's inbox through the Gmail connector: the Resend MCP connected here is not the monitor's account.

- **Before:** the two S20b migrations were edited before the merge — a staging database that applied an earlier copy lacks the outcome trigger, so run `pnpm db:reset:staging` (asks) if `select 1 from pg_trigger where tgname = 'notifications_client_report_outcome'` is empty. Read `select c.name, c.report_delivery, c.report_auto_since, (select count(*) from client_report_contacts k where k.client_id = c.id) from clients c`, and DxT test's AM (`am_user_id` → `profiles.display_name`): that person is Cc'd and Reply-To on every email.
- **One month only:** the cron makes and auto-sends only the last complete month, and nothing refreshes an older stored draft, so everything runs on that month (on 10 Dec: November) — the page offers only it and the running month. Its manual Send and its automatic send both need it unsent: in between, run `supabase/staging/reset-client-report.sql` (set the month; it deletes the sends and their email rows, keeps the audit rows, unfreezes the report and empties its figures so the next drafts run prints a clean draft). Keep DxT test on "Draft, AM sends" until the automatic step — once it is automatic and backdated, the next 10-min cron sends by itself.
- **Contacts:** Settings › Organisation › Clients › DxT test › Edit report settings: delivery "Draft, AM sends", language, the one test address. Audit `client.report_settings`; no `client.update` row (the GUC keeps the row audit quiet).
- **Manual Send:** /reports, the last complete month whose incidents all have a root cause; Send with a Thai note. Expect: the toast; `client_reports.frozen_at`, `am_note`, `storage_path` `…/sent-<epoch>.pdf`; `client_report_sends` kind `manual` then `delivered_at` (set by the trigger with the email row's `sent`); audit `client_report.send`; the inbox (Gmail connector) shows the PDF attached, Cc the AM, subject in the client's language (check Reply-To with Show original). Open PDF (`/api/reports/<client>/<YYYY-MM>?v=2#page=1&zoom=160,0,600`) shows the note block. A Resend inside 10 min: "It was sent a few minutes ago — try again later." (409, nothing queued).
- **Resend:** wait 10 min (`too_soon` before that, unless the last send failed); the confirm says "second copy"; a second `delivered_at`; audit `client_report.resend`; the same file.
- **Order after the Resend:** the reset; blank one client-visible incident's root cause on that month (`update incidents set root_cause_category = 'unknown' where id = … and root_cause_category = '<was>'`, note what it was); wait for the next drafts run (:00, :10, …) to reprint.
- **Root-cause gate:** the row reads "Needs root cause", Send is disabled with "Can't send: an incident still needs a root cause."; a forced POST from the page's console → 409 with those words, nothing written.
- **Automatic:** set DxT test to "Sent monthly" (the dialog says it starts from the next month), then backdate by SQL so the month counts (`update clients set report_auto_since = '<month start, Bangkok>' …`; only months that close after it go). The next drafts run logs `held: 1` (Vercel CLI `logs --project dxt-monitor-staging --json`, path `/api/cron/report-drafts`) and the row reads "Held — sends once root causes are in". Restore the root cause: the next run refreshes the draft and sends it — a `client_report_sends` row kind `auto`, audit `client_report.auto_send` (null actor), the email ~15 s later; the run after only compares it (`frozen: 1`). A failed automatic send is not retried by the cron: the row reads "Send failed — try again" and someone sends it by hand.
- **UI-only cases (no email wanted):** the Send dialog and sheet open only with a contact. Use Resend's test sink `delivered@resend.dev` (it reaches nobody), never press Send report, and remove the contact after. The confirm's To line shows it, and `client_report_sends` stays empty. Say so in the `/verify` line rather than "don't add a contact" (S20b `/verify`, 10 Dec).
- **Switches:** Monthly client report off → the page says reports are switched off, the cron makes no new draft and sends nothing; a made draft still refreshes. Back on after.
- **After:** delivery back to "Draft, AM sends", the contact removed, `report_auto_since` null; then the reset to `main` and `pnpm staging:pause`.

## 4. Reset between runs

A new problem on an incident that is still open (Monitoring / Needs root cause) is a relapse into it (S04b), not a new incident. For a clean start — a fresh DOWN or PROBLEM card — run `supabase/staging/reset-test-incident.sql` in the SQL editor first, and leave the target on `ok` at the end.
