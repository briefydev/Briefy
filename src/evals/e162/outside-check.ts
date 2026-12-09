import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readdirSync } from 'node:fs';
import { runCheck } from '../../harness/check-lane.js';
import { detectJailBackend, jailFor } from '../../workers/jail.js';
import { gitWritableOf } from '../../workers/worktree.js';
import { outsideProtectedPaths } from './outside-arm.js';
import { outsideRoot } from './outside-data.js';

const TEST_MS = 180_000;
export const outsideCheck = async (dir: string, line: string): Promise<{ readonly exit: number | null; readonly evidence: string; readonly timedOut: boolean }> => {
  const backend = detectJailBackend();
  if (!backend.ok || backend.value === 'off') throw new Error('outside grading requires a real jail');
  const grading = join(outsideRoot(), 'grading');
  const denied = [
    ...outsideProtectedPaths().filter((path) => path !== grading),
    ...readdirSync(grading).map((name) => join(grading, name)).filter((path) => path !== dir),
  ];
  const scratch = join(dir, '.outside-tmp');
  mkdirSync(scratch);
  const jail = jailFor({ backend: backend.value, worktree: dir, ...gitWritableOf(dir), scratch, net: 'local', home: homedir(), denied, vendor: [] });
  const ran = await runCheck(dir, jail.wrap('/bin/sh', ['-c', line]), { ms: TEST_MS });
  return { exit: ran.exit, timedOut: ran.timedOut, evidence: `${ran.stdout}\n${ran.stderr}` };
};
