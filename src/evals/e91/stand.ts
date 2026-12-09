// E91's stand: the real daemon in a process of its own (`daemon.ts` here) and the real client on a fake terminal
// in this one, joined by a unix socket — the same two ends E90 joins, with a worker behind them that streams, and
// two clocks the checks read: when every byte went out to the terminal, and which calls a keystroke made on its
// own. Everything here is read with the real timer; nothing calls `flush()`, because a flush is a test's clock and
// the owner's stall was on the real one (2026-09-16: "sometimes it's stopped, not scrolling, it's very difficult
// to use").
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { sleep, within } from '../../core/time.js';
import { attempt } from '../../core/result.js';
import { killGroupSync } from '../../core/shell.js';
import { fakeTerm, type FakeTerm } from '../../engine/fake.js';
import { groupGone, killGroup } from '../../harness/kill-group.js';
import { endedGroupIn } from '../../pid.js';
import type { Client } from '../../ui/client.js';
import { openClient, wireTo, type Opened } from '../client-fixture.js';
import { LEFT_DOWN, sgr } from '../e77/stand.js';
import { RETENTION_ENV, type RetentionLoad } from './retention-load.js';
import { retentionWire, type RetentionWire } from './retention-wire.js';

/** The mouse's reports and the prefix are E77's own spellings (R7): one place says what a terminal sends. */
export { PREFIX, sgr, WHEEL_DOWN, WHEEL_UP } from '../e77/stand.js';

/** The owner's window. */
const SIZE = { cols: 120, rows: 40 } as const;
/** A worker's scrollback's worth of rows, streamed one a frame: what `daemon.ts` puts behind the client. */
export const STREAM_ROWS = 400;
/** One row every frame at 60 Hz: a CLI printing at full tilt. */
const STREAM_EVERY_MS = 16;
/** Sent after the last row and its sleep, before the worker's silent running phase. */
export const STREAM_DONE = 'E91: every stream row delivered\n';

/** The stream `daemon.ts` plays, read off its environment: E91's own unset, the soak's (`soak.ts`) set. A value
 *  that is not a whole number of rows or milliseconds is refused where it is read, with the variable's name. */
