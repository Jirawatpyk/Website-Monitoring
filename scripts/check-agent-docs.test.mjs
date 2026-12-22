import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkGuides,
  isRepoPath,
  MAX_CHARS,
  missingPaths,
  openFence,
  slicedLines,
  tooLong,
  unlistedTopics,
} from './check-agent-docs.mjs';

const FILES = ['apps/web/src/lib/auth/public-paths.ts', 'apps/web/vercel.json', 'supabase/docs/access.md'];

test('a path that moved is flagged on its line; a full, shortened or folder path is not', () => {
  const text = [
    '`apps/web/src/lib/auth/public-paths.ts`, `lib/auth/public-paths.ts`, `public-paths.ts`',
    '`src/lib/auth/`, `vercel.json`, `../lib/auth/public-paths.ts`, `lib/auth/public-paths`',
    '`src/lib/public-paths.ts`',
  ].join('\n');
  assert.deepEqual(missingPaths(text, FILES), [
    { line: 3, message: '`src/lib/public-paths.ts` is not in the repo' },
  ]);
});

test('a longer file name does not hide a missing one', () => {
  assert.equal(missingPaths('`paths.ts`', FILES).length, 1);
});

test('routes, packages, globs, placeholders, functions and env files are not paths', () => {
  for (const token of [
    '/api/ingest',
    '@dxt/engine',
    '*.int.test.ts',
    'src/features/<area>/CLAUDE.md',
    'engine_checks',
    'OK / PROBLEM',
    '.env.staging.local',
    'node_modules/next/dist/docs/',
    'incidents.manual_at',
  ])
    assert.equal(isRepoPath(token), false, token);
});

test('a fenced block is not read', () => {
  assert.deepEqual(missingPaths('```\n`src/gone.ts`\n```', FILES), []);
  assert.deepEqual(slicedLines('```\n- S14: x\n```'), []);
});

test('a line that opens with a slice or decision number is flagged', () => {
  const text = [
    '- S14 (FR-12, D-056): the digest',
    '- D-080: the weekly section',
    '  - **D-001:** blocked',
    '## S20b sending',
    '',
    'S10 (D-048): `ladderDue` also …',
  ].join('\n');
  assert.deepEqual(
    slicedLines(text).map((p) => p.line),
    [1, 2, 3, 4, 6],
  );
});

test('a number later in the line is a citation, and look-alikes are fine', () => {
  const text = [
    '- **Ack** (D-016, S02b): …',
    '- SQL never works out hours',
    '- S3 buckets',
    '- S256 is the challenge',
    '- pauses (D-058,',
    '  D-004): levels kept',
  ].join('\n');
  assert.deepEqual(slicedLines(text), []);
});

test('a line number after a path is ignored, the path is still checked', () => {
  assert.equal(missingPaths('`public-paths.ts:12`, `apps/web/vercel.json:3-9`', FILES).length, 0);
  assert.equal(missingPaths('`gone.ts:12`', FILES).length, 1);
});

test('a fence that is never closed is flagged; triple backticks inside a sentence open none', () => {
  assert.deepEqual(openFence('a\n```\nx'), [{ line: 2, message: 'a code fence is never closed' }]);
  assert.deepEqual(openFence('```ts\nx\n```'), []);
  assert.equal(missingPaths('```x``` is a fence\n`gone.ts`', FILES).length, 1);
});

test('a guide over the limit is flagged', () => {
  assert.equal(tooLong('x'.repeat(MAX_CHARS)).length, 0);
  assert.equal(tooLong('x'.repeat(MAX_CHARS + 1)).length, 1);
});

test('a topic file the table leaves out is flagged', () => {
  assert.equal(unlistedTopics('| Users | `docs/access.md` |', FILES).length, 0);
  assert.equal(unlistedTopics('no table', FILES).length, 1);
});

// Runs in CI through `pnpm test:coverage`, which doesn't run `pnpm check`.
test("the repo's guides pass", () => {
  assert.deepEqual(checkGuides(), []);
});
