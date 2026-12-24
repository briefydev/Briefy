// Whether a check's run tried the network around its door (`check-door.ts`), by the system's own record of what the
// sandbox refused, never by what the check printed. macOS: the profile marks its refusals with the run's door
// (`jail-net.ts sbNet`), and the kernel writes each to the system log. Linux: the run has a network of its own, whose
// counters say what found no route; its file, held open, is read once the run is over. Where neither can be read,
// nothing is said.
import { execFile } from 'node:child_process';
import { open, readFile, stat, type FileHandle } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { directMark, RESOLVER_SOCKET } from './jail-net.js';

/** `started`: the run's first process. `said`: what it tried, in words that follow "and", no count among them, as a
 *  failure is told from the last by its words; null for nothing known, and once `signal` stops the read. `ended`: when
 *  the run was over; its door may be another run's since. */
export type DirectWatch = { readonly started: (pid: number) => void; readonly said: (ended: number, signal?: AbortSignal) => Promise<string | null>; readonly off: () => Promise<void> };

const run = promisify(execFile);
/** The longest a red check waits for the system log: some seconds of it are read for each half hour the check ran. */
const LOG_READ = { timeout: 10_000, maxBuffer: 32_000_000 } as const;

/** Where one line of the log says a connection was refused to by `ended`; '' for any other line. */
const refusedTo = (line: string, ended: number): string => {
  const read = attempt((): unknown => JSON.parse(line)), row = read.ok && isObject(read.value) ? read.value : {}, said = row['eventMessage'];
  if (!(Date.parse(String(row['timestamp'])) <= ended)) return '';
  return typeof said === 'string' ? (said.split('\n', 1).join('').split(' network-outbound ')[1] ?? '') : '';
};
/** What the marked refusals in the log's `lines` come to. This machine is never refused, so an address is another's. */
export const triedOnMac = (lines: string, ended: number): string | null => {
  const to = lines.split('\n').map((line) => refusedTo(line, ended)), ports = [...new Set(to.filter((t) => t.startsWith('remote:')).map((t) => t.slice(t.lastIndexOf(':') + 1)))].sort((a, b) => Number(a) - Number(b));
  if (ports.length > 0) return `it tried to connect to another machine directly, on port ${ports.join(', ')}`;
  return to.includes(RESOLVER_SOCKET) ? 'a name look-up it made itself was refused (one of localhost counts)' : null;
};
/** The log is asked from a whole second. */
const SECOND_MS = 1000;
const onMac = (door: number): DirectWatch => {
  const since = Math.floor(Date.now() / SECOND_MS);
  return {
    started: () => undefined,
    said: async (ended, signal) => {
      const read = await tryCatch(() => run('/usr/bin/log', ['show', '--start', `@${String(since)}`, '--style', 'ndjson', '--predicate', `process == "kernel" AND sender == "Sandbox" AND eventMessage CONTAINS "${directMark(door)}"`], { ...LOG_READ, ...(signal === undefined ? {} : { signal }) }));
      if (!read.ok && signal?.aborted !== true) log(`egress: the system log did not say whether a check tried the network directly: ${read.error.message}`);
      return read.ok ? triedOnMac(read.value.stdout, ended) : null;
    },
    off: () => Promise.resolve(),
  };
};

/** One counter of `/proc/net/snmp`, which gives each group a line of names and a line of values. */
const counted = (text: string, group: string, name: string): number => {
  const [names, values] = text.split('\n').filter((line) => line.startsWith(`${group}: `)).map((line) => line.split(' '));
  return Number(values?.[names?.indexOf(name) ?? -1] ?? 0);
};
/** What a run's counters come to. A resolver on this machine is out of its reach too, and leaves no other trace. */
export const triedOnLinux = (counters: string, resolvers: string): string | null => {
  if (counted(counters, 'Ip', 'OutNoRoutes') > 0) return 'it tried to reach an address outside its own network directly';
  return counted(counters, 'Udp', 'NoPorts') > 0 && resolvers.split('\n').some((line) => line.startsWith('nameserver 127.'))
    ? 'it sent a local datagram nothing received, as a name look-up it makes itself does' : null;
};
const LOOK_MS = 10;
const countersOf = (pid: string): string => `/proc/${pid}/net/snmp`;
/** The counters of the network `root`'s first child was started in, once it has one that is not this daemon's. */
const countersUnder = async (root: number, over: () => boolean): Promise<FileHandle | null> => {
  while (!over()) {
    const children = await tryCatch(() => readFile(`/proc/${String(root)}/task/${String(root)}/children`, 'utf8'));
    if (!children.ok) return null;
    const [child = ''] = children.value.trim().split(' ');
    if (child === '') { await sleep(LOOK_MS); continue; }
    const file = await tryCatch(() => open(countersOf(child)));
    if (!file.ok) return null;
    const both = await tryCatch(() => Promise.all([file.value.stat(), stat(countersOf('self'))]));
    if (both.ok && both.value[0].ino !== both.value[1].ino) return file.value;
    await file.value.close();
    return null;
  }
  return null;
};
/** More than the whole file, which the kernel writes afresh for a read from its start. */
const COUNTERS_BYTES = 16_384;
const onLinux = (): DirectWatch => {
  let over = false, held: Promise<FileHandle | null> = Promise.resolve(null);
  return {
    started: (pid) => { held = tryCatch(() => countersUnder(pid, () => over)).then((r) => (r.ok ? r.value : null)); },
    said: async () => {
      over = true;
      const file = await held;
      if (file === null) return null;
      const read = await tryCatch(async () => {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(COUNTERS_BYTES), 0, COUNTERS_BYTES, 0);
        return triedOnLinux(buffer.toString('utf8', 0, bytesRead), await readFile('/etc/resolv.conf', 'utf8'));
      });
      return read.ok ? read.value : null;
    },
    off: async () => { over = true; await (await held)?.close(); },
  };
};

/** The watch on one run whose door is `door`. */
export const directWatch = (door: number): DirectWatch => (process.platform === 'darwin' ? onMac(door) : onLinux());
