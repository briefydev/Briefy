import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { openStore, type Store } from '../memory/store.js';
import { tempDir } from '../workers/fixture.js';
import { createCalls } from './calls.js';
import type { Answer, Asked, RecordedEvent } from './protocol.js';
import { browsed, click, ID, meta, snapshot } from './recording-fixture.js';
import { appOf, createRecorder, recordSaid, startRecorder, type Recorder } from './sessions.js';

const TAB = 7;
const REPO = '/home/me/app';

/** What the store holds of the repo's app. */
const kept = (store: Store): readonly { readonly steps: number; readonly href: string; readonly repo: string }[] => {
  const rows = store.sessionsOf('http://127.0.0.1', REPO);
  return rows.ok ? rows.value.map((row) => ({ steps: row.steps, href: row.href, repo: row.repo })) : [];
};

/** A link by script: every call kept, `record` answered, the recorded messages pushed by the test. */
const rig = async (): Promise<{ readonly r: Recorder; readonly asked: Asked[]; readonly heard: (tabId: number, origin: string, events: readonly RecordedEvent[], end: boolean) => void; readonly seen: Stamped[]; readonly store: Store; readonly words: string[]; readonly bus: ReturnType<typeof createBus> }> => {
  const opened = openStore(join(await tempDir(), 'r.sqlite'));
  if (!opened.ok) throw new Error(opened.error.message);
  const seen: Stamped[] = [];
  const calls = createCalls();
  const asked: Asked[] = [];
  const words: string[] = [];
  const bus = createBus();
  bus.subscribe((e) => void seen.push(e));
  const link = { ask: (c: Asked): Promise<Result<Answer, string>> => { asked.push(c); return Promise.resolve(ok<Answer>({ of: 'record', tabs: 1 })); }, onRecorded: calls.onRecorded, recording: (w: string) => { words.push(w); } };
  const r = createRecorder({ link: () => link, store: () => opened.value, bus, shots: () => false, log: () => undefined });
  return { r, asked, heard: (tabId, origin, events, end) => { calls.recorded({ type: 'recorded', tabId, origin, events: [...events], end }); }, seen, store: opened.value, words, bus };
};

