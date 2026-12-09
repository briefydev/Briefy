// What the two supervisors share (M15.1): the line that starts the daemon, and how a system tool is run — launchd
// on macOS and systemd --user on Linux keep the daemon alive the same way from here on.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import { ok, tryCatch, type Result } from './core/result.js';
import { makeHome } from './core/paths.js';
import { self } from './core/runtime.js';

const run = promisify(execFile);

/** What both supervisors need before they write anything: the line that starts the daemon, and the directories the
 *  unit and the store live in. The line is this program's own `daemon` verb (T13) — the binary, or bun over the
 *  sources, which it loads as they are (task row 16: bun alone; node needed a build first). */
export const supervisorReady = async (dir: string): Promise<Result<readonly string[], string>> => {
  await mkdir(dir, { recursive: true });
  await makeHome();
  const verb = self('daemon');
  return ok([verb.file, ...verb.args]);
};

/** A system tool as a function of its arguments, answering its stdout or the error it raised. */
export const tool = (file: string, lead: readonly string[] = []) => (args: readonly string[]): Promise<Result<string, Error>> => tryCatch(async () => (await run(file, [...lead, ...args])).stdout);
