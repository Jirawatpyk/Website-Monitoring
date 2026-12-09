import 'server-only';
import { z } from 'zod';

/**
 * Server environment, validated on first use (not at import) so `next build` works without secrets.
 * Public values are read directly from `process.env.NEXT_PUBLIC_*` where needed.
 */
const serverEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  /** Public base URL; alert cards link to incidents under it (fallback: VERCEL_PROJECT_PRODUCTION_URL). */
  NEXT_PUBLIC_APP_URL: z.url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  CRON_SECRET: z.string().min(32, 'CRON_SECRET must be at least 32 characters'),
  INGEST_TOKEN: z.string().min(32, 'INGEST_TOKEN must be at least 32 characters'),
  /** The company Workspace domain, or several separated by commas (D-007): `eqho.com,omg-group.asia`. */
  ALLOWED_EMAIL_DOMAIN: z.string().min(1),
  GOOGLE_CHAT_ALERTS_WEBHOOK_URL: z.url().optional(),
  GOOGLE_CHAT_REPORTS_WEBHOOK_URL: z.url().optional(),
  RESEND_API_KEY: z.string().optional(),
  ALERT_EMAIL_FROM: z.string().optional(),
  /** The client reports' sender (S20b, D-083): "DxT Solutions <reports@…>". */
  REPORT_EMAIL_FROM: z.string().optional(),
  PROBE_SECRET_HEADER_NAME: z.string().default('X-DxT-Monitor'),
  PROBE_SECRET_HEADER_VALUE: z.string().optional(),
  /** The Bangkok VPS's fixed public IP, shown on Add site for a WAF allowlist (S05; not a secret). */
  BKK_PROBE_IP: z.string().optional(),
  HEALTHCHECKS_PING_URL_ENGINE: z.url().optional(),
  HEALTHCHECKS_PING_URL_PROBE_SIN: z.url().optional(),
  HEALTHCHECKS_PING_URL_PROBE_TYO: z.url().optional(),
  HEALTHCHECKS_PING_URL_NOTIFIER: z.url().optional(),
  HEALTHCHECKS_PING_URL_CRAWLER: z.url().optional(),
  /** S13 (D-066): the hourly expiry read; optional (the Healthchecks plan holds 20 checks). */
  HEALTHCHECKS_PING_URL_EXPIRY: z.url().optional(),
  /** S14 (D-056): pinged once the 09:00 digest is posted; a missing ping by 09:05 alerts Tao. */
  HEALTHCHECKS_PING_URL_REPORTS: z.url().optional(),
  /** S20 (D-073 item 13): the client report drafts, every 10 minutes; optional until the plan has room. */
  HEALTHCHECKS_PING_URL_REPORT_DRAFTS: z.url().optional(),
  /**
   * D-042: shared-list and crawler-view findings raise PROBLEM only when `on`; `off` logs them in
   * the engine summary. Production is on since S09c's week without a false positive (21 Oct 2026).
   */
  DEFACEMENT_ALERTS: z.enum(['on', 'off']).default('off'),
  /**
   * D-046: a changed home page fingerprint raises PROBLEM · Page change only when `on`; `off` logs it
   * in the engine summary (pageChangeHeld). Production is on since S09d's two-week record (28 Oct 2026).
   */
  PAGE_CHANGE_ALERTS: z.enum(['on', 'off']).default('off'),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    // Names only — never log values.
    const names = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid server environment: ${names}`);
  }
  cached = parsed.data;
  return cached;
}

/**
 * The probe facts Add site shows for a WAF allowlist (S05): the Bangkok VPS IP and the secret
 * header's name — never its value. Read on their own so a page doesn't need every server secret
 * (`serverEnv()` refuses to run without them, e.g. in the CI e2e job).
 */
/**
 * The client reports' sender address for the Send confirm's From line (S20b, D-083): "reports@…" out of
 * "DxT Solutions <reports@…>". Read on its own, as above: not a secret, and a page mustn't need them all.
 */
export function reportSenderAddress(): string {
  const from = process.env.REPORT_EMAIL_FROM?.trim() ?? '';
  return /<([^>]+)>/.exec(from)?.[1] ?? (from || 'reports@');
}

export function probeAllowlistInfo(): { bkkIp: string | null; secretHeaderName: string } {
  return {
    bkkIp: process.env.BKK_PROBE_IP?.trim() || null,
    secretHeaderName: process.env.PROBE_SECRET_HEADER_NAME?.trim() || 'X-DxT-Monitor',
  };
}
