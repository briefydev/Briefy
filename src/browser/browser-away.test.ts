// A browser whose extension goes away under a goal: what is only looked at is asked again once it is back, what may have
// changed something is not, and nothing meant for its tab reaches another tab or browser.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { BrowserLink } from '../clients/browser.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import type { Acted, ActEvent, ActStep } from '../drive/hands.js';
import { serveApp, type Fixture } from '../evals/app-fixture.js';
import { evaluate, type Chrome, type Page } from '../evals/browser-fixture.js';
import { attachTab, attachWorker, onStand, untilMs, type Eyes } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';
import { backendFor, startBackends, type Backend, type Caller } from './backend.js';
import { chromeIn, linkIn } from './backend-fixture.js';
import { createCalls } from './calls.js';
import { openTab, type Driven } from './execute.js';
import { workedIn, workOver } from './link-version.js';
import type { Connection } from './older.js';
import type { Answer, Asked, Fact } from './protocol.js';

const TAB = 7, URL_ = 'https://app.example/', POPUP = 8, SIGN_IN = 'https://accounts.example/';
const CUT: Result<Answer, string> = err('the browser went away — the extension closed the socket');
const PAGE: Answer = { of: 'snapshot', refs: [], text: '', more: 0, document: 'one', url: URL_ };
const LOOK: Asked = { type: 'snapshot', tabId: TAB, filter: 'interactive', whole: true };
const PRESS: Asked = { type: 'run', tabId: TAB, steps: [{ step: 'click', ref: 'e1' }] };
const answerTo = (call: Asked): Answer => (call.type === 'navigate' ? { of: 'navigate', tabId: TAB, url: URL_ } : call.type === 'run' ? { of: 'run', done: 1, error: '', facts: [] } : call.type === 'get_text' ? { of: 'get_text', title: '', text: 'words', table: null } : call.type === 'snapshot' && call.tabId === POPUP ? { ...PAGE, url: SIGN_IN } : PAGE);

type Away = { readonly backend: Backend; readonly asked: string[]; readonly said: string[]; readonly go: (next?: string) => void; readonly come: (o?: { readonly ours?: readonly number[]; readonly open?: readonly number[] }) => void; readonly tells: (tabId: number, ...facts: readonly Fact[]) => void; /** What happens as a call goes out, in place of its answer. */ readonly during: (call: Asked['type'], does: () => void) => void };
/** Brave with a goal's tab open in it, and what a caller's calls came to: by the browser that heard each. */
const away = async (caller: Partial<Caller> = {}, backMs?: number): Promise<Away> => {
  const asked: string[] = [], said: string[] = [], cuts = new Map<Asked['type'], () => void>(), calls = createCalls();
  const tells = (tabId: number, ...facts: readonly Fact[]): void => { for (const fact of facts) calls.pushed(tabId, fact); };
  const at = (browser: string, ours: readonly number[], open = ours): Connection => ({ browser, started: undefined, woke: undefined, origin: 'chrome-extension://x', build: undefined, reload: () => undefined, panels: () => 0, acts: true, downloads: true, ours, open });
  let live: Connection[] = [at('Brave', [])];
  const link: BrowserLink = {
    ...linkIn('connected', []),
    onFact: calls.onFact,
    connection: () => live[0] ?? null,
    browsers: () => live.map((c) => c.browser),
    drive: (name) => { live = [...live.filter((c) => c.browser === name), ...live.filter((c) => c.browser !== name)]; return live[0]?.browser === name; },
    status: () => ({ ...linkIn(live.length === 0 ? 'disconnected' : 'connected', []).status() }),
    ask: (call) => {
      asked.push(`${live[0]?.browser ?? 'nobody'}: ${call.type}`);
      const cut = cuts.get(call.type);
      cuts.delete(call.type);
      cut?.();
      if (call.type === 'navigate') tells(TAB, { kind: 'route', data: { url: URL_ } }, { kind: 'idle', data: { ms: 0 } });
      return Promise.resolve(cut === undefined ? ok(answerTo(call)) : CUT);
    },
  };
  startBackends({ extension: () => link, own: chromeIn('own window', asked), door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve(), ...(backMs === undefined ? {} : { backMs }) });
  const backend = backendFor({ choose: null, profile: null, waiting: (line) => { said.push(line); }, ...caller });
  if (backend === null) throw new Error('no backend');
  expect((await backend.ask({ type: 'navigate', url: URL_, caller: 't1' })).ok).toBe(true);
  asked.length = 0;
  return {
    backend, asked, said, tells, during: (call, does) => { cuts.set(call, does); },
    go: (next) => { live = next === undefined ? [] : [at(next, [])]; },
    come: ({ ours = [TAB], open } = {}) => { live = [...live, at('Brave', ours, open)]; },
  };
};

