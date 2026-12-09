import 'server-only';
import type { DbClient } from '@dxt/db';

/** The three scheduled-report switches (S20b, D-083 item 8). */
export interface ScheduledReports {
  daily: boolean;
  weekly: boolean;
  monthly: boolean;
  /** false until `migrate-production` adds them (every switch then reads on and can't be changed). */
  ready: boolean;
}

export const ALL_ON: ScheduledReports = { daily: true, weekly: true, monthly: true, ready: false };

/**
 * Reads the switches. The crons read them each run, so a change takes effect at once. A database
 * without them (the deploy runs before `migrate-production`) or a failed read counts every switch as
 * on: a report that should go is never held back by a read.
 */
export async function loadScheduledReports(db: Pick<DbClient, 'from'>): Promise<ScheduledReports> {
  const { data, error } = await db
    .from('organisation_settings')
    .select('daily_digest_on, weekly_summary_on, client_reports_on')
    .maybeSingle();
  if (error || !data) {
    console.error(JSON.stringify({ event: 'scheduled_reports_unreadable', code: error?.code ?? null }));
    return ALL_ON;
  }
  // Only an explicit false switches a report off.
  return {
    daily: data.daily_digest_on !== false,
    weekly: data.weekly_summary_on !== false,
    monthly: data.client_reports_on !== false,
    ready: true,
  };
}
