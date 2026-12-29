// A browser whose extension goes away under a goal: what is only looked at is asked again once it is back, what may have
// changed something is not, and nothing meant for its tab reaches another tab or browser.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserLink } from '../clients/browser.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import type { ActStep } from '../drive/hands.js';
import { serveApp, type Fixture } from '../evals/app-fixture.js';
import { evaluate } from '../evals/browser-fixture.js';
import { attachWorker, onStand, untilMs, type Cases, type Eyes } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';
import { backendFor, startBackends, type Backend, type Caller } from './backend.js';
import { chromeIn, linkIn } from './backend-fixture.js';
import { openTab } from './execute.js';
import { workedIn, workOver } from './link-version.js';
import type { Connection } from './older.js';
import type { Answer, Asked } from './protocol.js';

const TAB = 7, URL_ = 'https://app.example/';
const CUT: Result<Answer, string> = err('the browser went away — the extension closed the socket');
const PAGE: Answer = { of: 'snapshot', refs: [], text: '', more: 0, document: 'one', url: URL_ };
const LOOK: Asked = { type: 'snapshot', tabId: TAB, filter: 'interactive', whole: true };
const PRESS: Asked = { type: 'run', tabId: TAB, steps: [{ step: 'click', ref: 'e1' }] };
const answerTo = (call: Asked): Answer => (call.type === 'navigate' ? { of: 'navigate', tabId: TAB, url: URL_ } : call.type === 'run' ? { of: 'run', done: 1, error: '', facts: [] } : PAGE);

type Away = { readonly backend: Backend; readonly asked: string[]; readonly said: string[]; readonly go: (next?: string) => void; readonly come: (o?: { readonly ours?: readonly number[] }) => void; /** What happens as a call goes out, in place of its answer. */ readonly during: (call: Asked['type'], does: () => void) => void };
/** Brave with a goal's tab open in it, and what a caller's calls came to: by the browser that heard each. */
const away = async (caller: Partial<Caller> = {}, backMs?: number): Promise<Away> => {
  const asked: string[] = [], said: string[] = [], cuts = new Map<Asked['type'], () => void>();
  const at = (browser: string, ours: readonly number[]): Connection => ({ browser, started: undefined, acts: true, ours });
  let live: Connection[] = [at('Brave', [])];
  const link: BrowserLink = {
    ...linkIn('connected', []),
    connection: () => live[0] ?? null,
    browsers: () => live.map((c) => c.browser),
    drive: (name) => { live = [...live.filter((c) => c.browser === name), ...live.filter((c) => c.browser !== name)]; return live[0]?.browser === name; },
    status: () => ({ ...linkIn(live.length === 0 ? 'disconnected' : 'connected', []).status() }),
    ask: (call) => {
      asked.push(`${live[0]?.browser ?? 'nobody'}: ${call.type}`);
      const cut = cuts.get(call.type);
      cuts.delete(call.type);
      cut?.();
      return Promise.resolve(cut === undefined ? ok(answerTo(call)) : CUT);
    },
  };
  startBackends({ extension: () => link, own: chromeIn('own window', asked), door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve(), ...(backMs === undefined ? {} : { backMs }) });
  const backend = backendFor({ choose: null, profile: null, waiting: (line) => { said.push(line); }, ...caller });
  if (backend === null) throw new Error('no backend');
  expect((await backend.ask({ type: 'navigate', url: URL_, caller: 't1' })).ok).toBe(true);
  asked.length = 0;
  return {
    backend, asked, said, during: (call, does) => { cuts.set(call, does); },
    go: (next) => { live = next === undefined ? [] : [at(next, [])]; },
    come: ({ ours = [TAB] } = {}) => { live = [...live, at('Brave', ours)]; },
  };
};