describe('a browser that goes away under a goal', () => {
  afterEach(() => { for (const { tabId } of workedIn()) workOver(tabId); });

  it('is waited for by a look that was cut off, which is asked once more, and the wait is said', async () => {
    const a = await away();
    a.during('snapshot', () => { a.go(); setTimeout(a.come, 0); });
    const reported = a.backend.reportsFiles?.();
    expect(await a.backend.ask(LOOK)).toEqual(ok(PAGE));
    expect([reported, a.backend.reportsFiles?.()]).toEqual([true, false]);
    expect([a.asked, a.said]).toEqual([['Brave: snapshot', 'Brave: snapshot'], ['waiting for Brave to come back', 'Brave is back']]);
    expect(a.backend.awayMs?.()).toBeGreaterThan(0);
  });

  it('is not sent an act again, nor any act before the page was read again', async () => {
    const a = await away();
    a.during('run', () => { a.go(); });
    expect(await a.backend.ask(PRESS)).toEqual(CUT);
    a.come();
    const refused = ok({ of: 'run', done: 0, error: 'step 1 click: the browser went away before this, so it was not sent', facts: [] });
    expect(await a.backend.ask(PRESS)).toEqual(refused);
    // Words, a wait and a part of the page do not say where the tab is now.
    for (const call of [{ type: 'get_text', tabId: TAB }, { type: 'run', tabId: TAB, steps: [{ step: 'wait', signal: 'idle' }] }, { type: 'snapshot', tabId: TAB, filter: 'interactive' }] satisfies Asked[]) await a.backend.ask(call);
    expect(await a.backend.ask(PRESS)).toEqual(refused);
    expect(a.asked).toEqual(['Brave: run', 'Brave: get_text', 'Brave: run', 'Brave: snapshot']);
    await a.backend.ask(LOOK);
    expect(await a.backend.ask(PRESS)).toMatchObject({ ok: true, value: { done: 1 } });
  });

  it('is waited for by a question to the page, which releases no act', async () => {
    const a = await away(), question: Asked = { type: 'cdp', tabId: TAB, method: 'Runtime.evaluate', params: {} };
    a.during('cdp', () => { a.go(); setTimeout(a.come, 0); });
    expect((await a.backend.ask(question, { looks: true })).ok).toBe(true);
    // Neither the same call without that word nor an act goes out before the page was read.
    expect((await a.backend.ask(question)).ok).toBe(false);
    expect(await a.backend.ask(PRESS)).toMatchObject({ value: { done: 0 } });
    expect(a.asked).toEqual(['Brave: cdp', 'Brave: cdp']);
  });

  it('ends the wait where it stays away, once for all calls, and no window of Briefy’s own is opened', async () => {
    const a = await away({}, 1);
    a.go();
    for (const call of [LOOK, LOOK, PRESS]) await a.backend.ask(call);
    expect(await a.backend.ask(LOOK)).toEqual(err('browser: Brave did not come back within 0.001 s'));
    expect([a.asked, a.said, a.backend.reportsFiles?.()]).toEqual([[], ['waiting for Brave to come back'], false]);
  });

  it('is waited for no longer than the turn lasts', async () => {
    const stop = new AbortController(), a = await away({ signal: stop.signal });
    a.go();
    const looking = a.backend.ask(LOOK);
    stop.abort();
    expect([(await looking).ok, a.asked]).toEqual([false, []]);
  });

  it('keeps its goal where a second browser is connected meanwhile', async () => {
    const a = await away();
    a.go('Chrome');
    expect((await a.backend.ask(PRESS))).toMatchObject({ value: { done: 0 } });
    setTimeout(a.come, 0);
    expect(await a.backend.ask(LOOK)).toEqual(ok(PAGE));
    expect(a.asked).toEqual(['Brave: snapshot']);
  });

  it('is not gone on with in a tab that it no longer knows as Briefy’s', async () => {
    const a = await away();
    a.go();
    a.come({ ours: [TAB + 1], open: [TAB, TAB + 1] });
    expect(await a.backend.ask(LOOK)).toEqual(err('browser: Brave came back, but its tab is no longer known as one of Briefy\'s'));
    expect(a.asked).toEqual([]);
  });

  it('keeps its goal in a popup a page opened, or takes it back to that page and says why', async () => {
    const cases = [
      { ours: [TAB, POPUP], open: [TAB, POPUP], where: SIGN_IN, says: [] },
      { ours: [TAB], open: [TAB], where: URL_, says: [`the tab closed — back on ${URL_}`] },
      { ours: [TAB], open: [TAB, POPUP], where: URL_, says: [`the browser's extension was started anew and no longer knows the tab the page opened, which may still be open — back on ${URL_}`] },
    ];
    for (const { ours, open, where, says } of cases) {
      const a = await away(), tab = await openTab(a.backend, URL_, { caller: 't1' });
      if (!tab.ok) throw new Error(tab.error);
      a.tells(TAB, { kind: 'opened', data: { tabId: POPUP, url: SIGN_IN } });
      a.tells(POPUP, { kind: 'route', data: { url: SIGN_IN } }, { kind: 'idle', data: { ms: 0 } });
      expect(await tab.value.look()).toMatchObject({ ok: true, value: { where: SIGN_IN } });
      const before = tab.value.facts().length;
      a.go();
      setTimeout(() => { a.come({ ours, open }); }, 0);
      expect(await tab.value.look()).toMatchObject({ ok: true, value: { where } });
      expect(tab.value.facts().slice(before)).toEqual(says);
      tab.value.close();
    }
  });

  it('is told which tabs are worked in, and by whom, until each is let go', async () => {
    const a = await away();
    expect(workedIn()).toEqual([{ tabId: TAB, caller: 't1' }]);
    await a.backend.ask(LOOK);
    expect(workedIn()).toEqual([{ tabId: TAB, caller: 't1' }]);
    await a.backend.release?.(TAB);
    expect(workedIn()).toEqual([]);
  });
});

