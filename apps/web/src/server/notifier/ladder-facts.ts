import 'server-only';
import {
  incidentLadderClock,
  isInsideHours,
  ladderClockStart,
  nextOpening,
  problemHoldUntil,
  scheduleOf,
} from '@dxt/engine';
import type { ChatPerson, LadderFacts, LadderStopped } from '@dxt/notifier';
import {
  escalationPlanSchema,
  formatDuration,
  formatDay,
  formatTime,
  isSameBangkokDay,
  TIER_CONFIG,
  type EscalationPlan,
  type EscalationTarget,
  type ResponseHours,
  type Tier,
} from '@dxt/shared';
import { contextOf, l0IsOnCall, l0Of, type IncidentFacts, type Owner } from './facts';

/**
 * The ladder's words for a message (S08, D-034), from the plan the incident opened with: the next
 * level and who it asks / tells FYI, the timers paused outside response hours, what an ack stopped,
 * and the people a step or reminder named by id. Mirrors the SQL rules (`engine_fire_step`): a step's
 * tokens minus anyone already told (L0 = the owner); an Admin named next to someone else is FYI.
 */

/** What a fired step is (S10; D-078 adds `management`, the Tier 1 L2 ask to Management). */
export type StepKind = 'ask' | 'ceo' | 'management' | 'fyi' | 'reminder';

const planOf = (i: IncidentFacts) => {
  const p = escalationPlanSchema.safeParse(i.escalation_plan);
  return p.success ? p.data : null;
};

const ROLE: Record<EscalationTarget, string> = {
  owner: 'owner',
  backup: 'backup',
  admins: 'Admin',
  management: 'Management',
  site_am: 'account manager',
  ceo: 'CEO',
};

/** The people a token names for this incident's site. */
function peopleOf(i: IncidentFacts, token: EscalationTarget): Owner[] {
  switch (token) {
    case 'owner': {
      const l0 = l0Of(i);
      return l0 ? [l0] : [];
    }
    case 'backup':
      return i.sites.backup ? [i.sites.backup] : [];
    case 'site_am':
      return i.sites.client?.am ? [i.sites.client.am] : [];
    case 'admins':
      return i.ladder?.admins ?? [];
    case 'management':
      return i.ladder?.management ?? [];
    case 'ceo':
      return i.ladder?.ceo ?? [];
  }
}

/** Everyone L0 names, owner / on-call first, then anyone the L0 pencil adds (no plan: the owner). */
export function l0PersonsOf(i: IncidentFacts): Owner[] {
  const targets = planOf(i)?.steps.find((s) => s.level === 0)?.targets ?? ['owner'];
  const ordered = [...targets].sort((a, b) => Number(b === 'owner') - Number(a === 'owner'));
  const byId = new Map<string, Owner>();
  for (const p of ordered.flatMap((t) => peopleOf(i, t))) if (!byId.has(p.id)) byId.set(p.id, p);
  return [...byId.values()];
}

export const l0PeopleOf = (i: IncidentFacts): string[] => l0PersonsOf(i).map((p) => p.id);

/** Who a step asks and tells FYI, minus those already told (L0's people). */
function stepPeople(i: IncidentFacts, level: number) {
  const plan = planOf(i);
  const step = plan?.steps.find((s) => s.level === level);
  if (!plan || !step) return null;
  const told = new Set(
    plan.steps
      .filter((s) => s.level < level)
      .flatMap((s) => s.targets.flatMap((t) => peopleOf(i, t).map((p) => p.id))),
  );
  const seen = new Set<string>();
  const named = step.targets.flatMap((token) =>
    peopleOf(i, token)
      .filter((p) => !told.has(p.id) && !seen.has(p.id) && seen.add(p.id))
      .map((p) => ({ ...p, token })),
  );
  const others = named.some((p) => p.token !== 'admins');
  return {
    delayMin: step.delayMin,
    ask: named.filter((p) => !(others && p.token === 'admins')),
    fyi: named.filter((p) => others && p.token === 'admins'),
  };
}

const alwaysOn = (tier: number) => TIER_CONFIG[tier as Tier]?.alwaysOn ?? false;

