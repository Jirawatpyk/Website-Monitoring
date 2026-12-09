import 'server-only';
import type { AccountEventFacts } from './account-facts';
import type { SeriesFacts } from './series-facts';
import type { Database, DbClient, Json } from '@dxt/db';
import type { ChatMessage, EmailMessage } from '@dxt/notifier';
import type { ResponseHours, Trigger } from '@dxt/shared';
import { loadResponseHours } from '../escalation/response-hours';
import type { OncallEventFacts } from './oncall-facts';

export type Notification = Database['public']['Tables']['notifications']['Row'];

/** A daily digest or weekly summary as queued (S14, D-056): sent as stored, never re-rendered. */
export interface ReportRow {
  id: string;
  kind: 'daily' | 'weekly';
  chat: ChatMessage;
  /**
   * `addressing` (D-081): the weekly summary goes once, TO and CC these user ids. A row queued before it
   * has none and goes to its own person alone.
   */
  email: (EmailMessage & { addressing?: { to: string[]; cc: string[] } }) | null;
}

export interface Owner {
  id: string;
  display_name: string;
  google_chat_user_id: string | null;
}

/** What a message is rendered from: its incident, the site and owners, and who acknowledged. */
export interface IncidentFacts {
  id: string;
  number: number;
  state: string;
  /** A PROBLEM's messages are worded as one (spec §19, D-022). */
  severity: 'down' | 'problem';
  trigger: Trigger;
  started_at: string;
  detected_at: string;
  /** When its first alert went, if a mute held it back (D-036): the ladder counts from here. */
  alerted_at?: string | null;
  /** S20c: a new cause restarted the PROBLEM ladder here (D-067); absent before the migration. */
  ladder_restarted_at?: string | null;
  acked_at: string | null;
  recovered_at: string | null;
  acker: { display_name: string; google_chat_user_id?: string | null } | null;
  /** The person on call L0 paged (S10, D-048), frozen when the ladder clock started; null = the owner. */
  l0?: (Owner & { is_active: boolean; role: string }) | null;
  /**
   * The timeline: the `detected` one carries the cause line; `detected` / `relapsed` / `recovered`
   * give the drops (DOWN AGAIN "Down 7 min so far", the flapping summary).
   */
  incident_events?: { type: string; payload: Json; at?: string }[];
  sites: {
    name: string;
    tier: number;
    primary: Owner | null;
    backup: Owner | null;
    /** The client and its AM: the client-update messages name both (S11). */
    client?: { name?: string; am: Owner | null } | null;
  };
  /** The policy it opened with and the level fired (S08, D-034); null before S08. */
  escalation_plan?: Json | null;
  escalation_level?: number;
  /** Who "Admin" names and the Tier 2–3 hours, for the ladder's words (attached by loadFacts). */
  ladder?: LadderEnv;
  /** The client-update record (S11) for the ACKNOWLEDGED / RECOVERED / L3 FYI "Client update" row. */
  client_update_required?: boolean;
  client_update_due_at?: string | null;
  client_updated_at?: string | null;
  client_update_note?: string | null;
  client_update_not_needed?: boolean;
  client_updater?: { display_name: string } | null;
}

/** An Admin alert that isn't about one incident (D-019). */
export interface SystemAlertFacts {
  id: string;
  kind: string;
  opened_at: string;
  context: Json;
}

export interface Recipient {
  id: string;
  email: string;
  display_name: string;
  /** For a mention reply about a window (D-037). */
  google_chat_user_id?: string | null;
}

/** A maintenance window or mute and its people, for its messages (S09b, D-037). */
export interface WindowFactsRow {
  id: string;
  kind: 'maintenance' | 'mute';
  starts_at: string;
  ends_at: string;
  reason: string;
  created_at: string;
  created_by: string | null;
  approved_at: string | null;
  creator: { display_name: string } | null;
  approver: { display_name: string } | null;
  sites: { name: string; tier: number; primary: Owner | null; backup: Owner | null };
  /** The series it belongs to (S14): its rule words the "· series every Tue" tag. */
  series?: { rule: Json } | null;
}

export interface Facts {
  incidents: Map<string, IncidentFacts>;
  systemAlerts: Map<string, SystemAlertFacts>;
  /** Maintenance windows and mutes (S09b), with every active Admin and the response hours. */
  windows: Map<string, WindowFactsRow>;
  windowEnv: { admins: Owner[]; hours: ResponseHours } | null;
  /** Active people only: a deactivated account gets no email. */
  recipients: Map<string, Recipient>;
  /** `incident:user` (or `window:user`) → the first email that person was really sent (the thread root). */
  firstEmail: Map<string, { id: string }>;
  /** On-call events (S10 B2b), attached by the dispatcher. */
  oncall?: Map<string, OncallEventFacts>;
  /** Reports (S14): the card and email rendered at 09:00, attached by the dispatcher. */
  reports?: Map<string, ReportRow>;
  /** Repeating series (S14, D-057), attached by the dispatcher. */
  series?: SeriesFacts;
  /** Account events (S16 PR 4, spec §34), attached by the dispatcher. */
  account?: Map<string, AccountEventFacts>;
}

