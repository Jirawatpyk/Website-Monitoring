import 'server-only';
import type { DbClient } from '@dxt/db';
import { incidentLadderClock, ladderDue, problemHoldUntil } from '@dxt/engine';
import {
  escalationPlanSchema,
  type IncidentState,
  type ResponseHours,
  type Severity,
  type Tier,
} from '@dxt/shared';
import { loadDropEvents } from './drops';

interface LadderRow {
  id: string;
  state: string;
  severity: string;
  episode_severity: string | null;
  started_at: string;
  resolved_at: string | null;
  detected_at: string;
  alerted_at: string | null;
  escalation_level: number;
  escalation_plan: unknown;
  ladder_restarted_at?: string | null;
}

/**
 * The escalation ladder's tick (S08, D-034), once per engine run after the sites are judged: every
 * incident waiting for an ack (or acknowledged, for the Tier 1 FYI step — S10) that opened with a
 * plan gets its next level and its latest reminder
 * when their time has come (`ladderDue`). The SQL functions are guarded — state, level, a first alert
 * out, one reminder per due time — so overlapping runs (the cron, a probe's recheck, Ingest) send each
 * message once. One incident's failure doesn't hold the others back; the run reports it at the end.
 * Returns how many calls queued messages (for inline delivery) and the incidents that failed.
 */
export async function escalationTick(
  db: DbClient,
  now: Date,
  hours: ResponseHours,
): Promise<{ queued: number; failed: string[] }> {
  const read = (restart: boolean) =>
    db
      .from('incidents')
      .select(
        `id, state, severity, episode_severity, started_at, resolved_at, detected_at, alerted_at, escalation_level, escalation_plan${restart ? ', ladder_restarted_at' : ''}`,
      )
      // Acknowledged too, but only Tier 1 DOWN: its FYI step still goes while the site is down (S10,
      // spec §14.1); no other plan fires anything after an ack.
      .or(
        'state.in.(unacked,escalated),and(state.eq.acknowledged,severity.eq.down,escalation_plan->>tier.eq.1)',
      )
      .not('escalation_plan', 'is', null)
      .overrideTypes<LadderRow[], { merge: false }>();
  // S20c: the restart of a PROBLEM ladder (D-067). A deploy runs before migrate-production adds the
  // column (42703): read without it — no incident has restarted yet — so nothing stops escalating.
  let { data, error } = await read(true);
  if (error?.code === '42703') ({ data, error } = await read(false));
  if (error || !data) throw new Error(`incidents: ${error?.message ?? 'no rows'}`);

  // The drops of every waiting incident: the clock counts only the minutes it was down (D-058).
  const events = await loadDropEvents(
    db,
    data.filter((i) => i.escalation_plan != null).map((i) => i.id),
  );

  let queued = 0;
  const failed: string[] = [];
  for (const inc of data) {
    if (inc.escalation_plan == null) continue; // opened before S08: no ladder
    // D-023: the home page is back and only a key page fails — the DOWN ladder waits; the PROBLEM
    // AGAIN reply told whoever acts now (D-034).
    if (inc.severity === 'down' && inc.episode_severity === 'problem') continue;
    const plan = escalationPlanSchema.safeParse(inc.escalation_plan);
    if (!plan.success) {
      console.error(JSON.stringify({ event: 'escalation_plan_invalid', incident: inc.id }));
      continue;
    }
    try {
      // Confirmed down — or when a mute that silenced it was over and its first alert went (D-036) —
      // then only the minutes it was down: a recovery pauses the clock, a relapse resumes it (D-058).
      const clock = incidentLadderClock(
        { ...inc, severity: inc.severity as Severity },
        events.filter((e) => e.incident_id === inc.id),
        plan.data,
        hours,
      );
      queued += await tick(db, inc.id, clock.carriedWallMin, {
        plan: plan.data,
        detectedAt: clock.detectedAt,
        carriedMin: clock.carriedMin,
        upSince: clock.upSince,
        level: inc.escalation_level,
        state: inc.state as IncidentState,
        hours,
        now,
      });
    } catch (err) {
      failed.push(`${inc.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { queued, failed };
}

async function tick(
  db: DbClient,
  incidentId: string,
  carriedWallMin: number,
  input: Parameters<typeof ladderDue>[0],
): Promise<number> {
  const due = ladderDue(input);
  // How long it has gone unacknowledged since the owner was told: a DOWN at confirm ("11 h" after a
  // night — L0 posted at 22:14), a Tier 2–3 PROBLEM held overnight at the opening ("60 min" at 10:00,
  // not "11 h 46 min"; message-check round 2 asked for response-hours minutes — D-034 keeps the wall
  // clock so a DOWN from the night stays honest). After a relapse: this drop since its confirm plus the
  // earlier drops' minutes, never the days the site was up in between (D-058).
  const toldAt =
    input.plan.severity === 'problem'
      ? (problemHoldUntil(input.plan.tier as Tier, input.detectedAt, input.hours) ?? input.detectedAt)
      : input.detectedAt;
  const elapsedMin = Math.max(
    0,
    Math.floor(carriedWallMin + (input.now.getTime() - toldAt.getTime()) / 60_000),
  );
  let queued = 0;
  if (due.step) {
    const fired = await db.rpc('engine_fire_step', {
      p_incident_id: incidentId,
      p_level: due.step.level,
      p_due_at: due.step.dueAt.toISOString(),
      p_context: { elapsedMin },
    });
    if (fired.error) throw new Error(`engine_fire_step: ${fired.error.message}`);
    if (fired.data) queued += 1;
  }
  if (due.reminder) {
    const reminded = await db.rpc('engine_remind', {
      p_incident_id: incidentId,
      p_due_at: due.reminder.dueAt.toISOString(),
      p_context: { elapsedMin, afterMin: due.reminder.afterMin },
    });
    if (reminded.error) throw new Error(`engine_remind: ${reminded.error.message}`);
    if (reminded.data) queued += 1;
  }
  return queued;
}
