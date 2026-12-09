import {
  isInsideHours,
  ladderClockOf,
  ladderClockStart,
  nextOpening,
  scheduleOf,
  type Episode,
} from '@dxt/engine';
import {
  formatDuration,
  formatTime,
  formatWeekdayTime,
  formatShortWhen,
  isSameBangkokDay,
  type EscalationPlan,
  type EscalationTarget,
  type ResponseHours,
} from '@dxt/shared';

/**
 * The Escalation card (S12b, spec §8, §30.6–8; Incident / MIncident CASE Manual): the incident's ladder,
 * what went and when, and — only while no engine run of any kind happened for 3 min (D-055 item 1) —
 * Escalate now for the people who may acknowledge. Once the engine is back the levels sent by hand don't
 * repeat: the engine's own guard (`engine_fire_step`) sees them.
 */

export interface StepSent {
  level: number;
  at: string;
  /** Escalate now: who sent it; null = the engine. */
  sentBy: string | null;
}

/** The people a plan's tokens name on this incident (`escalation_people`, in words). */
export interface LadderPeople {
  /** L0: the person on call when L0 paged them, else the owner. */
  owner: {
    name: string;
    onCall: boolean;
    /** S20c: the restarted ladder's L0 role words. */ role?: string;
  } | null;
  backup: string | null;
  am: string | null;
  admins: readonly string[];
  /** D-078: the Admins tagged Management (the `management` token). */
  management?: readonly string[];
}

export interface LadderRow {
  label: string;
  /** "+15 min · 02:46" (L0 "0 min · 02:31"). */
  when: string;
  who: string;
  status: string;
  tone: 'sent' | 'next' | 'waits' | 'cancelled';
}

export interface EscalateButton {
  level: number;
  /** "Escalate now · L1 (Arm, backup · Tao)". */
  label: string;
  /** "Send L1 now?" */
  title: string;
  people: { name: string; role: string }[];
  cta: string;
}

export interface EscalationCardView {
  title: string;
  rows: LadderRow[];
  /** The danger note while the engine is stopped and it waits for an ack. */
  stopped: string | null;
  /** "Automatic escalation is running again — levels already sent won't repeat." */
  back: string | null;
  /** While it waits for an ack and the engine runs: "Next: L2 at 03:01 if still unacked." (§30.8, §31.7). */
  nextLine: string | null;
  /**
   * S20c (D-067 as amended): "Restarted 14:02 on a new cause — earlier steps are in the timeline." The
   * rows above are the restarted ladder; the steps before it stay in the timeline.
   */
  restartLine: string | null;
  button: EscalateButton | null;
  footer: string;
  /** The facts strip's ESCALATION cell (Incident board): "L1 · Ploy + Tao" / "Stopped · acked", and what comes next. */
  fact: { value: string; caption: string };
}

const WAITING = new Set(['unacked', 'escalated']);

const roleWord: Record<EscalationTarget, string> = {
  owner: 'owner',
  backup: 'backup',
  admins: 'Admin',
  management: 'Management',
  ceo: 'CEO',
  site_am: 'Site AM',
};

function peopleOf(targets: readonly EscalationTarget[], p: LadderPeople): { name: string; role: string }[] {
  return targets.flatMap((t) => {
    if (t === 'owner')
      return p.owner
        ? [{ name: p.owner.name, role: p.owner.role ?? (p.owner.onCall ? 'on call' : 'owner') }]
        : [];
    if (t === 'backup') return p.backup ? [{ name: p.backup, role: 'backup' }] : [];
    if (t === 'site_am') return p.am ? [{ name: p.am, role: 'Site AM' }] : [];
    if (t === 'ceo') return [{ name: 'CEO', role: 'CEO' }];
    if (t === 'management') return (p.management ?? []).map((m) => ({ name: m, role: roleWord.management }));
    return p.admins.filter((a) => a !== p.owner?.name).map((a) => ({ name: a, role: roleWord.admins }));
  });
}

/**
 * The ladder row's "who": "Arm (backup) + Tao" — the CEO by role; one person named once with both roles
 * when a level names them twice ("Tao (backup, Admin)", §37.6).
 */
