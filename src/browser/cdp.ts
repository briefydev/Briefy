// The DevTools wire (T3, T11): a Chrome spoken to over its own protocol, with nothing but what the runtime has
// (R3). Two things live here and nowhere else: the wire to a browser — a call with its answer by id, every event
// the browser sends, a session's calls under its `sessionId` — and the launch of a binary. A Chrome we launch is
// spoken to over its debugging **pipe** (security pass, 2026-09-25): no port on loopback, where any process of the
// user's — a jailed worker too — could drive the logged-in own Chrome with no token. The pipe is the launcher's
// alone, and when the launcher dies it closes and Chrome quits (measured: gone in 0.3 s, its profile lock with it).
// The evals' throwaway Chrome (`evals/browser-fixture.ts`) and the daemon's own Chrome (`backend-chrome.ts`, T11)
// both stand on this; neither retypes the wire. A browser of the person's own, opened at
// `chrome://inspect/#remote-debugging` (T44), is reached on the port its `DevToolsActivePort` file names over
// node's `WebSocket` — but its door answers no `/json/*` (404, measured on Brave 1.95 / Chromium 153): the socket's
// path is the file's second line, and every connection is held until the person answers "Allow remote debugging?".
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';

export type Params = Record<string, unknown>;
export const isRecord = (v: unknown): v is Params => typeof v === 'object' && v !== null;
/** A string field, or the fallback: the wire's ids and messages are strings or nothing. */
export const text = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

/** One event off the wire: its method, its params, and the session it came from — none for the browser's own. */
type Listener = (method: string, params: Params, sessionId: string | undefined) => void;

/** The DevTools wire: a call with its answer, and every event the browser sends. */
export type Cdp = {
  readonly call: (method: string, params?: Params, sessionId?: string) => Promise<Params>;
  readonly on: (l: Listener) => () => void;
  /** The wire closed under us: Chrome quit, or was quit. */
  readonly onClose: (l: () => void) => void;
  readonly close: () => void;
};

type Pending = { readonly resolve: (r: Params) => void; readonly reject: (e: Error) => void };

/** The wire over any transport: `send` puts one message on it, `end` closes it. What the transport carries back is
 *  handed to `got`, one message at a time, and its end to `ended`. */
const wireOn = (send: (message: string) => void, end: () => void): { readonly cdp: Cdp; readonly got: (message: string) => void; readonly ended: () => void } => {
  const pending = new Map<number, Pending>();
  const listeners = new Set<Listener>();
  const closers = new Set<() => void>();
  let id = 0;
  /** An answer to a call: settled by id, an `error` object read as the words it carries. */
  const answered = (got: Params, id: number): void => {
    const p = pending.get(id);
    pending.delete(id);
    if (isRecord(got['error'])) p?.reject(new Error(text(got['error']['message'], 'cdp error')));
    else p?.resolve(isRecord(got['result']) ? got['result'] : {});
  };
  return {
    cdp: {
      call: (method, params = {}, sessionId) =>
        new Promise((res, rej) => {
          id += 1;
          pending.set(id, { resolve: res, reject: rej });
          send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
        }),
      on: (l) => {
        listeners.add(l);
        return () => {
          listeners.delete(l);
        };
      },
      onClose: (l) => {
        closers.add(l);
      },
      close: end,
    },
    got: (message) => {
      const m = attempt((): unknown => JSON.parse(message));
      if (!m.ok || !isRecord(m.value)) return;
      const got = m.value;
      const id = got['id'];
      if (typeof id === 'number') answered(got, id);
      else if (typeof got['method'] === 'string') for (const l of listeners) l(got['method'], isRecord(got['params']) ? got['params'] : {}, typeof got['sessionId'] === 'string' ? got['sessionId'] : undefined);
    },
    ended: () => {
      for (const p of pending.values()) p.reject(new Error('cdp: the wire closed'));
      pending.clear();
      for (const l of closers) l();
    },
  };
};

/** The wire opened on the socket URL. `openMs` (T44): how long the open is waited for before the socket is
 *  closed and the wait fails — a person's browser holds the open until they answer "Allow"; unset, as long as
 *  the browser takes. */