/** The first card's ladder: the next level (when, who) and the paused timers (Tier 2–3 outside hours). */
export function ladderFactsOf(i: IncidentFacts, at: Date): LadderFacts | null {
  const plan = planOf(i);
  const hours = i.ladder?.hours;
  // A card sent after the incident moved on (acknowledged, recovered) promises nothing.
  if (!plan || !hours || !['unacked', 'escalated'].includes(i.state)) return null;
  const level = (i.escalation_level ?? 0) + 1;
  const due = scheduleOf({ plan, ...ladderClock(i, plan, hours), hours }).find((s) => s.level === level);
  const people = stepPeople(i, level);
  const paused = !alwaysOn(plan.tier) && !isInsideHours(at, hours) ? nextOpening(at, hours) : null;
  return {
    next:
      due && people && people.ask.length + people.fyi.length > 0
        ? {
            level,
            at: due.dueAt,
            ask: people.ask.map((p) => p.display_name),
            fyi: people.fyi.map((p) => p.display_name),
          }
        : null,
    pausedUntil: paused,
  };
}

/** What the ack stopped: only for an incident with a ladder. */
export function stoppedOf(i: IncidentFacts, ctx: Record<string, unknown>): LadderStopped | null {
  const plan = planOf(i);
  if (!plan) return null;
  const fyiStep = plan.steps.find((s) => s.fyi);
  const hours = i.ladder?.hours;
  const fyiAt =
    fyiStep && hours
      ? scheduleOf({ plan, ...ladderClock(i, plan, hours), hours }).find((s) => s.level === fyiStep.level)
          ?.dueAt
      : undefined;
  const ackedAt = typeof ctx.ackedAt === 'string' ? new Date(ctx.ackedAt) : null;
  const fired = typeof ctx.escalationLevel === 'number' ? ctx.escalationLevel : 0;
  return {
    severity: plan.severity,
    backup: i.sites.backup?.display_name ?? null,
    l1Fired: fired >= 1,
    reminderMin: plan.reminderMin,
    // §14.1: "Acknowledge stops L1 and L2" — every level but the FYI.
    stopsThrough: Math.max(1, ...plan.steps.filter((s) => !s.fyi).map((s) => s.level)),
    firedLevel: fired,
    // D-078: the last level an ack stops, by who it would have gone to — "L2 (Management)"
    stopsWho: plan.steps
      .find((s) => !s.fyi && s.level === Math.max(...plan.steps.filter((x) => !x.fyi).map((x) => x.level)))
      ?.targets.includes('management')
      ? 'Management'
      : null,
    site: i.sites.name,
    // Promised only while it's still ahead of the ack (engine review L2).
    fyi:
      fyiStep && fyiAt && (!ackedAt || fyiAt > ackedAt)
        ? {
            level: fyiStep.level,
            at: fyiAt,
            who: fyiStep.targets.flatMap((t) => tokenWords(i, t)).join(' + '),
          }
        : null,
  };
}

/** The roles a token is named by in a message: "CEO + Bua". */
const tokenWords = (i: IncidentFacts, token: EscalationTarget) =>
  token === 'ceo' ? ['CEO'] : peopleOf(i, token).map((p) => p.display_name);

/**
 * What a fired step is and the words around it (S10, D-048): `kind` (the SQL's `fyiStep` / `reminder`;
 * a step naming the CEO is the L2 page), the level after it if nobody acknowledges ("· CEO at 10:18"),
 * everyone told before it ("Arm, Ploy, Tao informed"), who acknowledged (the FYI), and whether the step
 * carries the voice call that stays off.
 */
/**
 * The client-update AM in "Already told" (EmailAlert L2: "Bua (client update) 10:03"): the track fired
 * (`client_update_due_at`) no later than this step, with an AM who isn't this step's own reader. A
 * `noAm` track told the Admins, who are named by their own steps already.
 */
function clientUpdateTold(
  i: IncidentFacts,
  own: ReadonlySet<string>,
  sentOn: Date | null,
  toldWhen: (at: Date) => string,
): string[] {
  const due = i.client_update_due_at ? new Date(i.client_update_due_at) : null;
  const am = i.sites.client?.am?.display_name;
  if (!due || !am || own.has(am) || (sentOn && due > sentOn)) return [];
  return [`${am} (client update) ${toldWhen(due)}`];
}