/** Loads the incidents, system alerts and email recipients of a batch of claimed messages. */
export async function loadFacts(
  db: DbClient,
  rows: readonly Notification[],
  now: Date = new Date(),
): Promise<Facts> {
  const incidentIds = [...new Set(rows.flatMap((n) => (n.incident_id ? [n.incident_id] : [])))];
  const alertIds = [...new Set(rows.flatMap((n) => (n.system_alert_id ? [n.system_alert_id] : [])))];
  const windowIds = [
    ...new Set(rows.flatMap((n) => (n.maintenance_window_id ? [n.maintenance_window_id] : []))),
  ];
  const userIds = [...new Set(rows.flatMap((n) => (n.user_id ? [n.user_id] : [])))];
  const none = Promise.resolve({ data: [], error: null });
  // S20c: `ladder_restarted_at` (D-067). A deploy runs before migrate-production adds it (42703):
  // read again without it — no ladder has restarted yet — so no message waits.
  const readIncidents = (restart: boolean) => {
    // Typed as a plain string: the rows are typed by `overrideTypes` (a union of two select strings
    // sends the client's parser too deep).
    const cols: string = `id, number, state, severity, trigger, started_at, detected_at, alerted_at,${restart ? ' ladder_restarted_at,' : ''} acked_at, recovered_at,
         escalation_plan, escalation_level, client_update_required, client_update_due_at, client_updated_at,
         client_update_note, client_update_not_needed,
         client_updater:profiles!incidents_client_updated_by_fkey(display_name),
         acker:profiles!incidents_acked_by_fkey(display_name, google_chat_user_id),
         l0:profiles!incidents_l0_user_id_fkey(id, display_name, google_chat_user_id, is_active, role),
         incident_events(type, payload, at),
         sites!inner(name, tier,
           primary:profiles!sites_primary_owner_id_fkey(id, display_name, google_chat_user_id),
           backup:profiles!sites_backup_owner_id_fkey(id, display_name, google_chat_user_id),
           client:clients(name, am:profiles!clients_am_user_id_fkey(id, display_name, google_chat_user_id)))`;
    return db
      .from('incidents')
      .select(cols)
      .in('id', incidentIds)
      .overrideTypes<IncidentFacts[], { merge: false }>();
  };
  const incidentRead = readIncidents(true).then((r) =>
    r.error?.code === '42703' ? readIncidents(false) : r,
  );
  const [incidents, alerts, people, emails, ladder, windows, windowEmails] = await Promise.all([
    incidentRead,
    alertIds.length
      ? db.from('system_alerts').select('id, kind, opened_at, context').in('id', alertIds)
      : none,
    userIds.length
      ? db
          .from('profiles')
          .select('id, email, display_name, google_chat_user_id')
          .in('id', userIds)
          .eq('is_active', true)
      : none,
    userIds.length && incidentIds.length
      ? db
          .from('notifications')
          .select('id, incident_id, user_id')
          .eq('channel', 'email')
          .eq('status', 'sent')
          .in('incident_id', incidentIds)
          .in('user_id', userIds)
          .order('created_at')
      : none,
    incidentIds.length || windowIds.length ? loadLadderEnv(db, now) : Promise.resolve(null),
    windowIds.length
      ? db
          .from('maintenance_windows')
          .select(
            `id, kind, starts_at, ends_at, reason, created_at, created_by, approved_at,
             creator:profiles!maintenance_windows_created_by_fkey(display_name),
             approver:profiles!maintenance_windows_approved_by_fkey(display_name),
             series:maintenance_series!maintenance_windows_series_id_fkey(rule),
             sites!inner(name, tier,
               primary:profiles!sites_primary_owner_id_fkey(id, display_name, google_chat_user_id),
               backup:profiles!sites_backup_owner_id_fkey(id, display_name, google_chat_user_id))`,
          )
          .in('id', windowIds)
          .overrideTypes<WindowFactsRow[], { merge: false }>()
      : none,
    userIds.length && windowIds.length
      ? db
          .from('notifications')
          .select('id, maintenance_window_id, user_id')
          .eq('channel', 'email')
          .eq('status', 'sent')
          .in('maintenance_window_id', windowIds)
          .in('user_id', userIds)
          .order('created_at')
      : none,
  ]);
  if (incidents.error) throw new Error(`incidents: ${incidents.error.message}`);
  if (alerts.error) throw new Error(`system_alerts: ${alerts.error.message}`);
  if (people.error) throw new Error(`profiles: ${people.error.message}`);
  if (emails.error) throw new Error(`notifications: ${emails.error.message}`);
  if (windows.error) throw new Error(`maintenance_windows: ${windows.error.message}`);
  if (windowEmails.error) throw new Error(`notifications: ${windowEmails.error.message}`);

  type Sent = { id: string; incident_id: string; user_id: string | null };
  const firstEmail = new Map<string, { id: string }>();
  for (const e of (emails.data ?? []) as Sent[]) {
    const key = `${e.incident_id}:${e.user_id}`;
    if (!firstEmail.has(key)) firstEmail.set(key, { id: e.id });
  }
  type WindowSent = { id: string; maintenance_window_id: string; user_id: string | null };
  for (const e of (windowEmails.data ?? []) as WindowSent[]) {
    const key = `${e.maintenance_window_id}:${e.user_id}`;
    if (!firstEmail.has(key)) firstEmail.set(key, { id: e.id });
  }
  return {
    incidents: new Map(incidents.data.map((i) => [i.id, ladder ? { ...i, ladder } : i])),
    systemAlerts: new Map(((alerts.data ?? []) as SystemAlertFacts[]).map((a) => [a.id, a])),
    windows: new Map(((windows.data ?? []) as WindowFactsRow[]).map((w) => [w.id, w])),
    windowEnv: windowIds.length ? ladder : null,
    recipients: new Map(((people.data ?? []) as Recipient[]).map((p) => [p.id, p])),
    firstEmail,
  };
}

