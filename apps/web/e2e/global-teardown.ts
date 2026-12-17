import {
  clearBeat,
  clearE2EStatusSlugs,
  localSupabaseEnabled,
  retireE2ESites,
} from './support/local-supabase';

/**
 * Once, after every project:
 *   · the monitor-fault specs (probes.spec.ts) age the shared engine beats, and the desktop and phone
 *     projects run them side by side — a per-file afterAll would clear them under the other project
 *     (S12b review). A beat that never ran is no fault: the seed state.
 *   · the `E2E …` sites the specs made stop being monitored (S12b retro: 100+ left behind slowed every
 *     local page and run).
 *   · the status-page spec's `e2e-…` addresses come off their clients (S21): its workers run side by side,
 *     so a per-worker afterAll would take a page down under another worker.
 */
export default async function globalTeardown(): Promise<void> {
  if (!localSupabaseEnabled) return;
  await clearBeat('engine-sweep');
  await clearBeat('engine-run');
  await retireE2ESites();
  await clearE2EStatusSlugs();
}