export function stepFactsOf(i: IncidentFacts, context: unknown) {
  const ctx = contextOf(context as never);
  const plan = planOf(i);
  const level = typeof ctx.level === 'number' ? ctx.level : 1;
  const step = plan?.steps.find((s) => s.level === level);
  const kind: StepKind =
    ctx.fyiStep === true
      ? 'fyi'
      : ctx.reminder === true
        ? 'reminder'
        : step?.targets.includes('management')
          ? 'management'
          : step?.targets.includes('ceo')
            ? 'ceo'
            : 'ask';
  const hours = i.ladder?.hours;
  const after = plan?.steps.find((s) => s.level === level + 1);
  const afterAt =
    plan && after && hours
      ? scheduleOf({ plan, ...ladderClock(i, plan, hours), hours }).find((s) => s.level === after.level)
          ?.dueAt
      : undefined;
  // Everyone told before this step, minus this step's own people (the CEO isn't "informed" in the
  // FYI the CEO receives — message-check 8), each with the role the EmailAlert L2 lede names.
  const own = new Set(step?.targets.flatMap((t) => tokenWords(i, t)) ?? []);
  const earlier = (plan?.steps ?? []).filter((s) => s.level < level && !s.fyi);
  const told = new Map<string, string>();
  for (const s of earlier)
    for (const t of s.targets)
      for (const name of tokenWords(i, t))
        if (!own.has(name) && !told.has(name))
          told.set(
            name,
            t === 'owner'
              ? `${name} (${l0IsOnCall(i) ? 'on call' : 'owner'})`
              : t === 'backup'
                ? `${name} (backup)`
                : name,
          );
  const informed = [...told.keys()];
  const toldAt = plan && hours ? toldTimesOf(i, plan, hours) : new Map<number, Date>();
  // A level told on an earlier day (a relapse, D-058) carries its day: "Arm Mon 2 Nov 10:00".
  const sentOn = typeof ctx.dueAt === 'string' ? new Date(ctx.dueAt) : null;
  const toldWhen = (at: Date) =>
    !sentOn || isSameBangkokDay(at, sentOn)
      ? formatTime(at)
      : `${formatDay(at, { weekday: true })} ${formatTime(at)}`;
  // "Arm 09:48 · Ploy + Tao 10:03" (EmailAlert L2 "Already told").
  const alreadyTold = earlier
    .map((s) => {
      const names = [...new Set(s.targets.flatMap((t) => tokenWords(i, t)))].filter((n) => !own.has(n));
      const at = toldAt.get(s.level);
      return names.length && at ? `${names.join(' + ')} ${toldWhen(at)}` : null;
    })
    .filter((x): x is string => !!x)
    // EmailAlert L2: "… · Bua (client update) 10:03" — the AM the client-update track @mentioned
    // before this step (S11, D-052); not when the AM is this step's own reader.
    .concat(clientUpdateTold(i, own, sentOn, toldWhen))
    .join(' · ');
  const ackedAt = typeof ctx.ackedAt === 'string' ? new Date(ctx.ackedAt) : null;
  const stopsThrough = Math.max(1, ...(plan?.steps ?? []).filter((s) => !s.fyi).map((s) => s.level));
  // A next level that only reminds people already told (Tier 2–3 L2 → the Admin) isn't an escalation
  // to announce: "· CEO at 10:18" is Tier 1's.
  const afterPeople = after ? stepPeople(i, after.level) : null;
  const afterIsNew = !!afterPeople && afterPeople.ask.length + afterPeople.fyi.length > 0;
  return {
    kind,
    next:
      kind === 'ask' && after && afterAt && afterIsNew
        ? {
            who: after.targets.includes('management')
              ? 'Management'
              : after.targets.flatMap((t) => tokenWords(i, t)).join(' + '),
            at: afterAt,
          }
        : null,
    // "L3 (CEO + Bua, no call) at 10:48" on the CEO's L2 email; "L3 FYI (CEO + Bua, no call) at 10:48"
    // on Management's (§43.11).
    nextStep:
      kind === 'management' && after && afterAt
        ? `L${after.level}${after.fyi ? ' FYI' : ''} (${after.targets.flatMap((t) => tokenWords(i, t)).join(' + ')}${after.fyi ? ', no call' : ''}) at ${formatTime(afterAt)}`
        : kind === 'ceo' && after && afterAt
          ? `L${after.level} (${after.targets.flatMap((t) => tokenWords(i, t)).join(' + ')}${after.fyi ? ', no call' : ''}) at ${formatTime(afterAt)}`
          : null,
    informed,
    informedRoles: [...told.values()],
    fyiNext:
      kind === 'management' && after?.fyi && afterAt
        ? { who: after.targets.flatMap((t) => tokenWords(i, t)).join(' + '), at: afterAt }
        : null,
    alreadyTold: alreadyTold || null,
    // EmailAlert L1 (D-078): the Management step next, by name.
    managementNext:
      kind === 'ask' &&
      after &&
      afterAt &&
      afterIsNew &&
      after.targets.includes('management') &&
      i.ladder?.management?.length
        ? { names: i.ladder.management.map((p) => p.display_name), at: afterAt }
        : null,
    // "Open it to see the latest, or call Tao." — the Admin the CEO can ring.
    admin: i.ladder?.admins[0]?.display_name ?? i.ladder?.management?.[0]?.display_name ?? null,
    acked: typeof ctx.ackedBy === 'string' && ackedAt ? { by: ctx.ackedBy, at: ackedAt } : null,
    stopped: stopsThrough > 1 ? `L1–L${stopsThrough} stopped` : 'L1 stopped',
    voiceConfigured: step?.channels.includes('voice') ?? false,
  };
}