describe('a browser that goes away under a goal', () => {
  afterEach(() => { for (const { tabId } of workedIn()) workOver(tabId); });

  it('is waited for by a look that was cut off, which is asked once more, and the wait is said', async () => {
    const a = await away();
    a.during('snapshot', () => { a.go(); setTimeout(a.come, 0); });
    expect(await a.backend.ask(LOOK)).toEqual(ok(PAGE));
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

  it('ends the wait where it stays away, once for all calls, and no window of Briefy’s own is opened', async () => {
    const a = await away({}, 1);
    a.go();
    for (const call of [LOOK, LOOK, PRESS]) await a.backend.ask(call);
    expect(await a.backend.ask(LOOK)).toEqual(err('browser: Brave did not come back within 0.001 s'));
    expect([a.asked, a.said]).toEqual([[], ['waiting for Brave to come back']]);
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
    a.come({ ours: [TAB + 1] });
    expect(await a.backend.ask(LOOK)).toEqual(err('browser: Brave came back, but its tab is no longer known as one of Briefy\'s'));
    expect(a.asked).toEqual([]);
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

/** The extension's tabs, typed by its own project (`extension/tsconfig.json`). */
type Tabs = { readonly isMine: (tabId: number) => boolean; readonly tabFor: (caller: string) => Promise<number>; readonly adoptTabs: () => Promise<void>; readonly keepFor: (inUse: readonly { readonly tabId: number; readonly caller: string }[]) => void };
describe('the extension after its worker started anew', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  /** A browser with these tabs open: some in Briefy's group, and what was kept of an earlier worker's. */
  const started = async (o: { readonly open: readonly number[]; readonly grouped: readonly number[]; readonly kept: readonly number[] }): Promise<Tabs> => {
    const tabs = (ids: readonly number[]): readonly { readonly id: number }[] => ids.map((id) => ({ id }));
    vi.resetModules();
    vi.stubGlobal('chrome', {
      storage: { session: { get: () => Promise.resolve({ ours: o.kept }), set: () => Promise.resolve() } },
      tabGroups: { query: () => Promise.resolve([{ id: 1 }]) },
      tabs: { query: () => Promise.resolve(tabs(o.grouped)), get: (id: number) => (o.open.includes(id) ? Promise.resolve({ id }) : Promise.reject(new Error('no tab'))) },
    });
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
    const [alone, gone, theirs] = [3, 4, 5], tabs = await started({ open: [alone, theirs], grouped: [], kept: [alone, gone] });
    expect([alone, gone, theirs].map((id) => tabs.isMine(id))).toEqual([true, false, false]);
    tabs.keepFor([{ tabId: alone, caller: 't1' }, { tabId: theirs, caller: 't2' }]);
    expect(await tabs.tabFor('t1')).toBe(alone);
  });

  it('gives a tab that was taken out of its group to no new caller', async () => {
    const [taken, free] = [3, 4], tabs = await started({ open: [taken, free], grouped: [free], kept: [taken, free] });
    expect(await tabs.tabFor('t2')).toBe(free);
  });
});

/** How long an act takes that the worker goes under, and how long Chrome is given to be rid of it. */
const ACT_MS = 2000, GONE_MS = 10_000;
type Shop = Fixture & { readonly made: () => number };
const served = async (): Promise<Shop> => {
  let made = 0;
  const app = await serveApp({ routes: { '/': '<!doctype html><title>Orders</title><h1>Orders</h1><p id="made">none yet</p>' }, apis: { '/order': () => { made += 1; return { status: 200, body: {} }; } } });
  return { ...app, made: () => made };
};
const ORDER: ActStep = { step: 'code', js: `await fetch('/order'); document.querySelector('#made').textContent = 'one order'; await new Promise((r) => setTimeout(r, ${String(ACT_MS)}));` };
const eyes = (): Eyes => {
  const backend = backendFor({ choose: null, profile: null });
  if (backend === null) throw new Error('no backend');
  return { link: () => backend };
};

const cases: Cases<unknown, Shop> = (_s, chrome, f) => {
  /** An order is made once while `ends` takes the extension's worker away under it; the goal's hands go on in its tab. */
  const ordered = async (where: 'grouped' | 'alone', ends: (worker: NonNullable<Awaited<ReturnType<typeof attachWorker>>>) => Promise<unknown>): Promise<ReturnType<typeof held>> => {
    const url = `${f.origin}/?${where}`, tab = await openTab(eyes().link(), url, { caller: where }), before = f.made();
    if (!tab.ok) throw new Error(tab.error);
    const look = await tab.value.look(), worker = await attachWorker(chrome);
    if (!look.ok || worker === null) throw new Error('no page or no worker');
    expect(await evaluate(chrome, worker, `chrome.tabs.query({}).then((tabs) => tabs.filter((t) => t.url === ${JSON.stringify(url)}).map((t) => t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE ? 'alone' : 'grouped'))`)).toEqual([where]);
    const acting = tab.value.act([ORDER], look.value);
    expect(await untilMs(() => f.made() > before, GONE_MS)).not.toBeNull();
    await ends(worker);
    const did = await acting;
    expect(did).toMatchObject({ ok: true, value: { receipts: [{ outcome: 'unknown' }] } });
    expect(did.ok && [did.value.lost, did.value.look.where, did.value.look.all.join().includes('one order')]).toEqual([undefined, url, true]);
    expect(f.made() - before).toBe(1);
    tab.value.close();
    return held([['the act was made once', true]]);
  };
  return [
    // With no normal window open, the tab is in one of its own.
    ['a worker that is stopped', () => ordered('alone', async ({ targetId }) => {
      await chrome.cdp.call('Target.closeTarget', { targetId });
      // Any news of a tab starts it again, well before its own alarm does.
      await chrome.cdp.call('Target.createTarget', { url: 'about:blank', background: true });
    })],
    // Beside the window the case before left open, it is in the group.
    ['an extension that is loaded again', () => ordered('grouped', ({ sessionId }) => chrome.cdp.call('Runtime.evaluate', { expression: 'chrome.runtime.reload()' }, sessionId).catch(() => undefined))],
  ];
};

onHost('a goal goes on in its tab when the extension starts anew under an act, which is made once', async () => {
  const groups = await onStand('browser-away', served, cases);
  expect(groups.flatMap((g) => g.samples.map((x) => [x.caseId, x.ok]))).toEqual([['a worker that is stopped', true], ['an extension that is loaded again', true]]);
}, 180_000);
