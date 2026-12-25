// A program of the test's that stands in for a session's, found by the session's mark.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { signalPid } from './jail-fixture.js';
import { asOpened, OPENED } from './owner-mark.js';

export const gone = (pid: number): boolean => { try { signalPid(pid, 0); return false; } catch { return true; } };
/** Runs `script` with this mark, or none. */
export const markedProgram = (mark: string | null, script: string): ChildProcessByStdio<null, Readable, null> => {
  const env = asOpened(process.env);
  return spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'], env: mark === null ? env : { ...env, [OPENED]: mark } });
};
