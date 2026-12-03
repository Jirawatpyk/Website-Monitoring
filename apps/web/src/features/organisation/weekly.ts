import { ROLE_LABELS, type Role } from '@dxt/shared';

/** One active person as the weekly summary section lists them. */
export interface WeeklyPerson {
  id: string;
  name: string;
  role: string;
  /** An added person who is also the CEO by rule (removing them here leaves the rule). */
  alsoCeo?: boolean;
}

/** The roles that may get the summary: it covers every client (the SQL refuses anyone else). */
const STAFF = new Set(['admin', 'responder', 'stakeholder', 'viewer']);

/**
 * Who gets the weekly summary email (D-080): the CEO rule (active Stakeholders who manage no client,
 * D-032 / D-056) and the people an Admin added. `others` are everyone else active, for the Add picker.
 * `ready` is false until `migrate-production` adds the flag (the deploy runs first): the list shows the
 * CEO rule and Add waits.
 */
export interface WeeklyRecipients {
  ceo: WeeklyPerson[];
  added: WeeklyPerson[];
  others: WeeklyPerson[];
  ready: boolean;
}

export interface WeeklyProfileRow {
  id: string;
  display_name: string;
  role: string;
  gets_weekly_summary?: boolean;
}

const byName = (a: WeeklyPerson, b: WeeklyPerson) => a.name.localeCompare(b.name);

/**
 * Splits the active people into the CEO rule, the added ones and the rest (each by name). An added
 * person is always listed as added — so they can be removed — even when the CEO rule covers them too.
 */
export function weeklyRecipientsOf(
  people: WeeklyProfileRow[],
  amIds: ReadonlySet<string>,
  ready: boolean,
): WeeklyRecipients {
  const out: WeeklyRecipients = { ceo: [], added: [], others: [], ready };
  for (const p of people) {
    if (!STAFF.has(p.role)) continue;
    const ceo = p.role === 'stakeholder' && !amIds.has(p.id);
    const person = { id: p.id, name: p.display_name, role: ROLE_LABELS[p.role as Role] ?? p.role };
    if (p.gets_weekly_summary) out.added.push(ceo ? { ...person, alsoCeo: true } : person);
    else if (ceo) out.ceo.push(person);
    else out.others.push(person);
  }
  out.ceo.sort(byName);
  out.added.sort(byName);
  out.others.sort(byName);
  return out;
}

/** The count line under the heading: "3 people get it by email". */
export const recipientsLine = (r: WeeklyRecipients) => {
  const n = r.ceo.length + r.added.length;
  return n === 0
    ? 'Nobody gets it by email yet'
    : `${n} ${n === 1 ? 'person gets' : 'people get'} it by email`;
};
