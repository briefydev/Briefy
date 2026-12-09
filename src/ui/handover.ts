// Giving the terminal to another program and taking it back (§12 phase 3: `^G` opens the plan in your editor).
// No pseudo-terminal is involved and none is needed: the client already owns a real tty, so the engine hands back
// every mode but its alternate screen, which it wipes, the program inherits stdin and stdout unchanged, and the screen
// is repainted when it exits — so nothing the program printed is left on your terminal once Briefy quits. That is why `vim`, `git rebase -i` and a login prompt all work here, and why nothing has to emulate
// a terminal. The leaving and the coming back are the terminal's (engine/terminal.ts); this is the program.
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { err, ok, type Result } from '../core/result.js';
import type { There } from './client.js';

/** `says`: one line printed on your own terminal as it is handed over, before the program draws — the one place a word
 *  is seen while another program holds the screen (a login's why, and how to leave it). */
export type Program = { readonly command: string; readonly args: readonly string[]; readonly cwd?: string; readonly says?: string };

/** Whatever can hand the screen to a program and take it back: the engine's terminal, or a test's stand-in. */
export type Handed = { readonly handOver: (p: Program) => Promise<Result<number, string>> };

/** `$VISUAL`, `$EDITOR`, or the one editor every machine has. */
export const editorFor = (env: Readonly<Record<string, string | undefined>>): Program => {
  const said = (env['VISUAL'] ?? env['EDITOR'] ?? '').trim();
  const [command = '', ...args] = said.split(/\s+/u).filter((p) => p !== '');
  return command === '' ? { command: 'vi', args: [] } : { command, args };
};

/** The editor on a file the daemon named: yours, here — or, with the daemon on another machine, that machine's own. */
export const editorOn = (env: Readonly<Record<string, string | undefined>>, args: readonly string[], there?: There): Program => {
  if (there !== undefined) return there.edit(args);
  const editor = editorFor(env);
  return { ...editor, args: [...editor.args, ...args] };
};

/** What a shell exits with when it found no program to run. */
const NOT_FOUND = 127;
/** Shells report a signal as 128 plus its number; a cancelled sign-in is 130, never a successful zero. */
const SIGNAL_EXIT = 128;
/** The daemon's machine has no editor (`There.edit` exits 127): said, rather than "edited" over a file nothing opened. */
export const noEditorThere = (ran: Result<number, string>, there?: There): string | null =>
  there !== undefined && ran.ok && ran.value === NOT_FOUND ? `no editor on ${there.target} — set EDITOR there, or install vi` : null;

/** The terminal handed to a program the daemon named (a vendor's sign-in): here, or on the daemon's machine. */
export const handedThere = (io: Handed, there?: There): Handed => (there === undefined ? io : { handOver: (p) => io.handOver({ ...there.run(p), ...(p.says === undefined ? {} : { says: p.says }) }) });

/** The program on the tty this process owns, until it exits: its exit code, or why it could not run. */
export const runInherited = (p: Program): Promise<Result<number, string>> =>
  new Promise((resolve) => {
    const child = spawn(p.command, [...p.args], { stdio: 'inherit', ...(p.cwd === undefined ? {} : { cwd: p.cwd }) });
    child.on('error', (e: Error) => {
      resolve(err(e.message));
    });
    child.on('exit', (status, signal) => {
      resolve(ok(status ?? (signal === null ? 1 : SIGNAL_EXIT + constants.signals[signal])));
    });
  });
