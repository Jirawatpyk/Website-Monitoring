import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isPush, question } from '../.claude/hooks/ask-before-ci-push.mjs';

const HOOK = fileURLToPath(new URL('../.claude/hooks/ask-before-ci-push.mjs', import.meta.url));

let repo;
// The pre-push hook sets GIT_DIR and friends; they would point these commands at the real repository.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'ignore' });
const write = (file, text) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
};
const commit = (message) => {
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', message);
};

let saved;
beforeEach(() => {
  saved = Object.entries(process.env).filter(([k]) => k.startsWith('GIT_'));
  for (const [k] of saved) delete process.env[k];
  repo = mkdtempSync(path.join(tmpdir(), 'ci-push-'));
  git('init', '-q');
  write('.github/workflows/ci.yml', 'a\n');
  write('src/a.ts', 'a\n');
  commit('base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  Object.assign(process.env, Object.fromEntries(saved));
});

test('knows a push from other commands', () => {
  assert.equal(isPush('git push -u origin fix/x'), true);
  assert.equal(isPush('git add -A && git commit -m "x" && git push'), true);
  assert.equal(isPush('git -C ../repo push origin HEAD'), true);
  assert.equal(isPush('git status'), false);
  assert.equal(isPush('git log; echo push'), false);
});

test('a push without CI files runs as usual', () => {
  write('src/a.ts', 'b\n');
  commit('code');
  assert.equal(question('git push', repo), null);
});

test('asks for a CI file in the commits, from a subfolder too', () => {
  write('.github/workflows/ci.yml', 'b\n');
  commit('ci');
  assert.match(question('git push', repo), /\.github\/workflows\/ci\.yml/);
  assert.match(question('git push', path.join(repo, 'src')), /\.github\/workflows\/ci\.yml/);
  assert.equal(question('git status', repo), null);
});

test('asks for a CI file not committed yet: changed, or new', () => {
  write('.github/workflows/ci.yml', 'b\n');
  write('.github/actions/setup/action.yml', 'a\n');
  const reason = question('git add -A && git commit -m x && git push', repo);
  assert.match(reason, /\.github\/actions\/setup\/action\.yml, \.github\/workflows\/ci\.yml/);
});

test('asks when it cannot read the repository', () => {
  git('update-ref', '-d', 'refs/remotes/origin/main');
  assert.match(question('git push', repo), /Could not read/);
});

test('the hook answers "ask" as Claude Code reads it, and stays silent otherwise', () => {
  const run = (command) =>
    spawnSync('node', [HOOK], {
      input: JSON.stringify({ tool_input: { command }, cwd: repo }),
      encoding: 'utf8',
    }).stdout;
  write('.github/workflows/ci.yml', 'b\n');
  assert.equal(JSON.parse(run('git push')).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(run('git status'), '');
});
