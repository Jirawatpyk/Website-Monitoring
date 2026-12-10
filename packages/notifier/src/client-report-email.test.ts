import { describe, expect, it } from 'vitest';
import { clientReportEmail, clientReportFilename } from './client-report-email';
import { sendEmail } from './email-send';

// D-083 item 7's words; sample client and AM are made up for the test.
const BASE = {
  client: 'Bangkok Airways',
  month: '2026-08',
  uptime: 0.9998,
  outages: 1,
  degraded: 0,
  am: 'Bua',
} as const;

describe('clientReportEmail (S20b, D-083 item 7)', () => {
  it('English: subject, the lines in order, the footer', () => {
    const m = clientReportEmail({ ...BASE, language: 'en' });
    expect(m.subject).toBe('Website uptime report · August 2026 · Bangkok Airways');
    expect(m.text.split('\n\n')).toEqual([
      'Dear Bangkok Airways team,',
      'Your website uptime report for August 2026 is attached.',
      'Uptime 99.98% · 1 incident (1 outage)',
      'Questions? Reply to this email and it reaches Bua, your account manager.',
      'DxT Solutions',
      '--',
      "You get this because you're a report contact for Bangkok Airways at DxT Solutions.",
    ]);
    expect(m.html).toContain('lang="en"');
  });

  it('Thai: subject and body in Thai, the figures line in Thai words', () => {
    const m = clientReportEmail({ ...BASE, language: 'th' });
    expect(m.subject).toBe('รายงาน uptime เว็บไซต์ · สิงหาคม 2026 · Bangkok Airways');
    expect(m.text.split('\n\n')).toEqual([
      'เรียน ทีม Bangkok Airways',
      'แนบรายงาน uptime เว็บไซต์ประจำเดือนสิงหาคม 2026 มาพร้อมอีเมลนี้',
      'Uptime 99.98% · incident 1 ครั้ง (ล่ม 1 ครั้ง)',
      'มีคำถาม ตอบกลับอีเมลนี้ได้เลย จะถึงคุณ Bua ผู้ดูแลบัญชีของท่าน',
      'DxT Solutions',
      '--',
      'คุณได้รับอีเมลนี้เพราะเป็นผู้รับรายงานของ Bangkok Airways ที่ DxT Solutions',
    ]);
  });

  it.each([
    [{ outages: 0, degraded: 0 }, 'en', 'Uptime 99.98% · No incidents'],
    [{ outages: 2, degraded: 1 }, 'en', 'Uptime 99.98% · 3 incidents (2 outages, 1 degraded)'],
    [{ outages: 0, degraded: 2 }, 'th', 'Uptime 99.98% · incident 2 ครั้ง (ทำงานไม่ปกติ 2 ครั้ง)'],
    [{ outages: 0, degraded: 0 }, 'th', 'Uptime 99.98% · ไม่มี incident'],
  ] as const)('the figures line %j %s', (counts, language, line) => {
    expect(clientReportEmail({ ...BASE, ...counts, language }).text).toContain(line);
  });

  it('no AM: no reply line; no figures: a dash', () => {
    const m = clientReportEmail({ ...BASE, am: null, uptime: null, language: 'en' });
    expect(m.text).not.toContain('Reply');
    expect(m.text).toContain('Uptime — · 1 incident (1 outage)');
  });

  it('escapes the client name in the HTML', () => {
    const m = clientReportEmail({ ...BASE, client: 'A <b>&</b> Co', language: 'en' });
    expect(m.html).toContain('A &lt;b&gt;&amp;&lt;/b&gt; Co');
    expect(m.html).not.toContain('<b>&</b>');
  });

  it('names the PDF without characters a file system refuses', () => {
    expect(clientReportFilename('Bangkok Airways', '2026-08')).toBe(
      'Bangkok Airways uptime report 2026-08.pdf',
    );
    expect(clientReportFilename('A/B: "C"', '2026-08')).toBe('A B C uptime report 2026-08.pdf');
  });
});

describe('sendEmail with an attachment and a reply-to (D-083)', () => {
  it('sends them in Resend’s fields', async () => {
    const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ id: 'e1' }), { status: 200 });
    };
    let body: Record<string, unknown> = {};
    const r = await sendEmail(clientReportEmail({ ...BASE, language: 'en' }), {
      apiKey: 're_test',
      from: 'DxT Solutions <reports@example.test>',
      to: ['ops@acme.test'],
      cc: ['bua@example.test'],
      replyTo: 'bua@example.test',
      attachments: [{ filename: 'x.pdf', content: 'JVBERi0=' }],
      idempotencyKey: 'notification-1',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(r).toEqual({ ok: true, id: 'e1' });
    expect(body).toMatchObject({
      reply_to: 'bua@example.test',
      attachments: [{ filename: 'x.pdf', content: 'JVBERi0=' }],
      cc: ['bua@example.test'],
    });
  });
});
