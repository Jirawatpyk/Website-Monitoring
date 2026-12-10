import { describe, expect, it } from 'vitest';
import { SEND_WORDS, sendView, sentTile, type SendInput } from './send-state';

// Boards Reports / MReports S20b (board clock Fri 25 Sep 10:07 Bangkok), D-083. Names are made up.
const BASE: SendInput = {
  monthKey: '2026-08',
  running: false,
  now: new Date('2026-09-25T03:07:00Z'),
  delivery: 'am',
  autoSince: null,
  draft: 'ok',
  needsRootCause: false,
  sends: [],
  canAct: true,
  contacts: ['ops@acme.test'],
};
const sent = (kind: 'auto' | 'manual' | 'resend', at: string, by: string | null = null) => ({
  kind,
  deliveredAt: at,
  failedAt: null,
  createdAt: at,
  by,
});

describe('sendView (S20b, D-083)', () => {
  it.each([
    ['an AM-sent client waiting', {}, 'Draft, AM sends', 'send', null],
    [
      'sent automatically on the 1st',
      { delivery: 'auto' as const, sends: [sent('auto', '2026-09-01T02:00:05Z')] },
      'Sent automatically 1 Sep',
      'resend',
      null,
    ],
    [
      'sent by the AM',
      {
        sends: [
          sent('manual', '2026-09-03T04:00:00Z', 'Thee'),
          sent('resend', '2026-09-10T04:00:00Z', 'Tao'),
        ],
      },
      'Sent by Thee 3 Sep',
      'resend',
      null,
    ],
    [
      'automatic, held by a missing root cause',
      { delivery: 'auto' as const, needsRootCause: true },
      'Held — sends once root causes are in',
      'send',
      SEND_WORDS.rootCause,
    ],
    [
      'a failed send',
      {
        sends: [
          {
            kind: 'manual' as const,
            deliveredAt: null,
            failedAt: '2026-09-03T04:10:00Z',
            createdAt: '2026-09-03T04:00:00Z',
            by: 'Thee',
          },
        ],
      },
      'Send failed — try again',
      'send',
      null,
    ],
    [
      'one in flight',
      {
        sends: [
          {
            kind: 'manual' as const,
            deliveredAt: null,
            failedAt: null,
            createdAt: '2026-09-25T03:06:00Z',
            by: 'Thee',
          },
        ],
      },
      'Sending now',
      'send',
      SEND_WORDS.sending,
    ],
  ])('%s', (_, over, pill, action, reason) => {
    const v = sendView({ ...BASE, ...over });
    expect(v.pill?.words).toBe(pill);
    expect(v.action).toBe(action);
    expect(v.reason).toBe(reason);
  });

  it('the running month: automatic or running, and Send off with its reason', () => {
    const run = { ...BASE, monthKey: '2026-09', running: true };
    expect(sendView({ ...run, delivery: 'auto' }).pill?.words).toBe('Sends automatically 1 Oct');
    expect(sendView(run).pill?.words).toBe('Month running');
    expect(sendView(run).reason).toBe('Month still running — the report drafts on 1 Oct.');
  });

  it('automatic before 09:00 on the 1st says when; a month that closed before it turned automatic is the AM’s', () => {
    const early = { ...BASE, delivery: 'auto' as const, now: new Date('2026-09-01T01:30:00Z') };
    expect(sendView(early).pill?.words).toBe('Sends automatically 1 Sep');
    const late = { ...BASE, delivery: 'auto' as const, autoSince: '2026-09-10T00:00:00Z' };
    expect(sendView(late).pill?.words).toBe('Draft, AM sends');
  });

  it('reasons in order: not yours, no draft, root cause, no contacts', () => {
    expect(sendView({ ...BASE, canAct: false, needsRootCause: true }).reason).toBe(SEND_WORDS.notYours);
    expect(sendView({ ...BASE, draft: null }).reason).toBe(SEND_WORDS.noDraft);
    expect(sendView({ ...BASE, draft: null }).pill).toBeNull(); // S20's "No draft yet" stays
    expect(sendView({ ...BASE, draft: 'unreadable' }).reason).toBe(SEND_WORDS.remaking);
    expect(sendView({ ...BASE, needsRootCause: true }).reason).toBe(SEND_WORDS.rootCause);
    expect(sendView({ ...BASE, contacts: [] }).reason).toBe(SEND_WORDS.noContacts);
  });

  it('the Resend line says how it went the first time', () => {
    expect(sendView({ ...BASE, sends: [sent('auto', '2026-09-01T02:00:05Z')] }).resendLine).toBe(
      'It already went out automatically on 1 Sep. The client gets a second copy.',
    );
    expect(sendView({ ...BASE, sends: [sent('manual', '2026-09-03T04:00:00Z', 'Thee')] }).resendLine).toBe(
      'It already went out on 3 Sep (sent by Thee). The client gets a second copy.',
    );
  });
});

