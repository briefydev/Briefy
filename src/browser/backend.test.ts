import { describe, expect, it, vi } from 'vitest';
import type { BrowserLink } from '../clients/browser.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { ok, type Result } from '../core/result.js';
import { NO_CHROME, type OwnChrome } from './backend-chrome.js';
import { backendFor, doorStep, IN_DOOR, IN_OWN, startBackends, type Backends, type Door } from './backend.js';
import type { Answer, Asked, BrowserState } from './protocol.js';
import { newLink } from './link-version.js';

const TICK = doorStep('Brave Browser');
/** What a person would answer a card: no card asks whose browser now, so it is never read. */
const ANY = 'any answer';

/** A link that answers by name, in the state given; the browser last chosen, else its first, is the one driven. */
const linkIn = (state: BrowserState['state'], asked: string[], browsers?: readonly string[], older: readonly string[] = []): BrowserLink => ({
  connection: () => {
    const browser = asked.findLast((a) => a.startsWith('drive:'))?.slice('drive:'.length) ?? browsers?.[0] ?? 'Brave';
    return { browser, started: undefined, acts: !older.includes(browser), downloads: !older.includes(browser) };
  },
  status: () => ({ state, tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 }),
  browsers: () => browsers ?? (state === 'connected' ? ['Brave'] : []),
  drive: (name) => { asked.push(`drive:${name}`); return (browsers ?? ['Brave']).includes(name); },
  key: () => Promise.resolve(ok({ port: 0, token: '' })),
  pair: () => Promise.reject(new Error('nobody asked to pair')),
  coming: () => false,
  ask: (c: Asked): Promise<Result<Answer, string>> => {
    asked.push(`extension:${c.type}`);
    return Promise.resolve(ok({ of: 'error', code: 'test', text: 'extension' }));
  },
  onFact: () => () => undefined,
  onRecorded: () => () => undefined,
  recording: () => undefined,
  refresh: () => undefined,
  stop: () => Promise.resolve(),
});

/** A Chrome over the wire that answers by name and remembers whether it was asked headless. */
const chromeIn = (name: string, asked: string[]): OwnChrome => ({
  ask: (c, o) => {
    asked.push(`${name}:${c.type}${o?.headless === true ? ':headless' : ''}`);
    return Promise.resolve(ok({ of: 'error', code: 'test', text: name }));
  },
  onFact: () => () => undefined,
  up: () => Promise.resolve(ok(undefined)),
  tabs: () => 1,
  wire: () => null,
  browser: () => name,
  reportsFiles: () => true,
  stop: () => Promise.resolve(),
});

type Stood = { readonly b: Backends; readonly asked: string[]; readonly cfg: () => Config; readonly questions: string[]; readonly opened: number[]; readonly door: { open: boolean } };
/** The picker on a link in the state given, an own Chrome or none, a door (open or shut) or none, and the kept
 *  door. `opened` is each time the inspect page was opened for the person; `door.open`
 *  is the toggle, flipped by a test. */
const stand = (o: { readonly state: BrowserState['state']; readonly own: boolean; readonly door?: 'open' | 'shut'; readonly always?: Door; readonly browsers?: readonly string[]; readonly older?: readonly string[] }): Stood => {
  const asked: string[] = [];
  const questions: string[] = [];
  const opened: number[] = [];
  const toggle = { open: o.door === 'open' };
  let cfg: Config = { ...DEFAULT_CONFIG, browser: { ...DEFAULT_CONFIG.browser, always: o.always ?? '' } };
  const door = o.door === undefined ? null : { chrome: chromeIn('door', asked), open: () => Promise.resolve(toggle.open), step: (a: { readonly open: boolean }) => { if (a.open) opened.push(1); return TICK; } };
  const b = startBackends({ extension: () => linkIn(o.state, asked, o.browsers, o.older ?? []), own: o.own ? chromeIn('own', asked) : null, door, config: () => cfg, save: (patch) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); } });
  return { b, asked, cfg: () => cfg, questions, opened, door: toggle };
};
const NAV: Asked = { type: 'navigate', url: 'https://x' };
const text = (r: Result<Answer, string>): string => (r.ok ? (r.value.of === 'error' ? r.value.text : r.value.of) : r.error);
const orError = (r: Result<string, string>): string => (r.ok ? r.value : r.error);
/** A person who answers the card the same way every time, and keeps what they were asked. */
const person = (s: Stood, answer: string) => (what: string, options: readonly string[]): Promise<string> => {
  s.questions.push(`${what.split('\n')[0] ?? ''} | ${options.join(' / ')}`);
  return Promise.resolve(answer);
};
const manual = { profile: () => 'manual' as const };
const auto = { profile: () => 'full-auto' as const };

