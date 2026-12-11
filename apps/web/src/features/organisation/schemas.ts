import { FORBIDDEN_GROUP_IDS, HOLIDAY_KINDS } from '@dxt/shared';
import { z } from 'zod';
import { HOLIDAY_NAME_MAX } from './holidays';
import { DAY_SET_LABELS, MAX_REPORT_CONTACTS, TIME_OPTIONS, type DaySet } from './model';

const time = z.string().refine((t) => TIME_OPTIONS.includes(t), 'Pick a time between 06:00 and 22:00');

/** Save the response hours (Organisation board's confirm): the board's choices and a required note. */
export const saveHoursSchema = z
  .object({
    days: z.enum(DAY_SET_LABELS as [DaySet, ...DaySet[]]),
    from: time,
    to: time,
    note: z
      .string()
      .trim()
      .min(1, 'Add a short note — it goes in the audit log with the change')
      .max(500, 'The note is too long'),
  })
  .refine((h) => h.from < h.to, { message: '“To” must be after “From”', path: ['to'] });
export type SaveHoursInput = z.input<typeof saveHoursSchema>;

const holidayName = z
  .string()
  .trim()
  .min(1, 'Give the day a name.')
  .max(HOLIDAY_NAME_MAX, 'Up to 100 characters.');

/** Add a holiday (OrganisationLists): a Bangkok date, a name and its kind; the SQL checks the range. */
export const addHolidaySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a day.'),
  name: holidayName,
  kind: z.enum(HOLIDAY_KINDS),
});
export type AddHolidayInput = z.input<typeof addHolidaySchema>;

export const renameHolidaySchema = z.object({ id: z.uuid(), name: holidayName });
export type RenameHolidayInput = z.input<typeof renameHolidaySchema>;

export const removeHolidaySchema = z.object({ id: z.uuid() });

// ── Shared forbidden words (S17 PR 3c) ──────────────────────────────────────
const changeNote = z
  .string()
  .trim()
  .min(1, 'Add a short note — it goes in the audit log with the change.')
  .max(500, 'The note is too long.');
/** Long enough for any phrase the table takes; the rules come from `phraseRefusal` and the SQL. */
const phraseText = z.string().max(200, 'Up to 60 characters.');

export const checkPhraseSchema = z.object({ phrase: phraseText });
export const addPhraseSchema = z.object({
  group: z.enum(FORBIDDEN_GROUP_IDS),
  phrase: phraseText,
  note: changeNote,
});
export type AddPhraseInput = z.input<typeof addPhraseSchema>;
export const removePhraseSchema = z.object({ id: z.uuid(), note: changeNote });
export type RemovePhraseInput = z.input<typeof removePhraseSchema>;

// ── Weekly summary recipients (D-080) ───────────────────────────────────────
export const setWeeklySchema = z.object({ userId: z.uuid(), on: z.boolean(), note: changeNote });
export type SetWeeklyInput = z.input<typeof setWeeklySchema>;

// ── Client report settings (S20b, D-083) ────────────────────────────────────
export const setReportSettingsSchema = z
  .object({
    clientId: z.uuid(),
    delivery: z.enum(['auto', 'am']),
    language: z.enum(['en', 'th']),
    emails: z
      .array(z.email({ error: (i) => `That isn’t an email address: ${String(i.input)}` }).max(254))
      .max(MAX_REPORT_CONTACTS, `A client can have up to ${MAX_REPORT_CONTACTS} report contacts.`),
    note: changeNote,
  })
  .refine((s) => s.delivery === 'am' || s.emails.length > 0, {
    message: 'Add a report contact before sending automatically.',
    path: ['emails'],
  });
export type SetReportSettingsInput = z.input<typeof setReportSettingsSchema>;

// ── Client status page (S21, D-084) ─────────────────────────────────────────
/** An empty slug takes the page down. */
export const setStatusPageSchema = z.object({
  clientId: z.uuid(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .refine((s) => s === '' || (s.length >= 3 && s.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)), {
      message: 'Use 3–40 lower-case letters, digits and single hyphens, like bangkok-airways.',
    }),
});
export type SetStatusPageInput = z.input<typeof setStatusPageSchema>;