export type Stream = { readonly rows: number; readonly every: number; readonly quiet: number };
const STREAM_ENV = { rows: 'BRIEFY_E91_ROWS', every: 'BRIEFY_E91_EVERY_MS', quiet: 'BRIEFY_E91_QUIET_MS' } as const;
const wholeOr = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a whole number, not ${JSON.stringify(raw)}`);
  return n;
};
export const streamOf = (env: NodeJS.ProcessEnv): Stream => ({
  rows: wholeOr(env, STREAM_ENV.rows, STREAM_ROWS),
  every: wholeOr(env, STREAM_ENV.every, STREAM_EVERY_MS),
  quiet: wholeOr(env, STREAM_ENV.quiet, 0),
});

/** The daemon's entry, run on bun, which reads TypeScript as it is. */
export const DAEMON = fileURLToPath(new URL('./daemon.ts', import.meta.url));
const standing = z.object({ socket: z.string(), repo: z.string(), other: z.string() });
/** Long enough for a daemon to boot on a loaded runner: the pool, the store, two temp repos. */
const DAEMON_BOOT_MS = 30_000;
/** Seeding both project histories is outside measured client time. */
const RETENTION_BOOT_MS = 600_000;
const LOG_TAIL_CHARS = 65_536;
type App = Opened['app'];

/** How long a daemon told to go by its stdin gets to end on its own before its group is killed: past its own grace
 *  (`daemon.ts`, 5 s), so a close that ends by itself is never cut short. */
const STOP_GRACE_MS = 10_000;

/** Only the stand's exit handler reads synchronously: no asynchronous work runs after it returns. */
const endedGroupSync = (pgid: number): boolean => {
  const table = attempt(() => execFileSync('ps', ['-A', '-o', 'pgid=,stat='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  return table.ok && endedGroupIn(table.value, pgid);
};

/** The daemon, up in its own process: the first line of its stdout says where its socket is, and its stderr —
 *  the daemon's log — is kept, so the checks can read what its own loop watch and handler clocks said. It runs in a
 *  process group of its own, ended with the stand however the stand ends (2026-10-28: nine lived on under launchd
 *  holding 28 doors each): `stop` closes its stdin, and a daemon still there `graceMs` later is killed, group and
 *  all, and said in its log; the stand's own exit kills the group. `entry` is a stand-in daemon's, for a test. */
type DaemonOptions = { readonly entry?: string; readonly graceMs?: number };
export const spawnDaemon = async (stream: Stream, load: RetentionLoad | null, o: DaemonOptions = {}): Promise<{ readonly at: z.infer<typeof standing>; readonly log: () => string; readonly exit: () => number | null; readonly stop: () => Promise<void> }> => {
  const env = { ...process.env, [STREAM_ENV.rows]: String(stream.rows), [STREAM_ENV.every]: String(stream.every), [STREAM_ENV.quiet]: String(stream.quiet), [RETENTION_ENV]: load === null ? '' : JSON.stringify(load) };
  const child = spawn(process.execPath, [o.entry ?? DAEMON], { stdio: ['pipe', 'pipe', 'pipe'], env, detached: true });
  let log = '';
  const exited = new Promise<void>((resolve) => { child.once('exit', () => { resolve(); }); });
  const orphaned = (): void => {
    const killed = attempt(() => { killGroupSync(child, 'SIGKILL', endedGroupSync); });
    if (!killed.ok) process.stderr.write(`the E91 stand could not stop its daemon: ${killed.error.message}\n`);
  };
  process.once('exit', orphaned);
  const stop = async (graceMs: number): Promise<void> => {
    child.stdin.end();
    const ended = await Promise.race([exited.then(() => true), sleep(graceMs).then(() => false)]);
    if (!ended) log += `the E91 stand killed its daemon: still running ${String(graceMs)} ms after its stdin ended\n`;
    // What the daemon left in its group goes with it, as the daemon itself does when it would not.
    await killGroup(child, 'SIGKILL');
    await exited;
    if (child.pid !== undefined) await groupGone(child.pid);
    process.off('exit', orphaned);
  };
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    log += chunk;
    if (load !== null) log = log.slice(-LOG_TAIL_CHARS);
  });
  let out = '';
  child.stdout.setEncoding('utf8');
  const first = new Promise<string>((resolve) => {
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      const line = out.split('\n')[0];
      if (out.includes('\n') && line !== undefined) resolve(line);
    });
  });
  const line = (await within(first, bootLimit(load))) ?? '';
  const parsed = standing.safeParse(line === '' ? null : JSON.parse(line));
  if (!parsed.success) {
    await stop(0);
    throw new Error(`the E91 daemon did not stand up: ${log.trim() || 'no output'}`);
  }
  return { at: parsed.data, log: () => log, exit: () => child.exitCode, stop: () => stop(o.graceMs ?? STOP_GRACE_MS) };
};

const bootLimit = (load: RetentionLoad | null): number => (load === null ? DAEMON_BOOT_MS : RETENTION_BOOT_MS);

/** The fake terminal with a clock on its output: when each write went out, so a check can wait for the frame
 *  an input caused and read exactly how long it took to arrive. */
type ClockedTerm = FakeTerm & {
  /** Resolves with the moment the next write goes out — armed before the input is fed. */
  readonly nextWrite: () => Promise<number>;
  readonly writes: () => number;
};

/** Every write the painter makes resolves the waiters, the empty one included: a frame that changed nothing is
 *  still the frame for its input, painted and found identical — what a person sees is the screen not moving,
 *  on time. Only a write with bytes in it is counted as a frame drawn. */
export const clocked = (term: FakeTerm): ClockedTerm => {
  const waiters: ((at: number) => void)[] = [];
  let count = 0;
  const write: FakeTerm['write'] = (bytes) => {
    term.write(bytes);
    // This stand reads the client's current frame, never terminal history. Keeping every ANSI write makes
    // the measuring process itself grow throughout a soak, unlike the real terminal's write-through sink.
    term.written.length = 0;
    if (bytes !== '') count += 1;
    const at = performance.now();
    for (const w of waiters.splice(0)) w(at);
  };
  return { ...term, write, nextWrite: () => new Promise((resolve) => waiters.push(resolve)), writes: () => count };
};

/** The real client booted on `wire` in `repo`, on a clocked terminal at the owner's window — and the boot's time,
 *  from `t0` to the first frame on the terminal. */
export const bootClocked = async (wire: Client, repo: string, t0: number, again?: Parameters<typeof openClient>[3]): Promise<{ readonly app: App; readonly term: ClockedTerm; readonly bootMs: number }> => {
  const term = clocked(fakeTerm(SIZE));
  const first = term.nextWrite();
  const { app } = await openClient(wire, repo, term, again);
  return { app, term, bootMs: (await first) - t0 };
};

/** The wire with a count of the calls made so far — what tells a keystroke that asked the daemon from one that did not. */
type CountedClient = Client & { readonly calls: () => number; readonly methods: () => readonly string[] };
const counted = (wire: Client, history: 'full' | 'counts'): CountedClient => {
  const made: string[] = [];
  let calls = 0;
  return { ...wire, call: (method, params) => { calls += 1; if (history === 'full') made.push(method); return wire.call(method, params); }, calls: () => calls, methods: () => made };
};

export type Stand = {
  readonly app: App;
  readonly term: ClockedTerm;
  readonly wire: CountedClient;
  /** The event types the daemon fanned out to this client, in first-seen order. */
  readonly heard: string[];
  /** The repo the client stands in, and a second one the daemon knows nothing of yet — for the re-attach door. */
  readonly repo: string;
  readonly other: string;
  /** From `connect` to the first frame on the terminal, in milliseconds: the boot door. */
  readonly bootMs: number;
  /** The daemon's own log so far: what its loop watch and handler clocks said (`harness/serve.ts`). */
  readonly daemonLog: () => string;
  /** The daemon process's exit code, null while it still runs: what tells a close that ended it from one that hung. */
  readonly daemonExit: () => number | null;
  /** Seeded mode alone can hold one transcript response and reconnect its real socket. */
  readonly retention?: RetentionWire;
  readonly close: () => Promise<void>;
};

/** The stand up: its daemon, a wire to it, and the client booted on that wire. A wire or a boot that throws, or a
 *  boot still running at its limit, stops the daemon before the stand says so: no failed stand leaves one. */
export const stand = async (stream: Stream = streamOf({}), load: RetentionLoad | null = null, o: DaemonOptions = {}): Promise<Stand> => {
  const daemon = await spawnDaemon(stream, load, o);
  const opened: CountedClient[] = [];
  try {
    return await standOn(daemon, load, opened);
  } catch (e) {
    for (const wire of opened) wire.close();
    await daemon.stop();
    throw e;
  }
};

type Daemon = Awaited<ReturnType<typeof spawnDaemon>>;

/** The client booted on a wire to `daemon`; the wire goes into `opened` as it opens, for a failed stand to close. */
const standOn = async (daemon: Daemon, load: RetentionLoad | null, opened: CountedClient[]): Promise<Stand> => {
  const t0 = performance.now();
  const connected = await wireTo(daemon.at.socket);
  const retention = load === null ? undefined : retentionWire(connected, () => wireTo(daemon.at.socket));
  const wire = wireOf(connected, retention);
  opened.push(wire);
  const heard: string[] = [];
  wire.onEvent((e) => {
    if (!heard.includes(e.type)) heard.push(e.type);
  });
  const booted = await within(bootClocked(retention?.current() ?? wire, daemon.at.repo, t0, retention?.again), bootLimit(load));
  if (booted === null) throw new Error(`the E91 client did not boot within ${String(bootLimit(load))} ms`);
  const { app, term, bootMs } = booted;
  return {
    app,
    term,
    wire,
    heard,
    repo: daemon.at.repo,
    other: daemon.at.other,
    bootMs,
    daemonLog: daemon.log,
    daemonExit: daemon.exit,
    ...(retention === undefined ? {} : { retention }),
    close: async () => {
      app.quit();
      wire.close();
      await daemon.stop();
    },
  };
};

/** The wire the checks count: the socket's own, or seeded mode's, which follows its reconnects. */
const wireOf = (connected: Client, retention: RetentionWire | undefined): CountedClient => (retention === undefined ? counted(connected, 'full') : {
  call: (...args: Parameters<Client['call']>) => retention.current().call(...args),
  attach: (repo: string) => { retention.current().attach(repo); },
  onEvent: (listener: Parameters<Client['onEvent']>[0]) => retention.current().onEvent(listener),
  close: retention.close,
  calls: retention.calls,
  methods: () => [],
});

type Painting = { readonly term: Pick<ClockedTerm, 'feed' | 'nextWrite'> };

/** The first write from here on after which `caused` holds. */
const writeWhere = async (term: Painting['term'], caused: () => boolean): Promise<number> => {
  const at = await term.nextWrite();
  return caused() ? at : writeWhere(term, caused);
};

/** Feed bytes and wait for the frame they cause, on the real clock: how long from the input to the terminal.
 *  On a quiet stand that is the next write; where workers repaint the screen on their own (E171), `caused` tells
 *  the input's frame from one painted for something else in the meantime — the first write after which it holds. */
export const inputToPaint = async (st: Painting, bytes: string, caused: () => boolean = () => true): Promise<number> => {
  const painted = st.term.nextWrite();
  const at = performance.now();
  st.term.feed(bytes);
  const first = await painted;
  return (caused() ? first : await writeWhere(st.term, caused)) - at;
};

/** How many calls to the daemon the bytes made **on their own** (R1: a keystroke never waits on the daemon).
 *  Every input settles the client, and a settle runs the effects — so a fetch that had fallen due on the worker's
 *  own clock (the diff pane's beat, the checkout's state) would be charged to whatever key happened to arrive
 *  next. An empty feed settles without an input and drains what was due; the count that then moves inside the
 *  key's own feed is the key's. */
export const callsMadeBy = (st: Stand, bytes: string): number => {
  st.term.feed('');
  const before = st.wire.calls();
  st.term.feed(bytes);
  return st.wire.calls() - before;
};

const POLL_MS = 20;
/** Long enough for a worker to run to its report on a loaded runner. */
const WAIT_MS = 30_000;

/** Wait for the wire to have said this, or give up — never a fixed sleep, and never a flush. */
export const until = async (cond: () => boolean, ms = WAIT_MS): Promise<boolean> => {
  const start = performance.now();
  while (!cond()) {
    if (performance.now() - start > ms) return false;
    await sleep(POLL_MS);
  }
  return true;
};

/** A column inside the composer's own text, past its mark. */
const IN_COMPOSER_COLUMN = 45;
const PROMPT = '› ';

/** The keys back on the composer, the way a person does it: a click on the line you type into, wherever the
 *  tab and pane chords left the focus. */
export const focusComposer = async (st: Stand): Promise<void> => {
  const row = st.app.frame().findIndex((line) => line.includes(PROMPT));
  if (row < 0) return;
  await inputToPaint(st, sgr(LEFT_DOWN, IN_COMPOSER_COLUMN, row));
  await inputToPaint(st, sgr(LEFT_DOWN, IN_COMPOSER_COLUMN, row, 'm'));
};
export const ENTER = '\r';

/** The middle, the tail and the worst of a set of timings. */
export const summary = (xs: readonly number[]): { readonly p50: number; readonly p95: number; readonly max: number } => {
  const sorted = [...xs].sort((a, b) => a - b);
  const at = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  return { p50: at(HALF), p95: at(NINETY_FIVE), max: sorted.at(-1) ?? 0 };
};
const HALF = 0.5;
const NINETY_FIVE = 0.95;
