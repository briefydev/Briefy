// **Who is at the other end of a connection**, from what the kernel and the process table say and never from what the
// client says of itself: which process opened it, whether that process runs in a terminal of this user's, and whether
// Briefy started it. That is all it says. Whatever cannot be read is `unknown`.
import { z } from 'zod';
import { withAbort } from '../core/abort.js';
import type { Peer } from '../core/hello.js';
import { log } from '../core/log.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { ownerOf, psLines } from './owned.js';
import { BORN, OWNER, thisOwner, type Owner } from './owner-mark.js';
import { environmentsOf, type Variables } from './process-env.js';

/** How each kernel is asked for a unix socket's peer: LOCAL_PEERPID, and SO_PEERCRED's {pid, uid, gid}. The pid is first in both. */
const ASKED: Partial<Record<NodeJS.Platform, { readonly lib: string; readonly level: number; readonly option: number; readonly words: number }>> = {
  darwin: { lib: '/usr/lib/libSystem.B.dylib', level: 0, option: 2, words: 1 },
  linux: { lib: 'libc.so.6', level: 1, option: 17, words: 3 },
};

/** The runtime documents no way to an accepted socket's descriptor, so its shape is checked at each read. */
const held = z.object({ _handle: z.object({ fd: z.number().int().nonnegative() }) });

/** Reads the pid of the process that opened a connection, null where a socket cannot say — or why this machine cannot. */
export const pidReader = async (): Promise<Result<(socket: object) => number | null, string>> => {
  const asked = ASKED[process.platform];
  if (asked === undefined) return err(`no way to ask on ${process.platform}`);
  const lib = await tryCatch(async () => (await import('bun:ffi')).dlopen(asked.lib, { getsockopt: { args: ['i32', 'i32', 'i32', 'ptr', 'ptr'], returns: 'i32' } }));
  if (!lib.ok) return err(lib.error.message);
  return ok((socket) => {
    const read = attempt(() => {
      const said = new Int32Array(asked.words);
      const size = new Uint32Array([said.byteLength]);
      return lib.value.symbols.getsockopt(held.parse(socket)._handle.fd, asked.level, asked.option, said, size) === 0 && size[0] === said.byteLength ? (said[0] ?? 0) : 0;
    });
    return read.ok && read.value > 0 ? read.value : null;
  });
};

type Row = { readonly pid: number; readonly ppid: number; readonly uid: number; readonly tty: boolean };
const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/u;
/** `ps` says `?`, `??` or `-` for a process with no terminal. */
const NO_TTY: ReadonlySet<string> = new Set(['?', '??', '-']);
const rowOf = (line: string): readonly Row[] => {
  const m = ROW.exec(line);
  return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), tty: !NO_TTY.has(m[4] ?? '?') }];
};

/** The process and each parent above it, as far as the table goes. */
export const chainOf = (rows: readonly Row[], pid: number): readonly Row[] => {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const chain: Row[] = [];
  for (let at = byPid.get(pid); at !== undefined && !chain.includes(at); at = byPid.get(at.ppid)) chain.push(at);
  return chain;
};

/** Briefy started it: this daemon is above it, or an environment on the way says a daemon was. */
const born = (chain: readonly Row[], said: readonly Variables[], self: Owner): boolean =>
  chain.some((p) => p.pid === self.pid) || said.some((v) => {
    const owner = ownerOf(v.get(OWNER) ?? '');
    return v.has(BORN) || (owner?.pid === self.pid && owner.start === self.start);
  });

/** What a chain of parents and their environments prove. `here` needs a chain that goes back to the first process and the
 *  peer's own environment read; the shell above it is often a system program, whose environment the kernel keeps back. */
export const peerFrom = (chain: readonly Row[], environments: ReadonlyMap<number, Variables>, self: Owner & { readonly uid: number | undefined }): Peer => {
  const said = chain.flatMap((p) => environments.get(p.pid) ?? []);
  if (born(chain, said, self)) return 'child';
  const [peer] = chain;
  const inTerminal = peer?.tty === true && peer.uid === self.uid && chain.at(-1)?.ppid === 0;
  return inTerminal && environments.has(peer.pid) && !said.some((v) => v.has(OWNER)) ? 'here' : 'unknown';
};

const judged = async (pid: number): Promise<Peer> => {
  const table = await psLines(['pid', 'ppid', 'uid', 'tty']);
  if (!table.ok) throw new Error(table.error);
  const chain = chainOf(table.value.lines.flatMap(rowOf), pid);
  return peerFrom(chain, await environmentsOf(chain.map((p) => p.pid), [OWNER, BORN]), { ...thisOwner(), uid: process.getuid?.() });
};

/** A line waits on the check at most this long. */
const CHECK_MS = 2_000;
/** One connection's check, begun at once and kept once it answers. A line that asks before then, or where it failed, is
 *  told `unknown` for itself alone: the next line asks again. */
export const keptCheck = (check: () => Promise<Peer>, waitMs: number = CHECK_MS): (() => Promise<Peer>) => {
  let running: Promise<Peer> | null = null;
  const begun = (): Promise<Peer> => {
    const mine = check();
    mine.catch(() => { if (running === mine) running = null; });
    return mine;
  };
  running = begun();
  return async () => {
    const said = await tryCatch(() => withAbort(running ??= begun(), AbortSignal.timeout(waitMs)));
    return said.ok ? said.value : 'unknown';
  };
};

const UNCHECKED = 'who is on a connection cannot be checked, so none counts as a terminal on this machine';
/** The check, loaded once. Called as a connection is accepted: its descriptor is read there and then, before it can close. */
export const peerReader = async (say: (line: string) => void = log): Promise<(socket: object) => () => Promise<Peer>> => {
  const pidOf = await pidReader();
  let told = !pidOf.ok;
  if (!pidOf.ok) say(`${UNCHECKED}: ${pidOf.error}`);
  return (socket) => {
    const pid = pidOf.ok ? pidOf.value(socket) : null;
    if (pid === null) {
      if (!told) say(`${UNCHECKED}: the system did not say which process opened it`);
      told = true;
      return () => Promise.resolve('unknown');
    }
    // The daemon's own connections: the side panel's, Slack's.
    return pid === process.pid ? () => Promise.resolve('self') : keptCheck(() => judged(pid));
  };
};
