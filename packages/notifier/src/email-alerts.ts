import {
  formatDay,
  formatDuration,
  formatIncidentId,
  formatTier,
  formatTime,
  formatConfirmedBy,
  formatTimeWithSeconds,
  isSameBangkokDay,
  PROBE_LOCATIONS,
  TRIGGER_LABELS,
  type ProbeLocation,
  type Trigger,
  formatLocations,
} from '@dxt/shared';
import {
  manualCause,
  manualConfirmedBy,
  manualWhen,
  plainName,
  type ManualOpen,
  type ProblemFacts,
} from './chat-alerts';
import { downtime } from './downtime';
import {
  FYI_NEXT_UPDATE,
  formatResume,
  nextRow,
  statusWords,
  stoppedWords,
  type LadderFacts,
  type LadderStopped,
  type StatusNote,
} from './escalation-alerts';
import { flapCounts, timesWord, type Drop, type KeyPageFacts } from './relapse-alerts';
import { resolvedLasted } from './resolve-alerts';

/**
 * Alert emails — EmailAlert board, spec §10, PRD §7, cut to what exists today (D-013 / D-016;
 * escalation from S08, D-034; the client update due email from S11, D-052).
 *
 * One email per event and per person, all under one subject per incident ("MuvMi · Tier 1 ·
 * INC-0142"), so a mail client stacks them like the Chat thread. The provider assigns each
 * email's Message-ID (Resend/SES replaces any we set), so the thread hangs on a stable id of the
 * incident instead: every email carries it in `References`, and every email after a person's first
 * also in `In-Reply-To` — the way GitHub threads its notifications. The status word leads the preheader
 * and the body (it shows in a phone notification); the footer says why this person got it.
 * Table layout, inline styles, 600 px, system fonts, plain-text part, no tracking.
 */

