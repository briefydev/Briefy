// The recorder on the daemon's side (T7, D13 "tests you never write"): the user's own browsing of their app,
// recorded in their own Chrome and kept as sessions on the store, one per visit. Recording is turned on for an
// app by the user's word — `/record <url>` in the room, `briefy browser record <url>` — under the repo the word
// was said in, and stays on until `/record off`, a daemon restart included: the extension is told again each
// time it is back on its socket. What comes up from a recorded tab (`recorded` messages, `clients/browser.ts`)
// is gathered per tab until the extension says the session ended — the tab closed or left the origin, the page
// was quiet for `RECORD_SPLIT_MS` — and then read once (`session-read.ts`): a visit with at least one step is
// kept, by the app it is of (the origin with a loopback port struck off, `store-sessions.ts`), and said on the
// repo's bus; a visit with none is nothing. A replay records one tab of Briefy's own the same way (`take`), and
// gets its events back when the tab is let go. The cockpit's browser row carries the recorder's word — how many
// sessions, what they weigh — through the link.
import type { BrowserLink } from '../clients/browser.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { megabytes } from '../core/words.js';
import type { SessionRow, SessionStore } from '../memory/store-sessions.js';
import type { Recorded } from './calls.js';
import { z } from 'zod';
import { recordedEvent, type RecordedEvent } from './protocol.js';
import { readable } from './read.js';
import { readSession } from './session-read.js';

export type RecorderDeps = {
  /** The daemon's link, read at the call: a process with none records nothing. */
  readonly link: () => Pick<BrowserLink, 'ask' | 'onRecorded' | 'recording'> | null;
  readonly store: () => SessionStore;
  /** The daemon's bus: the link's state heard on it, a kept session said on the repo's. */
  readonly bus: EventBus;
  /** Whether the machine can compare pictures (`pixels.ts`): pictures are recorded only then. */
  readonly shots: () => boolean;
  readonly log: (line: string) => void;
};

/** A tab of Briefy's own, recorded for a replay: `done` lets it go and answers every event it recorded. */
type Taken = { readonly done: () => Promise<readonly RecordedEvent[]> };

export type Recorder = {
  /** Recording on for the app at `url`, under `repo`: the line the room shows. */
  readonly on: (url: string, repo: string) => Promise<Result<string, string>>;
  /** Recording off for every app of `repo`. */
  readonly off: (repo: string) => Promise<string>;
  /** What is recorded for `repo` now, and what is kept. */
  readonly line: (repo: string) => string;
  readonly take: (tabId: number) => Promise<Result<Taken, string>>;
  readonly sessions: (origin: string, repo: string) => readonly SessionRow[];
  readonly events: (id: number) => readonly RecordedEvent[] | null;
  readonly stop: () => void;
};

const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);
const LOOPBACK_HOST = '127.0.0.1';
/** The app on this machine, whatever its port: what a run task's report replays against. */
export const LOCAL_APP = `http://${LOOPBACK_HOST}`;
const KB = 1024;
const MB = KB * KB;
/** How long a let-go tab is given to say its session ended, before what came is read as it is. */
const END_WAIT_MS = 5000;
const NO_LINK = 'browser: no link in this process';

/** The app an origin is: itself, or — on this machine — the loopback origin with no port, since a run task's
 *  port is never the same twice and the app behind it is the repo's. */
export const appOf = (origin: string): string => {
  try {
    const u = new URL(origin);
    return LOOPBACK.has(u.hostname) ? (u.protocol === 'http:' ? LOCAL_APP : `${u.protocol}//${LOOPBACK_HOST}`) : u.origin;
  } catch {
    return origin;
  }
};

