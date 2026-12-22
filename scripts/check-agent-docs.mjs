#!/usr/bin/env node
// Keeps the guides Claude reads (every CLAUDE.md, supabase/docs/*.md) organised by topic
// (docs/workflow.md → Guides for Claude, retro 22 Dec 2026). They used to grow by one bullet per
// slice, so an early bullet went on saying what a later one had changed. Refused here:
//   1. a path in backticks that no file or folder in the repo matches;
//   2. a bullet, heading or paragraph that opens with a slice or decision number instead of its subject;
//   3. a guide over MAX_CHARS: split it by topic;
//   4. a supabase/docs file that supabase/CLAUDE.md doesn't list (nothing loads it by itself).
// Whether a rule is still true is for the writer and the reviewers: no script can tell.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');

/** Half of what Claude Code loads of a nested CLAUDE.md in a 200K context (40,000 characters). */
export const MAX_CHARS = 20_000;

const TOP_FOLDERS =
  /^(apps|packages|supabase|docs|scripts|src|app|features|server|components|lib|e2e|test|migrations|tests|access|staging|dev|deploy|\.claude|\.github)\//;
const FILE = /\.(ts|tsx|mjs|sql|md|json|toml|sh|yml)$/;
/** Placeholders, globs, routes, packages and installed files aren't paths of the repo. */
const NOT_A_PATH = /[\s<>*{}…$=:,'"|]|^[/@~]|^https?|node_modules|^\.env/;

export function isRepoPath(token) {
  return (
    !NOT_A_PATH.test(token) &&
    (FILE.test(token) ? /\w/.test(token[0]) || token[0] === '.' : TOP_FOLDERS.test(token))
  );
}

/** Is `token` a file or folder of the repo, from the root or as the end of a longer path? */
export function pathExists(token, files) {
  const wanted = `/${token.replace(/^(\.\.?\/)+/, '').replace(/\/$/, '')}`;
  return files.some((f) => {
    const full = `/${f}`;
    return full.endsWith(wanted) || full.includes(`${wanted}/`) || /^\.tsx?$/.test(full.split(wanted).at(-1));
  });
}

/** A fence line; "```x``` …" inside a sentence is not one. */
const FENCE = /^\s*```[^`]*$/;

/** The lines outside fenced code blocks, as { line, text }. */
function proseLines(text) {
  let fenced = false;
  return text.split(/\r?\n/).flatMap((t, i) => {
    if (FENCE.test(t)) {
      fenced = !fenced;
      return [];
    }
    return fenced ? [] : [{ line: i + 1, text: t }];
  });
}

/** An open fence would hide the rest of the guide from every other check. */
export function openFence(text) {
  const fences = text.split(/\r?\n/).flatMap((t, i) => (FENCE.test(t) ? [i + 1] : []));
  return fences.length % 2 ? [{ line: fences.at(-1), message: 'a code fence is never closed' }] : [];
}

export function missingPaths(text, files) {
  return proseLines(text).flatMap(({ line, text: t }) =>
    [...t.matchAll(/`([^`]+)`/g)]
      .map((m) => m[1].replace(/:\d+(-\d+)?$/, ''))
      .filter((token) => isRepoPath(token) && !pathExists(token, files))
      .map((token) => ({ line, message: `\`${token}\` is not in the repo` })),
  );
}

const MARKER = /^\s*(?:[-*]|\d+\.|#+)\s+/;
const NUMBER = /^\s*\**(?:S\d{2}[a-z]?|D-\d{3})\b/;

export function slicedLines(text) {
  return proseLines(text)
    .filter(({ text: t }, i, lines) => {
      // A line without a marker opens a paragraph only after a blank one; otherwise it carries one on.
      const opens = MARKER.test(t) || i === 0 || lines[i - 1].text.trim() === '';
      return opens && NUMBER.test(t.replace(MARKER, ''));
    })
    .map(({ line, text: t }) => ({
      line,
      message: `opens with a slice or decision number, not its subject: ${t.trim().slice(0, 60)}`,
    }));
}

export function tooLong(text) {
  return text.length > MAX_CHARS
    ? [{ line: 1, message: `${text.length} characters, over ${MAX_CHARS}: split it by topic` }]
    : [];
}

/** supabase/docs files missing from the topic table. */
export function unlistedTopics(guide, files) {
  return files
    .filter((f) => /^supabase\/docs\/[^/]+\.md$/.test(f))
    .map((f) => f.slice('supabase/'.length))
    .filter((f) => !guide.includes(`\`${f}\``))
    .map((f) => ({ line: 1, message: `\`${f}\` is not in the topic table` }));
}

export function repoFiles(root = ROOT) {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
    .split('\n')
    .filter((f) => f && fs.existsSync(path.join(root, f)));
}

export function checkGuides(root = ROOT) {
  const files = repoFiles(root);
  const guides = files.filter((f) => /(^|\/)CLAUDE\.md$/.test(f) || /^supabase\/docs\/[^/]+\.md$/.test(f));
  return guides.flatMap((file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    return [
      ...missingPaths(text, files),
      ...slicedLines(text),
      ...tooLong(text),
      ...openFence(text),
      ...(file === 'supabase/CLAUDE.md' ? unlistedTopics(text, files) : []),
    ].map((p) => ({ file, ...p }));
  });
}

function main() {
  const problems = checkGuides();
  if (problems.length === 0) {
    console.info("Claude's guides: paths exist, topics not slices, sizes fine");
    return;
  }
  for (const p of problems) console.error(`${p.file}:${p.line}: ${p.message}`);
  console.error(
    `\n${problems.length} problem(s). How the guides are written: docs/workflow.md → Guides for Claude`,
  );
  process.exit(1);
}

if (process.argv[1] && path.basename(process.argv[1]) === 'check-agent-docs.mjs') main();
