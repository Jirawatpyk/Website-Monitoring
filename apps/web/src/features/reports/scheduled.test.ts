import { describe, expect, it } from 'vitest';
import { deliveryMeta, namesLine, nextDigest, nextDrafts, nextWeekly, scheduledCards } from './scheduled';

// Board clock: Fri 25 Sep 2026 10:07 Bangkok (03:07 UTC).
const FRI = new Date('2026-09-25T03:07:00Z');

describe('next runs (Bangkok)', () => {
  it.each([
    ['before 09:00 it is today', '2026-09-25T01:59:00Z', '2026-09-25T02:00:00.000Z', true],
    ['at 09:00 it is tomorrow', '2026-09-25T02:00:00Z', '2026-09-26T02:00:00.000Z', false],
    ['after 09:00 it is tomorrow', FRI.toISOString(), '2026-09-26T02:00:00.000Z', false],
  ])('digest: %s', (_, now, at, today) => {
    expect(nextDigest(new Date(now))).toEqual({ at: new Date(at), today });
  });

  it.each([
    ['a Friday → Monday', FRI.toISOString(), '2026-09-28T02:00:00.000Z'],
    ['Monday 08:59 → that Monday', '2026-09-28T01:59:00Z', '2026-09-28T02:00:00.000Z'],
    ['Monday 09:00 → the next Monday', '2026-09-28T02:00:00Z', '2026-10-05T02:00:00.000Z'],
    ['Sunday 23:30 → the next morning', '2026-09-27T16:30:00Z', '2026-09-28T02:00:00.000Z'],
  ])('weekly: %s', (_, now, at) => {
    expect(nextWeekly(new Date(now)).toISOString()).toBe(at);
  });

  it.each([
    ['mid-month → the 1st', FRI.toISOString(), '2026-09-30T23:00:00.000Z'],
    ['the 1st at 05:59 → that morning', '2026-10-31T22:59:00Z', '2026-10-31T23:00:00.000Z'],
    ['the 1st at 06:00 → next month', '2026-10-31T23:00:00Z', '2026-11-30T23:00:00.000Z'],
    ['December → January', '2026-12-09T07:00:00Z', '2026-12-31T23:00:00.000Z'],
  ])('drafts: %s', (_, now, at) => {
    expect(nextDrafts(new Date(now)).toISOString()).toBe(at);
  });
});

describe('the Scheduled reports card (S20b, D-083 item 8)', () => {
  it('on: the board’s next lines', () => {
    const [d, w, m] = scheduledCards(
      { daily: true, weekly: true, monthly: true },
      ['Bangkok Airways', 'ENEOS', 'MuvMi'],
      9,
      FRI,
    );
    expect(d!.note).toBe('Next tomorrow 09:00 · switching off takes effect now');
    expect(w!.note).toBe('Next Mon 28 Sep 09:00 · switching off takes effect now');
    expect(w!.noteShort).toBe('Next Mon 28 Sep 09:00');
    expect(m!.note).toBe('Next drafts Thu 1 Oct 06:00');
    expect(m!.text).toBe(
      'Drafts on the 1st at 06:00. Bangkok Airways, ENEOS and MuvMi are emailed from reports@ automatically; for the others the AM adds a note in TH or EN, then sends.',
    );
  });

  it('off: what stops, and from when', () => {
    const [d, w, m] = scheduledCards({ daily: false, weekly: false, monthly: false }, [], 9, FRI);
    expect(d!.note).toBe('Off — takes effect now · no digest tomorrow 09:00');
    expect(d!.noteShort).toBe('Off — no digest tomorrow 09:00');
    expect(w!.note).toBe('Off — takes effect now · Mon 28 Sep is skipped');
    expect(m!.note).toBe('Off — no drafts or automatic sends on 1 Oct');
    expect(m!.text).toBe(
      'Drafts on the 1st at 06:00. For each client the AM adds a note in TH or EN, then sends.',
    );
  });

  it('every client automatic, or one', () => {
    expect(scheduledCards({ daily: true, weekly: true, monthly: true }, ['A', 'B'], 2, FRI)[2]!.text).toBe(
      'Drafts on the 1st at 06:00. Every client is emailed from reports@ automatically.',
    );
    expect(scheduledCards({ daily: true, weekly: true, monthly: true }, ['A'], 2, FRI)[2]!.text).toContain(
      'A is emailed from reports@ automatically; for the others',
    );
  });
});

describe('the delivery meta line', () => {
  it.each([
    [
      ['Bangkok Airways', 'ENEOS', 'MuvMi'],
      9,
      'Bangkok Airways, ENEOS and MuvMi go out automatically; the other 6 clients wait for their AM to review and send (set per client in Settings › Organisation).',
    ],
    [
      ['MuvMi'],
      2,
      'MuvMi goes out automatically; the other client waits for their AM to review and send (set per client in Settings › Organisation).',
    ],
    [
      [],
      3,
      'Each client’s report waits for its AM to review and send (set per client in Settings › Organisation).',
    ],
    [['A'], 1, 'Every client’s report goes out automatically (set per client in Settings › Organisation).'],
    [[], 0, null],
  ])('%j of %i', (auto, n, line) => {
    expect(deliveryMeta(auto, n)).toBe(line);
  });

  it('joins names', () => {
    expect(namesLine([])).toBe('');
    expect(namesLine(['A'])).toBe('A');
    expect(namesLine(['A', 'B'])).toBe('A and B');
  });
});
