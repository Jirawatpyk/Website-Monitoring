import { formatPercent } from '@dxt/shared';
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

const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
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
  return `${(language === 'th' ? MONTHS_TH : MONTHS_EN)[m - 1]} ${y}`;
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
  const font = th
    ? "'Noto Sans Thai', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
    : "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
  const p = (t: string, strong = false) =>
    `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${C.primary};${strong ? 'font-weight:600;' : ''}">${escapeHtml(t)}</p>`;
  const html =
    `<!doctype html><html lang="${i.language}"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin:0;padding:24px;background:${C.canvas};font-family:${font}">` +
    `<div style="max-width:560px;margin:0 auto;padding:28px;background:${C.surface};border:1px solid ${C.borderSubtle};border-radius:12px">` +
    lines.map((t) => p(t, t === figures)).join('') +
    `<p style="margin:20px 0 0;padding-top:14px;border-top:1px solid ${C.borderSubtle};font-size:12px;line-height:1.5;color:${C.secondary}">${escapeHtml(footer)}</p>` +
    `</div></body></html>`;
  const text = [...lines, '', footer].join('\n\n').replace(/\n\n\n\n/g, '\n\n');
  return { subject, html, text, headers: {} };
}