/**
 * Where the ladder's clock starts: Confirmed down, the late alert after a mute (D-036), or where a new
 * cause restarted the PROBLEM ladder (S20c, D-067).
 */
function clockOf(i: IncidentFacts): Date {
  return ladderClockStart({
    detectedAt: new Date(i.detected_at),
    alertedAt: i.alerted_at ? new Date(i.alerted_at) : null,
    restartedAt: i.ladder_restarted_at ? new Date(i.ladder_restarted_at) : null,
  });
}

/**
 * S20c: a `step_fired` of the incident's current ladder — the one its `restart` names (null before any
 * restart). The steps before a restart told people about another cause (D-067).
 */
export function ofCurrentLadder(restartedAt: string | null | undefined, payload: unknown): boolean {
  const r = (payload as { restart?: unknown } | null)?.restart;
  const stepRestart = typeof r === 'string' ? Date.parse(r) : null;
  const current = restartedAt ? Date.parse(restartedAt) : null;
  return stepRestart === current;
}

/**
 * Where the ladder's clock stands for the "next level at …" words: it counts only the minutes the
 * incident was down (D-058), as the runner fires it (`server/engine/ladder.ts`).
 */
function ladderClock(i: IncidentFacts, plan: EscalationPlan, hours: ResponseHours) {
  const { detectedAt, carriedMin } = incidentLadderClock(i, i.incident_events ?? [], plan, hours);
  return { detectedAt, carriedMin };
}

/**
 * When each level of this severity really went: L0 at the clock start, a step at its `step_fired`
 * event (D-058: after a relapse the schedule no longer says when an earlier level went). A level with
 * no event in the facts falls back to the first drop's schedule, as it read before.
 */
function toldTimesOf(i: IncidentFacts, plan: EscalationPlan, hours: ResponseHours): Map<number, Date> {
  const out = new Map(scheduleOf({ plan, detectedAt: clockOf(i), hours }).map((s) => [s.level, s.dueAt]));
  const fired = (i.incident_events ?? [])
    .filter((e) => e.type === 'step_fired' && e.at && ofCurrentLadder(i.ladder_restarted_at, e.payload))
    .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!))
    .reverse();
  for (const e of fired) {
    const p = contextOf(e.payload as never);
    if (p.reminder === true || p.severity !== plan.severity || typeof p.level !== 'number') continue;
    // Oldest last, so the first time a level went wins.
    out.set(p.level, new Date(e.at!));
  }
  return out;
}

/**
 * When the owner was told: at detection, or when a mute that held the alert back was over, or — a
 * Tier 2–3 PROBLEM held overnight — at the opening.
 */
