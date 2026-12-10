#!/usr/bin/env node
// Refuses `current_date` in supabase/tests/*.sql (retro 11 Nov 2026).
// The database runs in UTC, so `current_date` is the UTC date: from 00:00 to 07:00 Bangkok
// it is still Bangkok yesterday, and a test whose "tomorrow" is `current_date + 1` failed on
// main at night. Series days, report days and every user-facing date are Bangkok days.
import fs from 'node:fs';
import path from 'node:path';

export const BANGKOK_DATE = "(now() at time zone 'Asia/Bangkok')::date";

const CURRENT_DATE = /\bcurrent_date\b/i;

/** 1-based line numbers of every line that uses `current_date`. */
export function currentDateLines(text) {
  return text.split(/\r?\n/).flatMap((line, i) => (CURRENT_DATE.test(line) ? [i + 1] : []));
}

/** Every `current_date` in the .sql files of `dir`, as { file, line, text }. */
export function findCurrentDate(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .flatMap((name) => {
      const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/);
      return currentDateLines(lines.join('\n')).map((line) => ({
        file: name,
        line,
        text: (lines[line - 1] ?? '').trim(),
      }));
    });
}

export const TESTS_DIR = path.resolve(import.meta.dirname, '..', 'supabase', 'tests');
export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '..', 'supabase', 'migrations');

/**
 * A `;` in a comment inside a function body (retro S20c, S20b): `safeupdate.test.sql` splits every
 * body on `;` to find an UPDATE / DELETE without WHERE, so the comment's `;` cuts a statement in two
 * and the guard fails on a correct function. Checked in migrations from S20c on (older files are
 * applied and never edited). Returns 1-based line numbers.
 */
export function commentSemicolonLines(text) {
  let inBody = false;
  return text.split(/\r?\n/).flatMap((line, i) => {
    const comment = line.indexOf('--');
    const code = comment >= 0 ? line.slice(0, comment) : line;
    const hit = inBody && comment >= 0 && line.slice(comment).includes(';');
    // `$$` opens or closes a body (an even count on one line leaves it as it was)
    if ((code.match(/\$\$/g) ?? []).length % 2 === 1) inBody = !inBody;
    return hit ? [i + 1] : [];
  });
}

/** From S20b on: S20c's migration (20261209063615) is applied and holds some, harmlessly placed. */
export const COMMENT_GUARD_FROM = '20261209140000';

export function findCommentSemicolons(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql') && name >= COMMENT_GUARD_FROM)
    .sort()
    .flatMap((name) => {
      const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/);
      return commentSemicolonLines(lines.join('\n')).map((line) => ({
        file: name,
        line,
        text: (lines[line - 1] ?? '').trim(),
      }));
    });
}

function main() {
  const semis = findCommentSemicolons(MIGRATIONS_DIR);
  for (const f of semis)
    console.error(
      `supabase/migrations/${f.file}:${f.line}: ; in a comment inside a function body  ${f.text}`,
    );
  if (semis.length) {
    console.error(
      '\nA comment inside a function body must not hold ";" — safeupdate.test.sql splits bodies on it. Use "," or "—".',
    );
    process.exit(1);
  }
  const found = findCurrentDate(TESTS_DIR);
  if (found.length === 0) {
    console.info('supabase/tests: no current_date');
    return;
  }
  for (const f of found) console.error(`supabase/tests/${f.file}:${f.line}: current_date  ${f.text}`);
  console.error(
    `\n${found.length} use(s) of current_date, which is the UTC date (Bangkok yesterday from 00:00 to 07:00).` +
      `\nUse the Bangkok date instead: ${BANGKOK_DATE}`,
  );
  process.exit(1);
}

if (process.argv[1] && path.basename(process.argv[1]) === 'check-sql-tests.mjs') main();