describe('the Reports sent tile', () => {
  it('a closed month: sent / all, automatic and waiting', () => {
    const rows = [
      {
        view: sendView({ ...BASE, delivery: 'auto', sends: [sent('auto', '2026-09-01T02:00:05Z')] }),
        automatic: true,
      },
      {
        view: sendView({ ...BASE, delivery: 'auto', sends: [sent('auto', '2026-09-01T02:00:06Z')] }),
        automatic: true,
      },
      {
        view: sendView({ ...BASE, delivery: 'auto', sends: [sent('auto', '2026-09-01T02:00:07Z')] }),
        automatic: true,
      },
      ...Array.from({ length: 6 }, () => ({ view: sendView(BASE), automatic: false })),
    ];
    expect(sentTile(rows, '2026-08', false)).toEqual({
      label: 'Reports sent',
      value: '3 / 9',
      caption: '3 automatic · 6 drafts waiting for the AM',
    });
  });

  it('the running month: what the 1st will do', () => {
    const rows = [
      ...Array.from({ length: 3 }, () => ({ view: sendView(BASE), automatic: true })),
      ...Array.from({ length: 6 }, () => ({ view: sendView(BASE), automatic: false })),
    ];
    expect(sentTile(rows, '2026-09', true)).toEqual({
      label: 'Reports sent',
      value: '—',
      caption: '1 Oct: 3 automatic, 6 to their AM',
    });
  });
});

describe('the Monthly switch off (D-083 item 8)', () => {
  it('nothing goes by itself, and the words say the switch is off', () => {
    const auto = { ...BASE, delivery: 'auto' as const, monthlyOn: false };
    const v = sendView(auto);
    expect(v.automatic).toBe(false);
    expect(v.pill?.words).toBe('Draft, AM sends');
    expect(sendView({ ...auto, monthKey: '2026-09', running: true }).pill?.words).toBe('Month running');
    expect(sendView({ ...auto, monthKey: '2026-09', running: true }).reason).toBe(
      'Month still running — monthly reports are switched off.',
    );
    expect(sendView({ ...auto, draft: null }).reason).toBe(SEND_WORDS.monthlyOff);
  });

  it('contacts it can’t read: Send waits with a reason', () => {
    expect(sendView({ ...BASE, contacts: null }).reason).toBe(SEND_WORDS.unreadable);
  });
});

describe('sentTile with the Monthly switch off', () => {
  it('a month with no draft has nothing waiting for the AM (/verify 10 Dec)', () => {
    const off = { ...BASE, delivery: 'auto' as const, monthlyOn: false };
    const rows = [
      { view: sendView({ ...off, draft: null }), automatic: false },
      { view: sendView({ ...BASE, draft: null }), automatic: false },
      { view: sendView(BASE), automatic: false },
    ];
    expect(sentTile(rows, '2026-08', false, false)).toEqual({
      label: 'Reports sent',
      value: '0 / 3',
      caption: '0 automatic · 1 draft waiting for the AM',
    });
  });

  it('the running month promises nothing on the 1st', () => {
    const rows = [{ view: sendView({ ...BASE, running: true, monthKey: '2026-12' }), automatic: false }];
    expect(sentTile(rows, '2026-12', true, false).caption).toBe('Monthly reports are switched off');
    expect(sentTile(rows, '2026-12', true).caption).toBe('1 Jan: 0 automatic, 1 to their AM');
  });
});