export function toldAtOf(i: IncidentFacts): Date {
  const detected = clockOf(i);
  const hours = i.ladder?.hours;
  if (i.severity !== 'problem' || !hours) return detected;
  return problemHoldUntil(i.sites.tier as Tier, detected, hours) ?? detected;
}

/** Everyone the facts know by id: owner, backup, the client's AM, the Admins. */
function directory(i: IncidentFacts): Map<string, Owner & { token: EscalationTarget }> {
  const all: (Owner & { token: EscalationTarget })[] = [
    ...(i.ladder?.ceo ?? []).map((p) => ({ ...p, token: 'ceo' as const })),
    ...(i.ladder?.admins ?? []).map((p) => ({ ...p, token: 'admins' as const })),
    ...(i.ladder?.management ?? []).map((p) => ({ ...p, token: 'management' as const })),
    ...(i.sites.client?.am ? [{ ...i.sites.client.am, token: 'site_am' as const }] : []),
    ...(i.sites.backup ? [{ ...i.sites.backup, token: 'backup' as const }] : []),
    ...(l0Of(i) ? [{ ...l0Of(i)!, token: 'owner' as const }] : []),
  ];
  return new Map(all.map((p) => [p.id, p]));
}

const chatPerson = (p: Owner): ChatPerson => ({ name: p.display_name, chatUserId: p.google_chat_user_id });
const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** The people a `step_fired` / `reminder` row names, as the SQL stored them. */
export function namedIn(i: IncidentFacts, context: unknown) {
  const ctx = contextOf(context as never);
  const dir = directory(i);
  const pick = (key: string) => ids(ctx[key]).flatMap((id) => (dir.get(id) ? [dir.get(id)!] : []));
  return {
    asked: pick('mentioned').map((p) => ({ ...chatPerson(p), role: ROLE[p.token] })),
    fyi: pick('fyi').map(chatPerson),
    mentioned: pick('mentioned').map(chatPerson),
    askedNames: pick('mentioned').map((p) => p.display_name),
  };
}

/** How the email reader is named at a step: the FYI words differ for the CEO and the site's AM. */
export function readerOf(i: IncidentFacts, userId: string): 'ceo' | 'site_am' | 'other' {
  const token = directory(i).get(userId)?.token;
  return token === 'ceo' || token === 'site_am' ? token : 'other';
}

/** The step email's footer: why this person got it (EmailAlert L1 / L2 / L3). */
export function stepWhy(
  i: IncidentFacts,
  userId: string,
  level: number,
  asFyi: boolean,
  kind: StepKind = 'ask',
): string {
  const p = directory(i).get(userId);
  const delay = planOf(i)?.steps.find((s) => s.level === level)?.delayMin;
  const site = i.sites.name;
  // Durations in the spec's format (§13: "1 h", not the board's "60 min").
  const minutes = formatDuration(delay ?? 15);
  if (kind === 'ceo')
    return `You got this because a Tier 1 site was down ${minutes} without an acknowledgement (L${level}, the step you approved).`;
  // EmailAlert › L2 (Management), §43.11
  // an Admin told FYI beside Management keeps the Admin's line (engine review L2)
  if (kind === 'management' && !asFyi)
    return `You got this because you’re Management — Tier 1 DOWN comes to you at L${level} when nobody acknowledges in ${minutes}.`;
  if (kind === 'fyi')
    return p?.token === 'site_am'
      ? `You got this because you’re the AM for ${site} and a Tier 1 site is still down after ${minutes}.`
      : `You got this because ${site} (Tier ${i.sites.tier}) is still down after ${minutes} — the FYI step that runs even after an acknowledgement. No call.`;
  if (kind === 'reminder')
    return `You got this because ${site} wasn’t acknowledged in ${minutes} — L${level} reminds you.`;
  if (asFyi) return `You got this because you’re the Admin — L${level} keeps you informed.`;
  if (p?.token === 'backup')
    return `You got this because you’re backup for ${site} and it wasn’t acknowledged in ${delay ?? 15} min.`;
  if (p?.token === 'site_am') return `You got this because you’re the account manager for ${site}.`;
  return `You got this because ${site} wasn’t acknowledged in ${delay ?? 15} min and L${level} names you.`;
}
