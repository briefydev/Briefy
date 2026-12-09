// Whether a pid is a Briefy daemon, asked by the process table rather than believed from a file. Four callers: the
// daemon deciding whether a pid file is someone else's claim (`daemon.ts`), a starting daemon reading which living
// daemon still works its checkouts (`workers/reap.ts`), a client signalling a daemon by that file when the socket
// cannot ask it to go (`stop.ts`) — which must never reach a stranger — and a client's socket telling a daemon that
// is busy from one that is gone (`start.ts connectHere`).
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { getPriority } from 'node:os';
import { promisify } from 'node:util';
import { attempt, tryCatch } from './core/result.js';

const run = promisify(execFile);

/** Whether a live pid really is a daemon of ours, or a stranger that was given the number afterwards. A daemon
 *  killed hard leaves its pid file behind, and the OS hands that number out again — after a reboot, or on
 *  wraparound. The next daemon then deferred to whatever now holds it and exited, every time, for ever, while
 *  `briefy doctor` reported all green; the only way out was knowing to delete a file nothing had ever named
 *  (measured 2026-09-04, R27). Every path that starts one runs `… cli.(ts|js) daemon` or `…/briefy daemon` — the
 *  program's own verb (T13) — or a supervisor's `node …/daemon.js`, so its own command line is the answer; and
 *  the word alone is not, since any stranger's line may end in it. Unreadable (another user's process) counts as
 *  a stranger: the socket is the real authority.
 *  An npm install's binary is `…/briefy.js daemon`: it takes its launcher's place and keeps the launcher's name
 *  (`bin/install.js`). Measured 2026-11-16 on a packed install: its `process.execPath` ends
 *  `@briefydev/briefy/bin/briefy.js`, so every daemon npm's own install started read as a stranger here — a second
 *  start took a living daemon's pid file over, and `stop` found no daemon to signal. */
const DAEMON_COMMAND = /daemon\.[jt]s\b|(?:cli\.[jt]s|\/briefy(?:\.js)?) daemon\s*$/u;

/** Whether a process table line is a daemon of ours. */
export const daemonLine = (line: string): boolean => DAEMON_COMMAND.test(line);

/** The state a process table gives an ended process: `Z` a zombie, `X` one dead and going. */
const ENDED = /^[XZ]/u;

/** Whether a process state from a table says it has ended (`ps -o stat`, or the letter `/proc/<pid>/stat` has after its
 *  `(comm)`, as `stateIn` reads it). */
export const endedState = (state: string): boolean => ENDED.test(state);

/** macOS returns EPERM for a group containing only zombies. A successful table read must prove that no live
 *  member remains; a denied or malformed table never excuses a failed signal. Only used after a group signal fails. */
export const endedGroupIn = (table: string, pgid: number): boolean =>
  table.split('\n').filter((line) => line.trim() !== '').every((line) => {
    const row = /^\s*(\d+)\s+(\S+)\s*$/u.exec(line);
    return row !== null && (row[1] !== String(pgid) || endedState(row[2] ?? ''));
  });

export const endedGroup = async (pgid: number): Promise<boolean> => {
  const table = await tryCatch(() => run('ps', ['-A', '-o', 'pgid=,stat='], { encoding: 'utf8' }));
  return table.ok && endedGroupIn(table.value.stdout, pgid);
};

/** The state letter of a `/proc/<pid>/stat` line: the field after the name in parentheses, which may hold spaces. */
export const stateIn = (stat: string): string => stat.charAt(stat.lastIndexOf(')') + ') '.length);

/** Whether a process that answers signal 0 has in fact ended: a **zombie**, its exit not yet collected by its parent,
 *  answers it as a living one does. The owner's client held its ended daemon 10468 so for hours (2026-10-22), and a
 *  restart waited its 20 s out on another and left no daemon running (S245). Linux says it in `/proc/<pid>/stat`;
 *  macOS's `getpriority` finds no zombie (ESRCH) where signal 0 still does — a call, never a `ps`, since a client asks
 *  every second. Unreadable is not ended: signal 0's answer stands. */
export const ended = (pid: number): boolean => {
  if (process.platform === 'linux') {
    const stat = attempt(() => readFileSync(`/proc/${String(pid)}/stat`, 'utf8'));
    return stat.ok && endedState(stateIn(stat.value));
  }
  const priority = attempt(() => getPriority(pid));
  return !priority.ok && priority.error.message.includes('ESRCH');
};

/** Whether a process is there at all — one we may not signal is there too: what a temp file named by its owner's pid
 *  asks before it is swept. Unlike `living`, this one and one ended unreaped count. */
export const pidThere = (pid: number): boolean => {
  const sent = attempt(() => process.kill(pid, 0));
  return sent.ok || ('code' in sent.error && sent.error.code === 'EPERM');
};

/** Whether `pid` names a process that is still alive and is not this one — however busy it is: the signal 0 asks the
 *  kernel, not the process — and has not ended unreaped (`ended`). `kill` and `gone` are the seams a test drives. */
export const living = (pid: number, kill: (pid: number, signal: number) => unknown = (p, s) => process.kill(p, s), gone: (pid: number) => boolean = ended): boolean =>
  pid > 0 && pid !== process.pid && attempt(() => kill(pid, 0)).ok && !gone(pid);

/** **The daemon a client's socket was opened on**, as a check that it still runs: the pid `file` names now, alive and
 *  still the one the file names — a daemon killed is not living, one replaced is no longer named. Null where the file
 *  names no living pid at the start (a stand with no daemon, a jail the signal cannot leave): the socket's own clock is
 *  then the only word. The client's question, asked every second, so a busy daemon is told from a gone one. */
export const daemonBehind = (file: string): (() => boolean) | null => {
  const named = (): number => {
    const read = attempt(() => readFileSync(file, 'utf8'));
    return read.ok ? Number(read.value.trim()) : 0;
  };
  const pid = named();
  return living(pid) ? (): boolean => named() === pid && living(pid) : null;
};

export const isOurDaemon = (pid: number): boolean => {
  const line = attempt(() => execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  return line.ok && daemonLine(line.value);
};
