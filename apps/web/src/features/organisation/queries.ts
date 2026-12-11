import 'server-only';
import {
  FORBIDDEN_GROUP_IDS,
  formatResponseHours,
  minutesToClock,
  timeToMinutes,
  type ForbiddenGroup,
  type Tier,
} from '@dxt/shared';
import type { ServerClient } from '@/lib/supabase/server';
import { bangkokToday, type Holiday, type Hours as HolidayHours } from './holidays';
import {
  daySetOf,
  TIME_OPTIONS,
  type Hours,
  type OrgClient,
  type OrgSite,
  type ReportDelivery,
} from './model';
import type { Phrase } from './phrases';
import { weeklyRecipientsOf, type WeeklyRecipients } from './weekly';

export interface OrganisationData {
  hours: Hours;
  /**
   * The stored hours in words when they aren't one of the editor's choices (days written by SQL
   * before S17, e.g. "Mon, Wed, Fri 09:00–18:00"); null otherwise. The page says so, and a save replaces them.
   */
  storedOther: string | null;
  /** Live sites (monitoring on): drafts and stopped sites aren't covered by the hours. */
  sites: OrgSite[];
  clients: OrgClient[];
  /** The database size in bytes; null when it couldn't be read (the card says so). */
  storageBytes: number | null;
  /** Company holidays from today (Bangkok) on. */
  holidays: Holiday[];
  /** The stored hours as numbers, for the holiday list's words (a day outside them changes nothing). */
  hoursNow: HolidayHours;
  /** When the page was read (ISO), so "today" is the same on the server and in the browser. */
  now: string;
  /** The shared forbidden list (S17 PR 3c, Admins read it); null when it couldn't be read. */
  phrases: Phrase[] | null;
  /** Who gets the weekly summary email (D-080); null when it couldn't be read. */
  weekly: WeeklyRecipients | null;
}

const GROUPS = new Set<string>(FORBIDDEN_GROUP_IDS);

/** The shared forbidden list as it grew. A failed read leaves the section saying so, not the page. */
export async function loadPhrases(db: Pick<ServerClient, 'from'>): Promise<Phrase[] | null> {
  const { data, error } = await db
    .from('forbidden_phrases')
    .select('id, phrase_group, phrase')
    .order('created_at')
    .order('id');
  if (error) {
    console.error(JSON.stringify({ event: 'forbidden_phrases_unreadable', error: error.message }));
    return null;
  }
  return data
    .filter((r) => GROUPS.has(r.phrase_group))
    .map((r) => ({ id: r.id, group: r.phrase_group as ForbiddenGroup, phrase: r.phrase }));
}

/**
 * The holidays from today on. Until `migrate-production` adds `kind` (the deploy runs first), the read
 * without it still lists them, as public holidays.
 */
export async function loadHolidays(db: Pick<ServerClient, 'from'>, now: Date): Promise<Holiday[]> {
  const from = bangkokToday(now);
  const full = await db.from('company_holidays').select('id, day, name, kind').gte('day', from).order('day');
  if (!full.error) return full.data.map((h) => ({ ...h, kind: h.kind === 'company' ? 'company' : 'public' }));
  // Only the missing column falls back; any other failure is a real one.
  if (full.error.code !== '42703') throw new Error(`company_holidays: ${full.error.message}`);
  console.error(JSON.stringify({ event: 'company_holidays_kind_missing' }));
  const bare = await db.from('company_holidays').select('id, day, name').gte('day', from).order('day');
  if (bare.error) throw new Error(`company_holidays: ${bare.error.message}`);
  return bare.data.map((h) => ({ ...h, kind: 'public' }));
}

/**
 * Who gets the weekly summary (D-080), from the active people. Until `migrate-production` adds the
 * flag (the deploy runs first) the CEO rule alone, with Add waiting. A failed read leaves the section
 * saying so, not the page.
 */
export async function loadWeeklyRecipients(db: Pick<ServerClient, 'from'>): Promise<WeeklyRecipients | null> {
  const [full, clients] = await Promise.all([
    db.from('profiles').select('id, display_name, role, gets_weekly_summary').eq('is_active', true),
    db.from('clients').select('am_user_id').not('am_user_id', 'is', null),
  ]);
  if (clients.error) {
    console.error(JSON.stringify({ event: 'weekly_recipients_unreadable' }));
    return null;
  }
  const amIds = new Set(clients.data.flatMap((c) => (c.am_user_id ? [c.am_user_id] : [])));
  if (!full.error) return weeklyRecipientsOf(full.data, amIds, true);
  if (full.error.code === '42703') {
    console.error(JSON.stringify({ event: 'weekly_recipients_flag_missing' }));
    const bare = await db.from('profiles').select('id, display_name, role').eq('is_active', true);
    if (!bare.error) return weeklyRecipientsOf(bare.data, amIds, false);
  }
  console.error(JSON.stringify({ event: 'weekly_recipients_unreadable' }));
  return null;
}

