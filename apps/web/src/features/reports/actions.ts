'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getAccess } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';

export type SwitchResult = { ok: true } | { ok: false; message: string };

const NOT_ADMIN = 'Only an Admin can change this.';
const switchSchema = z.object({ kind: z.enum(['daily', 'weekly', 'monthly']), on: z.boolean() });

/**
 * One scheduled-report switch (S20b, D-083 item 8): Admin only, at once, one
 * `organisation.scheduled_report` audit row in SQL. The crons read it on their next run.
 */
export async function setScheduledReport(input: { kind: string; on: boolean }): Promise<SwitchResult> {
  const parsed = switchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'Unknown report.' };
  const access = await getAccess();
  if (access.status !== 'active' || access.profile.role !== 'admin') return { ok: false, message: NOT_ADMIN };
  const db = await createClient();
  const { error } = await db.rpc('set_scheduled_report', { p_kind: parsed.data.kind, p_on: parsed.data.on });
  if (!error) {
    revalidatePath('/reports');
    return { ok: true };
  }
  if (error.code === '42501') return { ok: false, message: NOT_ADMIN };
  // The deploy runs before `migrate-production`: for those minutes the function doesn't exist yet.
  if (error.code === 'PGRST202')
    return { ok: false, message: 'This can’t be changed for a minute — try again shortly.' };
  return { ok: false, message: 'Couldn’t save. Check your connection and try again.' };
}
