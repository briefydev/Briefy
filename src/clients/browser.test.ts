import { spawn, spawnSync } from 'node:child_process';
import { createServer as socketServer } from 'node:net';
import { request as rpcRequest } from '../core/rpc.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { createBus, type Stamped } from '../core/events.js';
import { BROWSER_TOKEN } from '../core/sealed-tokens.js';
import { doorsMap } from '../providers/openai-fixture.js';
import { bodyOf } from '../browser/channel.js';
import { NO_PAY, PAYMENT_FIELD } from '../browser/protocol.js';
import { createBrowserLink, startBrowserLink, type BrowserDeps, type BrowserLink } from './browser.js';
import { browserSaid } from './browser-said.js';
import { firefoxStep, loadStep, otherStep, safariStep, stepFor, twiceStep } from './browser-steps.js';
import { browserOf } from '../browser/default-browser.js';
import { ASKED_FILE, browserNamed, EXTENSION_DIR, hostDirsFor, hostScript, hostVerb, KEY_FILE, readFrame, registerForThisMachine, registerHost, unregisteredAtStart } from './browser-host.js';
import { installedIn } from '../browser/chrome-find.js';
import { err, ok, orError, type Result } from '../core/result.js';
import type { Client } from '../ui/client.js';
import { browserSaid as changes } from '../evals/kit.js';
import { openDoor } from '../../extension/handshake.js';
import { DOORS } from '../browser/protocol.js';
import { ownPort } from '../workers/env.js';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { linkVersion } from '../browser/link-version.js';
import { reach } from '../browser/read.js';

const BEAT_MS = 40;
const CALM_BEAT_MS = 60_000;
const TOKEN_HEX = 64;
const NEXT = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Stood = { readonly link: BrowserLink; readonly cfg: () => Config; readonly token: () => string; readonly seen: Stamped[]; readonly logged: string[]; readonly again: () => Promise<Stood> };

/** A link on a config and a store of its own, with the bus and the log kept: what the daemon has, without the daemon.
 *  `again` is the daemon restarted on both. */
const stand = async (start: Config = DEFAULT_CONFIG, front?: BrowserDeps['front'], graceMs?: number, beatMs = BEAT_MS): Promise<Stood> => {
  let cfg = start;
  const doors = doorsMap();
  const bus = createBus();
  const seen: Stamped[] = [];
  const logged: string[] = [];
  bus.subscribe((e) => {
    seen.push(e);
  });
  const deps: BrowserDeps = { config: () => cfg, save: (patch: Partial<Config>) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); }, bus, log: (l: string) => { logged.push(l); }, register: () => Promise.resolve(ok({ browsers: ['Google Chrome'], opens: true })), heartbeatMs: beatMs, doors, ...(front === undefined ? {} : { front }), ...(graceMs === undefined ? {} : { graceMs }) };
  const up = async (): Promise<Stood> => ({ link: await createBrowserLink(deps), cfg: () => cfg, token: () => doors.doorOf(BROWSER_TOKEN) ?? '', seen, logged, again: up });
  return up();
};


/** A plain HTTP call on the port, from the extension's own origin: what the pairing POST was (T3) and is not (T33). */
const post = (port: number, body: string, path: string): Promise<{ readonly status: number; readonly body: string }> =>
  new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, method: 'POST', path, headers: { 'content-type': 'application/json', origin: 'chrome-extension://abc' } }, (res) => {
      void bodyOf(res, TOKEN_HEX * TOKEN_HEX).then((text) => {
        resolve({ status: res.statusCode ?? 0, body: text });
      });
    });
    req.end(body);
  });

/** A stand whose key was asked for, as the host asks: the port bound and the token minted. */
const pairedStand = async (front?: BrowserDeps['front'], beatMs = BEAT_MS): Promise<Stood & { readonly port: number }> => {
  const s = await stand(DEFAULT_CONFIG, front, undefined, beatMs);
  const key = await s.link.key();
  if (!key.ok) throw new Error(key.error);
  return { ...s, port: key.value.port };
};

/** A message as the browser frames it for a host: the length, little-endian, then the JSON. */
const framed = (m: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(m));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
};

/** `briefy browser host` run on a stream pair: one ask in, the one answer out, decoded. */
const hostRun = async (ask: Buffer, connect: () => Promise<Result<Client, string>>): Promise<Record<string, unknown> | null> => {
  const input = new PassThrough();
  const output = new PassThrough();
  const answered = readFrame(output);
  input.end(ask);
  await hostVerb({ input, output, connect });
  const frame = await answered;
  const said: unknown = frame === null ? null : JSON.parse(frame.toString());
  return typeof said === 'object' && said !== null ? Object.fromEntries(Object.entries(said)) : null;
};

const tab = (id: number): { readonly id: number; readonly url: string; readonly title: string; readonly windowId: number; readonly briefy: boolean } => ({ id, url: `https://x/${String(id)}`, title: String(id), windowId: 1, briefy: false });
const tabs = (n: number): readonly ReturnType<typeof tab>[] => Array.from({ length: n }, (_, i) => tab(i + 1));

type Said = Record<string, unknown>;
const saidOf = (m: MessageEvent): Said => {
  const said: unknown = JSON.parse(String(m.data));
  return typeof said === 'object' && said !== null ? Object.fromEntries(Object.entries(said)) : {};
};

/** The extension's socket: the door proved by the extension's own half of the handshake (`extension/handshake.ts`),
 *  then `hello` with its proof and `n` tabs — refused where the daemon cannot prove it knows `token`; `heard` is every
 *  word the daemon said after, and `answer` is what this extension says back to each. */