/** The facts the engine or the ack stored with the message (`notifications.context`). */
export function contextOf(context: Json): Record<string, Json | undefined> {
  return context && typeof context === 'object' && !Array.isArray(context) ? context : {};
}

/** Who the ladder's tokens name beyond a site's own people, and the Tier 2–3 hours. */
export interface LadderEnv {
  /** The ladder's Admins: active Admins who aren't Management (D-078 3a, `escalation_people`). */
  admins: Owner[];
  /** D-078: the Admins tagged Management (the `management` token). */
  management?: Owner[];
  /** The CEO (D-032): every active stakeholder who manages no client — `escalation_people`'s rule. */
  ceo?: Owner[];
  hours: ResponseHours;
}

/**
 * Every active Admin ("Admin" in a step), the CEO and the response hours: the ladder's words (S08,
 * D-034; S10). A failed read renders the messages without the ladder (null) instead of holding every
 * alert back.
 */
async function loadLadderEnv(db: DbClient, now: Date): Promise<LadderEnv | null> {
  const [people, ams, hours] = await Promise.all([
    db
      .from('profiles')
      .select('id, display_name, google_chat_user_id, role, is_management')
      .in('role', ['admin', 'stakeholder'])
      .eq('is_active', true),
    db.from('clients').select('am_user_id').not('am_user_id', 'is', null),
    loadResponseHours(db, now),
  ]);
  const error = people.error ?? ams.error;
  if (error) {
    console.error(JSON.stringify({ event: 'ladder_people_unreadable', error: error.message }));
    return null;
  }
  const managing = new Set((ams.data ?? []).map((c) => c.am_user_id));
  const owner = ({ id, display_name, google_chat_user_id }: Owner) => ({
    id,
    display_name,
    google_chat_user_id,
  });
  const rows = (people.data ?? []) as (Owner & { role: string; is_management: boolean })[];
  return {
    admins: rows.filter((p) => p.role === 'admin' && !p.is_management).map(owner),
    management: rows.filter((p) => p.role === 'admin' && p.is_management).map(owner),
    ceo: rows.filter((p) => p.role === 'stakeholder' && !managing.has(p.id)).map(owner),
    hours,
  };
}

/**
 * "Owner / on-call": who L0 names by the owner token — the person on call L0 paged while an active
 * Admin / Responder, else the site's owner (SQL `escalation_people`, S10).
 */
export function l0Of(i: IncidentFacts): Owner | null {
  const l = i.l0;
  if (l && l.is_active && (l.role === 'admin' || l.role === 'responder'))
    return { id: l.id, display_name: l.display_name, google_chat_user_id: l.google_chat_user_id };
  return i.sites.primary;
}

/** Whether the L0 person is the person on call rather than the owner. */
export const l0IsOnCall = (i: IncidentFacts) => {
  const l = l0Of(i);
  return l !== null && l.id !== i.sites.primary?.id;
};
