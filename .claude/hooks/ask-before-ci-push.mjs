// PreToolUse guard (retro 23 Dec 2026): `.claude/settings.json` asks before an Edit of a CI file, but a
// script run from the shell edits one without asking. A PR's CI runs the PR's own workflow files, which
// can read the repository secrets, so the push is the last moment for a person to look. Whatever tool
// made the change, ask when a `git push` would carry one.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CI_FILES = ['.github/workflows', '.github/actions'];

export const isPush = (command) => /\bgit\b[^\n;&|]*\bpush\b/.test(command);

/** CI files in the branch's commits, or not committed yet (one command may commit and push). */
export function changedCiFiles(cwd) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n')
      .filter(Boolean);
  const root = git('rev-parse', '--show-toplevel')[0];
  const paths = ['--', ...CI_FILES.map((dir) => `:(top)${dir}`)];
  const inRoot = (...args) => git('-C', root, ...args, ...paths);
  return [
    ...new Set([
      ...inRoot('diff', '--name-only', 'origin/main...HEAD'),
      ...inRoot('diff', '--name-only', 'HEAD'),
      ...inRoot('ls-files', '--others', '--exclude-standard'),
    ]),
  ].sort();
}

/** The question to put to the person, or null when the command may run as usual. */
export function question(command, cwd) {
  if (!isPush(command)) return null;
  let files;
  try {
    files = changedCiFiles(cwd);
  } catch {
    return 'Could not read which files this push carries. Check that no CI file is among them.';
  }
  if (files.length === 0) return null;
  return `This push carries CI files that can read the repository secrets: ${files.join(', ')}. Read those changes before allowing it (docs/workflow.md).`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = '';
  process.stdin.on('data', (chunk) => (input += chunk));
  process.stdin.on('end', () => {
    let call;
    try {
      call = JSON.parse(input);
    } catch {
      return;
    }
    const reason = question(call?.tool_input?.command ?? '', call?.cwd ?? process.cwd());
    if (!reason) return;
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: reason,
        },
      }),
    );
  });
}
