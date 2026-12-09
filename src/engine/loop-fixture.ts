// The loop tests' one stand: a client on a fake terminal, and the few things every test does to it.
import { existsSync, readFileSync } from 'node:fs';
import { expect, vi, type MockInstance } from 'vitest';
import { paths } from '../core/paths.js';
import type { Client as Socket, There } from '../ui/client.js';
import { fakeClient, type FakeClient } from '../evals/frame-fixture.js';
import { fakeTerm, type FakeTerm } from './fake.js';
import { runClient, type Client } from './loop.js';
import { createPainter, type Painter, type PainterOptions } from './paint.js';
import { createPointing } from './pointing.js';
import { createSession, type ClientProps, type Session } from './session.js';
import { notify } from '../ui/notify.js';
import type { Caps } from '../ui/caps.js';
import type { Size } from './grid.js';
import type { TermIo } from './terminal.js';
import type { Stamped } from '../core/events.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { layout, type Rects } from '../ui/screens/layout.js';

/** The `cwd` a call carries, read without a cast: a daemon stub only ever needs that one field. */
export const cwdOf = (params: unknown): string => (typeof params === 'object' && params !== null && 'cwd' in params && typeof params.cwd === 'string' ? params.cwd : '');

type Listener = (chunk: string | Buffer) => void;
export type FakeIo = TermIo & { readonly stdout: TermIo['stdout'] & { readonly isTTY: boolean }; readonly written: string[]; readonly raw: boolean[]; /** Bytes the terminal on the other end sends. */ readonly send: (chunk: string | Buffer) => void };

/** Streams that record what is asked of them — raw-mode switches, bytes written, listeners kept — for the
 *  terminal's lifecycle and the doctor's probe alike (R7), so neither test touches this process's own tty. */
export const fakeTermIo = (o: { readonly tty: boolean; readonly columns?: number; readonly rows?: number }): FakeIo => {
  const written: string[] = [];
  const raw: boolean[] = [];
  const listeners = new Set<Listener>();
  const stdin: TermIo['stdin'] = {
    isTTY: o.tty,
    setRawMode: (on) => raw.push(on),
    setEncoding: () => undefined,
    resume: () => undefined,
    pause: () => undefined,
    on: (_event, l: Listener) => listeners.add(l),
    off: (_event, l: Listener) => listeners.delete(l),
  };
  const stdout = { columns: o.columns ?? 0, rows: o.rows ?? 0, isTTY: o.tty, write: (s: string) => written.push(s) };
  return {
    stdin,
    stdout,
    written,
    raw,
    send: (chunk) => {
      for (const l of listeners) l(chunk);
    },
  };
};

const TICK_MS = 40;
const TRIES = 25;
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, TICK_MS));
/** Some effects are promises (a fetch answered by the fake socket): wait for the condition instead of guessing. */
export const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < TRIES && !ok(); i += 1) await tick();
};

const clientLogText = (): string => (existsSync(paths.clientLog) ? readFileSync(paths.clientLog, 'utf8') : '');
const IN_2001 = 978_307_200_000; // 2001-01-01T00:00:00Z
const SPREAD_MS = 8_640_000_000; // a hundred days of milliseconds to pick from
const HELD_MS = 3_600_000; // the longest a held clock is read for after its first millisecond
/** **`client.log` as one test writes it.** The run shares one home, so another file's lines land in the same log
 *  while this one reads it (and `loop.test.ts` removes it): the clock is set to a millisecond in 2001 no other test
 *  writes at, and only the entries stamped from it to the held clock's now (an hour at most) are read — each with
 *  the indented lines under it, a stack say. `vi.useRealTimers()` gives the clock back. `timers` holds the timers
 *  too, for a case that steps the loop itself and so moves the clock. */
export const clientLogFrom = (o: { readonly timers?: boolean } = {}): (() => string[]) => {
  const at = IN_2001 + Math.floor(Math.random() * SPREAD_MS);
  vi.useFakeTimers(o.timers === true ? {} : { toFake: ['Date'] });
  vi.setSystemTime(at);
  const from = new Date(at).toISOString();
  return () => {
    const to = new Date(Math.min(Date.now(), at + HELD_MS)).toISOString();
    return clientLogText().split(/\n(?=\S)/u).map((l) => l.trimEnd()).filter((l) => l.slice(0, from.length) >= from && l.slice(0, to.length) <= to);
  };
};

const props = (client: Socket): ClientProps =>({ client, candidate: 'fake:model', repo: 'demo', pending: [], fronts: null, board: [], profile: 'auto-edits' as const, adapters: ['codex'], tail: [], windowTokens: 1000, caps: { depth: '16' as const, mouse: true, links: true, notify: false, reader: false, ascii: false, images: 'none' as const, pointer: false, theme: 'clay' as const } });

/** A session over the caller's own socket, on the loop tests' props: what a test that is about the socket
 *  itself needs (`reconnect.test.ts`), rather than the fake every other test stands on. */
/** A daemon on another machine (`briefy --host`), as the tests that stand on one name it. */
export const THERE: There = { target: 'box', home: '/home/far', run: (p) => p, edit: (args) => ({ command: 'vi', args }) };

export const sessionOn = (client: Socket, over: Partial<ClientProps> = {}): Session => createSession({ ...props(client), ...over }, { cols: 80, rows: 30 });

/** A session and a painter over a fake terminal, **without the loop**: what a test needs to drive one piece of
 *  the client on its own — the painter's own frames, the pointer's own reports — rather than the whole thing.
 *  Two tests built this by hand and jscpd was right about it (R7). */
