# Escalation (`/escalation`)

Decisions: D-034, D-048, D-078, spec §22, §43. SQL: `supabase/docs/escalation-oncall.md`. The runner's tick: `src/server/CLAUDE.md` → The ladder.

- **Boards:** Escalation for an Admin from md; MEscalation, view only, on phones and for every other role.
- **`model.ts`** holds the guardrails the page and `save_escalation_policies` share — change both together: L0 pinned, ≥ +15 min, later than the step before, a channel and a person, a DOWN policy needs a step after L0, L0–L3, the CEO and Management only on Tier 1 DOWN from L2, voice locked, the Tier 1 FYI step can't be removed or moved, move arrows keep each level's delay. It also holds the diff and the unsaved bar (`UnsavedBar` in `src/components/`).
- **`preview.ts`** resolves the tokens per site and the "nobody acknowledges" timeline through `scheduleOf` from `@dxt/engine`.
- **The timer line** follows the stored response hours (`features/organisation`).