type Answers = (said: Said) => unknown;
/** What an extension answers, or that and the extra words of its hello (2026-09-24: a browser in front, its name). */
type Speaks = Answers | { readonly answer: Answers; readonly hello: Said };
const extension = (port: number, token: string, n: number, speaks: Speaks = () => null): Promise<{ readonly ws: WebSocket; readonly pings: number[]; readonly heard: Said[]; readonly closed: Promise<number> }> =>
  new Promise((resolve, reject) => {
    const answer = typeof speaks === 'function' ? speaks : speaks.answer;
    const hello = typeof speaks === 'function' ? {} : speaks.hello;
    const { ws, proof } = openDoor(DOORS.socket, { port, token });
    const pings: number[] = [];
    const heard: Said[] = [];
    const closed = new Promise<number>((done) => {
      ws.addEventListener('close', (e) => {
        done(e.code);
      });
    });
    void proof.then((mine) => {
      if (mine === null) {
        reject(new Error('refused'));
        return;
      }
      ws.addEventListener('message', (m) => {
        const said = saidOf(m);
        heard.push(said);
        if (said['type'] === 'ping' && typeof said['t'] === 'number') pings.push(said['t']);
        const back = answer(said);
        if (back !== null) ws.send(JSON.stringify(back));
      });
      ws.send(JSON.stringify({ type: 'hello', proof: mine, version: '0.1.0', tabs: tabs(n), ...hello }));
      resolve({ ws, pings, heard, closed });
    });
  });

/** Wait for the real peer to be seated, then answer navigation with the same tab ID in either browser. */
const readingExtension = async (s: Stood & { readonly port: number }, browser: string): ReturnType<typeof extension> => {
  const welcomed = Promise.withResolvers<undefined>();
  const ext = await extension(s.port, s.token(), 1, {
    hello: { browser, focused: true },
    answer: (said) => {
      if (said['type'] === 'welcome') welcomed.resolve(undefined);
      if (said['type'] === 'navigate') return { type: 'answer', id: said['id'], answer: { of: 'navigate', tabId: 9, url: said['url'] } };
      return null;
    },
  });
  await welcomed.promise;
  return ext;
};

const PAGE_URL = 'https://page.example/';
const NAVIGATED = ok({ of: 'navigate', tabId: 9, url: PAGE_URL });

/** The chat's own reach to the page lands as one navigation. */
const navigates = async (link: Parameters<typeof reach>[0]): Promise<void> => {
  expect(await reach(link, PAGE_URL, { caller: 'front' })).toEqual(NAVIGATED);
};

const expectNavigation = (ext: Awaited<ReturnType<typeof extension>>, id: number): void => {
  expect(ext.heard.filter((m) => m['type'] === 'navigate')).toEqual([{ type: 'navigate', id, url: PAGE_URL, caller: 'front' }]);
};

/** Navigation cases share a quiet peer and always close the stand, including a failed assertion or handshake. */
const withReadingStand = async (run: (s: Awaited<ReturnType<typeof pairedStand>>, before: Awaited<ReturnType<typeof extension>>) => Promise<void>): Promise<void> => {
  const s = await pairedStand(undefined, CALM_BEAT_MS);
  try { await run(s, await readingExtension(s, 'Brave')); }
  finally { await s.link.stop(); }
};

/** The side panel's socket at the front door (T10), proved and greeted the same way; `heard` is what the daemon said. */
const panelAt = async (port: number, token: string): Promise<{ readonly ws: WebSocket; readonly heard: Said[] }> => {
  const door = openDoor(DOORS.front, { port, token });
  const proof = await door.proof;
  if (proof === null) throw new Error('refused');
  const heard: Said[] = [];
  door.ws.addEventListener('message', (m) => heard.push(saidOf(m)));
  door.ws.send(JSON.stringify({ type: 'hello', proof }));
  return { ws: door.ws, heard };
};

/** A link's deps on a home and a store of the test's own, whose saves land in the config it reads. */
const kept = (home: string, start: Config, sealed: Readonly<Record<string, string>> = {}): { readonly deps: BrowserDeps; readonly cfg: () => Config } => {
  let cfg = start;
  const deps: BrowserDeps = { config: () => cfg, save: (patch: Partial<Config>) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); }, bus: createBus(), log: () => undefined, register: () => Promise.resolve(ok({ browsers: ['Google Chrome'], opens: true })), home, doors: doorsMap(sealed) };
  return { deps, cfg: () => cfg };
};