/** The extension's modules anew, in a browser that has these APIs and kept these tabs as Briefy's. */
const fresh = (ours: readonly number[], apis: object, led: readonly number[] = []): void => {
  vi.resetModules();
  vi.stubGlobal('chrome', { storage: { session: { get: () => Promise.resolve({ ours, led }), set: () => Promise.resolve() } }, ...apis });
};
/** The extension's tabs, typed by its own project (`extension/tsconfig.json`). */
type Tabs = { readonly closedAnswer: (o: { readonly tabId?: number }) => Promise<Answer>; readonly isMine: (tabId: number) => boolean; readonly isLedAtWork: (tabId: number) => boolean; readonly tabFor: (caller: string) => Promise<number>; readonly adoptTabs: () => Promise<void>; readonly keepFor: (inUse: readonly { readonly tabId: number; readonly caller: string }[]) => void };
describe('the extension after its worker started anew', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  /** A browser with these tabs open: some in Briefy's group, and what was kept of an earlier worker's. */
  const started = async (o: { readonly open: readonly number[]; readonly grouped: readonly number[]; readonly kept: readonly number[]; readonly led?: readonly number[] }): Promise<Tabs> => {
    const tabs = (ids: readonly number[]): readonly { readonly id: number }[] => ids.map((id) => ({ id }));
    fresh(o.kept, {
      tabGroups: { query: () => Promise.resolve([{ id: 1 }]) },
      tabs: { query: () => Promise.resolve(tabs(o.grouped)), get: (id: number) => (o.open.includes(id) ? Promise.resolve({ id }) : Promise.reject(new Error('no tab'))) },
    }, o.led);
    const started = await vi.importActual<Tabs>('../../extension/tabs.ts');
    await started.adoptTabs();
    return started;
  };

  it('gives a tab that a goal is in to nobody else, and keeps it for that goal’s caller', async () => {
    const [worked, free] = [3, 4], tabs = await started({ open: [worked, free], grouped: [worked, free], kept: [] });
    tabs.keepFor([{ tabId: worked, caller: 't1' }]);
    expect([await tabs.tabFor('t2'), await tabs.tabFor('t1')]).toEqual([free, worked]);
  });

  it('knows its tab in a window of its own again, and none that is gone or is the user’s', async () => {
    const [alone, gone, theirs, popup] = [3, 4, 5, 6], tabs = await started({ open: [alone, theirs, popup], grouped: [], kept: [alone, gone], led: [popup, gone] });
    expect([alone, gone, theirs].map((id) => tabs.isMine(id))).toEqual([true, false, false]);
    // A popup from its page is known for the goal in it, and stays no tab of Briefy's own to reuse or close.
    expect([popup, gone, theirs].map((id) => [tabs.isLedAtWork(id), tabs.isMine(id)])).toEqual([[true, false], [false, false], [false, false]]);
    tabs.keepFor([{ tabId: alone, caller: 't1' }, { tabId: theirs, caller: 't2' }]);
    expect(await tabs.tabFor('t1')).toBe(alone);
  });

  it('says a tab that would not close was not closed, and keeps it as its own; one that went is closed', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    // A page that asks whether to leave it, with no debugger on to answer: the browser never ends the removal.
    const [stays, goes] = [3, 4], open = new Set([stays, goes]);
    fresh([stays, goes], { tabs: {
      get: (id: number) => (open.has(id) ? Promise.resolve({ id }) : Promise.reject(new Error('no tab'))),
      remove: (id: number) => { if (id === stays) return new Promise(() => undefined); open.delete(id); return Promise.resolve(); },
    } });
    const tabs = await vi.importActual<Tabs>('../../extension/tabs.ts');
    await tabs.adoptTabs();
    const tried = tabs.closedAnswer({ tabId: stays });
    await vi.runAllTimersAsync();
    expect([await tried, tabs.isMine(stays)]).toEqual([{ of: 'error', code: 'not closed', text: "tab 3 of Briefy's could not be closed: its page did not let it go, and it stays open" }, true]);
    expect([await tabs.closedAnswer({ tabId: goes }), tabs.isMine(goes)]).toEqual([{ of: 'closed', tabId: goes }, false]);
  });

  // A close with no debugger on left a page that asks whether to leave it with its box standing, and its tab open.
  it('puts the debugger on to close a tab Briefy gave real input, and nowhere else, and leaves one that stays let go of', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const closing = async (o: { readonly input?: readonly [string, Readonly<Record<string, unknown>>]; readonly on?: boolean; readonly refused?: boolean; readonly stays?: boolean }): Promise<{ readonly said: string[]; readonly got: Answer; readonly trusted: Trusted }> => {
      const tab = 3, said: string[] = [], open = new Set([tab]);
      fresh([tab], {
        tabs: {
          get: (id: number) => (open.has(id) ? Promise.resolve({ id }) : Promise.reject(new Error('no tab'))),
          remove: (id: number) => { said.push('remove'); if (o.stays === true) return new Promise(() => undefined); open.delete(id); return Promise.resolve(); },
        },
        debugger: {
          attach: () => { said.push('attach'); return o.refused === true ? Promise.reject(new Error('Another debugger is already attached')) : Promise.resolve(); },
          detach: () => { said.push('detach'); return Promise.resolve(); },
          sendCommand: (_: unknown, method: string) => { said.push(method); return Promise.resolve({}); },
        },
      });
      const tabs = await vi.importActual<Tabs>('../../extension/tabs.ts'), trusted = await vi.importActual<Trusted>('../../extension/trusted.ts');
      await tabs.adoptTabs();
      if (o.on === true) await trusted.attachedOn(tab);
      if (o.input !== undefined) trusted.gaveInput(tab, ...o.input);
      said.length = 0;
      const shut = tabs.closedAnswer({ tabId: tab });
      await vi.runAllTimersAsync();
      return { said, got: await shut, trusted };
    };
    const closed = { of: 'closed', tabId: 3 }, typed = ['Input.insertText', {}] as const;
    // No input, or none a browser counts as the user's (a pointer moved, code run as no gesture): closed as before, with no bar.
    for (const input of [undefined, ['Input.dispatchMouseEvent', { type: 'mouseMoved' }], ['Runtime.evaluate', { expression: '0' }]] as const) expect(await closing({ ...(input === undefined ? {} : { input }) })).toMatchObject({ said: ['remove'], got: closed });
    for (const input of [typed, ['Input.dispatchMouseEvent', { type: 'mousePressed' }], ['Runtime.evaluate', { userGesture: true }]] as const) expect(await closing({ input })).toMatchObject({ said: ['attach', 'Page.enable', 'remove'], got: closed });
    expect(await closing({ input: typed, on: true })).toMatchObject({ said: ['remove'], got: closed });
    expect(await closing({ input: typed, refused: true })).toMatchObject({ said: ['attach', 'remove'], got: closed });
    // A tab that still stands is said not to be closed, as before, and is let go of: an attach that comes there is dropped.
    const stays = await closing({ input: typed, stays: true });
    expect(stays).toMatchObject({ said: ['attach', 'Page.enable', 'remove', 'detach', 'remove'], got: { of: 'error', code: 'not closed' } });
    stays.said.length = 0;
    expect([await stays.trusted.attachedOn(3), stays.said]).toEqual([{ of: 'error', code: 'no debugger', text: 'the work in this tab is over' }, ['attach', 'Page.enable', 'detach']]);
  });

  it('still puts the debugger on to close a tab Briefy gave real input before its worker started anew', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const tab = 3, said: string[] = [], kept: Record<string, unknown> = { ours: [tab], led: [] };
    const started = async (): Promise<{ readonly tabs: Tabs; readonly trusted: Trusted }> => {
      vi.resetModules();
      vi.stubGlobal('chrome', {
        storage: { session: { get: (key: string) => Promise.resolve(key in kept ? { [key]: kept[key] } : { ...kept }), set: (items: Record<string, unknown>) => { Object.assign(kept, items); return Promise.resolve(); } } },
        tabs: { get: (id: number) => Promise.resolve({ id }), remove: () => { said.push('remove'); return Promise.resolve(); } },
        debugger: { attach: () => { said.push('attach'); return Promise.resolve(); }, detach: () => Promise.resolve(), sendCommand: (_: unknown, method: string) => { said.push(method); return Promise.resolve({}); } },
      });
      const tabs = await vi.importActual<Tabs>('../../extension/tabs.ts');
      await tabs.adoptTabs();
      return { tabs, trusted: await vi.importActual<Trusted>('../../extension/trusted.ts') };
    };
    (await started()).trusted.gaveInput(tab, 'Input.insertText', {});
    await vi.runAllTimersAsync();
    const anew = await started(), shut = anew.tabs.closedAnswer({ tabId: tab });
    await vi.runAllTimersAsync();
    expect([await shut, said]).toEqual([{ of: 'closed', tabId: tab }, ['attach', 'Page.enable', 'remove']]);
  });

  it('gives a tab that was taken out of its group to no new caller', async () => {
    const [taken, free] = [3, 4], tabs = await started({ open: [taken, free], grouped: [free], kept: [taken, free] });
    expect(await tabs.tabFor('t2')).toBe(free);
  });
});

