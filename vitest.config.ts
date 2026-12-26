import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import ShardsByTime from './scripts/test-shards.js';
import VitestStartReporter from './scripts/vitest-start-reporter.js';
import { walledHomes } from './src/providers/login-homes.js';
import { JAILED, socketScratch } from './src/workers/jail-backend.js';
import { ownChildren } from './src/workers/owner-mark.js';

// The harness tests boot daemons, spawn processes and wait on real files: 5 s is a fast laptop's budget, not a
// loaded CI runner's, and a test whose own `waitFor` budget equalled the timeout could never reach it (CI).
//
// Every test that boots a daemon, spawns the pool or scans a repo writes under BRIEFY_HOME and under the OS
// temp dir. Unset, that was the developer's own ~/.briefy — 2,242 orphaned worktree roots, a rewritten store
// and 28,000 temp repos found on 2026-09-02. A run gets one home of its own (`src/test-home.ts` makes it and
// takes it away); `scripts/evals.sh` does the same for the evals. Beside the real home, not under `os.tmpdir()`:
// the jail treats the platform's temp roots as scratch, and a unix socket path is capped near 100 bytes, which
// macOS's temp dir half spends.
// The home and the temp dir are siblings under one root, never nested: the jail denies every read under Briefy's
// home, and a temp repo a jailed worker must read has to stay outside it (E55).
// **Inside a jail, /tmp** (2026-10-13): no jail lets a process write the real home, so a goal's check and a worker's own
// test run failed to load this file at all (EPERM on mkdir) and read as a red main. /tmp is short, and every jail's to
// write; the tests that need the machine itself skip there (`src/workers/jail-fixture.ts`).
// Socket-capable leases keep the run beneath their private grant. The short name leaves room in sun_path for
// tmp/bcl-XXXXXX/s.sock; a legacy jail retains /tmp and keeps socket cases host-only.
export const testRoot = (env: NodeJS.ProcessEnv = process.env, pid: number = process.pid): string => {
  const scratch = socketScratch(env);
  return join(scratch ?? ((env[JAILED] ?? '') !== '' ? '/tmp' : homedir()), scratch === undefined ? `.briefy-test.${String(pid)}` : `t.${String(pid)}`);
};
/** The run's home and temp dir, siblings under its root. */
export const runDirs = (root: string): { readonly BRIEFY_HOME: string; readonly TMPDIR: string } => ({ BRIEFY_HOME: join(root, 'home'), TMPDIR: join(root, 'tmp') });
const root = testRoot();
// **No login of yours either** (task row 83): each CLI's home is an empty folder of the run's, by the variable the CLI
// reads it from (`providers/login-homes.ts`). The home stayed the developer's, so a daemon a test booted read their
// sign-ins and its front answered on them: 15,926 turns on the owner's plan from the unit tests between 17 Sep and
// 3 Oct 2026, 154M tokens, every session left in their own CLI's home. A run here sees what a CI runner sees: no login.
// Named here, made by `src/test-home.ts` (S192): more than a test run loads this file — knip, an editor — and a folder
// made on loading it outlived every run that never started (545 roots, 1.6 GB, on 2026-10-17).
const NO_LOGIN = walledHomes(join(root, 'no-login'));
// **What a run starts is the run's** (the owner, 2026-10-18: "it should auto clean its mess"): its forks, and all they
// start, carry this process's mark, so once the run is gone a daemon's sweep stops whatever it left (`workers/owned.ts`).
ownChildren();

// The suite runs on bun, the one runtime Briefy runs on (task row 16; `npm test` starts vitest under `bun --bun`): a
// suite green on node alone missed what bun does differently — its `realpath` opens the file it resolves (a daemon
// frozen on a macOS privacy prompt, a denied file said as missing) and a site module's reads went unfenced there
// (2026-09-26). zod is transformed with the tests: vitest's loader on bun dropped its `export * as z` binding and
// `z` read undefined.
export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    sequence: { sequencer: ShardsByTime },
    reporters: ['default', new VitestStartReporter({ starts: process.env['BRIEFY_VITEST_STARTS'] === '1' })],
    // A backstop for a test that hangs, never a deadline: at load 30–48 on 2026-10-28 most of the merge queue's red files
    // were tests that ran past 20 s and failed nothing (10 of 15 FAIL lines at 10:15, 7 of 13 at 03:11), and each round
    // sent good work back or halved it. Speed is the scale eval's to prove (AGENTS.md), not a unit test's clock.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    env: { ...runDirs(root), ...NO_LOGIN },
    globalSetup: ['src/test-home.ts', 'src/test-extension.ts'],
    setupFiles: ['src/test-own-home.ts'],
    server: { deps: { inline: ['zod'] } },
  },
});