const connectCdp = (url: string, o: { readonly openMs?: number } = {}): Promise<Cdp> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const wire = wireOn((m) => { ws.send(m); }, () => { ws.close(); });
    const late = o.openMs === undefined ? null : setTimeout(() => {
      ws.close();
      reject(new Error(`cdp: ${url} did not open within ${String(o.openMs)} ms`));
    }, o.openMs);
    ws.onmessage = (e) => { wire.got(String(e.data)); };
    ws.onerror = () => {
      reject(new Error(`cdp: cannot connect to ${url}`));
    };
    ws.onclose = wire.ended;
    ws.onopen = () => {
      if (late !== null) clearTimeout(late);
      resolve(wire.cdp);
    };
  });

/** The message separator on Chrome's debugging pipe: every message is its JSON and a NUL. */
const NUL = '\0';

/** The wire on a launched Chrome's debugging pipe (`--remote-debugging-pipe`): Chrome reads its fd 3 and writes its
 *  fd 4. A big answer — a screenshot — comes in many chunks, and only the chunk just come is searched for its end. */
const pipeCdp = (child: ChildProcess): Cdp => {
  const [, , , to, from] = child.stdio;
  const toChrome = to instanceof Writable ? to : null;
  const fromChrome = from instanceof Readable ? from : null;
  const wire = wireOn((m) => { toChrome?.write(`${m}${NUL}`); }, () => { toChrome?.end(); });
  // Written to after Chrome went: the pipe's EPIPE is the wire's end, which `ended` already says.
  toChrome?.on('error', () => undefined);
  let held: string[] = [];
  fromChrome?.setEncoding('utf8');
  fromChrome?.on('data', (chunk: string) => {
    let rest = chunk;
    for (let at = rest.indexOf(NUL); at >= 0; at = rest.indexOf(NUL)) {
      wire.got(held.join('') + rest.slice(0, at));
      held = [];
      rest = rest.slice(at + 1);
    }
    if (rest !== '') held.push(rest);
  });
  fromChrome?.on('close', wire.ended);
  return wire.cdp;
};

const UP_WAIT_MS = 20_000;
const POLL_MS = 100;
const MS_PER_S = 1000;
const EXIT_WAIT_MS = 5000;
const PORT_FILE = 'DevToolsActivePort';
/** The profile's lock, a link to the host and pid of the Chrome that holds it: gone once that Chrome has quit. */
const LOCK_FILE = 'SingletonLock';
/** Chrome's exit when another Chrome already runs on the profile: it hands its command line over and leaves. */
const HANDED_OVER = 21;

/** Until `read` gives something, or `ms` pass: none is one reading. */
export const until = async <T>(read: () => T | null, ms: number): Promise<T | null> => {
  const end = Date.now() + ms;
  for (;;) {
    const got = read();
    if (got !== null || Date.now() >= end) return got;
    await sleep(POLL_MS);
  }
};

/** The debugging port Chrome wrote into its profile, or null before it has. */
const portOf = (profile: string): number | null => {
  const file = join(profile, PORT_FILE);
  if (!existsSync(file)) return null;
  const port = Number(readFileSync(file, 'utf8').split('\n')[0]);
  return Number.isInteger(port) && port > 0 ? port : null;
};

/** The browser's socket URL, asked of the port — or null when nothing on it answers as a Chrome. */
const socketUrlOf = async (port: number): Promise<string | null> => {
  const version = await tryCatch(async (): Promise<unknown> => (await fetch(`http://127.0.0.1:${String(port)}/json/version`)).json());
  return version.ok && isRecord(version.value) && typeof version.value['webSocketDebuggerUrl'] === 'string' ? version.value['webSocketDebuggerUrl'] : null;
};

/** The child gone: on its own within `EXIT_WAIT_MS` of being asked, or killed. */
export const exited = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => {
      resolve();
    });
    setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, EXIT_WAIT_MS).unref();
  });

/** A Chrome up on its wire, and the child — none for the person's browser, adopted through its door. */
export type Launched = { readonly cdp: Cdp; readonly child: ChildProcess | null };