/** A cancelled browser wait must neither ask another question nor dispatch a command. */
const cancellation = (): { readonly asked: string[]; readonly stop: AbortController; readonly choose: () => Promise<string>; readonly stopped: (pending: Promise<Result<Answer, string>>) => Promise<void> } => {
  const asked: string[] = [];
  const stop = new AbortController();
  const choose = vi.fn(() => Promise.resolve(ANY));
  const stopped = async (pending: Promise<Result<Answer, string>>): Promise<void> => {
    expect(text(await pending)).toBe('browser: stopped waiting for your browser — the turn was stopped');
    expect(choose).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  };
  return { asked, stop, choose, stopped };
};

describe('the backend picked (T11, T33, T44)', () => {
  it('releases only the already selected extension after cancellation and never its replacement', async () => {
    const sent: Asked[] = [];
    const selected = { ...linkIn('connected', []), ask: (call: Asked): Promise<Result<Answer, string>> => {
      sent.push(call);
      return Promise.resolve(ok({ of: 'navigate', tabId: 7, url: 'https://x' }));
    } };
    let current: BrowserLink = selected;
    const choices = vi.fn(() => Promise.resolve(ANY));
    const lookups = vi.fn(() => current);
    const stop = new AbortController();
    const b = startBackends({ extension: lookups, own: null, door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() })
      .for({ ...manual, choose: choices, signal: stop.signal });
    await b.release?.(7);
    expect(lookups).not.toHaveBeenCalled();
    await b.ask(NAV);
    const picked = lookups.mock.calls.length;
    current = linkIn('connected', []);
    stop.abort();
    expect(text(await b.ask({ type: 'run', tabId: 7, steps: [] }))).toBe('browser: stopped waiting for your browser — the turn was stopped');
    await b.release?.(7);
    expect(sent).toEqual([NAV, { type: 'press', tabId: 7 }]);
    expect(lookups).toHaveBeenCalledTimes(picked);
    expect(choices).not.toHaveBeenCalled();
    newLink();
    await b.release?.(7);
    expect(sent).toHaveLength(2);
  });

  it.each(['open', 'shut'] as const)('does not reopen a CDP browser for cancelled cleanup (door %s)', async (door) => {
    const s = stand({ state: 'disconnected', own: true, door });
    const stop = new AbortController();
    const b = s.b.for({ choose: person(s, ANY), ...manual, signal: stop.signal });
    await b.ask(NAV);
    const before = { asked: [...s.asked], questions: [...s.questions], opened: [...s.opened] };
    stop.abort();
    await b.release?.(7);
    expect({ asked: s.asked, questions: s.questions, opened: s.opened }).toEqual(before);
  });

  it.each([
    { state: 'connected', door: 'open', always: '' },
    { state: 'disconnected', door: 'open', always: '' },
    { state: 'disconnected', door: 'shut', always: 'own' },
  ] as const)('a stopped turn dispatches nothing with link $state, door $door, kept $always', async ({ state, door, always }) => {
    const s = stand({ state, door, own: true, ...(always === '' ? {} : { always }) });
    const stop = new AbortController();
    stop.abort();
    const b = s.b.for({ choose: person(s, ANY), ...manual, signal: stop.signal });
    expect(text(await b.ask(NAV))).toBe('browser: stopped waiting for your browser — the turn was stopped');
    expect([s.asked, s.questions, s.opened]).toEqual([[], [], []]);
    expect(b.where?.()).toBe('');
    // A later turn still gets its normal browser; stopping one caller disables nothing globally.
    expect((await s.b.for({ choose: person(s, ANY), ...manual }).ask(NAV)).ok).toBe(true);
    expect(s.asked).toHaveLength(1);
  });

  // Every task's end closes the tab it may have had.
  it.each(['', 'own', 'door', 'extension'] as const)('a tab is closed without a browser started, a page opened or a question (kept "%s")', async (always) => {
    const s = stand({ state: 'disconnected', own: true, door: 'shut', ...(always === '' ? {} : { always }) });
    const b = s.b.for({ choose: person(s, ANY), ...manual });
    expect(await b.ask({ type: 'close', caller: 'task:1' })).toMatchObject({ ok: true, value: { of: 'error' } });
    expect([s.opened, s.questions, b.where?.()]).toEqual([[], [], '']);
    // Each is asked: a Chrome that is not up answers that it has no such tab (`backend-chrome.test.ts`).
    expect(s.asked).toEqual(['door:close', 'own:close']);
  });

  it('a tab is closed in the browser that holds it, whichever is picked now', async () => {
    const asked: string[] = [];
    const own: OwnChrome = { ...chromeIn('own', asked), ask: () => Promise.resolve(ok({ of: 'closed', tabId: 3 })) };
    const b = startBackends({ extension: () => linkIn('connected', asked), own, door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() });
    expect(await b.for({ choose: null, profile: null }).ask({ type: 'close', caller: 'task:1' })).toEqual(ok({ of: 'closed', tabId: 3 }));
    expect(asked).toEqual(['extension:close']);
  });

  it('does not select a connected browser from a cancelled question', async () => {
    const s = stand({ state: 'connected', own: true, browsers: ['Chrome', 'Brave'] });
    const stop = new AbortController();
    const b = s.b.for({ ...manual, signal: stop.signal, choose: () => { stop.abort(); return Promise.resolve('Brave'); } });
    expect(text(await b.ask(NAV))).toBe('browser: stopped waiting for your browser — the turn was stopped');
    expect(s.asked).toEqual([]);
    await s.b.for({ ...manual, choose: person(s, 'Chrome') }).ask(NAV);
    expect(s.questions).toHaveLength(1);
    expect(s.asked).toEqual(['drive:Chrome', 'extension:navigate']);
  });

  it.each([false, true])('does not dispatch or ask again when a debug-door probe finishes after cancellation (open: %s)', async (open) => {
    const { asked, stop, choose, stopped } = cancellation();
    const b = startBackends({
      extension: () => linkIn('disconnected', asked), own: chromeIn('own', asked),
      door: { chrome: chromeIn('door', asked), open: () => { stop.abort(); return Promise.resolve(open); }, step: () => TICK },
      config: () => DEFAULT_CONFIG, save: () => Promise.resolve(),
    }).for({ ...manual, choose, signal: stop.signal });
    await stopped(b.ask(NAV));
  });

  it('does not ask for another browser after cancellation while an extension is coming', async () => {
    const { asked, stop, choose, stopped } = cancellation();
    const link = { ...linkIn('disconnected', asked), coming: () => true };
    const b = startBackends({ extension: () => link, own: chromeIn('own', asked), door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() });
    vi.useFakeTimers();
    try {
      const pending = b.for({ ...manual, choose, signal: stop.signal }).ask(NAV);
      stop.abort();
      await vi.runAllTimersAsync();
      await stopped(pending);
    } finally { vi.useRealTimers(); }
  });

  // The order, as a table: a kept door first (2026-12-12), then the extension on its socket; the open door before any
  // question; then the question — or, with nobody to ask, the own Chrome headless. Kept "own" skips the door.
  it.each([
    { state: 'connected', door: 'open', always: '', want: 'extension', where: '' },
    { state: 'connected', door: 'shut', always: 'own', want: 'own', where: IN_OWN },
    { state: 'not paired', door: 'open', always: '', want: 'door', where: IN_DOOR },
    { state: 'disconnected', door: 'open', always: '', want: 'door', where: IN_DOOR },
    { state: 'not paired', door: 'shut', always: '', want: 'own', where: IN_OWN },
    { state: 'not paired', door: 'open', always: 'door', want: 'door', where: IN_DOOR },
    { state: 'not paired', door: 'open', always: 'own', want: 'own', where: IN_OWN },
  ] as const)('link $state, door $door, always "$always" → $want', async ({ state, door, always, want, where }) => {
    const s = stand({ state, own: true, door, ...(always === '' ? {} : { always }) });
    const b = s.b.for({ choose: null, ...auto });
    expect(text(await b.ask(NAV))).toBe(want);
    expect(s.asked).toEqual([want === 'own' ? 'own:navigate:headless' : `${want}:navigate`]);
    expect(b.where?.()).toBe(where);
    expect(s.questions).toEqual([]);
  });

  it('kept "extension" with none on the socket waits for it and never takes another door', async () => {
    const asked: string[] = [];
    let state: BrowserState['state'] = 'disconnected';
    const link: BrowserLink = { ...linkIn('disconnected', asked), status: () => ({ state, tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 }) };
    const door = { chrome: chromeIn('door', asked), open: () => Promise.resolve(true), step: () => TICK };
    const cfg: Config = { ...DEFAULT_CONFIG, browser: { ...DEFAULT_CONFIG.browser, always: 'extension' } };
    const b = startBackends({ extension: () => link, own: chromeIn('own', asked), door, config: () => cfg, save: () => Promise.resolve() });
    setTimeout(() => { state = 'connected'; }, 300);
    const questions: string[] = [];
    expect(text(await b.for({ choose: (what) => { questions.push(what); return Promise.resolve(ANY); }, ...manual }).ask(NAV))).toBe('extension');
    expect(questions).toEqual([]);
    expect(asked).toEqual(['extension:navigate']);
  });

  it('is the extension while it is on its socket and nothing else is kept; the line says nothing of where', async () => {
    const s = stand({ state: 'connected', own: true, door: 'open' });
    const b = s.b.for({ choose: null, profile: null });
    expect(text(await b.ask(NAV))).toBe('extension');
    expect(b.where?.()).toBe('');
    expect(s.asked).toEqual(['extension:navigate']);
  });

  // 2026-12-12: the settings row said "own window" and the extension answered instead. A kept door is the person's word.
  it('a kept door is used even while the extension is on its socket', async () => {
    const own = stand({ state: 'connected', own: true, door: 'open', always: 'own' });
    expect(text(await own.b.for({ choose: null, profile: null }).ask(NAV))).toBe('own');
    const door = stand({ state: 'connected', own: true, door: 'open', always: 'door' });
    expect(text(await door.b.for({ choose: null, profile: null }).ask(NAV))).toBe('door');
    expect([own.asked.some((a) => a.startsWith('extension')), door.asked.some((a) => a.startsWith('extension'))]).toEqual([false, false]);
  });

  it('is the own Chrome without a question once "own" is kept, headless on full-auto and headed otherwise', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'open', always: 'own' });
    const a = s.b.for({ choose: person(s, ANY), ...auto });
    expect(text(await a.ask(NAV))).toBe('own');
    expect(text(await s.b.for({ choose: person(s, ANY), ...manual }).ask(NAV))).toBe('own');
    expect(s.asked).toEqual(['own:navigate:headless', 'own:navigate']);
    expect(s.questions).toEqual([]);
    expect(a.where?.()).toBe(IN_OWN);
  });

  // Live drive, 2026-12-11: a vague brief waited 8 minutes on "whose browser?". Choosing a browser holds no work:
  // Briefy's own window, signed in to nothing, opens at once, and its line says how to use yours.
  it('opens Briefy’s own window at once, asking nothing and keeping nothing; its line says how to use yours', async () => {
    const s = stand({ state: 'disconnected', own: true, door: 'shut' });
    const b = s.b.for({ choose: person(s, ANY), ...manual });
    expect(text(await b.ask(NAV))).toBe('own');
    expect(text(await b.ask(NAV))).toBe('own');
    expect([s.questions, s.opened, s.cfg().browser.always, b.where?.()]).toEqual([[], [], '', IN_OWN]);
    expect(s.asked).toEqual(['own:navigate', 'own:navigate']);
  });

  it('kept "door": the inspect page is opened, the door waited for, then the goal runs there — signed in as the person', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'shut', always: 'door' });
    setTimeout(() => { s.door.open = true; }, 600);
    const b = s.b.for({ choose: person(s, ANY), ...manual });
    expect(text(await b.ask(NAV))).toBe('door');
    expect([s.opened, b.where?.(), s.questions]).toEqual([[1], IN_DOOR, []]);
  });

  it('/browser always keeps one door and only that; off goes back to the one connected, else the own window', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    expect(await s.b.always('door')).toBe('browser: always your browser through its debug door — /browser always off undoes it');
    expect(s.cfg().browser.always).toBe('door');
    expect(s.b.kept()).toBe('door');
    expect(await s.b.always('')).toBe("browser: nothing kept — your browser where Briefy is connected in it, else Briefy's own window");
    expect(s.cfg().browser.always).toBe('');
  });

  it('never pairs for a goal that failed: its line names the command that does', async () => {
    // Pairing registers the host and opens a page: nobody may be there to act on it.
    const none = stand({ state: 'not paired', own: false });
    expect(text(await none.b.for({ choose: null, ...auto }).ask(NAV))).toBe(NO_CHROME);
    expect(text(await none.b.for({ choose: person(none, ANY), ...manual }).ask(NAV))).toBe(NO_CHROME);
    expect([none.opened, none.questions]).toEqual([[], []]);
  });

  it('a full-auto caller with nobody at the keys gets the own Chrome headless; a person at the keys gets it headed', async () => {
    // On full-auto too, a person in the conversation may have to sign in by hand, which a headless window does not let
    // them. A caller with nobody to ask at all gets the own window too.
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    const callers = [{ choose: person(s, ANY), ...auto }, { choose: person(s, ANY), ...auto, present: true }, { choose: person(s, ANY), ...manual }, { choose: null, profile: null }];
    for (const caller of callers) expect(text(await s.b.for(caller).ask(NAV))).toBe('own');
    expect([s.asked, s.questions, s.cfg().browser.always]).toEqual([['own:navigate:headless', 'own:navigate', 'own:navigate', 'own:navigate'], [], '']);
  });

  it('says whether the browser a call ran in reports the files its pages save, and nothing before one ran', async () => {
    const reports = async (o: Parameters<typeof stand>[0]): Promise<readonly unknown[]> => {
      const hands = stand(o).b.for({ choose: null, ...auto }), before = hands.reportsFiles?.();
      await hands.ask(NAV);
      return [before, hands.reportsFiles?.()];
    };
    const on = { state: 'connected', own: true, browsers: ['Safari'] } as const;
    expect(await reports({ ...on, older: ['Safari'] })).toEqual([false, false]);
    expect(await reports(on)).toEqual([false, true]);
    expect(await reports({ ...on, older: ['Safari'], always: 'own' })).toEqual([false, true]);
  });

  it('says which browser is too old to say what an act changed: the one the goal gets, never another beside it', async () => {
    const two = { state: 'connected', own: true, browsers: ['Brave', 'Google Chrome'], older: ['Google Chrome'] } as const;
    const olderFor = async (s: Stood, choose: string): Promise<unknown> => {
      const got = await s.b.for({ choose: person(s, choose), ...auto }).older?.();
      return got?.ok === true ? got.value?.browser ?? null : got;
    };
    expect(await olderFor(stand(two), 'Google Chrome')).toBe('Google Chrome');
    expect(await olderFor(stand(two), 'Brave')).toBeNull();
    expect(await olderFor(stand({ ...two, always: 'own' }), 'Google Chrome')).toBeNull();
  });

  it('a stop ends the wait for the extension being loaded, at once and not three minutes on', async () => {
    const s = stand({ state: 'disconnected', own: true, door: 'shut', always: 'extension' });
    const stop = new AbortController();
    // On a fake clock (rule 3: steps of it, not a stopwatch): a second of it past the stop, not the three minutes.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      setTimeout(() => { stop.abort(); }, 200);
      let said: string | null = null;
      void s.b.for({ choose: person(s, ANY), ...manual, signal: stop.signal }).ask(NAV).then((r) => { said = text(r); });
      await vi.advanceTimersByTimeAsync(1_200);
      expect(said).toBe('browser: stopped waiting for your browser — the turn was stopped');
    } finally {
      vi.useRealTimers();
    }
    expect(s.asked).toEqual([]);
  });

  it('kept "extension": waits for the extension the person loads, then runs there; a coming extension is waited for first', async () => {
    const asked: string[] = [];
    const questions: string[] = [];
    let state: BrowserState['state'] = 'disconnected';
    const link: BrowserLink = { ...linkIn('disconnected', asked), status: () => ({ state, tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 }), coming: () => false };
    const kept: Config = { ...DEFAULT_CONFIG, browser: { ...DEFAULT_CONFIG.browser, always: 'extension' } };
    const b = startBackends({ extension: () => link, own: chromeIn('own', asked), door: null, config: () => kept, save: () => Promise.resolve() });
    const choose = (_what: string, options: readonly string[]): Promise<string> => {
      questions.push(options.join('/'));
      return Promise.resolve(ANY);
    };
    setTimeout(() => { state = 'connected'; }, 300);
    const mine = b.for({ choose, ...manual });
    expect(text(await mine.ask(NAV))).toBe('extension');
    expect(mine.where?.()).toBe('');
    expect(questions).toHaveLength(0);
    // Coming: asked for the key a moment ago — no question, a short wait, the extension.
    state = 'disconnected';
    const coming: BrowserLink = { ...link, coming: () => state !== 'connected' };
    const b2 = startBackends({ extension: () => coming, own: chromeIn('own', asked), door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() });
    setTimeout(() => { state = 'connected'; }, 300);
    expect(text(await b2.for({ choose, ...manual }).ask(NAV))).toBe('extension');
    expect(questions).toHaveLength(0);
    expect(asked).toEqual(['extension:navigate', 'extension:navigate']);
  });

  it('says the ways in on a machine with no Chrome to open', async () => {
    const none = stand({ state: 'not paired', own: false, always: 'own' });
    expect(text(await none.b.for({ choose: null, profile: null }).ask(NAV))).toBe(NO_CHROME);
    expect(orError(await none.b.open())).toBe(NO_CHROME);
  });

  it('/browser open allows it for this daemon and brings it up, keeping nothing; the process-wide picker is the one started', async () => {
    const s = stand({ state: 'not paired', own: true });
    expect(await s.b.open()).toEqual(ok('browser: own Chrome up · 1 tab'));
    expect(s.cfg().browser.always).toBe('');
    expect(await s.b.close()).toBe('browser: own Chrome closed');
    expect(text(await (backendFor({ choose: null, profile: null })?.ask(NAV) ?? Promise.resolve(ok({ of: 'error', code: 'none', text: 'none' }))))).toBe('own');
  });

  it('asks which browser when Briefy is in two or more, once, and keeps it; one, or nobody to ask, is no question (2026-09-24)', async () => {
    const s = stand({ state: 'connected', own: false, browsers: ['Brave', 'Google Chrome'] });
    const b = s.b.for({ choose: person(s, 'Google Chrome'), ...auto });
    expect(text(await b.ask(NAV))).toBe('extension');
    expect(s.questions).toEqual(['Briefy is connected in Brave and Google Chrome — which browser should it use? It stays with that one until it closes. | Brave / Google Chrome']);
    expect(s.asked).toEqual(['drive:Google Chrome', 'extension:navigate']);
    // Kept: the next goal drives it again, and nobody is asked.
    await s.b.for({ choose: person(s, 'Brave'), ...auto }).ask(NAV);
    expect(s.questions).toHaveLength(1);
    expect(s.asked.at(-2)).toBe('drive:Google Chrome');
    // Nobody to ask: the one in front, no question.
    const quiet = stand({ state: 'connected', own: false, browsers: ['Brave', 'Google Chrome'] });
    await quiet.b.for({ choose: null, ...auto }).ask(NAV);
    expect([quiet.questions, quiet.asked]).toEqual([[], ['extension:navigate']]);
    // One browser: no question at all.
    const one = stand({ state: 'connected', own: false });
    await one.b.for({ choose: person(one, 'Brave'), ...manual }).ask(NAV);
    expect(one.questions).toEqual([]);
    // An answer that is no browser opens nothing.
    const none = stand({ state: 'connected', own: false, browsers: ['Brave', 'Google Chrome'] });
    expect(text(await none.b.for({ choose: person(none, ''), ...manual }).ask(NAV))).toBe('browser: which browser was not answered — no answer');
  });
});