/** The extension's hold on a tab, typed by its own project. */
type Trusted = { readonly gaveInput: (tabId: number, method: string, params: Readonly<Record<string, unknown>>) => void; readonly attachFor: (tabId: number) => Promise<string>; readonly attachedOn: (tabId: number) => Promise<Answer | null>; readonly dropEarlier: () => Promise<void>; readonly pressFor: (tabId: number, box: undefined, o: { readonly hover: boolean }) => Promise<Answer>; readonly takenUp: (tabId: number) => number };
describe('the debugger the extension holds a tab with', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  /** A browser with these tabs held already, by this extension's earlier worker or by another tool. */
  const holding = async (o: { readonly earlier: number; readonly other: number; /** A tab whose page says nothing. */ readonly silent?: number }): Promise<{ readonly trusted: Trusted; readonly attaches: () => number; readonly holds: (tabId: number) => boolean }> => {
    const held = new Map([[o.earlier, 'ours'], [o.other, 'other']]);
    let attaches = 0;
    fresh([], { debugger: {
      getTargets: () => Promise.resolve([...held.keys()].map((tabId) => ({ tabId, attached: true }))),
      detach: ({ tabId }: { readonly tabId: number }) => (held.get(tabId) === 'ours' && held.delete(tabId) ? Promise.resolve() : Promise.reject(new Error('Debugger is not attached'))),
      attach: ({ tabId }: { readonly tabId: number }) => {
        attaches += 1;
        if (held.has(tabId)) return Promise.reject(new Error('Another debugger is already attached'));
        held.set(tabId, 'ours');
        return Promise.resolve();
      },
      sendCommand: ({ tabId }: { readonly tabId: number }) => (tabId === o.silent ? new Promise(() => undefined) : Promise.resolve({})),
    } });
    return { trusted: await vi.importActual<Trusted>('../../extension/trusted.ts'), attaches: () => attaches, holds: (tabId) => held.has(tabId) };
  };

  it('is taken again after a worker that went, and not from another tool', async () => {
    const [earlier, other] = [3, 4], { trusted } = await holding({ earlier, other });
    await trusted.dropEarlier();
    expect([await trusted.attachFor(earlier), await trusted.attachFor(other)]).toEqual(['', 'Another debugger is already attached']);
  });

  it('is told apart: a tab the browser is silent about, and one another tool holds', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const [silent, other] = [5, 4], { trusted } = await holding({ earlier: 3, other, silent });
    const tried = trusted.attachedOn(silent);
    await vi.runAllTimersAsync();
    expect([await tried, await trusted.attachedOn(other)]).toMatchObject([{ of: 'error', code: 'no answer' }, { of: 'error', code: 'no debugger' }]);
  });

  it('is asked for once by two calls at the same time', async () => {
    const free = 5, { trusted, attaches } = await holding({ earlier: 3, other: 4 });
    expect(await Promise.all([trusted.attachFor(free), trusted.attachFor(free)])).toEqual(['', '']);
    expect(attaches()).toBe(1);
  });

  it('is dropped as it comes where the goal let go of the tab meanwhile, unless another has taken it', async () => {
    const [left, taken] = [5, 6], { trusted, holds } = await holding({ earlier: 3, other: 4 });
    const coming = [left, taken].map((tabId) => trusted.attachFor(tabId));
    const over = [left, taken].map((tabId) => trusted.pressFor(tabId, undefined, { hover: false }));
    trusted.takenUp(taken);
    await Promise.all([...coming, ...over]);
    expect([left, taken].map(holds)).toEqual([false, true]);
  });
});