/** The arguments every launch shares: the profile, the debugging pipe, no first-run chrome, no GPU. */
const baseArgs = (profile: string, o: { readonly headless: boolean }): readonly string[] => [...(o.headless ? ['--headless=new'] : []), `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble', '--disable-gpu'];

/** Why a launch failed when the wait alone ran out: the browser may only have been slow. */
export const NO_ANSWER = `no answer on its pipe within ${String(UP_WAIT_MS)} ms`;

/** '' once the browser answers on its wire; else why not — it exited, its pipe closed, or the wait ran out. */
const answering = (cdp: Cdp, child: ChildProcess): Promise<string> =>
  new Promise((resolve) => {
    const late = setTimeout(() => { resolve(NO_ANSWER); }, UP_WAIT_MS);
    const done = (why: string): void => {
      clearTimeout(late);
      resolve(why);
    };
    cdp.call('Browser.getVersion').then(() => { done(''); }, (e: unknown) => { done(e instanceof Error ? e.message : 'the pipe closed'); });
    child.once('error', (e) => { done(e.message); });
  });

/** One binary launched on one profile with the arguments given on top of the shared ones: up and answering on its
 *  pipe, or why not — the child is gone either way it failed. */
export const launchCdp = async (binary: string, profile: string, o: { readonly headless: boolean; readonly args: readonly string[] }): Promise<Result<Launched, string>> => {
  const child = spawn(binary, [...baseArgs(profile, o), ...o.args, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const cdp = pipeCdp(child);
  const why = await answering(cdp, child);
  if (why === '') return ok({ cdp, child });
  child.kill('SIGTERM');
  await exited(child);
  return err(child.exitCode === HANDED_OVER ? `${binary}: another browser is running on ${profile}` : `${binary}: ${why}`);
};

/** A Chrome the last daemon left on the profile with its debugging **port** open — from before the pipe, or one
 *  a daemon killed hard left running then — closed, and waited for until its lock is gone: it held the profile a
 *  launch needs, and its port let any local process drive it. A Chrome on a pipe closes with its daemon, so none
 *  of those is ever found here. The stale port file goes too. */
export const retirePort = async (profile: string): Promise<void> => {
  const port = portOf(profile);
  const url = port === null ? null : await socketUrlOf(port);
  const cdp = url === null ? null : await tryCatch(() => connectCdp(url));
  if (cdp?.ok === true) {
    await cdp.value.call('Browser.close').catch(() => undefined);
    cdp.value.close();
    await until(() => (attempt(() => lstatSync(join(profile, LOCK_FILE))).ok ? null : true), EXIT_WAIT_MS);
  }
  rmSync(join(profile, PORT_FILE), { force: true });
};

/** The person's browser's door as its port file spells it (T44): the port on loopback and the browser socket's
 *  path, the file's two lines — or null before the browser wrote them. */
export const doorOf = (profile: string): { readonly port: number; readonly url: string } | null => {
  const port = portOf(profile);
  const path = existsSync(join(profile, PORT_FILE)) ? (readFileSync(join(profile, PORT_FILE), 'utf8').split('\n')[1] ?? '') : '';
  return port === null || !path.startsWith('/devtools/browser/') ? null : { port, url: `ws://127.0.0.1:${String(port)}${path}` };
};

const PROBE_MS = 1000;
/** Whether something listens on the port: a plain connection, opened and closed with nothing sent — the door's
 *  "Allow?" is asked only of a client that speaks (measured), so a probe wakes nobody. A port file a closed
 *  browser left behind is refused here. */
export const listening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const sock = connect({ port, host: '127.0.0.1' });
    const done = (o: { readonly up: boolean }): void => {
      sock.destroy();
      resolve(o.up);
    };
    sock.setTimeout(PROBE_MS, () => { done({ up: false }); });
    sock.once('connect', () => { done({ up: true }); });
    sock.once('error', () => { done({ up: false }); });
  });

/** The person's browser adopted through its door (T44): the socket the file names, connected — held by the
 *  browser until the person answers its "Allow remote debugging?" window, so given `allowMs` — or why not. The
 *  child is nobody's: the browser was never launched and is never closed. */
export const adoptDoor = async (profile: string, allowMs: number): Promise<Result<Launched, string>> => {
  const door = doorOf(profile);
  if (door === null) return err('the browser has not written its port file');
  if (!(await listening(door.port))) return err(`nothing answers on port ${String(door.port)} — the file is from a browser that closed`);
  const cdp = await tryCatch(() => connectCdp(door.url, { openMs: allowMs }));
  if (cdp.ok) return ok({ cdp: cdp.value, child: null, url: door.url });
  // Held past the wait: the "Allow remote debugging?" window stands unanswered. Closed on us: it was answered "Deny".
  return err(cdp.error.message.includes('did not open') ? `no "Allow" within ${String(Math.round(allowMs / MS_PER_S))} s — the browser's "Allow remote debugging?" window was not answered` : `the browser refused the connection — "Allow remote debugging?" answered no, or the door closed`);
};
