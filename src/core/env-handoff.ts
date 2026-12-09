// **Secrets out of the environment the kernel shows.** A process's starting environment can be read by every other
// process of the same user for as long as it lives — macOS answers KERN_PROCARGS2 even inside the worker's seatbelt
// jail with sysctl-read denied (measured, security pass 2026-09-25), Linux has /proc/<pid>/environ — and setting
// `process.env` later changes nothing the kernel reports. So a process that lives (the client, the daemon, the relay)
// starts twice: launched, it hands its secret-shaped variables to a file only its owner can read, in the home the
// jail denies, and runs itself again without them; clean, it takes them back into its own memory and removes the
// file. Everything that reads `process.env` reads what it always read, and a child still inherits it — only the
// process itself no longer shows a key to whoever asks the kernel. The home is used only where it already stands: a
// command refused before it starts leaves nothing behind (and a client's very first open, before any home, is the
// one start that keeps its keys in sight — the daemon it starts finds the home made).
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { paths, writeOwnerOnly } from './paths.js';
import { compiled } from './runtime.js';

/** Set on the second start: what was handed over waits in the file named by this pid (`execve` keeps the pid). */
const HANDED = 'BRIEFY_ENV_HANDED';
const fileOf = (home: string, pid: number): string => join(home, `env-${String(pid)}.json`);

/** What the first start wrote, as names and values — none where the file is gone or not the shape it wrote. */
const keptIn = (file: string): readonly (readonly [string, string])[] => {
  try {
    const kept: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof kept === 'object' && kept !== null ? Object.entries(kept).filter((e): e is [string, string] => typeof e[1] === 'string') : [];
  } catch {
    return [];
  }
};

/** The second start: the handed-over values back into this process's memory, and the file gone. With nothing to take
 *  back, the process runs on as it would with no key exported. */
const takeBack = (home: string): void => {
  const file = fileOf(home, process.pid);
  for (const [name, value] of keptIn(file)) process.env[name] = value;
  rmSync(file, { force: true });
  Reflect.deleteProperty(process.env, HANDED);
};

/** `argv[0]` is the runtime and `argv[1]` the program: what the person typed starts after them. */
const TYPED_AT = 2;
/** This program again, as it was started: the binary is the program on its own; a runtime needs its loader and script. */
const again = (): string[] => (compiled ? [process.execPath, ...process.argv.slice(TYPED_AT)] : [process.execPath, ...process.execArgv, ...process.argv.slice(1)]);
const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

/** Hand the secrets over and start again clean — or, started clean, take them back. Where the runtime cannot start
 *  itself again, or there is no home to hold the file, the process runs on as it was launched: never a refusal to
 *  start. */
export const handOff = async (isSecret: (name: string) => boolean, home: string = paths.home): Promise<void> => {
  if (process.env[HANDED] !== undefined) {
    takeBack(home);
    return;
  }
  const secret = Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string' && isSecret(e[0]));
  if (secret.length === 0 || typeof process.execve !== 'function' || !isDirectory(home)) return;
  const clean = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string' && !isSecret(e[0])));
  try {
    await writeOwnerOnly(fileOf(home, process.pid), JSON.stringify(Object.fromEntries(secret)));
    process.execve(process.execPath, again(), { ...clean, [HANDED]: '1' });
  } catch {
    rmSync(fileOf(home, process.pid), { force: true });
  }
};