const size = (bytes: number): string => (bytes >= MB ? megabytes(bytes) : bytes >= KB ? `${String(Math.round(bytes / KB))} kB` : `${String(bytes)} B`);
/** The events in the order they happened: the page's own and the worker's beside them, each on the same clock. */
const byTime = (events: readonly RecordedEvent[]): readonly RecordedEvent[] => [...events].sort((a, b) => a.timestamp - b.timestamp);
const events_ = z.array(recordedEvent);
const parsedEvents = (json: string): readonly RecordedEvent[] | null => {
  try {
    const r = events_.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
};

type App = { readonly repo: string };
type Open = { readonly origin: string; readonly events: RecordedEvent[] };
type Wanted = { readonly events: RecordedEvent[]; readonly resolve: (events: readonly RecordedEvent[]) => void };

export const createRecorder = (d: RecorderDeps): Recorder => {
  const apps = new Map<string, App>();
  const open = new Map<number, Open>();
  const taken = new Map<number, Wanted>();
  let off: (() => void) | null = null;

  const rows = (repo: string): readonly SessionRow[] => [...new Set([...apps].filter(([, a]) => a.repo === repo).map(([origin]) => appOf(origin)))].flatMap((app) => { const r = d.store().sessionsOf(app, repo); return r.ok ? r.value : []; });
  const weight = (list: readonly SessionRow[]): string => `${String(list.length)} session${list.length === 1 ? '' : 's'} · ${size(list.reduce((n, r) => n + r.bytes, 0))}`;
  /** The link's word: every app recorded, every session kept under them. */
  const word = (): void => {
    const all = [...new Set([...apps.values()].map((a) => a.repo))].flatMap(rows);
    d.link()?.recording(apps.size === 0 ? '' : `recording · ${String(all.length)} · ${size(all.reduce((n, r) => n + r.bytes, 0))}`);
  };
  const tell = async (origin: string, o: { readonly on: boolean }): Promise<Result<null, string>> => {
    const link = d.link();
    if (link === null) return err(NO_LINK);
    const a = await link.ask({ type: 'record', on: o.on, origin, shots: d.shots() });
    if (!a.ok) return a;
    return a.value.of === 'record' ? ok(null) : err(a.value.of === 'error' ? `browser: ${a.value.text}` : 'browser: the wrong answer came back');
  };
  /** A tab's session over: read once, kept when it has a step, said. */
  const keep = (tabId: number): void => {
    const o = open.get(tabId);
    open.delete(tabId);
    const app = o === undefined ? undefined : apps.get(o.origin);
    if (o === undefined || app === undefined) return;
    const s = readSession(byTime(o.events));
    const steps = s.moments.length - 1;
    if (steps < 1) return;
    const events = JSON.stringify(byTime(o.events));
    const kept = d.store().keepSession({ origin: appOf(o.origin), repo: app.repo, hash: s.hash, href: s.href, steps, events }, Date.now());
    if (!kept.ok) {
      d.log(`browser: a recording of ${o.origin} was not kept — ${kept.error.message}`);
      return;
    }
    const list = rows(app.repo);
    d.log(`browser: recorded ${String(steps)} step${steps === 1 ? '' : 's'} on ${o.origin} — ${weight(list)} of it kept`);
    d.bus.forRepo(app.repo).emit({ type: 'browser.recorded', id: kept.value, origin: appOf(o.origin), steps, bytes: Buffer.byteLength(events), sessions: list.length });
    word();
  };
  const heard = (m: Recorded): void => {
    const wanted = taken.get(m.tabId);
    if (wanted !== undefined) {
      wanted.events.push(...m.events);
      if (m.end) {
        taken.delete(m.tabId);
        wanted.resolve(byTime(wanted.events));
      }
      return;
    }
    if (!apps.has(m.origin)) return;
    const o = open.get(m.tabId) ?? { origin: m.origin, events: [] };
    open.set(m.tabId, o);
    o.events.push(...m.events);
    if (m.end) keep(m.tabId);
  };
  /** The extension back on its socket: told again what is recorded — once per return, not per tab count.
   *  Gone: every open session read as it is. */
  let connected = false;
  const changed = (state: string): void => {
    const now = state === 'connected';
    const was = connected;
    connected = now;
    if (now) {
      if (!was) for (const origin of apps.keys()) void tell(origin, { on: true });
      return;
    }
    for (const tabId of [...open.keys()]) keep(tabId);
    for (const w of taken.values()) w.resolve(byTime(w.events));
    taken.clear();
  };
  const listen = (): void => {
    if (off !== null) return;
    const link = d.link();
    if (link === null) return;
    const offRecorded = link.onRecorded(heard);
    const offBus = d.bus.subscribe((e) => {
      if (e.type === 'browser.changed') changed(e.state);
    });
    off = () => {
      offRecorded();
      offBus();
    };
  };

  return {
    on: async (url, repo) => {
      const at = readable(url);
      if (!at.ok) return at;
      const origin = new URL(at.value).origin;
      listen();
      const told = await tell(origin, { on: true });
      if (!told.ok) return told;
      apps.set(origin, { repo });
      word();
      return ok(`recording ${origin} — every visit in your Chrome is a test; ${weight(rows(repo))} kept · /record off stops it`);
    },
    off: async (repo) => {
      const mine = [...apps].filter(([, a]) => a.repo === repo).map(([origin]) => origin);
      const kept = weight(rows(repo));
      for (const origin of mine) {
        await tell(origin, { on: false });
        apps.delete(origin);
      }
      word();
      return mine.length === 0 ? 'nothing was being recorded for this repo' : `recording off for ${mine.join(', ')} · ${kept} kept`;
    },
    line: (repo) => {
      const mine = [...apps].filter(([, a]) => a.repo === repo).map(([origin]) => origin);
      return mine.length === 0 ? 'not recording · /record <url> records every visit to your app as a test' : `recording ${mine.join(', ')} · ${weight(rows(repo))} kept`;
    },
    take: async (tabId) => {
      const link = d.link();
      if (link === null) return err(NO_LINK);
      listen();
      const events: RecordedEvent[] = [];
      const { promise: all, resolve } = Promise.withResolvers<readonly RecordedEvent[]>();
      taken.set(tabId, { events, resolve });
      const on = await link.ask({ type: 'record', on: true, tabId, shots: d.shots() });
      if (!on.ok) {
        taken.delete(tabId);
        return on;
      }
      return ok({
        done: async () => {
          await link.ask({ type: 'record', on: false, tabId, shots: false });
          // The tab says `end` on its way out; one that cannot — closed, its page gone — is read as it is.
          const timer = setTimeout(() => {
            taken.delete(tabId);
            resolve(byTime(events));
          }, END_WAIT_MS);
          const got = await all;
          clearTimeout(timer);
          return got;
        },
      });
    },
    sessions: (origin, repo) => {
      const r = d.store().sessionsOf(appOf(origin), repo);
      return r.ok ? r.value : [];
    },
    events: (id) => {
      const r = d.store().sessionEvents(id);
      return r.ok && r.value !== null ? parsedEvents(r.value) : null;
    },
    stop: () => {
      off?.();
      off = null;
    },
  };
};

let running: Recorder | null = null;

/** The daemon's one recorder, for the answers that read it — `/record`, `/replay`, a run task's report — or null
 *  in a process that started none. */
export const recorder = (): Recorder | null => running;

export const startRecorder = (d: RecorderDeps): Recorder => {
  running = createRecorder(d);
  return running;
};

/** `/record [url | off]`, answered from the daemon's one recorder. */
export const recordSaid = async (rest: readonly string[], repo: string): Promise<string> => {
  const r = recorder();
  if (r === null) return 'browser: no recorder in this process';
  const word = rest[0] ?? '';
  if (word === '') return r.line(repo);
  if (word === 'off') return r.off(repo);
  const on = await r.on(word, repo);
  return on.ok ? on.value : on.error;
};
