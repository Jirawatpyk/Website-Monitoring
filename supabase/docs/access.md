# Access, users and sessions

## Sign-up

- **The gate:** the `before_user_created` hook (D-007). The domain must be in `private.allowed_email_domains` **and** the exact lower-cased address in `private.allowed_emails (email, role)`; with no row, nobody can sign up. The first sign-in creates `profiles` with the allowlisted role (`private.handle_new_user`).
- **The allowlist per environment:** Admins edit it with `access/allowlist.template.sql` (placeholders only — real addresses are inserted in each database and never committed), or from the app with `invite_user` below. `private.allowed_emails` is keyed by the address and has no `id` / `updated_at`: a private lookup.
- **Google only** (`private.is_trusted_sign_up`): the hook refuses, and `handle_new_user` gives no profile to, any other provider — except the reserved `.test` domain used by the local seed and tests. Keep each hosted project's Email provider off anyway.
- **Hosted projects** also need Auth → Hooks → `before_user_created` → `public.hook_before_user_created`, and the Google provider on; `config.toml` covers only the local stack.
- **A refused sign-up** writes `signin.refused` (the company address, or the domain only).
- **"2-step"** is Google Workspace 2-Step Verification, enforced by Workspace (D-007) — not Supabase MFA, and the app never reads or enforces it.

## Changing people (D-062)

- Signed-in sessions can't UPDATE `profiles`: people change only through these audited security definer functions.
- `invite_user` writes an allowlist row; a deactivated address comes back with the role. `revoke_invite` removes one.
- `change_user_role` / `deactivate_user` never act on yourself. In order:
  1. `private.lock_people`: checks the Admin, then takes the `user_access` lock, then the on-call lock (`p_oncall` false skips it), before touching any row. Keep that order.
  2. `private.account_holdings` reads what the person holds.
  3. `private.user_reassign` applies the dialog's picks: owners / backups per site, AM, the live and later shifts through `hand_over_oncall_shift`, out of the rotation with the shifts' `slot` renumbered, open swaps closed.
  4. `private.assert_user_free` refuses `needs_reassign` (detail = the places) or `last_admin`.
  5. `private.account_event` last (below).
- Deactivating also deletes the allowlist row, bans the auth user and deletes `auth.sessions`.
- `set_chat_user_id`: the person or an Admin; digits only (`profiles_google_chat_user_id_digits`, `not valid` on old rows); one person per id; not cleared while owning a live site or while Management. Chat ids per environment: `access/chat-ids.template.sql`.
- `sites_guard_owners` share-locks the owners' profiles, so an owner can't be deactivated under a site being saved.

## Sessions

- Reads: `list_sessions`, `pending_invites`. Sign-out: `sign_out_user_everywhere` / `sign_out_my_other_devices` / `sign_out_my_device` delete `auth.sessions`; refresh tokens cascade.
- `private.session_alive()` is false once the token's session is gone: `my_access()` then reads `ended`, so the app refuses at once, and so does every function that goes through `private.require_admin`. Functions that check only `current_app_role()` or a `can_*` helper (sites, escalation, maintenance, on-call, baselines, incidents) still take a direct API call until the token expires (1 h). A new Admin function uses `require_admin`.

## Management tag (D-078)

- `profiles.is_management`: only an active Admin (CHECK `profiles_management_admin`). Set only through `set_management(user, on, note)`: Admin, `private.lock_people`, a note ≤ 500, one `user.management` audit row, an `account_events` row of kind `management_set` / `management_removed` and its `account_email`.
- A role change away from Admin or a deactivation clears it (trigger `profiles_management_follows`, its own `user.management` audit row with the reason).
- `private.assert_management_left` refuses removing, demoting or deactivating the last Management person while a policy step or an open incident's frozen plan names the token (`last_management`).
- Who the `management` token pages: `docs/escalation-oncall.md`.

## Weekly summary recipient (D-080)

- `profiles.gets_weekly_summary` adds a person to the weekly summary email (the CEO rule stays). Written only by `set_weekly_summary(user, on, note)`: Admin, `private.lock_people`, a note ≤ 500, an active person of any role, one `user.weekly_summary` audit row.
- A deactivation clears it (trigger `profiles_weekly_summary_follows`, its own audit row with the reason). The escalation `ceo` token never reads it.

## Account events and their email (spec §34, D-062 item 13)

- `account_events`: one per role change, deactivation or Management change. Append-only like `audit_log`, with update / delete revoked from the service role too; only the service role reads it, there is no staff policy.
- `private.account_event` freezes the actor, the places that moved and their new holders (read after the reassignment; a live shift's rest is the row handed over at `now()`), and the other Admins on a promotion. It queues one `account_email` row, to the person only.
- `left_management` is frozen too (the person was Management and isn't an Admin after the change), so the role-change email says "You also left Management."