describe('createBrowserLink', () => {
  it('starts unpaired and listening nowhere; the key asked for binds a loopback port and keeps it with a token', async () => {
    const s = await stand();
    expect(s.link.status()).toEqual({ state: 'not paired', tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    expect(await s.link.pair()).toEqual(ok(`Briefy's helper file is in place for Google Chrome.\n${loadStep('')}`));
    expect(loadStep('')).toMatch(/^Briefy's extension is not in your browser yet, so Briefy cannot use your tabs and logins\. One-time step, about twenty seconds — open chrome:\/\/extensions in your browser:\n  1\. turn on “Developer mode” \(the switch at the top right\)\n  2\. click “Load unpacked”\n  3\. choose the folder .*extension\/dist\/\nIt pairs itself from there; nothing to type\.$/u);
    const key = await s.link.key();
    if (!key.ok) throw new Error(key.error);
    expect(key.value.port).toBeGreaterThan(0);
    expect(key.value.token).toMatch(/^[0-9a-f]{64}$/u);
    // The port kept in the config, the token sealed in the store and in no file.
    expect([s.cfg().browser, s.token()]).toEqual([{ port: key.value.port, token: '', always: '' }, key.value.token]);
    expect(s.link.status()).toEqual({ state: 'disconnected', tabs: 0, port: key.value.port, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    expect(changes(s.seen)).toEqual(['disconnected:0']);
    expect(s.logged).toEqual(['browser: the extension asked for the key']);
    // Asked again: the same key, said once; and the human line knows an extension is on its way.
    const again = await s.link.key();
    expect(again).toEqual(key);
    expect(s.logged).toHaveLength(1);
    expect(orError(await s.link.pair())).toMatch(/^browser: the extension asked for the key \d+ s ago and is not on the socket yet/u);
    await s.link.stop();
  });

  it('opens no door for a key asked once it is stopped', async () => {
    const s = await pairedStand(), logged = s.logged.length;
    await s.link.stop();
    expect(await s.link.key()).toEqual(err('the browser link is stopped'));
    expect(s.logged.length).toBe(logged);
  });

  it('answers nothing over plain HTTP: the pairing POST is not a door any more, and neither is anything else', async () => {
    const s = await pairedStand();
    expect(await post(s.port, JSON.stringify({ code: '000000' }), '/pair')).toEqual({ status: 404, body: '{"error":"not a door"}' });
    expect(await post(s.port, JSON.stringify({ token: s.token() }), '/browser')).toEqual({ status: 404, body: '{"error":"not a door"}' });
    expect(changes(s.seen)).toEqual(['disconnected:0']);
    await s.link.stop();
  });

  it('`/browser pair` typed in the chat registers the host before it says the steps, or says why it could not', async () => {
    const home = await tempDir();
    const folder = join(home, 'NativeMessagingHosts');
    const hostThere = (): boolean => existsSync(join(home, 'native-host')) && existsSync(join(folder, 'com.briefy.daemon.json'));
    const opened: boolean[] = [];
    const link = await startBrowserLink({
      ...kept(home, DEFAULT_CONFIG).deps,
      register: async () => {
        const wrote = await registerHost({ home, dirs: [folder], ids: ['x'] });
        return wrote.ok ? ok({ browsers: ['Brave Browser', 'Firefox'], opens: false }) : wrote;
      },
      openExtensions: () => { opened.push(hostThere()); return 'Brave Browser'; },
    });
    try {
      expect(await browserSaid([])).toContain('/browser pair says the one load step');
      expect([hostThere(), opened]).toEqual([false, []]);
      const said = await browserSaid(['pair']);
      expect(said).toMatch(/^Briefy's helper file is in place for Brave Browser and Firefox\.\n/u);
      expect(said).toContain('its extensions page is already open in Brave Browser');
      expect(said).toContain('2. click “Load unpacked”');
      // The host was there when the page opened.
      expect([hostThere(), opened]).toEqual([true, [true]]);
      // A file where the browser's folder should be: the reason comes first, and no page opens for steps that cannot work.
      rmSync(folder, { recursive: true });
      writeFileSync(folder, '');
      expect(await browserSaid(['pair'])).toMatch(/^browser: cannot write the host registration — [^\n]+\nBriefy's extension is not in your browser yet/u);
      expect(opened).toHaveLength(1);
    } finally {
      await link.stop();
    }
  });

  it('`briefy browser host`: the ask read as the browser frames it, the daemon asked, the key framed back', async () => {
    const s = await pairedStand();
    const client: Client = { call: (method) => Promise.resolve(method === 'browser.key' ? s.link.key() : err(`unknown method: ${method}`)), attach: () => undefined, onEvent: () => () => undefined, close: () => undefined };
    expect(await hostRun(framed({ type: 'key' }), () => Promise.resolve(ok(client)))).toEqual({ port: s.port, token: s.token() });
    // No daemon on the socket: the answer says so, and nothing is started.
    expect((await hostRun(framed({ type: 'key' }), () => Promise.resolve(err('ENOENT'))))?.['error']).toMatch(/^the daemon is not up on .* — run briefy$/u);
    // Not the one ask: refused in words; a stream that ends before a frame: the same.
    expect((await hostRun(framed({ type: 'tabs' }), () => Promise.resolve(ok(client))))?.['error']).toBe('the host takes one ask: {"type":"key"}');
    expect((await hostRun(Buffer.alloc(0), () => Promise.resolve(ok(client))))?.['error']).toBe('the host takes one ask: {"type":"key"}');
    await s.link.stop();
  });

  it('proves the door both ways, wants the knock first, then counts the tabs and says the change on the bus', async () => {
    const s = await pairedStand();
    const { port } = s;
    const token = s.token();
    await expect(extension(port, 'wrong', 1)).rejects.toThrow('refused');
    // The wrong first word: told why, and closed with the protocol code.
    const rude = new WebSocket(`ws://127.0.0.1:${String(port)}/browser`);
    const shut = new Promise<number>((done) => {
      rude.addEventListener('close', (e) => {
        done(e.code);
      });
    });
    await new Promise<void>((r) => {
      rude.addEventListener('open', () => {
        rude.send(JSON.stringify({ type: 'tabs', tabs: [] }));
        r();
      });
    });
    expect(await shut).toBe(1002);
    expect(s.link.status().state).toBe('disconnected');
    const ext = await extension(port, token, 2);
    await NEXT();
    expect(s.link.status()).toEqual({ state: 'connected', tabs: 2, port, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    expect(changes(s.seen)).toEqual(['disconnected:0', 'connected:2']);
    // The recorder's word (T7) rides the state while a session is on, and is said on the bus like a tab count.
    s.link.recording('recording · 1 · 2 kB');
    expect(s.link.status().recording).toBe('recording · 1 · 2 kB');
    expect(s.seen.filter((e) => e.type === 'browser.changed').at(-1)).toEqual(expect.objectContaining({ recording: 'recording · 1 · 2 kB' }));
    s.link.recording('');
    ext.ws.send(JSON.stringify({ type: 'tabs', tabs: tabs(5) }));
    await NEXT();
    expect(changes(s.seen).at(-1)).toBe('connected:5');
    ext.ws.close();
    await ext.closed;
    await NEXT();
    expect(s.link.status().state).toBe('disconnected');
    expect(changes(s.seen).at(-1)).toBe('disconnected:0');
    await s.link.stop();
  });

  it('beats, reads the tabs off each pong, and drops a session that misses two beats', async () => {
    const s = await pairedStand();
    // Two beats answered, then silence.
    let answered = 0;
    const ext = await extension(s.port, s.token(), 1, (said) => {
      if (said['type'] !== 'ping' || answered >= 2) return null;
      answered += 1;
      return { type: 'pong', t: said['t'], tabs: tabs(3) };
    });
    await NEXT(BEAT_MS * 2);
    expect(ext.pings.length).toBeGreaterThanOrEqual(1);
    expect(s.link.status().tabs).toBe(3);
    // Answered no more: two beats later the session is over, said once, and the socket is closed on this side.
    const code = await ext.closed;
    expect(code).toBe(1000);
    expect(s.link.status().state).toBe('disconnected');
    expect(s.logged.some((l) => l.includes('2 beats unanswered'))).toBe(true);
    expect(changes(s.seen)).toEqual(['disconnected:0', 'connected:1', 'connected:3', 'disconnected:0']);
    await s.link.stop();
  });

  it('two browsers with Briefy: the one in front is driven, the other waits open and takes over when brought forward or when the first goes (2026-09-24)', async () => {
    const s = await pairedStand();
    const token = s.token();
    const pong = (n: number): Answers => (said) => (said['type'] === 'ping' ? { type: 'pong', t: said['t'], tabs: tabs(n) } : null);
    const brave = await extension(s.port, token, 2, { answer: pong(2), hello: { focused: true, browser: 'Brave' } });
    await NEXT();
    const chrome = await extension(s.port, token, 5, { answer: pong(5), hello: { focused: false, browser: 'Google Chrome', can: ['acts', 'downloads', 'more'] } });
    await NEXT();
    // Brave is in front and stays driven; Chrome waits with its socket open — neither throws the other off.
    expect(s.link.status().tabs).toBe(2);
    expect(s.logged).toContain('browser: Google Chrome paired too — waiting until it is the one in front');
    // What an extension can do is each browser's own: Brave's, from before it was said, says nothing.
    const inFront = s.link.connection();
    expect(inFront).toMatchObject({ browser: 'Brave', acts: false, downloads: false });
    // The person switches to Chrome: it is driven from now, and Brave waits, still open.
    const front = async (b: typeof chrome): Promise<void> => {
      b.ws.send(JSON.stringify({ type: 'focused', tabs: tabs(5) }));
      await NEXT();
    };
    await front(chrome);
    expect(s.link.status().tabs).toBe(5);
    expect(s.logged.at(-1)).toBe('browser: connected from Google Chrome · 5 tabs');
    expect(s.link.connection()).toMatchObject({ browser: 'Google Chrome', acts: true, downloads: true });
    // The person picks Brave (asked which, 2026-09-24): it is driven, and Chrome in front no longer takes it back.
    expect(s.link.browsers()).toEqual(['Google Chrome', 'Brave']);
    expect(s.link.drive('Brave')).toBe(true);
    expect(s.link.connection()).toBe(inFront);
    await expect.poll(() => s.link.status().tabs).toBe(2);
    await front(chrome);
    expect(s.link.status().tabs).toBe(2);
    expect(s.link.drive('Safari')).toBe(false);
    // Chrome quits: Brave takes over, its tabs from its next beat.
    chrome.ws.close();
    await chrome.closed;
    await NEXT(BEAT_MS * 2);
    expect(s.link.status()).toEqual(expect.objectContaining({ state: 'connected', tabs: 2 }));
    expect(s.link.status()).toEqual(expect.objectContaining({ state: 'connected', tabs: 2 }));
    brave.ws.close();
    await brave.closed;
    await NEXT();
    expect(s.link.status().state).toBe('disconnected');
    await s.link.stop();
  });

  it('navigates on the peer driven now, and on the new one once the selected peer changes', () => withReadingStand(async (s, before) => {
    s.link.refresh();
    expect(s.link.drive('Brave')).toBe(true);
    await navigates(s.link);
    expectNavigation(before, 1);
    const after = await readingExtension(s, 'Google Chrome');
    await navigates(s.link);
    expectNavigation(before, 1);
    expectNavigation(after, 2);
  }));

  it('starts a new connection when a peer goes, so its tab numbers address nothing after it', () => withReadingStand(async (s, before) => {
    const version = linkVersion();
    // A pending call settles only once the server has handled this peer's close.
    const pending = s.link.ask({ type: 'get_text', tabId: 9 });
    before.ws.close();
    expect(await pending).toEqual(err('the browser went away — the extension closed the socket'));
    expect(linkVersion()).toBeGreaterThan(version);
    const after = await readingExtension(s, 'Brave');
    await navigates(s.link);
    expectNavigation(after, 2);
  }));

  it('a reload is one reconnect: the worker gone and a new one saying hello within the grace flashes no disconnect (2026-09-24)', async () => {
    const GRACE_MS = 300;
    const s = await stand(DEFAULT_CONFIG, undefined, GRACE_MS);
    const key = await s.link.key();
    if (!key.ok) throw new Error(key.error);
    const token = s.token();
    const pong: Answers = (said) => (said['type'] === 'ping' ? { type: 'pong', t: said['t'], tabs: tabs(3) } : null);
    const before = await extension(key.value.port, token, 3, { answer: pong, hello: { browser: 'Brave', started: Date.now() } });
    await NEXT();
    before.ws.close();
    await before.closed;
    const after = await extension(key.value.port, token, 3, { answer: pong, hello: { browser: 'Brave', started: Date.now(), woke: 'loaded again' } });
    await NEXT(GRACE_MS * 2);
    expect(s.link.status().state).toBe('connected');
    // The cockpit never heard of a disconnect; the log says it once, as what it was.
    expect(changes(s.seen)).toEqual(['disconnected:0', 'connected:3']);
    expect(s.logged.filter((l) => l.includes('disconnected'))).toEqual([]);
    expect(s.logged.at(-1)).toMatch(/^browser: Brave reconnected in \d\.\d s · its worker \d\.\d s old, loaded again$/u);
    // A browser really gone is still said — once the grace is over.
    after.ws.close();
    await after.closed;
    await NEXT(GRACE_MS * 2);
    expect([s.link.status().state, s.logged.at(-1), changes(s.seen).at(-1)]).toEqual(['disconnected', 'browser: disconnected — the extension closed the socket', 'disconnected:0']);
    await s.link.stop();
  });

  it('keeps the build an extension said it runs, and tells that one to load again', async () => {
    const s = await pairedStand(), old = await extension(s.port, s.token(), 1);
    await NEXT();
    expect(s.link.connection()?.build).toBeUndefined();
    const marked = await extension(s.port, s.token(), 1, { answer: () => null, hello: { browser: 'Brave', build: '0.1.0 · a', focused: true } });
    await NEXT();
    expect(s.link.connection()).toMatchObject({ browser: 'Brave', build: '0.1.0 · a' });
    s.link.connection()?.reload();
    await NEXT();
    const reloads = (heard: readonly Said[]): number => heard.filter((m) => m['type'] === 'reload').length;
    expect([reloads(marked.heard), reloads(old.heard)]).toEqual([1, 0]);
    await s.link.stop();
  });

  it('welcomes a session with the wire\'s numbers, asks under ids, settles by the answers, fans the facts, and ends every open call with the session', async () => {
    // Beats this case cannot outrun: the extension ends its session here by closing its socket, and once closing it
    // answers nothing — on a loaded machine the close outlasted two 40 ms beats and the beat ended it first (task
    // row 15). The beat itself is the case above.
    const s = await pairedStand(undefined, CALM_BEAT_MS);
    const facts: string[] = [];
    s.link.onFact((tabId, f) => {
      facts.push(`${String(tabId)}:${f.kind}`);
    });
    // Before any session: refused in words, not queued.
    expect(await s.link.ask({ type: 'get_text', tabId: 1 })).toEqual({ ok: false, error: 'browser: disconnected — the extension is not on its socket; is its browser open?' });
    // It answers the beats as the extension does: a stub that let them pass was dropped mid-case.
    const ext = await extension(s.port, s.token(), 1, (said) => (said['type'] === 'snapshot' ? { type: 'answer', id: said['id'], answer: { of: 'snapshot', refs: [], text: '', more: 0 } } : said['type'] === 'ping' ? { type: 'pong', t: said['t'], tabs: tabs(1) } : null));
    await NEXT();
    expect(ext.heard[0]).toEqual({ type: 'welcome', idleMs: 500, snapshotRefs: 900, snapshotChars: 24_000, waitMs: 5000, replayChars: 20_000, recordBatchMs: 300, recordSplitMs: 300_000, trustMs: 150, settleFrames: 2, settleMs: 50, optionsMs: 200, answerMs: 1300, paymentField: PAYMENT_FIELD, noPay: NO_PAY, inUse: [] });
    const snap = await s.link.ask({ type: 'snapshot', tabId: 7, filter: 'all' });
    expect(snap).toEqual({ ok: true, value: { of: 'snapshot', refs: [], text: '', more: 0 } });
    expect(ext.heard).toContainEqual({ type: 'snapshot', id: 1, tabId: 7, filter: 'all' });
    ext.ws.send(JSON.stringify({ type: 'fact', tabId: 7, fact: { kind: 'idle', data: { ms: 500 } } }));
    // A fact the contract does not know is dropped, not fanned.
    ext.ws.send(JSON.stringify({ type: 'fact', tabId: 7, fact: { kind: 'weather', data: {} } }));
    await NEXT();
    expect(facts).toEqual(['7:idle']);
    const open = s.link.ask({ type: 'navigate', url: 'https://x/' });
    ext.ws.close();
    await ext.closed;
    expect(await open).toEqual({ ok: false, error: 'the browser went away — the extension closed the socket' });
    await s.link.stop();
  });

  it('the front door (T10): the same token at /front seats a side panel among the daemon\'s clients, or says there is no seat', async () => {
    const calls: string[] = [];
    const client: Client = { call: (method) => { calls.push(method); return Promise.resolve(method === 'status' ? ok({ candidate: 'c', prefixHash: 'h', busy: false, pending: [{ questionId: 'q1', text: 'merge?', options: ['y', 'n'] }], quota: {}, card: '', adapters: [], terminals: [], theme: 'clay', relay: false, profile: 'manual', shadow: { state: 'off' } }) : ok([])); }, attach: () => undefined, onEvent: () => () => undefined, close: () => undefined };
    const s = await pairedStand(() => Promise.resolve(ok(client)));
    const token = s.token();
    // The panel's own socket: proved, hello with its proof, and the cards waiting come first.
    const panel = await panelAt(s.port, token);
    await NEXT();
    expect(panel.heard).toEqual([{ type: 'takes', pictures: true }, { type: 'line', text: 'merge?', options: ['y', 'n'], questionId: 'q1' }, { type: 'rows', rows: [] }]);
    expect(calls).toEqual(['hello', 'status', 'board.list', 'front.list', 'settings.get']);
    // An extension on the same key counts the panels open beside it.
    await extension(s.port, token, 1);
    await NEXT();
    expect(s.link.connection()?.panels()).toBe(1);
    expect(s.logged).toContain('panel: open');
    // A panel that cannot prove it knows the token is never seated.
    await expect(panelAt(s.port, 'wrong')).rejects.toThrow('refused');
    panel.ws.close();
    await expect.poll(() => s.link.connection()?.panels()).toBe(0);
    expect(s.logged).toContain('panel: closed');
    await s.link.stop();
    // A process with no front door says so, and closes.
    const bare = await pairedStand();
    const knock = await panelAt(bare.port, bare.token());
    await NEXT();
    expect(knock.heard).toEqual([{ type: 'error', code: 'front', text: 'the daemon\'s socket did not answer — no front door in this process' }]);
    await bare.link.stop();
  });

  it('keeps the door\'s port as a file beside the host script, the token only for Safari\'s app: written when known, at boot as bound, gone where no port is', async () => {
    const home = mkdtempSync(join('/tmp', 'briefy-key-'));
    try {
      const { deps, cfg } = kept(home, DEFAULT_CONFIG);
      const link = await createBrowserLink(deps);
      expect(existsSync(join(home, KEY_FILE))).toBe(false);
      const key = await link.key();
      if (!key.ok) throw new Error(key.error);
      expect(JSON.parse(readFileSync(join(home, KEY_FILE), 'utf8'))).toEqual({ port: key.value.port });
      await link.stop();
      rmSync(join(home, KEY_FILE));
      const again = await createBrowserLink(deps);
      expect(JSON.parse(readFileSync(join(home, KEY_FILE), 'utf8'))).toEqual({ port: cfg().browser.port });
      // The script's touch says an extension asked: worth a short wait, not a card.
      expect(again.coming()).toBe(false);
      writeFileSync(join(home, ASKED_FILE), '');
      expect(again.coming()).toBe(true);
      await again.stop();
      // Safari's app reads the token from this file (its handler has no socket to ask): only there is it written.
      const safari = await createBrowserLink({ ...deps, safari: () => Promise.resolve(true) });
      expect(JSON.parse(readFileSync(join(home, KEY_FILE), 'utf8'))).toEqual({ port: cfg().browser.port, token: key.value.token });
      await safari.stop();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('a daemon restarted on the same config listens on the same port, and the same token gets back in', async () => {
    const s = await pairedStand();
    const before = await extension(s.port, s.token(), 1);
    await NEXT();
    const version = linkVersion();
    await s.link.stop();
    expect(linkVersion()).toBeGreaterThan(version);
    expect(await before.closed).toBe(1000);
    const back = await s.again();
    expect(back.link.status()).toEqual({ state: 'disconnected', tabs: 0, port: s.port, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    const after = await extension(s.port, back.token(), 4);
    await NEXT();
    expect(back.link.status()).toEqual({ state: 'connected', tabs: 4, port: s.port, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    after.ws.close();
    await back.link.stop();
  });

  // A door inside macOS's ephemeral range (58326 here) can be given to a test server's `listen(0)` too, whose calls
  // then reach the door. A paired daemon's boot moves it.
  it('a door kept on a port a test server can be given moves to one of Briefy\'s own at boot, and the key file says so — without the token an older build wrote there', async () => {
    const home = mkdtempSync(join('/tmp', 'briefy-key-'));
    try {
      const token = 'f'.repeat(TOKEN_HEX);
      // As an older build left it: the token in the config — where the store could not take it yet — and in the key file.
      writeFileSync(join(home, KEY_FILE), JSON.stringify({ port: 58326, token }));
      const { deps, cfg } = kept(home, { ...DEFAULT_CONFIG, browser: { ...DEFAULT_CONFIG.browser, port: 58326, token } });
      const link = await createBrowserLink(deps);
      const port = cfg().browser.port;
      expect(ownPort(port)).toBe(true);
      expect(link.status()).toMatchObject({ state: 'disconnected', port });
      expect(JSON.parse(readFileSync(join(home, KEY_FILE), 'utf8'))).toEqual({ port });
      await link.stop();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('the host registration (T33, 2026-09-24)', () => {
  it('writes Brave into Google Chrome\'s folder as well as its own — the one Brave reads', () => {
    // Measured: Brave never started a host registered in its own folder; the same one in Chrome's, at once.
    const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    expect(hostDirsFor(brave, '/h', 'darwin')).toEqual(['/h/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts', '/h/Library/Application Support/Google/Chrome/NativeMessagingHosts']);
    expect(hostDirsFor('/usr/bin/brave-browser', '/h', 'linux')).toEqual(['/h/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts', '/h/.config/google-chrome/NativeMessagingHosts']);
    expect(hostDirsFor('/usr/bin/google-chrome', '/h', 'linux')).toEqual(['/h/.config/google-chrome/NativeMessagingHosts']);
    expect(hostDirsFor('/usr/bin/firefox', '/h', 'linux')).toEqual([]);
  });

  it('registers the rest of the Chrome family — each in its own folder and Chrome\'s', () => {
    const at = (app: string): readonly string[] => hostDirsFor(`/Applications/${app}.app/Contents/MacOS/${app}`, '/h', 'darwin').map((d) => d.replace('/h/Library/Application Support/', '')).filter((d) => d !== 'Google/Chrome/NativeMessagingHosts');
    expect(at('Arc')).toEqual(['Arc/User Data/NativeMessagingHosts']);
    expect(at('Vivaldi')).toEqual(['Vivaldi/NativeMessagingHosts']);
    expect(at('Opera')).toEqual(['com.operasoftware.Opera/NativeMessagingHosts']);
    expect(at('Opera GX')).toEqual(['com.operasoftware.OperaGX/NativeMessagingHosts']);
    expect(at('Google Chrome Canary')).toEqual(['Google/Chrome Canary/NativeMessagingHosts']);
    expect(at('Microsoft Edge Beta')).toEqual(['Microsoft Edge Beta/NativeMessagingHosts']);
    // A fork that keeps no folder of its own may read Chrome's, as Brave does: the manifest goes there too.
    expect(hostDirsFor('/Applications/Arc.app/Contents/MacOS/Arc', '/h', 'darwin')).toContain('/h/Library/Application Support/Google/Chrome/NativeMessagingHosts');
  });

  it('Firefox: the host named for its add-on by id, where every profile reads it; its own load step (2026-09-24)', async () => {
    const home = mkdtempSync(join('/tmp', 'briefy-ffhost-'));
    try {
      const firefox = join(home, 'Mozilla', 'NativeMessagingHosts');
      const chrome = join(home, 'Chrome', 'NativeMessagingHosts');
      const wrote = await registerHost({ home, dirs: [chrome], ids: ['abc', 'def'], firefox: [firefox] });
      expect(wrote.ok).toBe(true);
      // The copy loaded from a folder and the store's, each by its own id.
      expect(JSON.parse(readFileSync(join(chrome, 'com.briefy.daemon.json'), 'utf8'))).toMatchObject({ allowed_origins: ['chrome-extension://abc/', 'chrome-extension://def/'] });
      const manifest: unknown = JSON.parse(readFileSync(join(firefox, 'com.briefy.daemon.json'), 'utf8'));
      expect(manifest).toEqual(expect.objectContaining({ allowed_extensions: ['briefy@briefy.dev'], type: 'stdio', path: join(home, 'native-host') }));
      expect(manifest).not.toHaveProperty('allowed_origins');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    expect(safariStep('Briefy')).toMatch(/^Briefy's extension is not on in Safari yet[^]*the Briefy app is open[^]*Settings → Extensions[^]*every website[^]*build:safari/u);
    expect(firefoxStep('Firefox')).toMatch(/^Briefy's add-on is not in Firefox yet[^]*its debugging page is already open in Firefox[^]*Load Temporary Add-on[^]*dist-firefox\/manifest\.json[^]*forgets a temporary add-on when it quits/u);
  });

  it('a browser that lets no extension in is told so plainly; the Chrome family gets the load step', () => {
    const ddg = browserOf('com.duckduckgo.macos.browser');
    expect(ddg).toEqual({ id: 'com.duckduckgo.macos.browser', name: 'DuckDuckGo', kind: 'none' });
    expect(otherStep(ddg, { browsers: [], opens: true })).toMatch(/^DuckDuckGo lets no extension in, so Briefy cannot use its tabs and logins\. Briefy works in the Chrome family[^]*Briefy's own window/u);
    expect(otherStep(ddg, { browsers: [], opens: false })).toMatch(/one you are signed in to\.$/u);
    expect(otherStep(browserOf('com.brave.browser'), null)).toBeNull();
    expect(browserOf('org.mozilla.firefox')?.kind).toBe('firefox');
    expect(browserOf('com.apple.Safari')?.kind).toBe('safari');
    expect(browserOf('company.thebrowser.Browser')?.name).toBe('Arc');
    expect(browserOf('com.example.unknown')).toBeNull();
  });

  it('says when the default browser was not found, and gives no steps where no browser was', () => {
    const step = (id: string, browsers: readonly string[], opens = false): string => {
      const opened: string[] = [];
      const said = stepFor({ used: () => browserOf(id), openExtensions: () => { opened.push(id); return ''; } }, { open: true, found: { browsers, opens } });
      return `${said}\nopened: ${String(opened.length)}`;
    };
    const arc = step('company.thebrowser.Browser', ['Brave Browser', 'Google Chrome']);
    expect(arc).toMatch(/^Briefy's helper file is in place for Brave Browser and Google Chrome\.\nArc, your default browser, was not found in [^\n]+ run \/browser pair again, or use Brave Browser or Google Chrome\.\n/u);
    expect(step('com.brave.browser', ['Brave Browser'])).not.toContain('was not found');
    // One known only by its family is not called by the family's name.
    const zen = step('app.zen-browser.zen', ['Brave Browser']);
    expect(zen).toContain('Briefy does not look for your default browser');
    expect(zen).toContain('open about:debugging#/runtime/this-firefox in your browser:');
    expect(zen).not.toContain('Firefox');
    // None found: no step, no page opened, and Briefy's own window only where there is one.
    const none = step('com.brave.browser', []);
    expect(none).toMatch(/^No browser that Briefy can connect to was found in [^\n]+ A browser goal needs one of them\.\nopened: 0$/u);
    expect(step('com.brave.browser', [], true)).toContain('Until then a goal runs in Briefy\'s own window');
    // Safari reads no helper file, so its step stands.
    expect(step('com.apple.Safari', [])).toMatch(/^Briefy's extension is not on in Safari yet/u);
  });

  it('names a browser by its app on macOS and by what its program stands for on Linux', () => {
    expect(browserNamed('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', 'darwin')).toBe('Brave Browser');
    expect(browserNamed('/usr/bin/google-chrome-stable', 'linux')).toBe('Google Chrome');
    expect(browserNamed('/snap/bin/chromium', 'linux')).toBe('Chromium');
  });

  // 2026-11-27: the first start wrote a file into every browser's own folder, unasked, for people who never pair one.
  it('writes nothing at a start before the person has asked once, and registers again at every start after', () => {
    const persons = '/home/someone/.briefy';
    expect(unregisteredAtStart(persons, { persons, had: false })).toContain('none is written unasked — /browser pair registers it');
    expect(unregisteredAtStart(persons, { persons, had: true })).toBeNull();
    expect(unregisteredAtStart('/tmp/throwaway', { persons, had: true })).toContain('the host is not registered from /tmp/throwaway');
  });

  it('the script reads no key file: the key is asked of the daemon, as no file holds the token', () => {
    expect(hostScript('/h')).not.toContain(KEY_FILE);
    expect(hostScript('/h')).toMatch(/^exec .*'\/h\/native-host\.mjs'$/mu);
  });

  onHost('never registers from a throwaway home, and the script asks the daemon — never a key file an older build left — framed, marking the ask', async () => {
    // An eval's daemon must not point the person's browser at a home gone a minute later; and a browser's child that
    // reads a checkout in ~/Documents hangs on macOS's prompt.
    const home = mkdtempSync(join('/tmp', 'briefy-host-'));
    try {
      const said: string[] = [];
      expect((await registerForThisMachine(home, (l) => { said.push(l); })).ok).toBe(false);
      expect(said.join('\n')).toContain(`the host is not registered from ${home}`);
      expect(existsSync(join(home, 'native-host'))).toBe(false);
      writeFileSync(join(home, KEY_FILE), JSON.stringify({ port: 58326, token: 'f'.repeat(TOKEN_HEX) }));
      expect((await registerHost({ home, dirs: [], ids: ['x'] })).ok).toBe(true);
      const ran = spawnSync('/bin/sh', [join(home, 'native-host'), 'chrome-extension://x/'], { input: framed({ type: 'key' }), timeout: 5000 });
      expect(ran.status).toBe(0);
      expect(ran.stdout.readUInt32LE(0)).toBe(ran.stdout.length - 4);
      expect(JSON.parse(ran.stdout.subarray(4).toString())).toEqual({ error: `the daemon is not up on ${join(home, 'briefy.sock')} — run briefy` });
      expect(existsSync(join(home, ASKED_FILE))).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('an extension loaded but not on the socket (2026-09-24)', () => {
  it('and one that is on it in two copies says which to remove', async () => {
    const home = mkdtempSync(join('/tmp', 'briefy-twice-'));
    let from: 'folder' | 'both' = 'folder';
    const link = await createBrowserLink({ ...kept(home, DEFAULT_CONFIG).deps, installed: () => ({ browser: 'Chrome', path: '/x/dist', off: false, from }) });
    try {
      const key = await link.key();
      if (!key.ok) throw new Error(key.error);
      await extension(key.value.port, key.value.token, 1);
      await vi.waitFor(() => { expect(link.status().state).toBe('connected'); });
      const line = orError(await link.pair());
      expect(line).toMatch(/^browser: connected · 1 tab · port \d+\nBriefy's helper file is in place for Google Chrome\.$/u);
      from = 'both';
      expect(orError(await link.pair())).toBe(`${line}\n${twiceStep({ browser: 'Chrome', path: '/x/dist' })}`);
    } finally {
      await link.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('is found in the person\'s browser profile, and the step says what is wrong with it instead of "load it"', () => {
    // It is loaded: the card must not say it is not in Brave yet.
    const root = mkdtempSync(join('/tmp', 'briefy-prefs-'));
    try {
      const ids = { folder: 'opljgchoclgefamhbeomgchddldgibmn', store: 'b'.repeat(32) };
      const prefs = (dir: string, entry: Record<string, unknown>, id = ids.folder, more: Record<string, unknown> = {}): void => {
        mkdirSync(join(root, dir), { recursive: true });
        writeFileSync(join(root, dir, 'Secure Preferences'), JSON.stringify({ extensions: { settings: { ...more, [id]: entry } } }));
      };
      const brave = [{ browser: 'Brave Browser', profile: root }];
      expect(installedIn(ids, brave)).toBeNull();
      prefs('Profile 2', { path: EXTENSION_DIR, location: 4 });
      const loaded = installedIn(ids, brave);
      expect(loaded).toEqual({ browser: 'Brave Browser', path: EXTENSION_DIR, off: false, from: 'folder' });
      expect(loadStep('', loaded)).toBe('Briefy\'s extension is in Brave Browser but has not reached Briefy. Reload it once at chrome://extensions — the ↻ on Briefy\'s card — or quit and reopen Brave Browser; it connects on its own, nothing to type.');
      prefs('Default', { path: EXTENSION_DIR, disable_reasons: [1] });
      expect(loadStep('', installedIn(ids, brave))).toContain('but switched off');
      prefs('Default', { path: '/elsewhere/extension/dist' });
      expect(loadStep('', installedIn(ids, brave))).toContain('loaded from /elsewhere/extension/dist — another Briefy\'s folder');
      // The store's copy has an id and a folder of its own, and is nobody else's.
      const inStore = { path: `${ids.store}/0.7.0_0`, location: 1 };
      prefs('Default', inStore, ids.store);
      expect(installedIn(ids, brave)).toEqual({ browser: 'Brave Browser', path: inStore.path, off: false, from: 'store' });
      expect(loadStep('', installedIn(ids, brave))).toContain('but has not reached Briefy');
      // Two copies: said, with the one to remove, unless one of them is off.
      prefs('Default', inStore, ids.store, { [ids.folder]: { path: EXTENSION_DIR } });
      expect(loadStep('', installedIn(ids, brave))).toBe(`Briefy's extension is in Brave Browser twice: from the Chrome Web Store, and loaded from the folder ${EXTENSION_DIR}. At chrome://extensions remove the one loaded from the folder; the store's copy stays connected and updates itself.`);
      prefs('Default', inStore, ids.store, { [ids.folder]: { path: EXTENSION_DIR, disable_reasons: [1] } });
      expect(installedIn(ids, brave)?.from).toBe('store');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the host program, with no key file yet (2026-09-24)', () => {
  onHost('asks the daemon on the home\'s socket and answers framed, reading nothing but itself', async () => {
    // Run by the runtime's own binary, never the checkout: Chrome for Testing and Brave both hang on one in
    // ~/Documents.
    const home = mkdtempSync(join('/tmp', 'bh-'));
    const daemon = socketServer((c) => {
      c.setEncoding('utf8');
      c.on('data', (line: string) => {
        const m = rpcRequest.parse(JSON.parse(line));
        c.write(`${JSON.stringify(m.method === 'browser.key' ? { id: m.id, result: { port: 4242, token: 'b'.repeat(TOKEN_HEX) } } : { id: m.id, error: 'no' })}\n`);
      });
    });
    await new Promise<void>((resolve) => { daemon.listen(join(home, 'briefy.sock'), resolve); });
    try {
      const wrote = await registerHost({ home, dirs: [], ids: ['x'] });
      expect(wrote.ok).toBe(true);
      const child = spawn('/bin/sh', [join(home, 'native-host'), 'chrome-extension://x/'], { stdio: ['pipe', 'pipe', 'inherit'] });
      const out: Buffer[] = [];
      child.stdout.on('data', (b: Buffer) => { out.push(b); });
      child.stdin.write(framed({ type: 'key' }));
      await new Promise<void>((resolve) => { child.on('exit', () => { resolve(); }); });
      const got = Buffer.concat(out);
      expect(got.readUInt32LE(0)).toBe(got.length - 4);
      expect(JSON.parse(got.subarray(4).toString())).toEqual({ port: 4242, token: 'b'.repeat(TOKEN_HEX) });
    } finally {
      daemon.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