/** The extension's hands, typed by its own project. */
type Hands = { readonly debugCall: (tabId: number, method: string, params: Record<string, unknown>, wait: undefined) => Promise<Answer> };
describe('code sent to a tab before any read of it', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('wakes a hidden tab of Briefy’s once, after the attach, and leaves the user’s as it is', async () => {
    const [ours, theirs] = [3, 4], sent: string[] = [];
    const tab = (id: number): { readonly id: number; readonly active: boolean } => ({ id, active: false });
    fresh([ours], {
      tabs: { get: (id: number) => Promise.resolve(tab(id)) },
      debugger: {
        attach: ({ tabId }: { readonly tabId: number }) => { sent.push(`${String(tabId)} attach`); return Promise.resolve(); },
        sendCommand: ({ tabId }: { readonly tabId: number }, method: string) => { sent.push(`${String(tabId)} ${method}`); return Promise.resolve({}); },
      },
    });
    await (await vi.importActual<Tabs>('../../extension/tabs.ts')).adoptTabs();
    const { debugCall } = await vi.importActual<Hands>('../../extension/debug.ts');
    for (const tabId of [ours, ours, theirs]) await debugCall(tabId, 'Runtime.evaluate', {}, undefined);
    // Where the emulation alone draws no frame, a screencast goes with it.
    expect(sent.filter((s) => !s.endsWith('Page.startScreencast'))).toEqual([
      '3 attach', '3 Page.enable', '3 Emulation.setFocusEmulationEnabled', '3 Runtime.evaluate', '3 Runtime.evaluate',
      '4 attach', '4 Page.enable', '4 Runtime.evaluate',
    ]);
  });
});