const whoOf = (targets: readonly EscalationTarget[], p: LadderPeople, space: boolean) => {
  const people = peopleOf(
    targets.filter((t) => t !== 'management'),
    p,
  );
  const roles = new Map<string, string[]>();
  for (const x of people) roles.set(x.name, [...(roles.get(x.name) ?? []), x.role]);
  const names = [...roles].map(([name, rs]) =>
    name === 'CEO'
      ? 'CEO'
      : rs.length === 1 && rs[0] === 'Admin'
        ? name
        : `${name} (${rs.map((r) => (r === 'Site AM' ? 'AM' : r)).join(', ')})`,
  );
  // Incident board: "Management (Vee, Pim)" — the group by its token, as the step asks them to step in.
  const group = targets.includes('management') && p.management?.length ? [managementGroup(p)] : [];
  return [[...names, ...group].join(' + ') || 'Nobody', ...(space ? ['Alerts Space'] : [])].join(' + ');
};

/** "Management (Vee, Pim)" (Incident board, §43). */
const managementGroup = (p: LadderPeople) => `Management (${(p.management ?? []).join(', ')})`;

/** The button's words (§30.6): "L1 (Arm, backup · Tao)", "L2 (CEO)", "L3 (CEO + Thee, Site AM)". */
const buttonWho = (targets: readonly EscalationTarget[], p: LadderPeople) => {
  // Incident board: "L2 (Management · Vee, Pim)".
  if (targets.length === 1 && targets[0] === 'management')
    return `Management · ${(p.management ?? []).join(', ') || 'nobody'}`;
  const parts = peopleOf(targets, p).map((x) =>
    x.name === 'CEO' ? 'CEO' : x.role === 'Admin' ? x.name : `${x.name}, ${x.role}`,
  );
  return parts.join(targets.includes('ceo') ? ' + ' : ' · ');
};

/**
 * The Resolve condition while the pre-fire reminder card shows (D-055 item 3): "Due 02:46 · Tier 1 client
 * site", not met — so the two cards agree. Resolve stays locked by OK-for-2-rounds anyway.
 */
export function pendingClientUpdate<
  G extends {
    conditions: { key: string; met: boolean; detail: string }[];
    metCount: number;
    lockedReason: string | null;
  },
>(reminder: { dueAt: string } | null, gate: G): G {
  if (!reminder) return gate;
  const conditions = gate.conditions.map((c) =>
    c.key === 'client_update' ? { ...c, met: false, detail: `Due ${reminder.dueAt} · client site` } : c,
  );
  const metCount = conditions.filter((c) => c.met).length;
  // The locked line counts the same conditions as the card's header (staging /verify, 4 Nov).
  const lockedReason = gate.lockedReason?.replace(/· \d of 3 met/, `· ${metCount} of 3 met`) ?? null;
  return { ...gate, conditions, metCount, lockedReason };
}

/** A later time: the time alone within a day ("09:00" after Thu 23:42), else with its weekday ("Mon 09:00"). */
const laterWord = (d: Date, from: Date) =>
  d.getTime() - from.getTime() < 24 * 3_600_000 ? formatTime(d) : formatWeekdayTime(d);

