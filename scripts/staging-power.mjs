#!/usr/bin/env node
// Pause the whole staging environment between test runs, and bring it back before one.
//
//   pnpm staging:pause  → Healthchecks staging checks paused → dxt-agent@staging stopped → Vercel project paused
//   pnpm staging:resume → Vercel project unpaused → wait until it answers → dxt-agent@staging started
//                         → Healthchecks staging checks resumed
//
// Why: staging's crons run every minute like production's and cost about as much Fluid memory
// (Tao, 2 Nov 2026), though staging is only used while testing. The order keeps it quiet: the agent
// stops before Vercel does (else it pings Healthchecks /fail), and the checks are paused first (else
// each one emails "down"). The project id is fixed here: this script can never pause production.
// Needs: the Vercel CLI signed in to the team, the VPS key (~/.ssh/dxt_vps, as deploy/release.sh), and
// HEALTHCHECKS_API_KEY in `.env.staging.local` (never committed; read at run time only).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STAGING_PROJECT = 'prj_WlfDfQ0sF9kWW1PtqVWYFINA2KSg';
export const TEAM = 'team_KLEKhF6PuSAbJSmgDpyEXES4';
export const STAGING_URL = 'https://monitor-staging.dxtspace.com/';
const VPS = process.env.DXT_VPS ?? 'root@38.60.233.62';
const VPS_KEY = process.env.DXT_VPS_KEY ?? path.join(os.homedir(), '.ssh', 'dxt_vps');
const HC_API = 'https://healthchecks.io/api/v3/checks/';
// Windows' own OpenSSH refuses the key file's permissions; Git's ssh (what release.sh runs in Git Bash)
// doesn't check them.
const GIT_SSH = 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe';
const SSH = process.env.DXT_SSH ?? (process.platform === 'win32' && existsSync(GIT_SSH) ? GIT_SSH : 'ssh');

/**
 * A Healthchecks API key sees one project's checks only: the key in `.env.staging.local` must come from
 * the project "DxT Monitor — staging" (its seven checks carry no "staging" in their names), so every
 * check it lists is staging's. A check named for production is refused, in case the wrong key is pasted.
 */
export function stagingChecks(checks) {
  const prod = checks.filter((c) => /prod/i.test(`${c.name ?? ''} ${c.tags ?? ''}`));
  if (prod.length)
    throw new Error(
      `this key sees production checks (${prod.map((c) => c.name).join(', ')}) — use the staging project's key`,
    );
  return checks;
}

/** The steps in order, as `[kind, action]` — the order is the point (see the header). */
export function stepsFor(command) {
  if (command === 'pause')
    return [
      ['healthchecks', 'pause'],
      ['agent', 'stop'],
      ['vercel', 'pause'],
    ];
  if (command === 'resume')
    return [
      ['vercel', 'unpause'],
      ['wait', 'ready'],
      ['agent', 'start'],
      ['healthchecks', 'resume'],
    ];
  throw new Error(`Unknown command: ${command}`);
}

/**
 * Whether the remaining steps still run when this one fails. The VPS can be unreachable (9 Dec 2026:
 * down for days): staging must still pause — its every-minute crons cost money — and still wake for a
 * run that doesn't need Bangkok. An unreachable VPS has no agent pinging anything, so skipping its step
 * breaks no ordering rule. Healthchecks and Vercel failures still stop the run.
 */
export const continuesOnFailure = (kind) => kind === 'agent';

function run(file, args) {
  // The Vercel CLI is a .cmd shim on Windows; every argument here is a constant of this file.
  // ssh is a real executable: no shell, so `&&` in its remote command runs on the VPS, not here.
  const shell = process.platform === 'win32' && file === 'vercel';
  const r = spawnSync(file, args, { encoding: 'utf8', shell });
  if (r.status !== 0) throw new Error(`${file} ${args[0]} failed: ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout;
}

async function healthchecks(action, apiKey) {
  const list = await fetch(HC_API, { headers: { 'X-Api-Key': apiKey } });
  if (!list.ok) throw new Error(`Healthchecks list: HTTP ${list.status}`);
  const checks = stagingChecks((await list.json()).checks ?? []);
  if (!checks.length) throw new Error('Healthchecks: no check named "staging" in this project');
  for (const c of checks) {
    const id = c.uuid ?? c.unique_key;
    const res = await fetch(`${HC_API}${id}/${action}`, { method: 'POST', headers: { 'X-Api-Key': apiKey } });
    // 409 on resume: a ping already resumed it (a cron ran as soon as staging woke) — that is the goal.
    if (!res.ok && !(action === 'resume' && res.status === 409))
      throw new Error(`Healthchecks ${action} "${c.name}": HTTP ${res.status}`);
  }
  return `${checks.length} check(s) ${action}d: ${checks.map((c) => c.name).join(', ')}`;
}

async function waitReady(timeoutMs = 180_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const res = await fetch(STAGING_URL, { redirect: 'manual' }).catch(() => null);
    if (res && res.status < 500) return `answers HTTP ${res.status}`;
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error(`${STAGING_URL} didn't answer within ${timeoutMs / 1000} s`);
}

async function main() {
  const command = process.argv[2];
  let steps;
  try {
    steps = stepsFor(command);
  } catch {
    console.error('Usage: node scripts/staging-power.mjs <pause | resume>');
    process.exit(2);
  }
  const envFile = path.resolve(import.meta.dirname, '..', '.env.staging.local');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const apiKey = process.env.HEALTHCHECKS_API_KEY;
  if (!apiKey) {
    console.error(`staging:${command} — HEALTHCHECKS_API_KEY is not set in .env.staging.local`);
    process.exit(1);
  }

  const skipped = [];
  for (const [kind, action] of steps) {
    try {
      let out;
      if (kind === 'healthchecks') out = await healthchecks(action, apiKey);
      else if (kind === 'agent')
        out = run(SSH, [
          '-i',
          VPS_KEY,
          VPS,
          `systemctl ${action === 'stop' ? 'disable' : 'enable'} --now dxt-agent@staging && systemctl is-active dxt-agent@staging || true`,
        ]).trim();
      else if (kind === 'vercel')
        out =
          run('vercel', [
            'api',
            `/v1/projects/${STAGING_PROJECT}/${action}?teamId=${TEAM}`,
            '--method',
            'POST',
          ]).trim() || 'ok';
      else out = await waitReady();
      console.info(`staging:${command} — ${kind} ${action}: ${out}`);
    } catch (err) {
      console.error(`staging:${command} — ${kind} ${action} FAILED: ${err.message}`);
      if (!continuesOnFailure(kind)) process.exit(1);
      skipped.push(`${kind} ${action}`);
    }
  }
  if (skipped.length) {
    console.error(
      `staging:${command} — done except: ${skipped.join(', ')} (the VPS didn't answer; redo it once it does)`,
    );
    process.exit(1);
  }
}

if (process.argv[1] && path.basename(process.argv[1]) === 'staging-power.mjs') await main();