/** How long an act takes that the worker goes under, and how long Chrome is given to be rid of it. */
const ACT_MS = 3000, GONE_MS = 10_000;
type Shop = Fixture & { readonly made: () => number };
const served = async (): Promise<Shop> => {
  let made = 0;
  const app = await serveApp({ routes: { '/': '<!doctype html><title>Orders</title><h1>Orders</h1><p id="made">none yet</p>' }, apis: { '/order': () => { made += 1; return { status: 200, body: {} }; } } });
  return { ...app, made: () => made };
};
/** Code that goes on after the browser went away under it: its second order comes once the extension is back. */
const ORDER: ActStep = { step: 'code', js: `const made = document.querySelector('#made');
await fetch('/order'); made.textContent = 'one order';
await new Promise((r) => setTimeout(r, ${String(ACT_MS)}));
await fetch('/order'); made.textContent = 'two orders'; return 'all orders are made';` };
const eyes = (): Eyes => {
  const backend = backendFor({ choose: null, profile: null });
  if (backend === null) throw new Error('no backend');
  return { link: () => backend };
};

type OnStand = Parameters<Parameters<typeof onStand<Shop>>[2]>;
const opened = async (chrome: Chrome, url: string): Promise<Page | null> => {
  await chrome.cdp.call('Target.createTarget', { url });
  await untilMs(async () => (await attachTab(chrome, url)) !== null, GONE_MS);
  return attachTab(chrome, url);
};

