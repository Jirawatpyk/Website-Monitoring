import { formatMonth, formatPercent } from '@dxt/shared';
import { EMAIL_COLORS, escapeHtml, type EmailMessage } from './email-alerts';

/**
 * The email a client's report contacts get with the monthly PDF (S20b, D-083 item 7). No board draws
 * it; the words are D-083's. Subject and body in the client's language; the PDF stays English (D-073
 * item 8). Short on purpose: the PDF carries the figures.
 */

export type ReportLanguage = 'en' | 'th';

export interface ClientReportEmailInput {
  language: ReportLanguage;
  client: string;
  /** "2026-08". */
  month: string;
  /** The month's uptime (0–1); null when no site was watched. */
  uptime: number | null;
  outages: number;
  degraded: number;
  /** The AM's name; replies reach them. Null: no AM, the reply line is left out. */
  am: string | null;
}

const MONTHS_TH = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

function monthWords(month: string, language: ReportLanguage): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  // the 15th, so no time zone moves it to another month
  return `${language === 'th' ? MONTHS_TH[m - 1] : formatMonth(new Date(Date.UTC(y, m - 1, 15)))} ${y}`;
}

function incidentsLine(i: ClientReportEmailInput): string {
  const n = i.outages + i.degraded;
  if (i.language === 'th') {
    if (n === 0) return 'ไม่มี incident';
    const parts = [
      i.outages ? `ล่ม ${i.outages} ครั้ง` : null,
      i.degraded ? `ทำงานไม่ปกติ ${i.degraded} ครั้ง` : null,
    ].filter(Boolean);
    return `incident ${n} ครั้ง (${parts.join(', ')})`;
  }
  if (n === 0) return 'No incidents';
  const parts = [
    i.outages ? `${i.outages} outage${i.outages === 1 ? '' : 's'}` : null,
    i.degraded ? `${i.degraded} degraded` : null,
  ].filter(Boolean);
  return `${n} incident${n === 1 ? '' : 's'} (${parts.join(', ')})`;
}

/** The attached file's name: "<Client> uptime report <YYYY-MM>.pdf", without characters a file system refuses. */
export function clientReportFilename(client: string, month: string): string {
  const name = client
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${name} uptime report ${month}.pdf`;
}

export function clientReportEmail(i: ClientReportEmailInput): EmailMessage {
  const th = i.language === 'th';
  const month = monthWords(i.month, i.language);
  const figures = `Uptime ${i.uptime === null ? '—' : formatPercent(i.uptime)} · ${incidentsLine(i)}`;
  const subject = th
    ? `รายงาน uptime เว็บไซต์ · ${month} · ${i.client}`
    : `Website uptime report · ${month} · ${i.client}`;
  const lines = [
    th ? `เรียน ทีม ${i.client}` : `Dear ${i.client} team,`,
    th
      ? `แนบรายงาน uptime เว็บไซต์ประจำเดือน${month} มาพร้อมอีเมลนี้`
      : `Your website uptime report for ${month} is attached.`,
    figures,
    ...(i.am
      ? [
          th
            ? `มีคำถาม ตอบกลับอีเมลนี้ได้เลย จะถึงคุณ ${i.am} ผู้ดูแลบัญชีของท่าน`
            : `Questions? Reply to this email and it reaches ${i.am}, your account manager.`,
        ]
      : []),
    'DxT Solutions',
  ];
  const footer = th
    ? `คุณได้รับอีเมลนี้เพราะเป็นผู้รับรายงานของ ${i.client} ที่ DxT Solutions`
    : `You get this because you're a report contact for ${i.client} at DxT Solutions.`;

  const C = EMAIL_COLORS;
  // Outlook desktop uses the first font it has: Leelawadee UI / Tahoma carry Thai on Windows.
  const font = th
    ? "'Leelawadee UI', Tahoma, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
    : "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
  const p = (t: string, strong = false) =>
    `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${C.primary};${strong ? 'font-weight:600;' : ''}">${escapeHtml(t)}</p>`;
  // The project's email shell (emailLayout, weekly-email): nested presentation tables, 600 px, styles
  // on the tables (Gmail drops <body> styles), a viewport meta and a hidden preheader.
  const html = `<!doctype html>
<html lang="${i.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.canvas}">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(figures)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.canvas};font-family:${font}">
<tr><td align="center" style="padding:24px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="background:${C.surface};border:1px solid ${C.border};border-radius:8px;padding:24px 28px">
${lines.map((t) => p(t, t === figures)).join('')}
</td></tr>
<tr><td style="padding:16px 8px 0;text-align:center;font-size:12px;line-height:1.5;color:${C.secondary}">${escapeHtml(footer)}</td></tr>
</table>
</td></tr></table>
</body></html>`;
  const text = [...lines, '--', footer].join('\n\n');
  return { subject, html, text, headers: {} };
}