export function escalationCardOf(input: {
  plan: EscalationPlan | null;
  tier: number;
  severity: 'down' | 'problem';
  level: number;
  state: string;
  detectedAt: string;
  alertedAt: string | null;
  /**
   * S20c: a new cause restarted the PROBLEM ladder here (D-067). The caller passes only the steps of
   * the current ladder (`ofCurrentLadder`); the clock and L0 run from this.
   */
  restartedAt?: string | null;
  /** The incident's drops: the clock counts only the minutes it was down (D-058). */
  episodes?: readonly Episode[];
  /** The page's time: a time on another day carries its day ("Yesterday 10:15", spec §13). */
  now?: Date;
  hours: ResponseHours;
  steps: readonly StepSent[];
  people: LadderPeople;
  /** Who acknowledged, and when ("09:06", the footer's words). */
  acked: { by: string; at?: string } | null;
  /** When it was acknowledged (ISO): a held PROBLEM card acked before the opening never went (D-065). */
  ackedAt?: string | null;
  /** A mute covered the detection (D-036): nothing posted then. */
  mutedAtDetection?: boolean;
  /** The site has a client-update track (a Tier 1–2 client site, D-052); false: no promise about it. */
  clientTrack?: boolean;
  /** §37.6: the DOWN is over and the incident carries on as a PROBLEM, since this time ("09:35"). */
  problemSince?: string | null;
  /** No engine run of any kind for 3 min or more (D-055 item 1); `since` the last run. */
  engine: { stopped: boolean; since: string | null };
  canAct: boolean;
}): EscalationCardView | null {
  const { plan } = input;
  if (!plan) return null;
  // Only the PROBLEM ladder restarts: after a D-021 raise the DOWN ladder is its own (engine review L3).
  const restartedAt = input.restartedAt && plan.severity === 'problem' ? new Date(input.restartedAt) : null;
  const start = ladderClockStart({
    detectedAt: new Date(input.detectedAt),
    alertedAt: input.alertedAt ? new Date(input.alertedAt) : null,
    restartedAt,
  });
  // After a relapse the levels still to come count from it, with the earlier drops' minutes (D-058).
  const clock = ladderClockOf({
    episodes: input.episodes ?? [],
    severity: plan.severity,
    clockStart: start,
    tier: plan.tier,
    hours: input.hours,
  });
  const due = new Map(
    scheduleOf({ plan, detectedAt: clock.detectedAt, carriedMin: clock.carriedMin, hours: input.hours }).map(
      (s) => [s.level, s.dueAt],
    ),
  );
  // The drop is over (a D-023 key-page drop on a DOWN incident): the DOWN levels wait (D-058).
  const waiting = WAITING.has(input.state) && !clock.upSince;
  const steps = [...plan.steps].sort((a, b) => a.level - b.level);
  const sentAt = new Map(input.steps.map((s) => [s.level, s]));
  const byHand = input.steps.some((s) => s.sentBy);
  const next = steps.find((s) => s.level > input.level && !sentAt.has(s.level));

  // After a relapse days later a level of the first drop went on another day (spec §13, D-058).
  const now = input.now;
  // A past time as the meta line words it ("Thu 23:42"), a later one with its weekday ("Fri 09:15").
  const hhmm = (d: Date) =>
    !now || isSameBangkokDay(d, now)
      ? formatTime(d)
      : d <= now
        ? formatShortWhen(d, now)
        : formatWeekdayTime(d);
  // A Tier 2–3 incident confirmed outside response hours (D-034, D-065). A DOWN posts at once and its
  // timers wait for the opening; a PROBLEM's first card itself waits for the opening (`holdFor`). An
  // incident a mute held (D-036) posted nothing then: its first alert went when the mute ended
  // (`alertedAt`), or not yet / never (`mutedAtDetection` with no `alertedAt`).
  const detected = new Date(input.detectedAt);
  const muted = !!input.mutedAtDetection && !input.alertedAt;
  // S20c: after a restart L0 is the new-cause reply — at the restart (held to the opening at night).
  const night =
    !restartedAt && input.tier >= 2 && !input.alertedAt && !muted && !isInsideHours(detected, input.hours);
  const opening = night ? nextOpening(detected, input.hours) : null;
  // A Tier 2–3 PROBLEM's first card waits for the opening — also when the mute ended at night.
  const firstAt = restartedAt ?? (input.alertedAt ? new Date(input.alertedAt) : detected);
  const heldProblem =
    !muted && input.tier >= 2 && plan.severity === 'problem' && !isInsideHours(firstAt, input.hours)
      ? nextOpening(firstAt, input.hours)
      : null;
  // The engine cancels a held card when the incident recovered or was acknowledged before the opening
  // (`engine_cancel_held_problem`): it never went out.
  const firstEnd = input.episodes?.[0]?.end ?? null;
  const ackedAt = input.ackedAt ? new Date(input.ackedAt) : null;
  // The first drop's card is history after a restart (S20c).
  const cancelled =
    !heldProblem || restartedAt
      ? null
      : firstEnd && firstEnd < heldProblem
        ? `Not sent · recovered ${hhmm(firstEnd)}`
        : ackedAt && ackedAt < heldProblem
          ? `Not sent · acked ${hhmm(ackedAt)}`
          : null;
  const rows = steps.map((s): LadderRow => {
    const l0At = heldProblem ?? start;
    const sent = s.level === 0 ? { at: l0At.toISOString(), sentBy: null } : sentAt.get(s.level);
    // L0 went with the first alert. A level whose minute an earlier drop reached shows when it went
    // (D-058: the schedule would say the relapse); otherwise the schedule, even when sent early by hand.
    const at =
      s.level === 0 ? l0At : sent && s.delayMin <= clock.carriedMin ? new Date(sent.at) : due.get(s.level)!;
    const when = s.level === 0 ? `0 min · ${hhmm(at)}` : `+${s.delayMin} min · ${hhmm(at)}`;
    const held =
      s.level !== 0 || !opening
        ? ''
        : heldProblem
          ? ` · held until ${laterWord(opening, detected)}, outside response hours`
          : ` · posted to the Space at ${formatTime(detected)}, outside response hours — timers paused until ${laterWord(opening, detected)}`;
    const who = `${whoOf(s.targets, input.people, s.level === 0 && s.channels.includes('space'))}${held}`;
    if (s.level === 0 && muted)
      return {
        label: 'L0',
        when,
        who,
        status: WAITING.has(input.state) ? 'Held by a mute' : 'Not sent · muted',
        tone: WAITING.has(input.state) ? 'waits' : 'cancelled',
      };
    if (s.level === 0 && cancelled) return { label: 'L0', when, who, status: cancelled, tone: 'cancelled' };
    if (s.level === 0 && heldProblem && now && now < heldProblem)
      return {
        label: 'L0',
        when,
        who,
        status: `Held until ${laterWord(heldProblem, detected)}`,
        tone: 'waits',
      };
    if (sent || (s.level > 0 && s.level <= input.level)) {
      const t = sent ? hhmm(new Date(sent.at)) : null;
      return {
        label: `L${s.level}`,
        when,
        who,
        status: sent?.sentBy ? `Sent ${t} by ${sent.sentBy}` : t ? `Sent ${t}` : 'Sent',
        tone: 'sent',
      };
    }
    // The Tier 1 CEO + AM FYI still goes after an ack while the drop is DOWN (§14.1, D-048).
    // Not while the drop is over (a D-023 key-page drop): the clock stands still (D-058).
    if (!waiting && !clock.upSince && s.fyi && input.state === 'acknowledged' && input.severity === 'down')
      return input.engine.stopped
        ? { label: `L${s.level}`, when, who, status: 'Waits — engine down', tone: 'waits' }
        : { label: `L${s.level}`, when, who, status: `At ${formatTime(at)} · FYI`, tone: 'waits' };
    if (!waiting)
      return {
        label: `L${s.level}`,
        when,
        who,
        // MIncident: "Not sent · recovered 10:31" — an FYI the ack didn't stop says the recovery too.
        status:
          clock.upSince && (!input.acked || s.fyi)
            ? input.problemSince
              ? `Waits · home page back ${input.problemSince}`
              : `Not sent · recovered ${hhmm(clock.upSince)}`
            : input.acked
              ? 'Cancelled · acked'
              : 'Not sent · recovered',
        tone: 'cancelled',
      };
    const isNext = s === next;
    if (input.engine.stopped)
      return {
        label: `L${s.level}`,
        when,
        who,
        status: isNext ? 'Waits — engine down' : 'Waits',
        tone: isNext ? 'next' : 'waits',
      };
    return {
      label: `L${s.level}`,
      when,
      who,
      status: isNext ? `At ${formatTime(at)} if unacked` : 'If still unacked',
      tone: isNext ? 'next' : 'waits',
    };
  });

  const stopped =
    input.engine.stopped && waiting
      ? `Nothing escalates on its own — the status engine is down${input.engine.since ? ` since ${formatTime(new Date(input.engine.since))}` : ''}${next && input.canAct ? '. Send the next level by hand if nobody acknowledges.' : '.'}`
      : null;
  const people = next ? peopleOf(next.targets, input.people) : [];
  // The ESCALATION fact (Incident board): the last level sent, or that the ack stopped it; then what comes.
  const lastSent = [...rows].reverse().find((r) => r.tone === 'sent');
  const lastStep = lastSent ? steps.find((s) => `L${s.level}` === lastSent.label) : undefined;
  // The Tier 1 FYI still to go after the ack — also while the engine is down (it goes once it's back).
  const fyiLevels = new Set(steps.filter((s) => s.fyi).map((s) => `L${s.level}`));
  const fyi = rows.find((r) => r.tone === 'waits' && fyiLevels.has(r.label));
  const inMin = (d: Date) => (now ? Math.max(0, Math.round((d.getTime() - now.getTime()) / 60_000)) : null);
  const nextAt = next ? due.get(next.level) : undefined;
  // What the ack stops while an FYI still goes: the levels above L0 that aren't the FYI (board "L1–L2
  // stopped", POSTACK "L1–L2 stopped." — whether L1 had gone already or not).
  const stoppable = steps.filter((s) => s.level > 0 && !s.fyi).map((s) => `L${s.level}`);
  const stoppedWord =
    fyi && stoppable.length && !input.problemSince
      ? `${stoppable.length > 1 ? `${stoppable[0]}–${stoppable.at(-1)}` : stoppable[0]} stopped`
      : 'Stopped · acked';
  const lastByHand = !!lastSent?.status.includes(' by ');
  const nextWord = (d: Date) => (now && !isSameBangkokDay(d, now) ? formatWeekdayTime(d) : formatTime(d));
  const fact = input.acked
    ? {
        value: stoppedWord,
        caption: input.problemSince
          ? 'Still acknowledged as a PROBLEM — nothing more is sent'
          : fyi
            ? fyi.status.startsWith('Waits')
              ? `${fyi.label} FYI waits — engine down`
              : `${fyi.label} FYI ${fyi.status.replace(/ · FYI$/, '').replace(/^At/, 'at')} if still down`
            : 'Acknowledged — nothing more is sent',
      }
    : {
        value: lastSent
          ? `${lastSent.label} · ${
              lastByHand
                ? 'sent by hand'
                : lastStep
                  ? [...new Set(peopleOf(lastStep.targets, input.people).map((x) => x.name))].join(' + ') ||
                    'Nobody'
                  : ''
            }`
          : 'Not sent yet',
        caption: stopped
          ? 'Engine down — nothing escalates on its own'
          : waiting && next && nextAt && lastByHand && !input.engine.stopped
            ? `Running again · next at ${nextWord(nextAt)}`
            : waiting && next && nextAt
              ? // unacked, the Tier 1 L3 is a real escalation ("L3 if still down"); "FYI" only after an ack
                `${next.targets.includes('management') && input.people.management?.length ? managementGroup(input.people) : next.targets.includes('ceo') && !next.fyi ? 'CEO step' : `L${next.level}`} at ${nextWord(nextAt)}${inMin(nextAt) ? ` (in ${formatDuration(inMin(nextAt)!)})` : inMin(nextAt) === 0 ? ' (due now)' : ''}`
              : waiting
                ? 'No more levels'
                : input.problemSince
                  ? `DOWN levels wait · home page back ${input.problemSince}`
                  : 'Recovered — nothing more is sent',
      };
  return {
    fact,
    title: `Escalation · Tier ${input.tier} ${input.severity === 'down' ? 'DOWN' : 'PROBLEM'}`,
    rows,
    stopped,
    back:
      !input.engine.stopped && byHand && !['resolved', 'in_review', 'closed'].includes(input.state)
        ? 'Automatic escalation is running again — levels already sent won’t repeat.'
        : null,
    nextLine:
      !input.engine.stopped && waiting && next && due.get(next.level)
        ? `Next: L${next.level} at ${formatTime(due.get(next.level)!)} if still unacked.`
        : null,
    restartLine: restartedAt
      ? `Restarted ${hhmm(restartedAt)} on a new cause — earlier steps are in the timeline.`
      : null,
    button:
      stopped && next && input.canAct
        ? {
            level: next.level,
            label: `Escalate now · L${next.level} (${buttonWho(next.targets, input.people)})`,
            title: `Send L${next.level} now?`,
            people: people.map((x) => ({ name: x.name, role: x.name === 'CEO' ? `L${next.level}` : x.role })),
            cta: `Send L${next.level} now`,
          }
        : null,
    footer: input.acked
      ? `Acknowledged by ${input.acked.by}${input.acked.at ? ` ${input.acked.at}` : ''} → escalation stopped.${
          input.problemSince
            ? ` From ${input.problemSince} the same incident carries on as a PROBLEM and stays acknowledged, so no PROBLEM reminders go out.`
            : input.clientTrack === false
              ? ''
              : ' The client-update track continues.'
        }`
      : input.clientTrack === false
        ? 'Acknowledge stops escalation.'
        : 'Acknowledge stops escalation. It does not stop the client update.',
  };
}