/** The extension's own page in a normal window, which is then where Briefy's group is. */
const ownPage = (chrome: Chrome): Promise<Page | null> => opened(chrome, `chrome-extension://${chrome.extensionId}/options.html`);

/** The browser's page of extensions, once it can answer: a page just opened is listed before its document is there. */
const extensionsPage = async (chrome: Chrome): Promise<Page> => {
  const page = await opened(chrome, 'chrome://extensions/');
  if (page === null || (await untilMs(async () => (await evaluate(chrome, page, `typeof chrome.developerPrivate?.getExtensionsInfo === 'function'`)) === true, GONE_MS)) === null) throw new Error('the page of extensions did not open');
  return page;
};
/** As in the browser of anyone who loaded the extension from a folder: with this off, a reload turns it off. */
const inDeveloperMode = async (chrome: Chrome): Promise<void> => {
  const isOn = await evaluate(chrome, await extensionsPage(chrome), `chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })
    .then(() => chrome.developerPrivate.getProfileConfiguration()).then((profile) => profile.inDeveloperMode)`);
  expect(isOn).toBe(true);
};
/** What the browser and the link say of an extension that did not come back. */
const unreturned = async (s: OnStand[0], chrome: Chrome): Promise<string> => JSON.stringify({ logged: s.logged, extensions: await evaluate(chrome, await extensionsPage(chrome), `chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true })
  .then((all) => all.map(({ id, state, disableReasons, manifestErrors, runtimeErrors }) => ({ id, state, disableReasons, manifestErrors, runtimeErrors })))`) }, null, 1);

/** What came of each act, or why none was made. */
const toldOf = (did: Result<Acted, string>): readonly (string | undefined)[] => (did.ok ? did.value.receipts.map((r) => ('why' in r ? r.why : r.said)) : [did.error]);

const eventsOf = (did: Result<Acted, string>): readonly ActEvent[] => (did.ok ? did.value.receipts.flatMap((r) => r.events) : []);
/** What is told of the page where only the extension's worker started again, and where the whole extension did. */
const NEWS: Readonly<Record<'grouped' | 'alone', readonly ActEvent[]>> = { alone: [], grouped: [{ kind: 'anew' }] };

/** One more act on the page as the one before it left it. */
const actOn = async (tab: Driven, was: Result<Acted, string>, step: ActStep): Promise<Result<Acted, string>> => (was.ok ? tab.act([step], was.value.look) : was);