export const stand = (o: { readonly caps?: Caps; readonly size?: Size; readonly painter?: PainterOptions; /** A frame kept for the next start, say. */ readonly props?: Partial<ClientProps> } = {}): { readonly s: Session; readonly term: FakeTerm; readonly painter: Painter; /** What the session asked the daemon. */ readonly fake: FakeClient } => {
  const fake = fakeClient(() => null);
  const term = fakeTerm(o.size ?? { cols: 60, rows: 12 });
  const s = createSession({ ...props(fake.client), repo: '/demo', ...(o.caps === undefined ? {} : { caps: o.caps }), ...o.props }, term.size());
  return { s, term, painter: createPainter(s, term, notify(term.write, s.props.caps), o.painter), fake };
};

/** Every handler `createPointing` takes, and what one that no case is about does: nothing. */
type Handlers = Parameters<typeof createPointing>[2];
const QUIET = {
  say: (): void => undefined, call: (): void => undefined, copy: (): void => undefined, picture: (): void => undefined, attachRepo: (): void => undefined, addFolder: (): void => undefined,
  runMenu: (): void => undefined, runLine: (): void => undefined, attach: (): void => undefined, leave: (): void => undefined, foldDiff: (): void => undefined, scrollModal: (): void => undefined,
  modal: (): boolean => false, composer: (): boolean => false,
};

/** The cockpit's pointer over a stand, on **the caller's clock** — every case that is about the pointer needs a
 *  time it can set, and every one of them needs the same eight handlers it is not about. Two files wrote this
 *  out by hand and jscpd was right about that too (R7). `build` is separate from the stand because the handlers
 *  a case does care about are usually bound to the very session this returns. */
export const pointerStand = (o: { readonly size?: Size; /** A terminal that takes pointer shapes, say (task row 71). */ readonly caps?: Caps } = {}): { readonly s: Session; readonly painter: Painter; /** The bytes the terminal was sent. */ readonly term: FakeTerm; readonly build: (over?: Partial<Handlers>) => (report: string) => boolean; /** Move the pointer's clock to this millisecond. */ readonly at: (ms: number) => void } => {
  const { s, painter, term } = stand({ ...(o.size === undefined ? {} : { size: o.size }), ...(o.caps === undefined ? {} : { caps: o.caps }) });
  let clock = 0;
  return {
    s,
    painter,
    term,
    build: (over = {}) => createPointing(s, painter, { ...QUIET, now: () => clock, ...over }),
    at: (ms) => { clock = ms; },
  };
};

/** The rectangles a stand's frame is laid into — the geometry the frame itself was drawn with — which is what a
 *  test aims the pointer with. */
export const rectsIn = (s: Session): Rects => layout(s.state().size.cols, s.state().size.rows, cockpitFrom(s.frame()).geometry ?? {});

/** A task filed and its worker started, as the daemon streams the two. */
export const taskStarted = (o: { readonly taskId: string; readonly workerId: string; readonly repo: string; readonly brief: string }): readonly Stamped[] => [
  { type: 'task.created', taskId: o.taskId, brief: o.brief, compiled: null, seq: 1, at: 1, repo: o.repo },
  { type: 'task.started', taskId: o.taskId, workerId: o.workerId, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at: 2, repo: o.repo },
];

export const mount = (over: Partial<ClientProps> = {}, answer: (method: string, params?: unknown) => unknown = () => null): { readonly fake: FakeClient; readonly term: FakeTerm; readonly app: Client; readonly frame: () => string } => {
  const fake = fakeClient((method, params) => (method === 'repo.files' ? ['src/index.ts'] : answer(method, params)));
  // Wide enough to be the cockpit's full shape: under sixty-five columns it is the narrow one.
  const term = fakeTerm({ cols: 80, rows: 30 });
  const app: Client = runClient({ ...props(fake.client), ...over }, term);
  const frame = (): string => {
    app.flush();
    return app.frame().join('\n');
  };
  return { fake, term, app, frame };
};

/** An SGR mouse report as a terminal sends it — one-based columns and rows — for a test that feeds the pointer. */
export const sgrReport = (code: number, col: number, row: number, end: 'M' | 'm' = 'M'): string => `${String.fromCharCode(ESCAPE)}[<${String(code)};${String(col + 1)};${String(row + 1)}${end}`;
const ESCAPE = 27;

/** Type a line and press Enter — what a developer's hands do. */
export const send = (term: { feed: (s: string) => void }, text: string): void => {
  term.feed(text);
  term.feed('\r');
};

/** No turn reached the daemon: the line went somewhere else — the queue, a screen, a completion. */
export const noRun = (fake: { calls: string[] }): void => {
  expect(fake.calls.filter((c) => c === 'turn.run')).toEqual([]);
};

/** Exactly one turn reached the daemon — never none (swallowed) and never two (run twice). */
export const oneRun = async (fake: { calls: string[] }): Promise<void> => {
  await until(() => fake.calls.includes('turn.run'));
  expect(fake.calls.filter((c) => c === 'turn.run')).toEqual(['turn.run']);
};

/** `process.exit`, stood in for: it ends the handler where the process would have ended — the terminal's crash and
 *  hang-up handlers both end on it (`survive.test.ts`, `terminal.test.ts`). */
export class Exited extends Error {}
export const spyExit = (): MockInstance<typeof process.exit> =>
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null): never => {
    throw new Exited(String(code));
  });
