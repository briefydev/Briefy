import { describe, expect, it, vi } from 'vitest';
import type { BrowserLink } from '../clients/browser.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { ok, type Result } from '../core/result.js';
import type { OwnChrome } from './backend-chrome.js';
import { backendFor, doorStep, IN_DOOR, IN_OWN, MINE_DOOR, MINE_EXTENSION, OWN_NOW, startBackends, type Backends, type Door } from './backend.js';
import type { Answer, Asked, BrowserState } from './protocol.js';
import { forgetAhead } from './preopened.js';

const STEP = 'Briefy\'s extension is not in your browser yet — load it once';
const TICK = doorStep('Brave Browser');

/** A link that answers by name, in the state given. */
const linkIn = (state: BrowserState['state'], asked: string[], opened: number[] = [], browsers?: readonly string[]): BrowserLink => ({
  status: () => ({ state, tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 }),
  browsers: () => browsers ?? (state === 'connected' ? ['Brave'] : []),
  drive: (name) => { asked.push(`drive:${name}`); return (browsers ?? ['Brave']).includes(name); },
  key: () => Promise.resolve(ok({ port: 0, token: '' })),
  pair: (o) => {
    if (o?.open === true) opened.push(2);
    return state === 'connected' ? 'browser: connected' : STEP;
  },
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
  stop: () => Promise.resolve(),
});

type Stood = { readonly b: Backends; readonly asked: string[]; readonly cfg: () => Config; readonly questions: string[]; readonly opened: number[]; readonly door: { open: boolean } };
/** The picker on a link in the state given, an own Chrome or none, a door (open or shut) or none, and the kept
 *  door. `opened` is each page opened for the person — 1 the inspect page, 2 the extensions page; `door.open`
 *  is the toggle, flipped by a test. */
const stand = (o: { readonly state: BrowserState['state']; readonly own: boolean; readonly door?: 'open' | 'shut'; readonly always?: Door; readonly browsers?: readonly string[] }): Stood => {
  const asked: string[] = [];
  const questions: string[] = [];
  const opened: number[] = [];
  const toggle = { open: o.door === 'open' };
  let cfg: Config = { ...DEFAULT_CONFIG, browser: { ...DEFAULT_CONFIG.browser, always: o.always ?? '' } };
  const door = o.door === undefined ? null : { chrome: chromeIn('door', asked), open: () => Promise.resolve(toggle.open), step: (a: { readonly open: boolean }) => { if (a.open) opened.push(1); return TICK; } };
  const b = startBackends({ extension: () => linkIn(o.state, asked, opened, o.browsers), own: o.own ? chromeIn('own', asked) : null, door, config: () => cfg, save: (patch) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); } });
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

/** The person's one choice opened their headed browser once. */
const expectOwnChoice = (s: Stood): void => {
  expect(s.questions).toHaveLength(1);
  expect(s.asked).toEqual(['own:navigate']);
};