export interface EmailMessage {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

/** Why the recipient got the email — one footer line each (EmailAlert board). */
export type EmailReason = 'owner' | 'oncall' | 'l0' | 'acked' | 'fallback' | 'emailed' | 'step';

/** The L0 people (S10): the owner by day, the person on call at night, anyone the L0 pencil adds. */
const isL0 = (r: EmailReason) => r === 'owner' || r === 'oncall' || r === 'l0';
const yourPart = (r: EmailReason, site: string) =>
  r === 'oncall'
    ? 'You’re on call'
    : r === 'l0'
      ? `You’re told at once for ${site}, with the owner / on-call`
      : `You own ${site}`;
/** Asked for the root cause: the owner, or the person on call L0 paged — not someone the pencil adds. */
const addsRootCause = (r: EmailReason) => r === 'owner' || r === 'oncall';

export interface EmailBaseInput {
  incidentId: string;
  incidentNumber: number;
  site: string;
  tier: number;
  recipientId: string;
  reason: EmailReason;
  /** The incident page (`/incidents/<id>`). */
  incidentUrl: string;
  /** The incident's thread id (`incidentThreadId`). */
  threadId: string;
  /** This is the recipient's first email of the incident: it starts their thread. */
  startsThread: boolean;
  /** `step`: why this person got an escalation email (EmailAlert L1 footers). */
  why?: string;
}

export interface DownEmailInput extends EmailBaseInput {
  confirmedAt: Date;
  cause: string;
  confirmingLocations: number;
  /** Behind a WAF (D-027): who confirmed it and who the WAF blocked. */
  confirmedByWaf?: { from: readonly string[]; blocked: readonly string[] } | null;
  /** A PROBLEM someone had acknowledged, now raised to DOWN (D-021): who has it. */
  ackedBy?: string | null;
  /** The ladder (S08): "acknowledge by 10:03", the Next step row, or timers paused. */
  ladder?: LadderFacts | null;
  /** When it's sent: a time today or tomorrow reads as the time alone. */
  now?: Date;
  /** The first alert after a mute (§24.7, §24.17): when the mute that held it ended. */
  heldUntil?: Date | null;
  /** Someone acknowledged before this email went (D-047: an ack releases the email held for its grace). */
  acknowledged?: { by: string; at: Date } | null;
  /** Opened by hand from the hand check (S12b, spec §30.5): no probe facts. */
  manual?: ManualOpen | null;
}

export interface ProblemEmailInput extends EmailBaseInput {
  trigger: Trigger;
  detectedAt: Date;
  /** `formatProblemCause` / `formatProblemSummary` output. */
  cause: string;
  summary: string;
  /** Blocked, not verified: why (the incident context's `verifier`). */
  verifier?: string | null;
  /** The ladder (S08): "Reminder + Nok (backup) at 10:52". */
  ladder?: LadderFacts | null;
  now?: Date;
  /** The first alert after a mute (§24.7, §24.17): when the mute that held it ended. */
  heldUntil?: Date | null;
  /** Someone acknowledged before this email went (D-047: an ack releases the email held for its grace). */
  acknowledged?: { by: string; at: Date } | null;
}

export interface AcknowledgedEmailInput extends EmailBaseInput {
  ackedBy: string;
  ackedAt: Date;
  startedAt: Date;
  confirmedAt: Date;
  /** Set for a PROBLEM incident (EmailAlert PROBLEM thread). */
  problem?: ProblemFacts | null;
  /** The incident's cause line, shown under a PROBLEM's ACKNOWLEDGED (EmailAlert). */
  cause?: string | null;
  /** Minutes down so far by the incident's drops (D-033); without it, first failed check → ack. */
  downMinutes?: number | null;
  /** What the ack stopped (S08): L1 for a DOWN, the reminders for a PROBLEM. */
  stopped?: LadderStopped | null;
  /**
   * The reader is the AM the client update went to (S11, EmailAlert Bua rows): `marked` = the time their
   * update is on record ("10:12"), null while it still waits; `draftUrl` = the card ("Open draft").
   */
  amReader?: { marked: string | null; notNeeded?: string | null; draftUrl: string } | null;
  /** The client-update record in words (S11): "Due 10:03 · Bua (AM) notified", "Marked by Bua 10:12 — …". */
  clientUpdate?: string | null;
}

export interface RecoveredEmailInput extends EmailBaseInput {
  startedAt: Date;
  recoveredAt: Date;
  okLocations: number;
  owner: string | null;
  ack: { by: string; at: Date } | null;
  /** Set for a PROBLEM incident (EmailAlert PROBLEM thread). */
  problem?: ProblemFacts | null;
  /**
   * The reader is the AM the client update went to (S11, EmailAlert Bua rows): `marked` = the time their
   * update is on record ("10:12"), null while it still waits; `draftUrl` = the card ("Open draft").
   */
  amReader?: { marked: string | null; notNeeded?: string | null; draftUrl: string } | null;
  /** The client-update record in words (S11): "Due 10:03 · Bua (AM) notified", "Marked by Bua 10:12 — …". */
  clientUpdate?: string | null;
  /** The AM, for "Still to do · tell the client it's back (Bua)". */
  amName?: string | null;
  /** D-068 (spec §40.2): back up, the incident still open for this expiry — the Chat card's words. */
  stillExpiry?: { label: string; cause: string | null } | null;
}

type Template =
  | 'down'
  | 'problem'
  | 'acknowledged'
  | 'recovered'
  | 'flap_summary'
  | 'down_again'
  | 'problem_again'
  | 'resolved'
  | 'client_update_due';

export interface ResolvedEmailInput extends EmailBaseInput {
  resolvedBy: string;
  resolvedAt: Date;
  /** The incident's closed drops: the "Down for" row counts the DOWN ones (D-033). */
  drops: readonly Drop[];
  /** The category's words ("Hosting / server"). */
  rootCause: string;
  whatHappened: string;
  whatFixedIt: string | null;
}

export interface FlapSummaryEmailInput extends EmailBaseInput {
  severity: 'down' | 'problem';
  drops: readonly Drop[];
  owner: string | null;
  ack: { by: string; at: Date } | null;
  /** Tier 2–3 outside response hours, not acknowledged: "Not yet — outside response hours …". */
  pausedUntil?: Date | null;
}

export interface AutoResolvedEmailInput extends EmailBaseInput {
  trigger: Trigger;
  flaggedAt: Date;
  recoveredAt: Date;
  /** The cause stored when it opened. */
  cause: string | null;
  keyPage?: KeyPageFacts | null;
}

export interface AgainEmailInput extends EmailBaseInput {
  severity: 'down' | 'problem';
  /**
   * The Chat reply's own words: its title and body. D-024: the AGAIN replies are Chat — this email is
   * the D-016 fallback, or (D-047) the owner's first email of an incident whose earlier drops came back
   * inside their 5-min grace.
   */
  title: string;
  body: string;
  /** Someone acknowledged before this email went (D-047: an ack releases the email held for its grace). */
  acknowledged?: { by: string; at: Date } | null;
}

/**
 * AURA light tokens (aura-tokens 5.31) resolved to hex: email clients don't support CSS variables.
 * The board's colours: danger / positive / secondary label, zinc surfaces.
 */
export const EMAIL_COLORS = {
  danger: '#b91c1c',
  /** PROBLEM: amber, never red (spec §11, §19). */
  warning: '#b45309',
  positive: '#3f6212',
  secondary: '#52525b',
  primary: '#18181b',
  canvas: '#fafafa',
  surface: '#ffffff',
  border: '#e4e4e7',
  borderSubtle: '#f4f4f5',
  buttonBorder: '#8e8e97',
  inverted: '#ffffff',
  accentDot: '#d9f99d',
  /** The account emails' grey bar (fg-tertiary). */
  tertiary: '#71717a',
  /** WeeklyEmail (§36.9): alert-warning / alert-danger / alert-info, the control border, the primary button. */
  warnFg: '#92400e',
  warnBg: '#fffbeb',
  warnBorder: '#fde68a',
  dangerFg: '#b91c1c',
  infoBg: '#f5f3ff',
  infoFg: '#5b21b6',
  infoBorder: '#ddd6fe',
  control: '#71717a',
  buttonBg: '#18181b',
  buttonFg: '#ffffff',
} as const;

/** The same tokens in AURA dark (§36.9), for a `prefers-color-scheme: dark` block. */
export const EMAIL_COLORS_DARK = {
  canvas: '#08080a',
  surface: '#18181b',
  primary: '#ffffff',
  secondary: '#a1a1aa',
  border: '#3f3f46',
  danger: '#f87171',
  positive: '#bef264',
  warnFg: '#fcd34d',
  warnBg: '#372b19',
  warnBorder: '#704e15',
  dangerFg: '#fca5a5',
  infoBg: '#2c283a',
  infoFg: '#c4b5fd',
  infoBorder: '#514674',
  control: '#a1a1aa',
  buttonBg: '#ffffff',
  buttonFg: '#18181b',
} as const;
const C = EMAIL_COLORS;

const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
export const EMAIL_FOOTER =
  'Times in Thailand time (UTC+7). This is an automated record — replies aren’t read. Discuss in the Chat thread.';

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const senderDomain = (from: string) => /@([^>\s]+)>?\s*$/.exec(from)?.[1] ?? 'localhost';

/** `<inc-<id>@notify.example>`: the id every email of one incident refers to. */
export function incidentThreadId(incidentId: string, from: string): string {
  return `<inc-${incidentId}@${senderDomain(from)}>`;
}

const subjectOf = (i: EmailBaseInput) =>
  `${i.site} · ${formatTier(i.tier)} · ${formatIncidentId(i.incidentNumber)}`;

const whyOf = (i: EmailBaseInput): string => {
  switch (i.reason) {
    case 'owner':
      return `You got this because you own ${i.site}.`;
    case 'oncall':
      return `You got this because you were on call when ${i.site} (Tier 1) alerted outside response hours.`;
    case 'l0':
      return `You got this because ${i.site}’s escalation policy tells you at L0, together with the owner / on-call.`;
    case 'acked':
      return 'You got this because you acknowledged this incident.';
    case 'fallback':
      return 'You got this because a Google Chat alert for this incident couldn’t be delivered.';
    case 'emailed':
      return 'You got this because you were emailed about this incident.';
    case 'step':
      return i.why ?? 'You got this because this incident wasn’t acknowledged in time.';
  }
};

interface Button {
  label: string;
  href: string;
  primary: boolean;
}

interface Body {
  template: Template;
  color: string;
  bar: string;
  label: string;
  /** Rest of the preheader, after "LABEL —". */
  pre: string;
  /** The preheader's status when it differs from the label (EmailAlert `preStatus`). */
  preStatus?: string;
  headline: string;
  lede: string;
  facts: [string, string][];
  buttons: Button[];
  /** Lists and a table under the facts (the account emails, spec §34); none elsewhere. */
  sections?: EmailSection[];
}

export type EmailSection =
  | { kind: 'list'; title: string; mark: string; color: string; items: string[] }
  | { kind: 'table'; title: string; head: [string, string]; rows: [string, string][]; notes: string[] };

function render(input: EmailBaseInput, b: Body): EmailMessage {
  const headers: Record<string, string> = input.startsThread
    ? { References: input.threadId }
    : { 'In-Reply-To': input.threadId, References: input.threadId };
  return emailLayout({ subject: subjectOf(input), why: whyOf(input), footer: EMAIL_FOOTER, headers }, b);
}

export interface Envelope {
  subject: string;
  /** The footer's bold line: why this person got it. */
  why: string;
  footer: string;
  headers: Record<string, string>;
}

/** The body every EmailAlert email fills in (shared with the maintenance emails). */
export type EmailBody = Omit<Body, 'template'>;

const SECTION_TITLE = `font-size:12px;font-weight:700;letter-spacing:0.04em;color:${C.secondary}`;

/** The account emails' lists (a mark per line) and the Place · Now with table, as the board draws them. */
function sectionsHtml(sections: EmailSection[] | undefined): string {
  return (sections ?? [])
    .map((sec) => {
      const title = `<div style="margin-top:18px;${SECTION_TITLE}">${escapeHtml(sec.title)}</div>`;
      if (sec.kind === 'list') {
        const items = sec.items
          .map(
            (i) =>
              `<tr><td style="width:16px;padding:3px 8px 3px 0;vertical-align:top;font-size:14px;line-height:1.5;font-weight:700;color:${sec.color}">${escapeHtml(sec.mark)}</td>` +
              `<td style="padding:3px 0;vertical-align:top;font-size:14px;line-height:1.5;color:${C.primary}">${escapeHtml(i)}</td></tr>`,
          )
          .join('');
        return `${title}\n<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px">${items}</table>\n`;
      }
      const cell = (text: string, last: boolean, strong: boolean) =>
        `<td style="padding:7px ${last ? 0 : 12}px 7px 0;${last ? 'width:96px;' : ''}vertical-align:top;font-size:13px;line-height:1.45;color:${C.primary};${strong ? 'font-weight:600;' : ''}border-bottom:1px solid ${C.borderSubtle}">${escapeHtml(text)}</td>`;
      const head = sec.head
        .map(
          (h, i) =>
            `<td style="padding:6px ${i ? 0 : 12}px 6px 0;font-size:12px;color:${C.secondary};border-bottom:1px solid ${C.border}">${escapeHtml(h)}</td>`,
        )
        .join('');
      const rows = sec.rows
        .map(([p, w]) => `<tr>${cell(p, false, false)}${cell(w, true, true)}</tr>`)
        .join('');
      const notes = sec.notes
        .map(
          (n) =>
            `<div style="margin-top:6px;font-size:13px;line-height:1.5;color:${C.secondary}">${escapeHtml(n)}</div>`,
        )
        .join('');
      const table = sec.rows.length
        ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;border-top:1px solid ${C.border}"><tr>${head}</tr>${rows}</table>`
        : '';
      return `${title}\n${table}${notes}\n`;
    })
    .join('');
}

function sectionsText(sections: EmailSection[] | undefined): string[] {
  return (sections ?? []).flatMap((sec) => [
    sec.title,
    ...(sec.kind === 'list'
      ? sec.items.map((i) => `${sec.mark} ${i}`)
      : [...sec.rows.map(([p, w]) => `${p} · ${w}`), ...sec.notes]),
    '',
  ]);
}

/** The EmailAlert layout: status bar, label, headline, lede, facts table, buttons, footer. */
export function emailLayout({ subject, why, footer, headers }: Envelope, b: EmailBody): EmailMessage {
  const preheader = `${b.preStatus ?? b.label} — ${b.pre}`;
  const facts = b.facts
    .map(
      ([k, v]) =>
        `<tr><td style="padding:8px 16px 8px 0;width:120px;vertical-align:top;color:${C.secondary};border-bottom:1px solid ${C.borderSubtle};font-size:13px;line-height:1.5">${escapeHtml(k)}</td>` +
        `<td style="padding:8px 0;vertical-align:top;color:${C.primary};border-bottom:1px solid ${C.borderSubtle};font-size:13px;line-height:1.5">${escapeHtml(v)}</td></tr>`,
    )
    .join('');
  const buttons = b.buttons
    .map((btn) => {
      const style = btn.primary
        ? `background:${C.primary};border:1px solid ${C.primary};color:${C.inverted};font-weight:600`
        : `background:transparent;border:1px solid ${C.buttonBorder};color:${C.primary};font-weight:500`;
      return `<td style="padding-right:10px"><a href="${escapeHtml(btn.href)}" style="display:inline-block;padding:12px 24px;border-radius:9999px;${style};font-size:14px;line-height:18px;text-decoration:none">${escapeHtml(btn.label)}</a></td>`;
    })
    .join('');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.canvas}">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.canvas};font-family:${FONT}">
<tr><td align="center" style="padding:24px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="background:${C.surface};border:1px solid ${C.border};border-radius:8px;overflow:hidden">
<div style="height:6px;line-height:6px;font-size:0;background:${b.bar}">&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:22px 28px">
<div style="font-size:13px;font-weight:700;letter-spacing:0.04em;color:${b.color}">${escapeHtml(b.label)}</div>
<div style="margin-top:6px;font-size:26px;line-height:1.25;font-weight:700;color:${C.primary}">${escapeHtml(b.headline)}</div>
<div style="margin-top:6px;font-size:14px;line-height:1.5;color:${C.secondary}">${escapeHtml(b.lede)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;border-top:1px solid ${C.border}">${facts}</table>
${sectionsHtml(b.sections)}<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:16px"><tr>${buttons}
<td style="padding-left:6px"><span style="display:inline-block;padding:4px 8px;border-radius:4px;background:${C.primary};color:${C.inverted};font-size:13px;font-weight:700">DxT <span style="color:${C.accentDot}">&#9679;</span></span></td></tr></table>
</td></tr></table>
</td></tr>
<tr><td style="padding:16px 8px 0;text-align:center;font-size:12px;line-height:1.5;color:${C.secondary}"><b style="font-weight:600;color:${C.primary}">${escapeHtml(why)}</b><br>${escapeHtml(footer)}</td></tr>
</table>
</td></tr></table>
</body></html>`;

  const text = [
    `${b.label} — ${b.headline}`,
    b.lede,
    '',
    ...b.facts.map(([k, v]) => `${k}: ${v}`),
    '',
    ...sectionsText(b.sections),
    ...(b.buttons.length ? [...b.buttons.map((btn) => `${btn.label}: ${btn.href}`), ''] : []),
    '--',
    why,
    footer,
  ].join('\n');

  return { subject, html, text, headers };
}

const confirmedLabel = (d: Date) => `${formatDay(d, { weekday: true })} ${formatTimeWithSeconds(d)}`;

export function buildDownEmail(input: DownEmailInput): EmailMessage {
  const { site, manual } = input;
  const now = input.now ?? input.confirmedAt;
  const acked = input.ackedBy ?? input.acknowledged?.by ?? null;
  const held = acked ? null : heldRow(input.heldUntil, input.ladder, now);
  const cause = manual ? manualCause(manual) : input.cause;
  return render(input, {
    template: 'down',
    color: C.danger,
    bar: C.danger,
    label: 'DOWN',
    pre: (held
      ? [site, held.pre, ...ladderPre(input.ladder, now)]
      : [
          `${site} ${manual ? manualWhen(manual).toLowerCase() : 'confirmed down'} ${formatTimeWithSeconds(input.confirmedAt)}`,
          cause,
          ...ladderPre(acked ? null : input.ladder, now),
        ]
    ).join(' · '),
    headline: `${site} is down`,
    lede: input.ackedBy
      ? `${input.ackedBy} acknowledged it while it was a problem; it is now down.`
      : input.acknowledged
        ? `${input.acknowledged.by} acknowledged it at ${formatTime(input.acknowledged.at)}.`
        : held && isL0(input.reason)
          ? 'This went down while the site was muted, so nobody was told until now. Please acknowledge or hand it over in the Chat thread.'
          : isL0(input.reason)
            ? `Nobody has acknowledged yet. ${yourPart(input.reason, site)} — please acknowledge or hand it over in the Chat thread.`
            : 'Nobody has acknowledged yet. The Google Chat alert couldn’t be delivered, so this email is the alert.',
    facts: [
      ...(held ? [held.row] : []),
      [manual ? manualWhen(manual) : 'Confirmed down', confirmedLabel(input.confirmedAt)],
      ['Cause', cause],
      [
        'Confirmed by',
        manual
          ? manualConfirmedBy(manual)
          : formatConfirmedBy(input.confirmingLocations, input.confirmedByWaf),
      ],
      ...ladderFacts(acked ? null : input.ladder, input.now ?? input.confirmedAt, 'down'),
    ],
    // The board adds [Open incident], but Acknowledge opens that same page (one incident page, D-033).
    buttons: acked
      ? [{ label: 'Open incident', href: input.incidentUrl, primary: true }]
      : held
        ? [
            { label: 'Acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true },
            { label: 'Open incident', href: input.incidentUrl, primary: false },
          ]
        : [{ label: 'Acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true }],
  });
}

/**
 * The first DOWN / PROBLEM email after a mute (EmailAlert "Down (held by a mute)", §24.17): a first
 * facts row "Held by a mute — until 15:00 — escalation starts now" and the preheader's "held by a mute
 * until 15:00" — the same words as the Chat card's held line (§24.7). No ladder (acknowledged
 * meanwhile, or no plan): only why it is late.
 */
function heldRow(heldUntil: Date | null | undefined, ladder: LadderFacts | null | undefined, now: Date) {
  if (!heldUntil) return null;
  const until = isSameBangkokDay(heldUntil, now) ? formatTime(heldUntil) : formatResume(heldUntil, now);
  const paused = ladder?.pausedUntil ? formatResume(ladder.pausedUntil, now) : null;
  // Nobody to escalate to (no plan, or no level left): only why it is late (§24.16, staging /verify).
  const value =
    !ladder || (!ladder.next && !ladder.pausedUntil)
      ? `until ${until}`
      : paused
        ? `until ${until} — outside response hours — escalation starts ${paused}`
        : `until ${until} — escalation starts now`;
  return { pre: `held by a mute until ${until}`, row: ['Held by a mute', value] as [string, string] };
}

/** "22:14" the same Bangkok day as `ref`, "Thu 24 Sep 22:14" otherwise. */
function withDayIfNot(at: Date, ref: Date, time: (d: Date) => string): string {
  return isSameBangkokDay(at, ref) ? time(at) : `${formatDay(at, { weekday: true })} ${time(at)}`;
}

export function buildAcknowledgedEmail(input: AcknowledgedEmailInput): EmailMessage {
  const { site, ackedBy, problem } = input;
  const at = formatTime(input.ackedAt);
  const duration =
    input.downMinutes != null
      ? formatDuration(input.downMinutes)
      : downtime(input.startedAt, input.ackedAt).duration;
  const slow = problem?.trigger === 'slow';
  const still = !problem ? 'still down' : slow ? 'still slow' : 'still has a problem';
  const stopped = stoppedWords(input.stopped, { nudge: !input.amReader });
  return render(input, {
    template: 'acknowledged',
    color: C.secondary,
    bar: C.secondary,
    label: 'ACKNOWLEDGED',
    pre: [`by ${ackedBy} ${at}`, `${site} ${still}`, ...(stopped ? [stopped.line] : [])].join(' · '),
    headline: `${ackedBy} has ${site}`,
    lede: !problem
      ? `Acknowledged by ${ackedBy}${stopped ? ` → ${stopped.body}` : '.'}${input.amReader && !input.amReader.marked ? ' The client update is still yours to send.' : ''}`
      : `Acknowledged by ${ackedBy}${stopped ? ` → ${stopped.line}.` : '.'} The site is still up${slow ? ' but slow' : ''}; you’ll get one more email when it clears.`,
    facts: problem
      ? [
          ['Acknowledged', `${ackedBy} at ${at}`],
          [
            `${slow ? 'Slow' : 'Problem'} for`,
            `${duration} so far (detected ${withDayIfNot(input.confirmedAt, input.ackedAt, formatTime)})`,
          ],
          ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
          ...(stopped?.fact ? [stopped.fact] : []),
        ]
      : [
          ['Acknowledged', `${ackedBy} at ${at}`],
          [
            'Down for',
            `${duration} so far (confirmed down ${withDayIfNot(input.confirmedAt, input.ackedAt, formatTimeWithSeconds)})`,
          ],
          ...(stopped?.fact ? [stopped.fact] : []),
          ...(input.clientUpdate ? [['Client update', input.clientUpdate] as [string, string]] : []),
        ],
    buttons:
      input.amReader && !input.amReader.marked && !problem
        ? [
            { label: 'Open draft', href: input.amReader.draftUrl, primary: true },
            { label: 'Open incident', href: input.incidentUrl, primary: false },
          ]
        : [{ label: 'Open incident', href: input.incidentUrl, primary: false }],
  });
}

export function buildRecoveredEmail(input: RecoveredEmailInput): EmailMessage {
  const { site, owner, ack, problem } = input;
  const { duration, range } = downtime(input.startedAt, input.recoveredAt);
  const isOwner = addsRootCause(input.reason);
  const ackFact = ack ? [['Acknowledged', `${ack.by} at ${formatTime(ack.at)}`] as [string, string]] : [];
  const still = input.stillExpiry;
  // D-068 (Tao, 19 Nov): back up with the expiry still open — the Chat card's words lead, then this
  // reader's part as on any DOWN RECOVERED (message-checker M3).
  const stillLine = still
    ? `${site} answered again at ${formatTime(input.recoveredAt)} after ${duration} down. ` +
      `The incident stays open for ${still.label}${still.cause ? ` — ${still.cause}` : ''}.`
    : null;
  if (problem) {
    return render(input, {
      template: 'recovered',
      color: C.positive,
      bar: C.positive,
      label: 'RECOVERED',
      pre: `${site} back to normal at ${formatTime(input.recoveredAt)} · problem lasted ${duration} · root cause needed`,
      headline: `${site} is back to normal`,
      lede: isOwner
        ? 'The problem cleared. Needs a root cause before it can be resolved.'
        : owner
          ? `The problem cleared. Nothing needed from you. ${owner} adds the root cause.`
          : 'The problem cleared. Nothing needed from you.',
      facts: [
        ['Problem lasted', `${duration} (${range})`],
        ['Confirmed by', `First OK round from ${formatLocations(input.okLocations)}`],
        ...ackFact,
        ...(owner
          ? [
              ['Still to do', `Root cause (${owner}) · a PROBLEM ends at Resolved — no review`] as [
                string,
                string,
              ],
            ]
          : []),
      ],
      buttons: isOwner
        ? [{ label: 'Add root cause', href: `${input.incidentUrl}#resolve`, primary: true }]
        : [{ label: 'Open incident', href: input.incidentUrl, primary: false }],
    });
  }
  return render(input, {
    template: 'recovered',
    color: C.positive,
    bar: C.positive,
    label: 'RECOVERED',
    // Still expiring: said, and the owner's root cause kept (message re-check L2).
    pre: [
      `${site} back at ${formatTime(input.recoveredAt)}`,
      `down ${duration}`,
      ...(still ? [`still ${still.label}`] : []),
      ...(!still || isOwner ? ['root cause needed'] : []),
    ].join(' · '),
    headline: still ? `${site} is back up, still ${still.label}` : `${site} is back`,
    // The owner's root cause comes first, even when the owner is also the AM (message-check L4).
    lede: [
      stillLine,
      isOwner
        ? still
          ? 'The DOWN needs a root cause before it can be resolved.'
          : 'Needs a root cause before it can be resolved.'
        : input.amReader
          ? input.amReader.notNeeded
            ? `${still ? '' : `${site} is back after ${duration}. `}The client update was marked not needed (${input.amReader.notNeeded}) — let the client know it’s back if they need to hear it.`
            : input.amReader.marked
              ? `${still ? '' : `${site} is back after ${duration}. `}Let the client know it’s back — no need to mark it again; your ${input.amReader.marked} update is already on record.`
              : `${still ? '' : `${site} is back after ${duration}. `}Let the client know it’s back, and mark the client update on the incident page.`
          : owner
            ? `Nothing needed from you. ${owner} adds the root cause.`
            : 'Nothing needed from you.',
    ]
      .filter(Boolean)
      .join(' '),
    facts: [
      ['Down for', `${duration} (${range})`],
      // Back up, still expiring: the incident stays open, it doesn't go to Monitoring (D-068).
      [
        'Confirmed by',
        `First OK round from ${formatLocations(input.okLocations)}${still ? '' : ' → Monitoring'}`,
      ],
      ...(still
        ? [
            ['Still open for', still.cause ? `${still.label} — ${still.cause}` : still.label] as [
              string,
              string,
            ],
          ]
        : []),
      ...ackFact,
      ...(input.clientUpdate ? [['Client update', input.clientUpdate] as [string, string]] : []),
      ...(() => {
        // "tell the client it's back (Bua)" — not when it was marked not needed, nor with no AM.
        const tell = input.clientUpdate && input.amName && !input.amReader?.notNeeded;
        const todo = [
          owner ? `Root cause (${owner})` : null,
          tell ? `tell the client it’s back (${input.amName})` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        return todo ? [['Still to do', todo] as [string, string]] : [];
      })(),
    ],
    // Board: the owner gets "Add root cause" first; the AM "Open incident" (primary), with "Open draft"
    // while the update still waits; everyone else one secondary button.
    buttons: isOwner
      ? [
          { label: 'Add root cause', href: `${input.incidentUrl}#resolve`, primary: true },
          { label: 'Open incident', href: input.incidentUrl, primary: false },
        ]
      : input.amReader && !input.amReader.marked
        ? [
            { label: 'Open draft', href: input.amReader.draftUrl, primary: true },
            { label: 'Open incident', href: input.incidentUrl, primary: false },
          ]
        : [{ label: 'Open incident', href: input.incidentUrl, primary: !!input.amReader }],
  });
}

