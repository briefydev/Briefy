// A real terminal for a worker (M17 17.2, plan.md 7.8 D3): the program runs on a pseudo-terminal at a fixed size,
// inside the jail — so what it draws is what a developer's own terminal would show and every process it starts is
// still the jail's child. Bun's own pty (task row 128; the one file that reaches for a bun API, as `db.ts` is SQLite's):
// no native module (R3), and no helper process beside the program.
//
// It was script(1), a FIFO and a `cat` feeding it, an outer shell and its watcher, and a `stty` started on every
// resize: five processes and 4.9 MB a terminal, a resize 4.7 ms to the program where a pty-host's took 0.71
// (measured 2026-10-10). Now, and why:
//  · the pty is opened *outside* the jail and the program runs inside it (R20 review): a jail that lets a worker open
//    a pseudo-terminal lets it ioctl every tty the developer owns. The wrapper (`wrapOnTty`) learns its own tty and
//    the jail admits that one path and no other.
//  · the program leads its own session on that pty, so its signals are its own: Ctrl+C reaches it, and the daemon's
//    own signals (a Ctrl+C on a foreground daemon) never do. A kill walks its descendants too, which may have left
//    its group.
//  · a resize is the pty's own call: the program hears SIGWINCH as from any terminal, 0.35 ms after it was asked.
//  · a flood is met by the program waiting (`room-vt.ts`): a pty is read whenever it has bytes, so the program is
//    stopped instead (SIGSTOP) while the terminals' thread catches up, and goes on (SIGCONT) once it has.
//  · a daemon gone takes its programs with it: its end closes the pty, and the program is hung up as by any terminal.
import { execFileSync } from 'node:child_process';
import { PTY } from '../core/budgets.js';
import type { Size } from '../core/cell.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Jail } from './jail.js';

type Variables = Readonly<Record<string, string>>;
/** What a program starts with: read when it starts, so a terminal that stays open keeps no copy of what is given as a function. */
export type StartsWith = Variables | (() => Variables);
export const variablesOf = (env: StartsWith): Variables => (typeof env === 'function' ? env() : env);

export type PtyOptions = {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: StartsWith;
  readonly jail: Jail;
  readonly size: Size;
  /** The bytes the program wrote to its terminal, as they arrive. */
  readonly onData: (bytes: string) => void;
  /** The program is gone: its exit code (null when a signal ended it), and why it could not run where it could not. */
  readonly onExit: (code: number | null, said: string) => void;
};

export type Pty = {
  readonly pid: number;
  /** Bytes typed into the terminal, as keystrokes would be; in order, synchronously. */
  readonly write: (bytes: string | Uint8Array) => void;
  /** SIGTERM to the group and every descendant, SIGKILL after the grace; resolves once the program has exited and its
   *  end has been said (`onExit`) — what a room reopening on the same task waits for (`harness/rooms.ts reopen`). */
  readonly kill: () => Promise<void>;
  /** The terminal's rectangle changes (17.3): the pty's own size, and the program hears SIGWINCH. False once the
   *  program has gone. */
  readonly resize: (size: Size) => boolean;
  /** The program waits, and goes on (rooms task row 3): stopped while what it wrote is read, as on any terminal that
   *  cannot keep up — its next write would block there; here it does not run at all until it is let go on. */
  readonly pause: () => void;
  readonly resume: () => void;
};

/** How long the pty may still hand over what the program wrote, once the program has exited: a child of its that kept
 *  the terminal open is let go of after this, and the end is said. */
const DRAIN_MS = 300;

/** Every process under `pid`, by parent, deepest last — a program's children may have left its group, so this is the
 *  only way a kill reaches them and what they started. */