export interface ReportSettings {
  delivery: ReportDelivery;
  contacts: string[];
}

/**
 * Each client's report delivery and contacts (D-083; Admins read the contacts). Until `migrate-production`
 * adds them (the deploy runs first) null, so the column stays empty and Edit waits.
 */
export async function loadReportSettings(
  db: Pick<ServerClient, 'from'>,
): Promise<Map<string, ReportSettings> | null> {
  const [clients, contacts] = await Promise.all([
    db.from('clients').select('id, report_delivery'),
    db.from('client_report_contacts').select('client_id, email').order('email'),
  ]);
  if (clients.error || contacts.error) {
    console.error(
      JSON.stringify({
        event: 'report_settings_unreadable',
        code: clients.error?.code ?? contacts.error?.code ?? null,
      }),
    );
    return null;
  }
  return new Map(
    clients.data.map((c) => [
      c.id,
      {
        delivery: c.report_delivery === 'auto' ? 'auto' : 'am',
        contacts: contacts.data.filter((r) => r.client_id === c.id).map((r) => r.email),
      },
    ]),
  );
}

/**
 * Each client's status page address (S21, D-084). Null before `migrate-production` adds the column
 * (the deploy runs first): the column then shows nothing and set-up waits.
 */
export async function loadStatusSlugs(
  db: Pick<ServerClient, 'from'>,
): Promise<Map<string, string | null> | null> {
  const { data, error } = await db
    .from('clients')
    .select('id, status_slug')
    .overrideTypes<{ id: string; status_slug: string | null }[], { merge: false }>();
  if (error) {
    if (error.code !== '42703')
      console.error(JSON.stringify({ event: 'status_slugs_unreadable', code: error.code }));
    return null;
  }
  return new Map(data.map((c) => [c.id, c.status_slug]));
}

const hhmm = (t: string) => minutesToClock(timeToMinutes(t));

/** The Organisation page for an Admin (RLS as the user: staff read; the storage RPC is Admin-only). */
export async function loadOrganisation(db: ServerClient, now = new Date()): Promise<OrganisationData> {
  const [settings, sites, clients, storage, holidays, phrases, weekly, reports, slugs] = await Promise.all([
    db.from('organisation_settings').select('response_start, response_end, response_days').single(),
    db.from('sites').select('name, tier, client_id').eq('is_active', true).order('name'),
    db
      .from('clients')
      .select('id, name, is_internal, language, am:profiles!clients_am_user_id_fkey(display_name)')
      .order('name'),
    db.rpc('organisation_storage'),
    loadHolidays(db, now),
    loadPhrases(db),
    loadWeeklyRecipients(db),
    loadReportSettings(db),
    loadStatusSlugs(db),
  ]);
  if (settings.error) throw new Error(`organisation_settings: ${settings.error.message}`);
  if (sites.error) throw new Error(`sites: ${sites.error.message}`);
  if (clients.error) throw new Error(`clients: ${clients.error.message}`);
  if (storage.error) {
    console.error(JSON.stringify({ event: 'organisation_storage_unreadable', error: storage.error.message }));
  }

  const live = sites.data;
  const daySet = daySetOf(settings.data.response_days);
  const from = hhmm(settings.data.response_start);
  const to = hhmm(settings.data.response_end);
  const onGrid = TIME_OPTIONS.includes(from) && TIME_OPTIONS.includes(to);
  return {
    storedOther:
      daySet && onGrid
        ? null
        : formatResponseHours({
            startMin: timeToMinutes(settings.data.response_start),
            endMin: timeToMinutes(settings.data.response_end),
            days: settings.data.response_days,
          }),
    hours: {
      days: daySet ?? 'Mon–Fri',
      from: onGrid ? from : '09:00',
      to: onGrid ? to : '18:00',
    },
    sites: live.map((s) => ({ name: s.name, tier: s.tier as Tier })),
    clients: clients.data.map((c) => ({
      id: c.id,
      delivery: reports?.get(c.id)?.delivery ?? null,
      contacts: reports?.get(c.id)?.contacts ?? [],
      statusSlug: slugs ? (slugs.get(c.id) ?? null) : undefined,
      name: c.name,
      internal: c.is_internal,
      amName: c.am?.display_name ?? null,
      language: c.language === 'th' ? 'th' : 'en',
      sites: live.filter((s) => s.client_id === c.id).map((s) => s.name),
    })),
    storageBytes: storage.error ? null : Number(storage.data),
    holidays,
    phrases,
    weekly,
    now: now.toISOString(),
    hoursNow: {
      startMin: timeToMinutes(settings.data.response_start),
      endMin: timeToMinutes(settings.data.response_end),
      days: settings.data.response_days,
    },
  };
}