/** How the browser and Briefy's own scripts name the document in a tab. */
const namesOf = async (link: Backend, tabId: number): Promise<{ readonly load: string | undefined; readonly document: string | undefined }> => {
  const got = await link.ask({ type: 'snapshot', tabId, filter: 'interactive', whole: true });
  if (!got.ok || got.value.of !== 'snapshot') throw new Error(got.ok ? got.value.of : got.error);
  return { load: got.value.load, document: got.value.document };
};

/** An order is made once while `ends` starts the extension anew under it; the goal's hands go on in its tab. */
const ordered = async ([s, chrome, f]: OnStand, where: 'grouped' | 'alone', ends: (page: Page) => Promise<unknown>, from: () => Promise<Page | null>): Promise<ReturnType<typeof held>> => {
  const page = await from(), url = `${f.origin}/`, link = eyes().link(), tab = await openTab(link, url, { caller: 't1' });
  const look = tab.ok ? await tab.value.look() : tab;
  if (!tab.ok || !look.ok || page === null) throw new Error(`no page or no extension: ${look.ok ? '' : look.error}`);
  expect(await evaluate(chrome, page, `chrome.tabs.query({}).then((tabs) => tabs.filter((t) => t.url === ${JSON.stringify(url)}).map((t) => t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE ? 'alone' : 'grouped'))`)).toEqual([where]);
  const before = await namesOf(link, tab.value.tabId);
  const acting = tab.value.act([ORDER], look.value);
  expect(await untilMs(() => f.made() > 0, GONE_MS)).not.toBeNull();
  await ends(page);
  const did = await acting;
  if (did.ok && did.value.lost !== undefined) throw new Error(`${did.value.lost}\n${await unreturned(s, chrome)}`);
  expect(toldOf(did)).toEqual(['the code returned: all orders are made']);
  expect(did.ok && [did.value.look.where, did.value.look.all.join().includes('two orders')]).toEqual([url, true]);
  expect(f.made()).toBe(2);
  expect(eventsOf(did)).toEqual(NEWS[where]);
  // The debugger is this worker's again: without it no code, key or real press reaches the page.
  const next = await actOn(tab.value, did, { step: 'code', js: 'return document.title' });
  expect(toldOf(next)).toEqual(['the code returned: Orders']);
  // The page stayed; Briefy's scripts in it are new only where the extension itself was loaded again.
  const after = await namesOf(link, tab.value.tabId);
  expect(before.load).toMatch(/\S/u);
  expect([after.load === before.load, after.document === before.document]).toEqual([true, where === 'alone']);
  const again = await actOn(tab.value, next, { step: 'navigate', url });
  expect(again).toMatchObject({ ok: true, value: { receipts: [{ step: { step: 'navigate' } }] } });
  expect([before.load, undefined]).not.toContain((await namesOf(link, tab.value.tabId)).load);
  tab.value.close();
  return held([['the act was made once', true]]);
};

describe('a goal goes on in its tab, and its act is made once', () => {
  const goesOn = async (named: string, one: (at: OnStand) => ReturnType<typeof ordered>): Promise<void> => {
    const groups = await onStand('browser-away', served, (...at) => [[named, () => one(at)]]);
    expect(groups.flatMap((g) => g.samples.map((x) => [x.caseId, x.ok]))).toEqual([[named, true]]);
  };

  // With no normal window open, the tab is in one of its own.
  onHost('when the browser stops the extension’s worker under it', () => goesOn('a worker that is stopped', (at) => ordered(at, 'alone', async ({ targetId }) => {
    await at[1].cdp.call('Target.closeTarget', { targetId });
    // Any news of a tab starts it again, well before its own alarm does.
    await at[1].cdp.call('Target.createTarget', { url: 'about:blank', background: true });
  }, () => attachWorker(at[1]))), 180_000);

  onHost('when the extension is loaded again under it', () => goesOn('an extension that is loaded again', (at) => ordered(at, 'grouped',
    (page) => evaluate(at[1], page, 'setTimeout(() => { chrome.runtime.reload(); }, 0)'), async () => { await inDeveloperMode(at[1]); return ownPage(at[1]); })), 180_000);
});