const descendantsOf = (pid: number): readonly number[] => {
  const listed = attempt(() => execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' }));
  if (!listed.ok) return [];
  const children = new Map<number, number[]>();
  for (const line of listed.value.split('\n')) {
    const [child, parent] = line.trim().split(/\s+/u).map(Number);
    if (child === undefined || parent === undefined || Number.isNaN(child) || Number.isNaN(parent)) continue;
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const out: number[] = [];
  const walk = (at: number): void => {
    for (const child of children.get(at) ?? []) {
      out.push(child);
      walk(child);
    }
  };
  walk(pid);
  return out;
};

const signalAll = (pid: number, pids: readonly number[], sig: NodeJS.Signals): void => {
  for (const target of [-pid, ...pids]) attempt(() => process.kill(target, sig));
};

/** How often a kill looks for what is left of the program, and how long past its hard kill it looks. */
const GONE_POLL_MS = 50;
const GONE_PAST_MS = 500;

/** Every one of `pids` gone, or `ms` passed. A program ending its session writes its last lines after the shell that ran
 *  it has gone: on a switch (task row 122), Claude Code wrote into the home it had run on a second after the room had set
 *  that home aside, and the next CLI's home held its lines. */
const goneAll = async (pids: readonly number[], ms: number): Promise<void> => {
  const until = Date.now() + ms;
  const alive = (p: number): boolean => attempt(() => process.kill(p, 0)).ok;
  while (pids.some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, GONE_POLL_MS));
};

/** Shared process-tree shutdown for terminals and native executors; wait until the captured children are gone.
 *  **Never a process that has already ended** (front-door E4, D18): its number, and the group it led, may be another's by
 *  now — `kill(-pid)` there sends the stop to whatever group took the number, and its tree is that group's. A native
 *  executor closed after its program exited could do exactly that, to a full test step leading its own group, say.
 *  `ended` already settled: nothing is signalled. */
export const stopProcess = async (pid: number, ended: Promise<unknown>, eof?: () => void): Promise<void> => {
  const seen = { over: false };
  void ended.then(() => { seen.over = true; }, () => { seen.over = true; });
  // One turn of the queue: a settled `ended` has run the line above by now, as it was queued first.
  await Promise.resolve();
  if (seen.over) {
    eof?.();
    return;
  }
  await signalled(pid, ended, eof);
};

const signalled = (pid: number, ended: Promise<unknown>, eof?: () => void): Promise<void> => new Promise((resolve) => {
  const tree = descendantsOf(pid);
  eof?.();
  signalAll(pid, tree, 'SIGTERM');
  signalAll(pid, tree, 'SIGCONT');
  const hard = setTimeout(() => { signalAll(pid, tree, 'SIGKILL'); }, PTY.killGraceMs);
  void ended.then(() => goneAll(tree, PTY.killGraceMs + GONE_PAST_MS)).then(() => { clearTimeout(hard); resolve(); });
});

export const spawnPty = (o: PtyOptions): Result<Pty, string> => {
  const jailed = o.jail.wrapOnTty(o.file, o.args);
  // A character split across two reads is held until its other half comes.
  const decoder = new TextDecoder();
  let drained = false;
  let afterDrain: (() => void) | null = null;
  const spawned = attempt(() =>
    Bun.spawn([jailed.file, ...jailed.args], {
      cwd: o.cwd,
      env: { ...variablesOf(o.env) },
      terminal: {
        cols: o.size.cols,
        rows: o.size.rows,
        data: (_terminal, bytes) => {
          o.onData(decoder.decode(bytes, { stream: true }));
        },
        exit: () => {
          drained = true;
          afterDrain?.();
        },
      },
    }),
  );
  if (!spawned.ok) return err(`the terminal did not start: ${spawned.error.message}`);
  const proc = spawned.value;
  const pid = proc.pid;
  let exited = false;
  let endSaid: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    endSaid = resolve;
  });
  // The end is said once the program has exited and the pty has handed over its last bytes — or `DRAIN_MS` on, where a
  // child of the program holds the terminal open.
  void proc.exited.then(() => {
    exited = true;
    signalAll(pid, [], 'SIGKILL');
    let said = false;
    const end = (): void => {
      if (said) return;
      said = true;
      const tail = decoder.decode();
      if (tail !== '') o.onData(tail);
      proc.terminal?.close();
      o.onExit(proc.exitCode, '');
      endSaid();
    };
    if (drained) end();
    else {
      afterDrain = end;
      setTimeout(end, DRAIN_MS);
    }
  });
  const group = (sig: NodeJS.Signals): void => {
    if (!exited) attempt(() => process.kill(-pid, sig));
  };
  return ok({
    pid,
    write: (bytes) => {
      if (!exited) proc.terminal?.write(bytes);
    },
    resize: (size) => {
      if (exited) return false;
      proc.terminal?.resize(size.cols, size.rows);
      return true;
    },
    pause: () => {
      group('SIGSTOP');
    },
    resume: () => {
      group('SIGCONT');
    },
    kill: () => exited ? Promise.resolve() : stopProcess(pid, ended),
  });
};