/**
 * PROBLEM email (EmailAlert PROBLEM thread): amber, PROBLEM first in the preheader, to the owner
 * only — the backup is first emailed with the 60-min reminder (S08). No "Next step" row until S08.
 */
export function buildProblemEmail(input: ProblemEmailInput): EmailMessage {
  const { site, trigger } = input;
  const slow = trigger === 'slow';
  const unverified = trigger === 'blocked_unverified';
  const chain = trigger === 'tls_chain';
  // D-050: each timeout was over by the next check, so it never became an outage — but it keeps coming back.
  const intermittent = trigger === 'intermittent';
  const headline = slow
    ? `${site} is slow`
    : unverified
      ? `${site} can’t be verified`
      : intermittent
        ? `${site} keeps timing out`
        : `${site} has a problem`;
  const state = slow
    ? 'Up — pages load, but slowly. Not an outage.'
    : unverified
      ? 'Unknown — blocked by bot protection; no proof either way.'
      : chain
        ? 'Up in most browsers — apps and API clients can’t connect. Not an outage.'
        : intermittent
          ? 'On and off — times out for a minute at a time, then answers again. Not an outage.'
          : 'Up — reachable, with an issue. Not an outage.';
  const opening = slow
    ? 'The site is up but slow.'
    : unverified
      ? input.verifier === 'control_failed'
        ? 'The site is blocked by bot protection at SIN and TYO, and the BKK probe’s network check failed.'
        : 'The site is blocked by bot protection and couldn’t be checked in a browser.'
      : chain
        ? 'The site opens in most browsers, but its certificate chain is misconfigured: install the right intermediate certificate.'
        : intermittent
          ? 'The site keeps timing out for a minute at a time and coming back, so some visitors can’t open it.'
          : 'The site is up, with a problem.';
  const acked = input.acknowledged ?? null;
  const held = acked ? null : heldRow(input.heldUntil, input.ladder, input.now ?? input.detectedAt);
  return render(input, {
    template: 'problem',
    color: C.warning,
    bar: C.warning,
    label: 'PROBLEM',
    pre: held
      ? `${site} · ${input.summary} · ${held.pre}`
      : `${site} · ${input.summary} · detected ${formatTime(input.detectedAt)}`,
    headline,
    lede: acked
      ? `${opening} ${acked.by} acknowledged it at ${formatTime(acked.at)}.`
      : held && isL0(input.reason)
        ? `${opening} This started while the site was muted, so nobody was told until now. Please take a look and acknowledge, or hand it over in the Chat thread.`
        : isL0(input.reason)
          ? `${opening} ${yourPart(input.reason, site)} — please take a look and acknowledge, or hand it over in the Chat thread.`
          : `${opening} The Google Chat alert couldn’t be delivered, so this email is the alert.`,
    facts: [
      ...(held ? [held.row] : []),
      ['Detected', `${formatDay(input.detectedAt, { weekday: true })} ${formatTime(input.detectedAt)}`],
      ['Trigger', TRIGGER_LABELS[trigger]],
      ['Cause', input.cause],
      ['Site', state],
      ...ladderFacts(acked ? null : input.ladder, input.now ?? input.detectedAt, 'problem', true),
    ],
    buttons: acked
      ? [{ label: 'Open incident', href: input.incidentUrl, primary: true }]
      : [{ label: 'Open / acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true }],
  });
}

/** Admin alerts that aren't about one incident (D-019, D-022, `system_alerts.kind`). */
export type SystemAlertKind =
  | 'verifier_unavailable'
  | 'verifier_backlog'
  | 'probe_locations_low'
  | 'bkk_control_failing'
  | 'probe_location_missing';

/** Why the engine counted the verifier unavailable (D-019). */
export type VerifierDownReason = 'no_poll' | 'not_picked_up' | 'lease_expired';

export interface SystemAlertEmailInput {
  alertId: string;
  kind: SystemAlertKind;
  openedAt: Date;
  /** Blocked sites waiting for a verdict when the alert opened. */
  sites: readonly string[];
  /** verifier_unavailable: what the engine saw. */
  reason?: VerifierDownReason;
  /** verifier_backlog: jobs waiting when the alert opened. */
  queued?: number;
  /** probe_locations_low: the locations still reporting. */
  active?: readonly ProbeLocation[];
  /** probe_location_missing (S12a): the one location that stopped. */
  location?: ProbeLocation;
  /** The Probes & heartbeat page, for the button (S12a). */
  probesUrl?: string;
  /** probe_location_missing: the location's last report (Since). */
  lastBeatAt?: Date;
  /** Sender, for the alert's thread id. */
  from: string;
}

export const SYSTEM_EMAIL_FOOTER =
  'Times in Thailand time (UTC+7). This is an automated record — replies aren’t read.';

const VERIFIER_DOWN_REASONS: Record<VerifierDownReason, string> = {
  no_poll: 'the verifier hasn’t asked for work in 2 min (BKK VPS)',
  not_picked_up: 'a blocked check found no verifier answering (BKK VPS)',
  lease_expired: 'a verification job ran out of time without a result (BKK VPS)',
};

const LOCATION_NAMES: Record<ProbeLocation, string> = {
  BKK: 'BKK (BKK VPS)',
  SIN: 'SIN (Singapore)',
  TYO: 'TYO (Tokyo)',
};

const PROBE_CHECK: Record<ProbeLocation, string> = {
  BKK: 'The BKK probe on the BKK VPS (dxt-agent)',
  SIN: 'The SIN probe (Vercel cron probe-sin)',
  TYO: 'The TYO probe (Vercel cron probe-tyo)',
};

const SYSTEM_TITLES: Record<SystemAlertKind, string> = {
  verifier_unavailable: 'Browser verifier unavailable',
  verifier_backlog: 'Browser verifier falling behind',
  probe_locations_low: 'Fewer than 2 probe locations',
  bkk_control_failing: 'BKK probe network check failing',
  probe_location_missing: 'One probe location missing',
};

/**
 * Admin system emails (EmailAlert "Admin · system", spec §19.5): every active Admin, one email per
 * outage under its own subject with the start time (separate outages never merge into one mail
 * thread), nothing when it is back. "Open Probes & heartbeat" once that page exists (S12a).
 */
export function buildSystemAlertEmail(input: SystemAlertEmailInput): EmailMessage {
  const since = `${formatDay(input.openedAt, { weekday: true })} ${formatTime(input.openedAt)}`;
  const envelope: Envelope = {
    subject: `DxT Monitor · System · ${SYSTEM_TITLES[input.kind]} · ${since}`,
    why: 'You got this because you’re an Admin.',
    footer: SYSTEM_EMAIL_FOOTER,
    headers: { References: `<alert-${input.alertId}@${senderDomain(input.from)}>` },
  };
  // EmailAlert: the probe and verifier emails link the Probes & heartbeat page (S12a).
  const probes = input.probesUrl
    ? [{ label: 'Open Probes & heartbeat', href: input.probesUrl, primary: true }]
    : [];
  if (input.kind === 'verifier_unavailable') {
    const waiting = input.sites.length;
    return emailLayout(envelope, {
      color: C.warning,
      bar: C.warning,
      label: 'VERIFIER UNAVAILABLE',
      pre: `${waiting} blocked site${waiting === 1 ? '' : 's'} waiting, shown as PROBLEM (unverified) until it’s back`,
      headline: 'The browser verifier isn’t answering',
      lede: 'Blocked sites are waiting for a browser check. Until the verifier is back they show PROBLEM (unverified) — no proof either way.',
      facts: [
        ['Since', `${since} — ${VERIFIER_DOWN_REASONS[input.reason ?? 'no_poll']}`],
        ['Sites waiting', waiting ? input.sites.join(', ') : 'No site right now'],
        [
          'Effect',
          'Blocked sites can’t be confirmed OK or DOWN. Hard fails still go DOWN as usual — they don’t wait for the verifier.',
        ],
        [
          'What to check',
          `Restart the verifier service on the BKK VPS (dxt-agent)${input.probesUrl ? ', then check “Last job” on Probes & heartbeat' : ''}.`,
        ],
        ['When it’s back', 'Waiting sites are re-checked on the next round and clear on their own.'],
      ],
      buttons: probes,
    });
  }
  if (input.kind === 'bkk_control_failing') {
    const waiting = input.sites.length;
    return emailLayout(envelope, {
      color: C.warning,
      bar: C.warning,
      label: 'BKK NETWORK SUSPECT',
      pre: `BKK network check failed 3 rounds in a row · ${waiting} site${waiting === 1 ? '' : 's'} behind bot protection not verified`,
      headline: 'The BKK probe’s network check is failing',
      lede: 'The BKK VPS’s network checks (its public test addresses) failed for 3 rounds in a row, so its own network is suspect. Sites behind bot protection that only BKK can reach show PROBLEM (unverified) until it passes again.',
      facts: [
        ['Since', since],
        ['Sites not verified', waiting ? input.sites.join(', ') : 'No site right now'],
        [
          'Effect',
          'Only sites behind bot protection are affected. Other sites keep their usual vote — SIN and TYO outvote a failing BKK.',
        ],
        ['What to check', 'The BKK VPS network (DNS, route, firewall) and the dxt-agent journal.'],
        ['When it’s back', 'The sites are decided from BKK again on the next round and clear on their own.'],
      ],
      buttons: [],
    });
  }
  // S12a (spec §15.3, Probes board "one email to Tao, no page. BKK + TYO kept deciding status").
  if (input.kind === 'probe_location_missing') {
    // Never fall through to another kind's email (code review S12a).
    if (!input.location) throw new Error('probe_location_missing needs the location');
    const missing = input.location;
    const others = PROBE_LOCATIONS.filter((l) => l !== missing);
    return emailLayout(envelope, {
      color: C.warning,
      bar: C.warning,
      label: 'PROBE MISSING',
      pre: `${missing} stopped reporting · ${others.join(' + ')} keep deciding status · no page`,
      headline: `The ${missing} probe stopped reporting`,
      lede: `${LOCATION_NAMES[missing]} hasn’t reported for 3 min. ${others.join(' and ')} still vote, so statuses keep working — nobody is paged for this.`,
      facts: [
        // §15.3: SIN missed 03:12–03:16 → the email at 03:15 says since its last report, 03:12
        ['Since', input.lastBeatAt ? `${formatTime(input.lastBeatAt)} (last report)` : since],
        ['Still reporting', others.map((l) => LOCATION_NAMES[l]).join(' · ')],
        ['Effect', 'None on statuses while 2 locations report. If a second one stops, statuses freeze.'],
        ['What to check', `${PROBE_CHECK[missing]} — it reports every minute.`],
      ],
      buttons: probes,
    });
  }
  if (input.kind === 'probe_locations_low') {
    const active = PROBE_LOCATIONS.filter((l) => input.active?.includes(l));
    const missing = PROBE_LOCATIONS.filter((l) => !active.includes(l));
    return emailLayout(envelope, {
      color: C.warning,
      bar: C.warning,
      label: 'STATUSES FROZEN',
      pre: `${active.length ? `only ${active.join(', ')} is reporting` : 'no location is reporting'} · every site held at its last round`,
      headline: active.length === 1 ? 'Only 1 probe location is reporting' : 'No probe location is reporting',
      lede: 'A status needs at least 2 locations to vote, so statuses are frozen at the last complete round until a second location reports again.',
      facts: [
        ['Since', since],
        ['Still reporting', active.length ? active.map((l) => LOCATION_NAMES[l]).join(' · ') : 'None'],
        ['Missing', missing.map((l) => LOCATION_NAMES[l]).join(' · ')],
        [
          'Effect',
          'Every site keeps its status from its last complete round. No new incidents or recoveries until a second location reports.',
        ],
        ['What to check', `${missing.map((l) => PROBE_CHECK[l]).join(' · ')} — each reports every minute.`],
      ],
      buttons: probes,
    });
  }
  const queued = input.queued ?? 0;
  return emailLayout(envelope, {
    color: C.warning,
    bar: C.warning,
    label: 'VERIFIER BEHIND',
    pre: `${queued} jobs waiting · blocked sites wait longer for a verdict`,
    headline: 'The browser verifier is falling behind',
    lede: 'More than 5 verification jobs are waiting, so blocked sites wait longer for a verdict.',
    facts: [
      ['Since', since],
      ['Waiting', `${queued} jobs`],
      ['What to check', 'The verifier service on the BKK VPS (dxt-agent) and its sessions.'],
    ],
    buttons: [],
  });
}

/**
 * The flapping summary email (EmailAlert "VOCA · flapping", spec §19.4): to the owner in the
 * incident's thread at the same time as the Chat summary, replacing the RECOVERED emails held while
 * the site flapped. The owner's one button is "Add root cause" (the Resolve card, S07).
 */
export function buildFlapSummaryEmail(input: FlapSummaryEmailInput): EmailMessage {
  const { site, drops, owner, ack } = input;
  const { flips: n, last, counted, ranges, minutes } = flapCounts(drops, input.severity);
  const stable = last ? formatTime(last.end) : '';
  const total = formatDuration(minutes);
  const down = input.severity === 'down';
  const isOwner = addsRootCause(input.reason);
  return render(input, {
    template: 'flap_summary',
    color: C.positive,
    bar: C.positive,
    label: 'RECOVERED',
    pre: `${site} stable since ${stable} · flapped ×${n} · ${total} ${down ? 'down ' : ''}in total · root cause needed`,
    headline: `${site} is stable again`,
    lede: isOwner
      ? `${site} flapped ${n} times and has been stable for 15 min. Needs a root cause before it can be resolved.`
      : owner
        ? `${site} flapped ${n} times and has been stable for 15 min. Nothing needed from you. ${owner} adds the root cause.`
        : `${site} flapped ${n} times and has been stable for 15 min. Nothing needed from you.`,
    facts: [
      [`${down ? 'Down' : 'Had a problem'} ${timesWord(counted)}`, ranges],
      [down ? 'Down in total' : 'In total', total],
      ['Stable since', `${stable} — OK for 15 min`],
      [
        'Acknowledged',
        ack
          ? `${ack.by} at ${formatTime(ack.at)}`
          : input.pausedUntil
            ? `Not yet — outside response hours, timers paused until ${formatResume(input.pausedUntil, last?.end ?? input.pausedUntil)}`
            : 'Not yet',
      ],
      ...(owner
        ? [['Still to do', `Root cause (${owner}) — needed before it can be resolved`] as [string, string]]
        : []),
    ],
    buttons: isOwner
      ? [{ label: 'Add root cause', href: `${input.incidentUrl}#resolve`, primary: true }]
      : [{ label: 'Open incident', href: input.incidentUrl, primary: false }],
  });
}

/**
 * RECOVERED email for an auto-resolved PROBLEM (EmailAlert "Fuji Links · auto-resolved", spec §19.6):
 * on its first OK round, in the PROBLEM's thread, nothing to do.
 */
export function buildAutoResolvedEmail(input: AutoResolvedEmailInput): EmailMessage {
  const { site, keyPage } = input;
  const { duration } = downtime(input.flaggedAt, input.recoveredAt);
  const what = keyPage ? `${site} ${keyPage.path}` : site;
  return render(input, {
    template: 'recovered',
    color: C.positive,
    bar: C.positive,
    label: 'RECOVERED',
    pre: `${what} back to normal · cleared ${duration} after it was flagged · resolved automatically`,
    headline: `${what} is back`,
    lede: 'Resolved automatically — no root cause needed. Nothing to do.',
    facts: [
      ['Cleared', `${duration} after it was flagged`],
      ['Trigger', TRIGGER_LABELS[input.trigger]],
      ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
      ['Acknowledged', 'Nobody — it cleared first'],
      [
        'Status',
        'Resolved automatically on the first OK round — cleared within 5 min of being flagged, never acknowledged. No root cause needed.',
      ],
    ],
    buttons: [{ label: 'Open incident', href: input.incidentUrl, primary: true }],
  });
}

/**
 * DOWN AGAIN / PROBLEM AGAIN by email: only when the Chat reply couldn't be delivered (D-016
 * fallback to the backup and Admins) — the replies themselves are Chat only (D-024). Same words as
 * the Chat reply, in the incident's thread.
 */
export function buildAgainEmail(input: AgainEmailInput): EmailMessage {
  const down = input.severity === 'down';
  const label = down ? 'DOWN AGAIN' : 'PROBLEM AGAIN';
  const title = input.title.replace(/^(DOWN|PROBLEM) AGAIN · /, '');
  return render(input, {
    template: down ? 'down_again' : 'problem_again',
    color: down ? C.danger : C.warning,
    bar: down ? C.danger : C.warning,
    label,
    pre: `${title} · same incident ${formatIncidentId(input.incidentNumber)}`,
    headline: down ? `${input.site} is down again` : `${input.site} has a problem again`,
    lede: !isL0(input.reason)
      ? `${input.body} The Google Chat reply couldn’t be delivered, so this email is the alert.`
      : input.acknowledged
        ? `${input.body} ${input.acknowledged.by} acknowledged it at ${formatTime(input.acknowledged.at)}.`
        : `${input.body} ${yourPart(input.reason, input.site)} — please acknowledge or hand it over in the Chat thread.`,
    facts: [['Same incident', formatIncidentId(input.incidentNumber)]],
    buttons:
      isL0(input.reason) && !input.acknowledged
        ? [{ label: 'Acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true }]
        : [{ label: 'Open incident', href: input.incidentUrl, primary: true }],
  });
}

export interface NewCauseEmailInput extends EmailBaseInput {
  /** The new trigger's words ("Keyword") and what the incident was open for ("SSL expiring"). */
  now: string;
  was: string;
  /** The expiry it was open for, counted for when the email goes: "SSL certificate expires in 13 days (Tue 6 Oct)". */
  wasCause?: string | null;
  /** The full cause: "Found “บาคาร่า” on / (as Googlebot)". */
  cause: string;
  /** Its short form for the preheader: "“บาคาร่า” found on / (as Googlebot)". */
  summary?: string | null;
  /** When the new cause was seen (the round), and when the incident opened. */
  at: Date;
  openedAt: Date;
  /** An ack of the new cause itself (given during the D-047 grace). */
  acknowledged?: { by: string; at: Date } | null;
  /**
   * D-068 item 3 (spec §40.3, EmailAlert "New cause · acknowledged"): the ack of the expiry the new cause
   * set aside — this reader gave it; the new cause needs its own.
   */
  setAside?: { by: string; at: Date } | null;
  /** A DOWN incident back up with the expiry its only problem (Tao, 17 Nov). */
  afterDown?: boolean;
}

/** "SSL expiring" → "SSL expiry", "Domain expiring" → "domain expiry" (§40.3's sentence). */
const expiryNoun = (was: string) => was.replace(/ expiring$/, ' expiry').replace(/^Domain/, 'domain');

/**
 * D-067: an incident open for an SSL / domain expiry took a more urgent PROBLEM as its cause. In the
 * incident's thread, to L0 after the D-047 grace (or as the fallback when the Chat reply failed); to the
 * acker of the expiry when that ack was set aside (D-068). Nothing recovered, so not an AGAIN: "has a new
 * problem". Words and rows as EmailAlert "New cause · not acknowledged yet / acknowledged" (spec §40.3).
 */
export function buildNewCauseEmail(input: NewCauseEmailInput): EmailMessage {
  const inc = formatIncidentId(input.incidentNumber);
  const { now, was, setAside, acknowledged } = input;
  const what = input.afterDown
    ? `${input.cause}. ${input.site} was back up in ${inc} with ${was} still open; this new problem joins it.`
    : `${input.cause}. ${input.site} was already open as ${inc} for ${was}; this new problem joins it, and the incident now reads ${now}.`;
  const asks = !acknowledged && (isL0(input.reason) || !!setAside);
  const since = `${formatDay(input.openedAt, { weekday: true })} ${formatTime(input.openedAt)}`;
  return render(input, {
    template: 'problem_again',
    color: C.warning,
    bar: C.warning,
    label: `PROBLEM — NEW CAUSE: ${now.toUpperCase()}`,
    preStatus: 'PROBLEM',
    pre: [`new cause: ${now}`, input.summary, `was ${was}`, `same incident ${inc}`]
      .filter(Boolean)
      .join(' · '),
    headline: `${input.site} has a new problem`,
    lede: acknowledged
      ? `${what} ${acknowledged.by} acknowledged it at ${formatTime(acknowledged.at)}.`
      : setAside
        ? `${what} ${setAside.by} acknowledged earlier, so only ${setAside.by} is mentioned. That acknowledgement was for the ${expiryNoun(was)} — please acknowledge the new problem.`
        : !isL0(input.reason)
          ? `${what} The Google Chat reply couldn’t be delivered, so this email is the alert.`
          : what,
    facts: [
      ['New cause', `${now} · found ${formatTime(input.at)}`],
      ['Cause', input.cause],
      ['Was', input.wasCause ? `${was} — ${input.wasCause}` : was],
      [
        'Incident',
        input.afterDown
          ? `${inc}, open since ${since}`
          : setAside && !acknowledged
            ? `${inc} · now reads ${now} · not acknowledged for it yet`
            : `${inc}, open since ${since} · now reads ${now}`,
      ],
      acknowledged
        ? ['Acknowledged', `${acknowledged.by} at ${formatTime(acknowledged.at)}`]
        : setAside
          ? [
              'Acknowledged',
              `${setAside.by} at ${withDayIfNot(setAside.at, input.at, formatTime)} for ${was} — set aside, ${now} needs its own`,
            ]
          : asks
            ? ['Next step', 'Acknowledge to stop the PROBLEM reminders']
            : ['Next step', 'Open the incident to see who acknowledges it'],
    ],
    buttons: asks
      ? [
          { label: 'Acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true },
          { label: 'Open incident', href: input.incidentUrl, primary: false },
        ]
      : [{ label: 'Open incident', href: input.incidentUrl, primary: true }],
  });
}

/**
 * RESOLVED email (EmailAlert "Resolved email", spec §16.5, D-033): in the incident's thread to
 * everyone emailed about it, after the 10 s Undo window. Says who resolved it and the root cause —
 * people's own words, escaped like every value in the layout.
 */
export function buildResolvedEmail(input: ResolvedEmailInput): EmailMessage {
  const { site, resolvedBy } = input;
  const at = formatTime(input.resolvedAt);
  const lasted = resolvedLasted(input.drops);
  return render(input, {
    template: 'resolved',
    color: C.positive,
    bar: C.positive,
    label: 'RESOLVED',
    pre: `${site} · by ${resolvedBy} ${at} · root cause: ${input.rootCause}`,
    headline: `${site} is resolved`,
    lede: `Resolved by ${resolvedBy} at ${at}. Nothing needed from you.`,
    facts: [
      ['Root cause', input.rootCause],
      ['What happened', input.whatHappened],
      ...(input.whatFixedIt ? [['What fixed it', input.whatFixedIt] as [string, string]] : []),
      ...(lasted ? [lasted] : []),
    ],
    buttons: [{ label: 'Open incident', href: input.incidentUrl, primary: false }],
  });
}

/** "acknowledge by 10:03" in the Down email's preheader (EmailAlert); nothing while timers are paused. */
function ladderPre(ladder: LadderFacts | null | undefined, now: Date): string[] {
  if (!ladder || ladder.pausedUntil || !ladder.next) return [];
  return [`acknowledge by ${formatResume(ladder.next.at, now)}`];
}

/** The Next step row (EmailAlert Down / PROBLEM emails). */
function ladderFacts(
  ladder: LadderFacts | null | undefined,
  now: Date,
  severity: 'down' | 'problem',
  email = false,
): [string, string][] {
  const next = nextRow(ladder, now, severity, { email });
  return next ? [['Next step', next]] : [];
}

export interface StepEmailInput extends EmailBaseInput {
  /** The client-update record in words, on the L3 FYI (S11, EmailAlert "Client update · Marked by Bua 10:12 — …"). */
  clientUpdate?: string | null;
  severity: 'down' | 'problem';
  level: number;
  /** Minutes unacknowledged since the owner was told: Confirmed down, or a held PROBLEM's opening (D-034). */
  elapsedMin: number;
  confirmedAt: Date;
  /** The L0 person and when they were told: "Arm — Chat + email 09:48". */
  owner: string | null;
  /**
   * S20c (D-067 as amended): a new cause restarted this PROBLEM ladder — "Problem for: 1 h (new cause
   * 14:02:00 · was SSL expiring)", counted from the restart, and "Already told" at the restart.
   */
  newCause?: { at: Date; was: string } | null;
  /** This person is told for information (the Admin at L1); otherwise asked to act. */
  asFyi: boolean;
  /** Who was asked at this level, in words: "Ploy". */
  asked: string | null;
  /** The incident's cause line (EmailAlert L1 facts). */
  cause?: string | null;
  /** When the owner was told (a PROBLEM held for response hours: the opening, not detection). */
  toldAt?: Date;
  /**
   * When this step went. After a relapse `elapsedMin` counts only the down minutes (D-058), so
   * `toldAt + elapsedMin` no longer says when it was sent; without it, that sum is used.
   */
  sentAt?: Date | null;
  /**
   * When this drop was confirmed, for an incident down again (D-058): "Down for" then says the down
   * minutes (`elapsedMin`) "(down again 07:44)", not the days since the first drop.
   */
  downAgainAt?: Date | null;
  /** The Chat reply couldn't be delivered: this email is the alert (D-016 fallback). */
  fallback?: boolean;
  /** S10: what the step is — as `StepAlertInput.kind` (default `ask`). */
  kind?: 'ask' | 'ceo' | 'management' | 'fyi' | 'reminder';
  /** D-078: the FYI still ahead, for Management's "CEO + Bua get an FYI at 10:48". */
  fyiNext?: { who: string; at: Date } | null;
  /** This reader's role at the step: the FYI words differ for the CEO and the site's AM. */
  readerIs?: 'ceo' | 'site_am' | 'other';
  /** Everyone told before this step: "Arm (owner), Ploy (backup) and Tao were asked". */
  informed?: readonly string[];
  /** Who acknowledged, for the FYI: "Arm acknowledged at 10:07". */
  acked?: { by: string; at: Date } | null;
  /** The next level if nobody acknowledges: "L3 (CEO + Bua, no call) at 10:48". */
  nextStep?: string | null;
  /** D-078: on the L1 email, the Management step after it — "Management (Vee, Pim) at 10:18". */
  managementNext?: { names: readonly string[]; at: Date } | null;
  /** The step carries a voice call that stays off until approved (Tier 1 L2, D-009). */
  voiceConfigured?: boolean;
  /** `informed` with the roles the L2 lede names: "Arm (owner)", "Ploy (backup)", "Tao". */
  informedRoles?: readonly string[];
  /** The L2 email's "Already told" row: "Arm 09:48 · Ploy + Tao 10:03". */
  alreadyTold?: string | null;
  /** The Admin the CEO can call ("Open it to see the latest, or call Tao."). */
  admin?: string | null;
  /** What the ack stopped, for the FYI's Acknowledged row: "L1–L2 stopped". */
  stopped?: string;
  /** Sent with Escalate now while the engine was stopped (S12b, D-055): who sent it. */
  byHand?: string | null;
  /** The FYI's Status (D-078): the incident's latest note. */
  status?: StatusNote | null;
}

const andList = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? 'Nobody');

/**
 * The S10 step emails (EmailAlert "ESCALATED · L2" to the CEO and "FYI · L3" to the CEO and the AM; the
 * Tier 2–3 L2 reminder to the Admin, spec §16.5; the FYI nobody acknowledged is D-048's draft).
 */
/** Escalate now (S12b, spec §30.6): the level went because someone sent it, not on the engine's clock. */
const byHandFact = (input: StepEmailInput): [string, string][] =>
  input.byHand
    ? [['Sent', `By hand by ${input.byHand} — the status engine is down, so nothing escalates on its own`]]
    : [];

function otherStepEmail(
  input: StepEmailInput,
  kind: 'ceo' | 'management' | 'fyi' | 'reminder',
): EmailMessage {
  const { site } = input;
  const duration = formatDuration(input.elapsedMin);
  const informed = input.informed ?? [];
  const sentAt =
    input.sentAt ?? new Date((input.toldAt ?? input.confirmedAt).getTime() + input.elapsedMin * 60_000);
  const detected = withDayIfNot(input.confirmedAt, sentAt, formatTimeWithSeconds);
  const downFor: [string, string] = [
    'Down for',
    input.downAgainAt
      ? `${duration} (down again ${withDayIfNot(input.downAgainAt, sentAt, formatTimeWithSeconds)})`
      : `${duration} (confirmed down ${detected})`,
  ];
  const open = [{ label: 'Open incident', href: input.incidentUrl, primary: kind === 'ceo' }];
  if (kind === 'management') {
    // EmailAlert › L2 (Management), spec §43.11: one email per Management Admin, asked to step in.
    const asked = input.informedRoles ?? informed;
    const fyi = input.fyiNext
      ? ` — and ask for a status note: ${plainName(input.fyiNext.who)} get an FYI at ${formatTime(input.fyiNext.at)} if it’s still down`
      : '';
    return render(input, {
      template: 'down',
      color: C.warning,
      bar: C.warning,
      label: `ESCALATED · L${input.level}`,
      pre: `${site} down ${duration}, not acknowledged · please step in${informed.length ? ` · ${informed.join(', ')} informed` : ''}`,
      headline: `${site} down ${duration} — please step in`,
      lede: `Nobody has acknowledged. ${andList(asked)} ${informed.length > 1 ? 'were' : 'was'} asked. Call them, reassign, or acknowledge yourself${fyi}.`,
      facts: [
        ...byHandFact(input),
        downFor,
        ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
        ...(input.alreadyTold ? [['Already told', input.alreadyTold] as [string, string]] : []),
        ...(input.nextStep ? [['Next step', input.nextStep] as [string, string]] : []),
      ],
      buttons: [
        { label: 'Acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true },
        { label: 'Open incident', href: input.incidentUrl, primary: false },
      ],
    });
  }
  if (kind === 'ceo') {
    return render(input, {
      template: 'down',
      color: C.warning,
      bar: C.warning,
      label: `ESCALATED · L${input.level}`,
      pre: `${site} down ${duration}, not acknowledged${informed.length ? ` · ${informed.join(', ')} informed` : ''}`,
      headline: `${site} down ${duration} — nobody has acknowledged`,
      // EmailAlert L2 (CEO): "MuvMi (Tier 1) has been down 30 min … Arm (owner), Ploy (backup) and Tao
      // were asked. Open it to see the latest, or call Tao."
      lede: `${site} (Tier ${input.tier}) has been down ${duration} and nobody on the team has acknowledged. ${andList(input.informedRoles ?? informed)} ${informed.length > 1 ? 'were' : 'was'} asked. Open it to see the latest${input.admin ? `, or call ${input.admin}` : ''}.`,
      facts: [
        ...byHandFact(input),
        downFor,
        ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
        ...(input.alreadyTold ? [['Already told', input.alreadyTold] as [string, string]] : []),
        ...(input.voiceConfigured
          ? [['Voice call', 'Configured · off until approved'] as [string, string]]
          : []),
        ...(input.nextStep ? [['Next step', input.nextStep] as [string, string]] : []),
      ],
      buttons: open,
    });
  }
  if (kind === 'fyi') {
    const a = input.acked;
    const ackedWords = a ? `${a.by} acknowledged at ${formatTime(a.at)} and is working on it.` : null;
    const lede =
      input.readerIs === 'site_am'
        ? `For your information — ${site} is still down after ${duration} and ${a ? `${a.by} is on it` : 'nobody has acknowledged yet'}. If the client needs a second update, the draft on the incident page is current.`
        : `For your information — no action needed. ${ackedWords ?? `Nobody has acknowledged yet; ${andList(informed)} ${informed.length > 1 ? 'were' : 'was'} asked.`} This goes out because a Tier 1 site is still down after ${duration}.`;
    return render(input, {
      template: 'down',
      color: C.warning,
      bar: C.warning,
      label: `FYI · L${input.level}`,
      pre: `${site} still down ${duration} · ${a ? `acknowledged by ${a.by} ${formatTime(a.at)}` : 'not acknowledged'} · no action needed`,
      headline: a
        ? `${site} still down after ${duration} — ${a.by} is on it`
        : `${site} still down after ${duration} — not acknowledged yet`,
      lede,
      facts: [
        ...byHandFact(input),
        downFor,
        ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
        // EmailAlert FYI: "Acknowledged · Arm at 10:07 · L1–L2 stopped".
        ...(a
          ? [
              ['Acknowledged', `${a.by} at ${formatTime(a.at)} · ${input.stopped ?? 'L1–L2 stopped'}`] as [
                string,
                string,
              ],
            ]
          : []),
        // D-078 (Bua's item 3): the latest note as the status, and when they hear next.
        ['Status', statusWords(input.status, sentAt)],
        ...(input.clientUpdate ? [['Client update', input.clientUpdate] as [string, string]] : []),
        ['Next update', FYI_NEXT_UPDATE],
      ],
      buttons: [{ label: 'Open incident', href: input.incidentUrl, primary: false }],
    });
  }
  return render(input, {
    template: 'down',
    color: C.warning,
    bar: C.warning,
    label: `REMINDER · L${input.level}`,
    pre: `${site} down ${duration}, not acknowledged`,
    headline: `${site} still down — ${duration}, no ack`,
    lede: `${site} is still down after ${duration} and nobody has acknowledged. Acknowledge, or make sure the owner has it.`,
    facts: [
      ...byHandFact(input),
      downFor,
      ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
    ],
    buttons: [
      { label: 'Acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true },
      { label: 'Open incident', href: input.incidentUrl, primary: false },
    ],
  });
}

/**
 * The L1 email (EmailAlert "ESCALATED · L1", sent 10:03 to Ploy and Tao, one each): the backup is
 * asked to acknowledge, the Admin is told for information. A PROBLEM's L1 is the backup's first email
 * (EmailAlert: "first emailed with the 60-min reminder"). L2 / L3 and the reminder step: `otherStepEmail`.
 */
export function buildStepEmail(input: StepEmailInput): EmailMessage {
  // A D-016 fallback keeps the step's own form: an FYI stays an FYI, a reminder a reminder.
  const kind = input.kind ?? 'ask';
  if (kind !== 'ask' && input.severity === 'down') return otherStepEmail(input, kind);
  const { site } = input;
  const duration = formatDuration(input.elapsedMin);
  const down = input.severity === 'down';
  const owner = input.owner ?? 'The owner';
  // Sent `elapsedMin` after the owner was told: INC-0139's L1 at Fri 09:15 says "confirmed down Thu 24 Sep 22:14".
  const sentAt =
    input.sentAt ?? new Date((input.toldAt ?? input.confirmedAt).getTime() + input.elapsedMin * 60_000);
  const detected = withDayIfNot(input.confirmedAt, sentAt, formatTimeWithSeconds);
  // "Down for" / "Problem for" is how long it has been wrong, on the wall clock from detection — a held
  // PROBLEM's L1 at 10:00 says "11 h 46 min", as its ACK email does 5 min later (message-check round 3).
  const sinceDetected = formatDuration(
    Math.max(0, Math.floor((sentAt.getTime() - input.confirmedAt.getTime()) / 60_000)),
  );
  // EmailAlert L1 (D-078): "Management (Vee, Pim) at 10:18" — only on a DOWN, where L2 is theirs.
  const mg =
    down && input.managementNext?.names.length
      ? {
          who: `Management (${input.managementNext.names.join(', ')})`,
          at: formatTime(input.managementNext.at),
        }
      : null;
  const ask = input.fallback
    ? `${owner} hasn’t acknowledged. The Google Chat reply couldn’t be delivered, so this email is the alert.`
    : input.asFyi
      ? mg
        ? `For your information — ${input.asked ?? 'the next person'} has been asked to acknowledge. Nothing needed from you; if nobody acknowledges by ${mg.at}, ${mg.who} step in.`
        : `For your information — ${input.asked ?? 'the next person'} has been asked to acknowledge. Nothing needed from you.`
      : down
        ? `${owner} hasn’t acknowledged. Please acknowledge — you’re the next person for this incident.`
        : `${owner} hasn’t acknowledged. Please take it — you’re the next person for this incident.`;
  return render(input, {
    template: down ? 'down' : 'problem',
    color: C.warning,
    bar: C.warning,
    label: down ? `ESCALATED · L${input.level}` : 'STILL PROBLEM',
    // EmailAlert L1: "… not acknowledged · Next: Management at 10:18" (the token, as the Chat card says it)
    pre: down
      ? `${site} down ${duration}, not acknowledged${mg ? ` · Next: Management at ${mg.at}` : ''}`
      : `${site} problem not acknowledged for ${duration}`,
    headline: down
      ? `${site} still down — ${duration}, no ack`
      : `${site} still has a problem — ${duration}, no ack`,
    lede: ask,
    facts: [
      ...byHandFact(input),
      [
        down ? 'Down for' : 'Problem for',
        input.newCause && !down
          ? `${duration} (new cause ${withDayIfNot(input.newCause.at, sentAt, formatTimeWithSeconds)} · was ${input.newCause.was})`
          : input.downAgainAt
            ? `${duration} (${down ? 'down again' : 'again'} ${withDayIfNot(input.downAgainAt, sentAt, formatTimeWithSeconds)})`
            : `${sinceDetected} (${down ? 'confirmed down' : 'detected'} ${detected})`,
      ],
      ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
      ...(input.owner
        ? [
            [
              'Already told',
              `${input.owner} — Chat + email ${
                input.downAgainAt || input.newCause
                  ? withDayIfNot(input.toldAt ?? input.confirmedAt, sentAt, formatTime)
                  : formatResume(input.toldAt ?? input.confirmedAt, input.confirmedAt)
              }`,
            ] as [string, string],
          ]
        : []),
      ...(mg ? [['Next step', `${mg.who} at ${mg.at} if still not acknowledged`] as [string, string]] : []),
    ],
    buttons:
      input.asFyi && !input.fallback
        ? [{ label: 'Open incident', href: input.incidentUrl, primary: false }]
        : [
            { label: 'Acknowledge', href: `${input.incidentUrl}?ack=1`, primary: true },
            { label: 'Open incident', href: input.incidentUrl, primary: false },
          ],
  });
}

export interface ClientUpdateDueEmailInput extends EmailBaseInput {
  client: string;
  confirmedAt: Date;
  /** How long it had been down when the track fired, counted from the first failed check. */
  downMinutes: number;
  cause: string | null;
  acked: { by: string; at: Date } | null;
  /** No active AM: this goes to an Admin instead (D-052 item 2). */
  noAm: boolean;
  /** The incident page's Client update card (`#client-update`). */
  draftUrl: string;
  /** When it fell due: the confirmed time gets its day when it was another day (a Tier 2 night). */
  dueAt?: Date;
  /** Fired in the minute it recovered: "was down", not "has been down". */
  recovered?: boolean;
  /** Sent by hand while the engine was stopped (S12b, spec §30.7, D-055): who sent it, maybe before 15 min. */
  byHand?: string | null;
}

/** "Client update due" to the AM (EmailAlert, spec §14.11): primary "Open draft". S11. */
export function buildClientUpdateDueEmail(input: ClientUpdateDueEmailInput): EmailMessage {
  const { site, client } = input;
  const wait = input.tier === 1 ? '15 min' : '60 min inside response hours';
  return render(
    {
      ...input,
      reason: 'step',
      why: input.noAm
        ? `You got this because you’re an Admin and ${client} has no account manager in DxT Monitor.`
        : input.byHand
          ? `You got this because you’re the AM for ${client} and ${input.byHand} sent the reminder by hand while the status engine is down.`
          : `You got this because you’re the AM for ${client} and a Tier ${input.tier} site was down ${wait}.`,
    },
    {
      template: 'client_update_due',
      color: C.warning,
      bar: C.warning,
      label: 'CLIENT UPDATE DUE',
      pre: input.byHand ? `${site} down · draft ready · sent by hand` : `${site} down ${wait} · draft ready`,
      headline: `Tell ${client} what’s happening`,
      lede: input.byHand
        ? `${site} (${formatTier(input.tier)}) is down. ${input.byHand} sent this reminder by hand because the status engine is down. Please update the client and mark it on the incident page — the incident can’t be resolved until you do.`
        : `${site} (${formatTier(input.tier)}) ${input.recovered ? 'was' : 'has been'} down ${wait}. Please update the client and mark it on the incident page — the incident can’t be resolved until you do.`,
      facts: [
        [
          'Down for',
          `${formatDuration(input.downMinutes)} (confirmed down ${input.dueAt ? withDayIfNot(input.confirmedAt, input.dueAt, formatTimeWithSeconds) : formatTimeWithSeconds(input.confirmedAt)})`,
        ],
        ...(input.cause ? [['Cause', input.cause] as [string, string]] : []),
        ['Draft', 'Ready on the incident page — edit, send it to the client, then mark it'],
        ['Acknowledged', input.acked ? `${input.acked.by} at ${formatTime(input.acked.at)}` : 'Not yet'],
      ],
      buttons: [
        { label: 'Open draft', href: input.draftUrl, primary: true },
        { label: 'Open incident', href: input.incidentUrl, primary: false },
      ],
    },
  );
}