describe('the recorder (T7)', () => {
  it('strikes the port off a loopback origin — the app is the repo\'s — and keeps any other origin whole', () => {
    expect(appOf('http://localhost:5173')).toBe('http://127.0.0.1');
    expect(appOf('http://127.0.0.1:61022')).toBe('http://127.0.0.1');
    expect(appOf('https://app.example.com')).toBe('https://app.example.com');
    expect(appOf('not a url')).toBe('not a url');
  });

  it('turns recording on for an app under a repo, keeps a visit with a step when the tab says it ended, says it on the repo\'s bus and in the link\'s word', async () => {
    const { r, asked, heard, seen, store, words } = await rig();
    const on = await r.on('http://localhost:5173/list', REPO);
    expect(on.ok && on.value).toBe('recording http://localhost:5173 — every visit in your Chrome is a test; 0 sessions · 0 B kept · /record off stops it');
    expect(asked).toEqual([{ type: 'record', on: true, origin: 'http://localhost:5173', shots: false }]);
    expect(words).toEqual(['recording · 0 · 0 B']);
    // The batches come as the recorder sends them — the facts beside them, out of order — and the end.
    const events = browsed();
    heard(TAB, 'http://localhost:5173', events.slice(4), false);
    heard(TAB, 'http://localhost:5173', events.slice(0, 4), false);
    heard(TAB, 'http://localhost:5173', [], true);
    expect(kept(store)).toEqual([{ steps: 5, href: 'http://127.0.0.1:5173/list', repo: REPO }]);
    expect(seen.filter((e) => e.type === 'browser.recorded')).toEqual([expect.objectContaining({ type: 'browser.recorded', id: 1, origin: 'http://127.0.0.1', steps: 5, sessions: 1, repo: REPO })]);
    expect(words.at(-1)).toMatch(/^recording · 1 · \d+ B$/u);
    expect(r.line(REPO)).toMatch(/^recording http:\/\/localhost:5173 · 1 session · \d+ B kept$/u);
    // Read back in the order they happened, whatever order they came in.
    expect(r.events(1)?.map((e) => e.timestamp)).toEqual(events.map((e) => e.timestamp));
    expect(r.sessions('http://localhost:61022', REPO).map((row) => row.id)).toEqual([1]);
    expect(await r.off(REPO)).toMatch(/^recording off for http:\/\/localhost:5173 · 1 session/u);
    expect(asked.at(-1)).toEqual({ type: 'record', on: false, origin: 'http://localhost:5173', shots: false });
    expect(words.at(-1)).toBe('');
    expect(r.line(REPO)).toBe('not recording · /record <url> records every visit to your app as a test');
    store.close();
  });

  it('keeps nothing of a visit with no step, nothing of an origin nobody turned on, and tells the extension again when it is back', async () => {
    const { r, asked, heard, store, bus } = await rig();
    await r.on('http://localhost:5173', REPO);
    heard(TAB, 'http://localhost:5173', [meta('http://localhost:5173/'), snapshot()], true);
    heard(TAB + 1, 'http://other.test', [meta('http://other.test/'), snapshot(), click(ID.add)], true);
    expect(kept(store)).toEqual([]);
    bus.emit({ type: 'browser.changed', state: 'connected', tabs: 1, port: 1, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    bus.emit({ type: 'browser.changed', state: 'connected', tabs: 2, port: 1, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Told once when it came back, not again when a tab count moved.
    expect(asked.filter((c) => c.type === 'record' && c.on).length).toBe(2);
    // The extension gone mid-visit: what came is read as it is.
    heard(TAB, 'http://localhost:5173', [meta('http://localhost:5173/'), snapshot(), click(ID.add)], false);
    bus.emit({ type: 'browser.changed', state: 'disconnected', tabs: 0, port: 1, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
    expect(kept(store).map((row) => row.steps)).toEqual([1]);
    r.stop();
    store.close();
  });

  it('records one tab of Briefy\'s own for a replay and hands its events back when it is let go', async () => {
    const { r, asked, heard, store } = await rig();
    const taken = await r.take(TAB);
    expect(asked.at(-1)).toEqual({ type: 'record', on: true, tabId: TAB, shots: false });
    if (!taken.ok) throw new Error(taken.error);
    heard(TAB, 'http://127.0.0.1:61022', browsed().slice(0, 3), false);
    const done = taken.value.done();
    heard(TAB, 'http://127.0.0.1:61022', browsed().slice(3), true);
    expect((await done).length).toBe(browsed().length);
    expect(asked.at(-1)).toEqual({ type: 'record', on: false, tabId: TAB, shots: false });
    // Nothing of it on the store: a replay is not a visit.
    expect(kept(store)).toEqual([]);
    store.close();
  });

  it('answers /record from the daemon\'s one recorder', async () => {
    expect(await recordSaid([], REPO)).toBe('browser: no recorder in this process');
    const { store } = await rig();
    const bus = createBus();
    startRecorder({ link: () => null, store: () => store, bus, shots: () => false, log: () => undefined });
    expect(await recordSaid([], REPO)).toBe('not recording · /record <url> records every visit to your app as a test');
    expect(await recordSaid(['http://localhost:5173'], REPO)).toBe('browser: no link in this process');
    expect(await recordSaid(['chrome://settings'], REPO)).toBe('browser: only http and https pages are read, not chrome:');
    expect(await recordSaid(['off'], REPO)).toBe('nothing was being recorded for this repo');
    store.close();
  });
});

/** The extension's modules, which are typed by its own project (`extension/tsconfig.json`). */
type Extension = {
  readonly tabFor: (caller: string) => Promise<number>;
  readonly watchOpened: (o: { readonly worked: () => boolean; readonly opened: () => void; readonly pushed: () => void }) => void;
  readonly installRecording: (o: { readonly send: () => void }) => unknown;
  readonly record: (call: Extract<Asked, { type: 'record' }>) => Promise<Answer>;
};

describe('the tabs the extension records by origin', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('are the user’s, and none that was opened from a tab of Briefy’s', async () => {
    const [ours, theirs] = [1, 2], url = 'https://app.example/list', { origin } = new URL(url);
    const ears: { readonly opened: ((d: { readonly sourceTabId: number; readonly tabId: number; readonly url: string }) => void)[]; readonly committed: ((d: { readonly frameId: number; readonly tabId: number; readonly url: string }) => void)[] } = { opened: [], committed: [] };
    const deaf = { addListener: (): void => undefined }, open = [{ id: theirs, url }];
    vi.stubGlobal('chrome', {
      windows: { getLastFocused: () => Promise.resolve(null), create: () => Promise.resolve({ tabs: [{ id: ours }] }) },
      tabs: { query: () => Promise.resolve(open), onRemoved: deaf },
      runtime: { onMessage: deaf },
      storage: { session: { set: () => Promise.resolve() } },
      webNavigation: { onCreatedNavigationTarget: { addListener: (ear: (typeof ears.opened)[number]) => { ears.opened.push(ear); } }, onCommitted: { addListener: (ear: (typeof ears.committed)[number]) => { ears.committed.push(ear); } } },
    });
    const load = (name: string): Promise<Extension> => vi.importActual<Extension>(`../../extension/${name}.ts`);
    const [tabs, opened, recording] = [await load('tabs'), await load('opened'), await load('recording')];
    opened.watchOpened({ worked: () => false, opened: () => undefined, pushed: () => undefined });
    recording.installRecording({ send: () => undefined });
    expect(await tabs.tabFor('t1')).toBe(ours);
    const opens = (sourceTabId: number, tabId: number): void => {
      for (const ear of ears.opened) ear({ sourceTabId, tabId, url });
      open.push({ id: tabId, url });
    };
    // One opened from Briefy's tab, and one opened from that; both open before the recorder is on.
    opens(ours, 3);
    opens(3, 4);
    expect(await recording.record({ type: 'record', on: true, origin, shots: false })).toEqual({ of: 'record', tabs: 1 });
    // And as each loads a page while it is on, beside one the user opened from their own.
    opens(ours, 5);
    opens(theirs, 6);
    for (const { id } of open) for (const ear of ears.committed) ear({ frameId: 0, tabId: id, url });
    // A word about a tab that is not recorded changes nothing, and answers with the count.
    expect(await recording.record({ type: 'record', on: false, tabId: 99, shots: false })).toEqual({ of: 'record', tabs: 2 });
  });
});