/** A cancelled browser wait must neither ask another question nor dispatch a command. */
const cancellation = (): { readonly asked: string[]; readonly stop: AbortController; readonly choose: () => Promise<string>; readonly stopped: (pending: Promise<Result<Answer, string>>) => Promise<void> } => {
  const asked: string[] = [];
  const stop = new AbortController();
  const choose = vi.fn(() => Promise.resolve(OWN_NOW));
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
    const choices = vi.fn(() => Promise.resolve(OWN_NOW));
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
    forgetAhead();
    await b.release?.(7);
    expect(sent).toHaveLength(2);
  });

  it.each(['open', 'shut'] as const)('does not reopen a CDP browser for cancelled cleanup (door %s)', async (door) => {
    const s = stand({ state: 'disconnected', own: true, door });
    const stop = new AbortController();
    const b = s.b.for({ choose: person(s, OWN_NOW), ...manual, signal: stop.signal });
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
    const b = s.b.for({ choose: person(s, OWN_NOW), ...manual, signal: stop.signal });
    expect(text(await b.ask(NAV))).toBe('browser: stopped waiting for your browser — the turn was stopped');
    expect([s.asked, s.questions, s.opened]).toEqual([[], [], []]);
    expect(b.where?.()).toBe('');
    // A later turn still gets its normal browser; stopping one caller disables nothing globally.
    expect((await s.b.for({ choose: person(s, OWN_NOW), ...manual }).ask(NAV)).ok).toBe(true);
    expect(s.asked).toHaveLength(1);
  });

  it('ignores a browser-choice answer after cancellation, including its permission for later calls', async () => {
    const s = stand({ state: 'disconnected', own: true });
    const stop = new AbortController();
    const entered = Promise.withResolvers<undefined>();
    const answer = Promise.withResolvers<string>();
    const pending = s.b.for({ ...manual, signal: stop.signal, choose: () => { entered.resolve(undefined); return answer.promise; } }).ask(NAV);
    await entered.promise;
    stop.abort();
    answer.resolve(OWN_NOW);
    expect(text(await pending)).toBe('browser: stopped waiting for your browser — the turn was stopped');
    expect(s.asked).toEqual([]);
    await s.b.for({ ...manual, choose: person(s, OWN_NOW) }).ask(NAV);
    expectOwnChoice(s);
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

  // The order, as a table: the extension on its socket first, whatever else is; the open door before any
  // question; then the question — or, with nobody to ask, the own Chrome headless. Kept "own" skips the door.
  it.each([
    { state: 'connected', door: 'open', always: '', want: 'extension', where: '' },
    { state: 'connected', door: 'shut', always: 'own', want: 'extension', where: '' },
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
    expect(text(await b.for({ choose: (what) => { questions.push(what); return Promise.resolve(OWN_NOW); }, ...manual }).ask(NAV))).toBe('extension');
    expect(questions).toEqual([]);
    expect(asked).toEqual(['extension:navigate']);
  });

  it('is the extension while it is on its socket, whatever is kept; the line says nothing of where', async () => {
    const s = stand({ state: 'connected', own: true, door: 'open', always: 'own' });
    const b = s.b.for({ choose: null, profile: null });
    expect(text(await b.ask(NAV))).toBe('extension');
    expect(b.where?.()).toBe('');
    expect(s.asked).toEqual(['extension:navigate']);
  });

  it('is the own Chrome without a question once "own" is kept, headless on full-auto and headed otherwise', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'open', always: 'own' });
    const a = s.b.for({ choose: person(s, MINE_EXTENSION), ...auto });
    expect(text(await a.ask(NAV))).toBe('own');
    expect(text(await s.b.for({ choose: person(s, MINE_EXTENSION), ...manual }).ask(NAV))).toBe('own');
    expect(s.asked).toEqual(['own:navigate:headless', 'own:navigate']);
    expect(s.questions).toEqual([]);
    expect(a.where?.()).toBe(IN_OWN);
  });

  it('asks the person whose browser — the load step, the checkbox, three answers — and keeps nothing of "this time"', async () => {
    const s = stand({ state: 'disconnected', own: true, door: 'shut' });
    const b = s.b.for({ choose: person(s, OWN_NOW), ...manual });
    expect(text(await b.ask(NAV))).toBe('own');
    expect(text(await b.ask(NAV))).toBe('own');
    expect(s.questions).toEqual([`${STEP} | ${MINE_EXTENSION} / ${MINE_DOOR} / ${OWN_NOW}`]);
    expect(s.cfg().browser.always).toBe('');
    // Another caller on the same daemon is not asked again: "this time" is this daemon's life.
    expect(text(await s.b.for({ choose: person(s, MINE_EXTENSION), ...manual }).ask(NAV))).toBe('own');
    expect(s.questions).toHaveLength(1);
    expect(b.where?.()).toBe(IN_OWN);
    // With no door in the process the card has two answers.
    const two = stand({ state: 'disconnected', own: true });
    expect(text(await two.b.for({ choose: person(two, OWN_NOW), ...manual }).ask(NAV))).toBe('own');
    expect(two.questions).toEqual([`${STEP} | ${MINE_EXTENSION} / ${OWN_NOW}`]);
  });

  it('"one checkbox": the inspect page is opened, the door waited for, then the goal runs there — signed in as the person', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    const choose = (_what: string, options: readonly string[]): Promise<string> => {
      s.questions.push(options.join('/'));
      setTimeout(() => { s.door.open = true; }, 600);
      return Promise.resolve(MINE_DOOR);
    };
    const b = s.b.for({ choose, ...manual });
    expect(text(await b.ask(NAV))).toBe('door');
    // The card opened the extensions page (2) as it was asked, then the inspect page (1) on the answer.
    expect([s.opened, b.where?.(), s.cfg().browser.always]).toEqual([[2, 1], IN_DOOR, '']);
    // The next call finds the door open and asks nothing.
    expect(text(await s.b.for({ choose, ...manual }).ask(NAV))).toBe('door');
    expect(s.questions).toHaveLength(1);
  });

  it('/browser always keeps one door and only that; off asks again', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    expect(await s.b.always('door')).toBe('browser: always your browser through its debug door — /browser always off asks again');
    expect(s.cfg().browser.always).toBe('door');
    expect(s.b.kept()).toBe('door');
    expect(await s.b.always('')).toBe('browser: nothing kept — whose browser is asked again');
    expect(s.cfg().browser.always).toBe('');
  });

  it('the extensions page is opened for the card alone: a line that says why a goal failed is spelled, never opened', async () => {
    // A caller with no card and no Chrome to open is told the ways in — and Brave stays where it was. Before,
    // every spelling of the step opened the page, so a run nobody could act on threw the person's browser onto
    // its extensions page and then reported done (the owner's other machine, 2026-09-21).
    const none = stand({ state: 'not paired', own: false });
    const said = text(await none.b.for({ choose: null, ...auto }).ask(NAV));
    expect(said).toContain(STEP);
    expect(none.opened).toEqual([]);
    const ways = text(await none.b.for({ choose: null, ...manual }).ask(NAV));
    expect(ways).toContain(STEP);
    expect(none.opened).toEqual([]);
    // The card is the one place the page is opened: the person is there to take the step.
    const card = stand({ state: 'not paired', own: true });
    expect(text(await card.b.for({ choose: person(card, OWN_NOW), ...manual }).ask(NAV))).toBe('own');
    expect(card.opened).toEqual([2]);
  });

  it('a full-auto caller with nobody asked gets the own Chrome headless for the run, and nothing is kept', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    expect(text(await s.b.for({ choose: person(s, MINE_EXTENSION), ...auto }).ask(NAV))).toBe('own');
    expect(s.questions).toEqual([]);
    expect(s.cfg().browser.always).toBe('');
    expect(s.asked).toEqual(['own:navigate:headless']);
    // The next caller on a dial that asks is asked: full-auto's silence allowed nothing.
    expect(text(await s.b.for({ choose: person(s, OWN_NOW), ...manual }).ask(NAV))).toBe('own');
    expect(s.questions).toHaveLength(1);
  });

  it('a person at the keys is asked on full-auto too, and the own window they pick is headed — they may have to sign in', async () => {
    // 2026-09-23 23:27: the owner moved the dial to full-auto mid-conversation, the next read ran in the own Chrome
    // headless with no word, and "sign in manually" came back for a window nobody could see.
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    expect(text(await s.b.for({ choose: person(s, OWN_NOW), ...auto, present: true }).ask(NAV))).toBe('own');
    expectOwnChoice(s);
  });

  it('a card taken down, or words that are none of the answers, opens nothing', async () => {
    // A withdrawn card had read as "not the extension, not the door" — the own Chrome.
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    const said = text(await s.b.for({ choose: person(s, 'withdrawn: nothing is waiting on an answer'), ...manual }).ask(NAV));
    expect(said).toBe('browser: whose browser was not answered — withdrawn: nothing is waiting on an answer');
    expect(s.asked).toEqual([]);
  });

  it('a stop ends the wait for the extension being loaded, at once and not three minutes on', async () => {
    const s = stand({ state: 'disconnected', own: true, door: 'shut' });
    const stop = new AbortController();
    // On a fake clock (rule 3: steps of it, not a stopwatch): a second of it past the stop, not the three minutes.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      setTimeout(() => { stop.abort(); }, 200);
      let said: string | null = null;
      void s.b.for({ choose: person(s, MINE_EXTENSION), ...manual, signal: stop.signal }).ask(NAV).then((r) => { said = text(r); });
      await vi.advanceTimersByTimeAsync(1_200);
      expect(said).toBe('browser: stopped waiting for your browser — the turn was stopped');
    } finally {
      vi.useRealTimers();
    }
    expect(s.asked).toEqual([]);
  });

  it('"load the extension": waits for the extension the person loads, then runs there; a coming extension is waited for before any question', async () => {
    const asked: string[] = [];
    const questions: string[] = [];
    let state: BrowserState['state'] = 'disconnected';
    const link: BrowserLink = { ...linkIn('disconnected', asked), status: () => ({ state, tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 }), coming: () => false };
    const b = startBackends({ extension: () => link, own: chromeIn('own', asked), door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() });
    const choose = (_what: string, options: readonly string[]): Promise<string> => {
      questions.push(options.join('/'));
      setTimeout(() => { state = 'connected'; }, 300);
      return Promise.resolve(MINE_EXTENSION);
    };
    const mine = b.for({ choose, ...manual });
    expect(text(await mine.ask(NAV))).toBe('extension');
    expect(mine.where?.()).toBe('');
    expect(questions).toHaveLength(1);
    // Coming: asked for the key a moment ago — no question, a short wait, the extension.
    state = 'disconnected';
    const coming: BrowserLink = { ...link, coming: () => state !== 'connected' };
    const b2 = startBackends({ extension: () => coming, own: chromeIn('own', asked), door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() });
    setTimeout(() => { state = 'connected'; }, 300);
    expect(text(await b2.for({ choose, ...manual }).ask(NAV))).toBe('extension');
    expect(questions).toHaveLength(1);
    expect(asked).toEqual(['extension:navigate', 'extension:navigate']);
  });

  it('says the ways in when the caller has nobody to ask, and on a machine with no Chrome to open', async () => {
    const s = stand({ state: 'not paired', own: true, door: 'shut' });
    expect(text(await s.b.for({ choose: null, profile: null }).ask(NAV))).toBe(`${STEP} — or ${TICK} — or /browser open lets Briefy open a browser of its own`);
    expect(s.cfg().browser.always).toBe('');
    expect(s.asked).toEqual([]);
    const none = stand({ state: 'not paired', own: false, always: 'own' });
    expect(text(await none.b.for({ choose: null, profile: null }).ask(NAV))).toBe(`browser: no Chrome on this machine to open — ${STEP}`);
    expect(orError(await none.b.open())).toBe(`browser: no Chrome on this machine to open — ${STEP}`);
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
