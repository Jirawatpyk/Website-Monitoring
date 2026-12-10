import type { EmailMessage } from './email-alerts';

export type EmailSendResult =
  | { ok: true; id: string | null }
  /** `retryable`: a timeout, a network error, 429, 5xx or a concurrent request — worth another attempt. */
  | { ok: false; error: string; retryable: boolean };

export interface EmailSendOptions {
  apiKey: string;
  /** "DxT Monitor <alerts@…>". */
  from: string;
  /** One address, or several on one email (the weekly summary, D-081). */
  to: string | readonly string[];
  /** Copied in; left out of the request when empty (D-081). */
  cc?: readonly string[];
  /** Where a reply goes (a client report: its AM, D-083). */
  replyTo?: string;
  /** Files attached, as base64 (a client report's PDF, D-083). */
  attachments?: readonly { filename: string; content: string }[];
  /**
   * One key per message (`notification-<id>`): Resend answers a repeated key with the first
   * result for 24 h, so a retry after an unrecorded success never sends the email twice.
   */
  idempotencyKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const RESEND_URL = 'https://api.resend.com/emails';
// Provider messages can echo an address; an error is stored in the delivery log, so strip them.
// `,` and `;` end an address too: a list echoed as "a@x,b@y" leaves no domain behind (D-081).
const EMAIL_ADDRESS = /[^\s<>"'@,;]+@[^\s<>"'@,;]+/g;

/**
 * Sends one email through the Resend API. Never throws; the API key and the address never appear
 * in an error.
 */
export async function sendEmail(
  message: EmailMessage,
  {
    apiKey,
    from,
    to,
    cc,
    replyTo,
    attachments,
    idempotencyKey,
    timeoutMs = 10_000,
    fetchImpl = fetch,
  }: EmailSendOptions,
): Promise<EmailSendResult> {
  try {
    const res = await fetchImpl(RESEND_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify({
        from,
        to: typeof to === 'string' ? [to] : [...to],
        ...(cc?.length ? { cc: [...cc] } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(attachments?.length ? { attachments: attachments.map((a) => ({ ...a })) } : {}),
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { name?: unknown; message?: unknown };
      const detail = [body.name, body.message].filter((x) => typeof x === 'string').join(': ');
      return {
        ok: false,
        error: `HTTP ${res.status}${detail ? `: ${detail}` : ''}`
          .replace(EMAIL_ADDRESS, '<address>')
          .slice(0, 200),
        // 409 is worth a retry only while the same key is still in flight; a changed payload never is.
        retryable:
          res.status === 429 ||
          res.status >= 500 ||
          (res.status === 409 && body.name === 'concurrent_idempotent_requests'),
      };
    }
    const body = (await res.json().catch(() => ({}))) as { id?: unknown };
    return { ok: true, id: typeof body.id === 'string' ? body.id : null };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      return { ok: false, error: 'Timeout', retryable: true };
    }
    const cause =
      err instanceof Error ? (err as Error & { cause?: { code?: string } }).cause?.code : undefined;
    return { ok: false, error: cause ?? 'Network error', retryable: true };
  }
}
