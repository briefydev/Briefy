// The daemon's half of the pairing with the user's own Chrome (T3, D1): the door the extension keeps a socket
// open to, the code that pairs it, the beat that keeps it, and the one fact the cockpit draws — `browser ·
// connected · 12 tabs`. Since Chrome 136 the debugging port is ignored on the default profile, so an extension
// in the user's Chrome is the only way to their logins and tabs; this is what it talks to.
//
// **Pairing** (T33) is the extension's own doing: the daemon binds a free loopback port once and keeps it in
// `config.json`, with a token sealed in the store (`core/sealed-tokens.ts`); the browser hands both to the extension
// through the native messaging host the daemon registered (`clients/browser-host.ts`, `browser.key` asked on the
// daemon's socket), and the socket's handshake proves the token both ways
// without sending it (`browser/handshake.ts`). Nothing is typed or pasted; `/browser pair` is the human line — the
// state, and the one load step. **The beat** is a `ping` every twenty seconds, answered with the tab list: Chrome ≥
// 116 keeps a service worker alive while its socket is talking, and two beats unanswered is a session that is over.
// The extension reconnects by itself, with backoff, so a daemon restarted on the same port and token is back without
// anyone touching Chrome. **The calls** (T4) — `snapshot`, `get_text`, `navigate` — go out under an id and come back
// as `answer`s (`browser/calls.ts`); the facts a read tab pushes are fanned from the same place, and the wire's
// numbers are said once per session. **The front door** (T10) is the side panel's: the same port and token at
// `DOORS.front`, and behind it a seat among the daemon's clients (`clients/panel.ts`).
import { statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createCalls, type Calls } from '../browser/calls.js';
import { thawing } from '../browser/frozen.js';
import { CLOSE, listenChannel, type Channel, type Peer } from '../browser/channel.js';
import { CALL_TIMEOUT_MS, DOORS, HEARTBEAT_MS, MISSED_BEATS, NUMBERS, toExtension, type Answer, type Asked, type BrowserState, type FromExtension, type Key, type Tab, type ToExtension } from '../browser/protocol.js';
import { fromExtensionPage, newToken, onRequest, parsed, seconds } from './browser-wire.js';
import type { Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { writeOwnerOnly } from '../core/paths.js';
import { BROWSER_TOKEN, sealedToken, type Doors } from '../core/sealed-tokens.js';
import { ownPort } from '../workers/env.js';
import { browserBackends } from '../browser/backend.js';
import { browserLine } from './browser-line.js';
import type { Client } from '../ui/client.js';
import { ASKED_FILE, KEY_FILE } from './browser-host.js';
import { inPlace, stepFor, withTwice, type Registered } from './browser-steps.js';
import type { Installed } from '../browser/chrome-find.js';
import type { PersonBrowser } from '../browser/default-browser.js';
import { panelDoor } from './panel.js';
import { handshake } from '../browser/handshake.js';
import { newLink, workedIn } from '../browser/link-version.js';
import { ACTS, DOWNLOADS, type Connection } from '../browser/older.js';

export type BrowserDeps = {
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  readonly bus: EventBus;
  readonly log: (line: string) => void;
  /** The host the browser runs to reach this daemon, registered: an extension loaded without it finds no Briefy, so
   *  nobody is told how to load one before this ran. */
  readonly register: () => Promise<Result<Registered, string>>;
  /** A test's beat; the daemon's is `HEARTBEAT_MS`. */
  readonly heartbeatMs?: number;
  /** How long a session gone may take to say hello again and be a reconnect, not a disconnect (2026-09-24: a
   *  reload of the extension had flashed the cockpit "disconnected" and logged two drops) — the daemon's is
   *  `RELOAD_GRACE_MS`; absent, a drop is said at once, as a test wants it. */
  readonly graceMs?: number;
  /** A seat among the daemon's clients for the side panel (T10, `clients/panel.ts`): a fresh connection to the
   *  daemon's own socket. A process with none — an eval's stand — has no front door. */
  readonly front?: () => Promise<Result<Client, string>>;
  /** The tabs in the daemon's own Chrome (T11, `browser/backend.ts`), read for the one word on the browser; a
   *  process with none says 0. */
  readonly own?: () => number;
  /** The person's browser adopted through its debug door (T44): its name while the connection stands, '' else;
   *  and the tabs Briefy has in it. */
  readonly door?: () => string;
  readonly doorTabs?: () => number;
  /** How many callers wait for a turn in the browser (T42, `browser/read.ts`); a process with none says 0. */
  readonly waiting?: () => number;
  /** The extensions page opened in a browser of the user's, for the one load step (T33): the browser's name, or ''
   *  where this machine has none to open. A process with no browsers — a test's stand — opens nothing. */
  readonly openExtensions?: () => string;
  /** Where the token is sealed (`core/sealed-tokens.ts`): the daemon's store. A process with none — a test's stand —
   *  holds the token it mints for its own life alone. */
  readonly doors?: Doors;
  /** The home of the host script (`browser-host.ts`): the door's port is kept there as a file while it is bound — never
   *  the token — and the script's touch there says an extension asked. A process with none keeps no file. */
  readonly home?: string;
  /** Where the extension is already loaded in a browser of the person's (`chrome-find.ts installedIn`), read when a
   *  step is spelled; null where it is not — a process with none (a test's stand) never looks. */
  readonly installed?: () => Installed | null;
  /** The browser the person uses (`browser/default-browser.ts`): one that takes no Chrome extension is told what it
   *  takes instead. Absent in a test's link, where every browser is of the Chrome family. */
  readonly used?: () => PersonBrowser | null;
  /** Firefox's debugging page opened in Firefox, where its add-on is loaded (`clients/browser-host.ts`). */
  readonly openFirefox?: () => string;
  /** The Briefy app opened, whose window leads to Safari's extension settings. */
  readonly openSafari?: () => string;
  /** The Briefy app that carries Safari's extension is installed: its handler reads the token from the key file. */
  readonly safari?: () => Promise<boolean>;
};

export type BrowserLink = {
  readonly status: () => BrowserState;
  /** Every browser Briefy is connected in now, by name: the one driven first, then the ones waiting. */
  readonly browsers: () => readonly string[];
  /** The browser driven now, as its hello described it; null while none is connected. */
  readonly connection: () => Connection | null;
  /** The browser named driven from here on, and kept driven — bringing another to the front no longer moves it —
   *  until it goes; false when none by that name is connected. */
  readonly drive: (name: string) => boolean;
  /** The key the host hands the extension (T33): the door bound if it is not, the token minted if there is none. */
  readonly key: () => Promise<Result<Key, string>>;
  /** `/browser pair`, `briefy browser pair`: the host registered, then the state, or the one load step with the
   *  extensions page opened. The only place the step is spelled: a line that says why a goal failed names
   *  `/browser pair` instead, as nobody may be there to act on it. A registration that failed is the error, said
   *  before the same line, and opens no page. */
  readonly pair: () => Promise<Result<string, string>>;
  /** An extension asked for the key a moment ago and is not on the socket yet: worth a short wait, not a card. */
  readonly coming: () => boolean;
  /** One call to the paired Chrome (T4), answered or an error in words — no session, no answer in time. A `run`
   *  (T5) says how long its steps may take on top of `CALL_TIMEOUT_MS`. */
  readonly ask: (call: Asked, o?: { readonly extraMs?: number }) => Promise<Result<Answer, string>>;
  /** The facts every read tab pushes, as they come; the unsubscribe comes back. */
  readonly onFact: Calls['onFact'];
  /** A recorded tab's events, as they come (T7). */
  readonly onRecorded: Calls['onRecorded'];
  /** The recorder's word for the cockpit's browser row (T7) — `recording · 3 · 1.2 MB` — or '' when off. */
  readonly recording: (word: string) => void;
  /** Something the word is made of moved outside the link — the own Chrome came up or went (T11): said again
   *  if it changed. */
  readonly refresh: () => void;
  readonly stop: () => Promise<void>;
};

/** An extension that asked for the key this recently is loaded and on its way; longer, and no browser has it open
 *  (two of its half-minute alarms went by without an ask). */
const ASKED_RECENTLY_MS = 60_000;
const MS_PER_S = 1000;

type Live = { channel: Channel | null; peer: Peer | null; tabs: number; ours: number; asked: number; missed: number; beat: ReturnType<typeof setInterval> | null; said: string; recording: string };

export const createBrowserLink = async (d: BrowserDeps): Promise<BrowserLink> => {
  const live: Live = { channel: null, peer: null, tabs: 0, ours: 0, asked: 0, missed: 0, beat: null, said: '', recording: '' };
  const calls = createCalls();
  /** The token the extension proves it knows: the one sealed — or, where the store could not take it from an older
   *  build's config at boot, that one still — read once and held. */
  let held = d.doors?.doorOf(BROWSER_TOKEN) ?? d.config().browser.token;
  const token = (): string => held;
  /** The door's port, or gone where the door is not bound: a file naming a dead port is worse than none. The token is
   *  in it only where Safari's app is installed, whose handler has no socket to ask and reads it from this file
   *  (`SafariWebExtensionHandler.swift`); an older build's file, which held it, is written over at boot. */
  const keep = async (port: number | null): Promise<void> => {
    if (d.home === undefined) return;
    const file = join(d.home, KEY_FILE);
    const key = (await d.safari?.()) === true && held !== '' ? { port, token: held } : { port };
    await (port === null ? rm(file, { force: true }) : writeOwnerOnly(file, JSON.stringify(key))).catch((e: unknown) => { d.log(`browser: cannot keep the port at ${file} — ${String(e)}`); });
  };
  /** When the host script last answered an extension (its touch), else 0. */
  const scriptAsked = (): number => {
    if (d.home === undefined) return 0;
    try {
      return statSync(join(d.home, ASKED_FILE)).mtimeMs;
    } catch {
      return 0;
    }
  };
  /** The other doors' word (T11, T44): the own Chrome's tabs, the person's browser through its door and Briefy's tabs
   *  in it; and (T42) how many of the extension's tabs are Briefy's own, and how many callers wait for a turn. */
  const others = (): Pick<BrowserState, 'own' | 'door' | 'doorTabs' | 'ours' | 'waiting'> => ({ own: d.own?.() ?? 0, door: d.door?.() ?? '', doorTabs: d.doorTabs?.() ?? 0, ours: live.peer === null ? 0 : live.ours, waiting: d.waiting?.() ?? 0 });
  const status = (): BrowserState => ({ state: token() === '' ? 'not paired' : live.peer === null ? 'disconnected' : 'connected', tabs: live.peer === null ? 0 : live.tabs, port: live.channel?.port ?? d.config().browser.port, recording: live.peer === null ? '' : live.recording, ...others() });
  /** Said on the bus when it changed and not otherwise: a beat that found the same tabs is not news. */
  const say = (): void => {
    const now = status();
    const line = JSON.stringify(now);
    if (line === live.said) return;
    live.said = line;
    d.bus.emit({ type: 'browser.changed', ...now });
  };
  /** Every word to the extension goes through the contract: what is on the wire is what `protocol.ts` says. */
  const tell = (peer: Peer, m: ToExtension): void => {
    peer.send(JSON.stringify(toExtension.parse(m)));
  };
  const stopBeat = (): void => {
    if (live.beat !== null) clearInterval(live.beat);
    live.beat = null;
  };
  /** A session gone a moment ago: said as a disconnect only if no hello comes within the grace. */
  let away: { readonly at: number; readonly timer: ReturnType<typeof setTimeout> } | null = null;
  const announce = (why: string): void => {
    d.log(`browser: disconnected — ${why}`);
    say();
  };
  const drop = (why: string): void => {
    stopBeat();
    const gone = live.peer;
    live.peer = null;
    newLink();
    live.tabs = 0;
    live.ours = 0;
    gone?.close(CLOSE.normal);
    calls.dropAll(why);
    // Another browser with Briefy in it is waiting: it is the one driven now (its next beat brings its tabs).
    const next = [...standby].at(-1);
    const grace = d.graceMs ?? 0;
    // The browser the person chose is theirs no longer once it is gone for good — not while a reload brings it back.
    const gonePick = (): void => { if (gone !== null && nameOf(gone) === kept) kept = ''; };
    if (next !== undefined || grace === 0) {
      announce(why);
      gonePick();
      if (next !== undefined) promote(next, []);
      return;
    }
    // A reload: the worker's socket closes and the new one says hello within a second — one reconnect, not two lines.
    away = { at: Date.now(), timer: setTimeout(() => { away = null; announce(why); gonePick(); }, grace) };
  };
  const tabsSeen = (tabs: readonly Tab[]): void => {
    live.tabs = tabs.length;
    live.ours = tabs.filter((t) => t.briefy).length;
    say();
  };
  const heard = (text: string): void => {
    const m = parsed(text);
    if (m === null) return;
    if (m.type === 'pong') live.missed = 0;
    if (m.type === 'pong' || m.type === 'tabs') tabsSeen(m.tabs);
    if (m.type === 'answer') calls.answered(m.id, m.answer);
    if (m.type === 'fact') calls.pushed(m.tabId, m.fact, m.frame);
    if (m.type === 'recorded') calls.recorded(m);
    if (m.type === 'error') d.log(`browser: the extension says ${m.code} — ${m.text}`);
  };
  const beat = (): void => {
    // A browser waiting is beaten too: its worker lives while its socket talks, and a dead one is heard closing.
    for (const p of standby) tell(p, { type: 'ping', t: Date.now() });
    if (live.peer === null) return;
    if (live.missed >= MISSED_BEATS) {
      drop(`${String(MISSED_BEATS)} beats unanswered`);
      return;
    }
    live.missed += 1;
    tell(live.peer, { type: 'ping', t: Date.now() });
  };
  /** Every other browser with Briefy in it: paired, kept open — never closed for the newer one, or two browsers throw
   *  each other off for ever — and waiting. The one the person brings to the front is driven (`focused`); the one
   *  driven is `live.peer`. */
  const standby = new Set<Peer>();
  /** Each browser as its hello described it: its name is what the log calls it whenever it is driven, and a reconnect
   *  from a worker just started is a reload. */
  const known = new WeakMap<Peer, Connection>(), panels = new Set<Peer>();
  /** The browser the person chose to drive, while it is connected; '' for the one in front. */
  let kept = '';
  const nameOf = (p: Peer): string => [known.get(p)?.browser ?? '', p.origin].find((x) => x !== '') ?? 'a browser';
  const bench = (peer: Peer): void => {
    standby.add(peer);
    peer.onText((text) => {
      const m = parsed(text);
      // A browser the person chose is kept driven: the one they bring to the front only waits (`drive`).
      if (m?.type === 'focused' && (kept === '' || kept === known.get(peer)?.browser)) promote(peer, m.tabs);
      // A call it was asked before it stepped back is still answered.
      else if (m?.type === 'answer') calls.answered(m.id, m.answer);
    });
    peer.onClose(() => {
      standby.delete(peer);
    });
  };
  const promote = (peer: Peer, tabs: readonly Tab[]): void => {
    standby.delete(peer);
    seat(peer, tabs);
  };
  /** A session that said hello: driven when no other is, or when its browser is the one in front; else it waits. */
  const adopt = (peer: Peer, hello: Extract<FromExtension, { type: 'hello' }>): void => {
    known.set(peer, { browser: hello.browser ?? '', started: hello.started, woke: hello.woke, acts: hello.can?.includes(ACTS) === true, downloads: hello.can?.includes(DOWNLOADS) === true, origin: peer.origin, panels: () => [...panels].filter((p) => p.origin === peer.origin).length, build: hello.build, reload: () => { tell(peer, { type: 'reload' }); }, ours: hello.tabs.flatMap((t) => (t.briefy ? [t.id] : [])) });
    if (live.peer !== null && hello.focused !== true) {
      bench(peer);
      d.log(`browser: ${hello.browser ?? 'another browser'} paired too — waiting until it is the one in front`);
      return;
    }
    seat(peer, hello.tabs);
  };
  /** The peer driven from here; the one before it steps back and waits, never closed. */
  const seat = (peer: Peer, tabs: readonly Tab[]): void => {
    const was = live.peer;
    stopBeat();
    if (was !== peer) newLink();
    live.peer = peer;
    if (was !== null && was !== peer) bench(was);
    const back = away;
    if (back !== null) clearTimeout(back.timer);
    away = null;
    live.missed = 0;
    peer.onText(heard);
    peer.onClose(() => {
      if (live.peer === peer) drop('the extension closed the socket');
    });
    live.beat = setInterval(beat, d.heartbeatMs ?? HEARTBEAT_MS);
    tell(peer, { type: 'welcome', ...NUMBERS, inUse: [...workedIn()] });
    d.log(back === null ? `browser: connected from ${whoIs(peer)} · ${String(tabs.length)} tab${tabs.length === 1 ? '' : 's'}` : `browser: ${whoIs(peer)} reconnected in ${seconds(Date.now() - back.at)}${workerAge(peer)}`);
    tabsSeen(tabs);
  };
  /** A peer by its browser's name, else its origin. */
  const whoIs = (peer: Peer): string => {
    const name = known.get(peer)?.browser ?? '';
    return name === '' ? peer.origin || 'this machine' : name;
  };
  /** How old the worker behind a peer is, as its hello said: a worker just started is a reload. */
  const workerAge = (peer: Peer): string => {
    const { started: at, woke } = known.get(peer) ?? {};
    return at === undefined ? '' : ` · its worker ${seconds(Date.now() - at)} old${woke === undefined ? '' : `, ${woke}`}`;
  };
  /** Both doors open with the handshake (`browser/handshake.ts`): each side proves it knows the token, and neither
   *  sends it. Then a hello at the front door (T10) is the side panel's, seated by `clients/panel.ts`. */
  const greet = (peer: Peer): void => {
    handshake(peer, { token: token(), port: live.channel?.port ?? 0 }, (text) => {
      if (peer.path === DOORS.front) {
        panels.add(peer);
        panelDoor({ front: d.front ?? (() => Promise.resolve(err('no front door in this process'))), log: d.log }, { ...peer, onClose: (l) => { peer.onClose((end) => { panels.delete(peer); l(end); }); } });
        return true;
      }
      const m = parsed(text);
      if (m?.type === 'hello') adopt(peer, m);
      return m?.type === 'hello';
    });
  };
  const admit = (url: URL, origin: string): boolean => (url.pathname === DOORS.socket || url.pathname === DOORS.front) && token() !== '' && fromExtensionPage(origin);
  const listenOn = async (port: number): Promise<Result<Channel, string>> => {
    const bound = await listenChannel({ port, admit, onPeer: greet, onRequest });
    if (bound.ok) live.channel = bound.value;
    else d.log(`browser: cannot listen on 127.0.0.1:${String(port)} — ${bound.error}; the next ask for the key picks a port again`);
    return bound;
  };
  /** The key, to the host that asked for the extension: the door bound on a free port if the kept one could not
   *  be, the token minted once and sealed; both kept so a restarted daemon is found where the extension last saw it. */
  const key = async (): Promise<Result<Key, string>> => {
    const channel = live.channel === null ? await listenOn(0) : ok(live.channel);
    if (!channel.ok) return channel;
    const port = channel.value.port;
    const minted = held !== '' ? ok(held) : d.doors === undefined ? ok(newToken()) : sealedToken(d.doors, BROWSER_TOKEN, newToken);
    if (!minted.ok) return minted;
    held = minted.value;
    if (port !== d.config().browser.port) await d.save({ browser: { ...d.config().browser, port } });
    if (live.asked === 0) d.log('browser: the extension asked for the key');
    live.asked = Date.now();
    await keep(port);
    say();
    return ok({ port, token: held });
  };
  const coming = (): boolean => live.peer === null && (away !== null || Date.now() - Math.max(live.asked, scriptAsked()) < ASKED_RECENTLY_MS);
  /** What is on, or what to do — with the extensions page opened where `open` and there is a step to take. */
  const pairLine = (o: { readonly open: boolean; readonly found: Registered | null }): string => {
    const s = status();
    if (s.state === 'connected') return withTwice([browserLine(s, browserBackends()?.kept() ?? ''), inPlace(o.found)].filter((line) => line !== '').join('\n'), d.installed?.() ?? null);
    if (coming()) return `browser: the extension asked for the key ${String(Math.round((Date.now() - Math.max(live.asked, scriptAsked())) / MS_PER_S))} s ago and is not on the socket yet — it connects on its own; if it never does, its options page says why`;
    return stepFor(d, o);
  };
  const pair = async (): Promise<Result<string, string>> => {
    const host = await d.register();
    return host.ok ? ok(pairLine({ open: true, found: host.value })) : err(`${host.error}\n${pairLine({ open: false, found: null })}`);
  };
  // A paired machine listens from boot: the extension reconnects on its own, and nobody touches Chrome. The key
  // file says the door as it is — bound, or gone, as it is on a machine not paired.
  // A port kept from before task row 103 sits where a test server's `listen(0)` can land: it is traded for one of
  // Briefy's own, which the daemon hands the extension when it asks (`background.ts paired`).
  const portWas = d.config().browser.port;
  const bound = token() === '' ? null : await listenOn(ownPort(portWas) ? portWas : 0);
  if (bound?.ok === true && bound.value.port !== portWas) await d.save({ browser: { ...d.config().browser, port: bound.value.port } });
  await keep(bound?.ok === true ? bound.value.port : null);
  live.said = JSON.stringify(status());
  return {
    status,
    browsers: () => [live.peer, ...standby].flatMap((p) => (p === null ? [] : [nameOf(p)])),
    connection: () => (live.peer === null ? null : known.get(live.peer) ?? null),
    drive: (name) => {
      const peer = [live.peer, ...standby].find((p) => p !== null && nameOf(p) === name) ?? null;
      if (peer === null) return false;
      kept = name;
      if (peer !== live.peer) promote(peer, []);
      return true;
    },
    key,
    pair,
    coming,
    ask: thawing((call, o = {}) => {
      const peer = live.peer;
      if (peer === null) return Promise.resolve(err(status().state === 'not paired' ? 'browser: not paired — /browser pair says the one step that loads the extension' : 'browser: disconnected — the extension is not on its socket; is its browser open?'));
      return calls.ask((m) => { tell(peer, m); }, call, CALL_TIMEOUT_MS + (o.extraMs ?? 0));
    }),
    onFact: calls.onFact,
    onRecorded: calls.onRecorded,
    recording: (word) => {
      live.recording = word;
      say();
    },
    refresh: say,
    stop: async () => {
      stopBeat();
      newLink();
      if (away !== null) clearTimeout(away.timer);
      away = null;
      live.peer?.close(CLOSE.normal);
      live.peer = null;
      for (const p of standby) p.close(CLOSE.normal);
      standby.clear();
      await live.channel?.close();
      live.channel = null;
    },
  };
};

let running: BrowserLink | null = null;

/** The daemon's one link, for the answers that read it — `status`, `/browser` — or null in a process that
 *  started none: a test's front, an eval's daemon. One per process because one machine has one Chrome. */
export const browserLink = (): BrowserLink | null => running;

export const startBrowserLink = async (d: BrowserDeps): Promise<BrowserLink> => {
  running = await createBrowserLink(d);
  newLink();
  return running;
};
