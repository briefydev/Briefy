// A page that goes to its next document while an act runs in it or while it is read: the goal goes on in the document
// that came, a read is made again there, and nothing that was sent is sent twice.
import { expect } from 'vitest';
import { err } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { Acted, ActStep, FullLook } from '../drive/hands.js';
import { serveApp, type Fixture } from '../evals/app-fixture.js';
import { attachWorker, onStand, type Cases, type Eyes } from '../evals/browser-stand.js';
import { evaluate } from '../evals/browser-fixture.js';
import { held } from '../evals/kit.js';
import { onOwnChrome } from '../evals/own-stand.js';
import { onHost } from '../workers/jail-fixture.js';
import { UNREAD } from './act.js';
import { openTab, type Driven } from './execute.js';
import { RUNNING } from './page-code.js';
import { stopped, TURN_STOPPED } from './read.js';

/** A frame whose document is long in coming holds a read of the page up for up to a second: the page leaves in it. */
const HELD_MS = 3000, LEAVES_MS = 400;
const page = (visit: number, dead: string): string => `<!doctype html><title>Shop</title><main><h1>Visit ${String(visit)}</h1><button id="next">Next</button> <button id="later">Later</button> <button id="ask">Ask</button> <button id="reload">Reload</button> <button id="drop">Drop</button> <a href="${dead}">Dead</a><iframe id="inner" src="/inner" title="Inner"></iframe></main><script>
const leave = (how) => { const f = document.createElement('iframe'); f.src = '/held'; document.body.append(f); setTimeout(how, ${String(LEAVES_MS)}); };
document.querySelector('#ask').addEventListener('click', () => { setTimeout(() => { if (!confirm('Delete it?')) document.querySelector('h1').textContent = 'Kept'; }, ${String(LEAVES_MS)}); });
document.querySelector('#next').addEventListener('click', () => { location.href = '/next'; });
document.querySelector('#later').addEventListener('click', () => { leave(() => { location.href = '/next'; }); });
document.querySelector('#reload').addEventListener('click', () => { leave(() => { location.reload(); }); });
document.querySelector('#drop').addEventListener('click', () => { leave(() => { document.querySelector('#inner').remove(); }); });
</script>`;

type Shop = Fixture & { readonly visits: () => number; readonly arrivals: () => number; /** An address nobody answers at. */ readonly dead: string };
const served = async (): Promise<Shop> => {
  let visits = 0, arrivals = 0;
  const closed = await serveApp({ routes: {}, apis: {} }), dead = `${closed.origin}/`;
  await closed.close();
  const app = await serveApp({
    routes: { '/': () => { visits += 1; return page(visits, dead); }, '/inner': () => '<!doctype html><button>Within</button>', '/next': () => { arrivals += 1; return '<!doctype html><title>Next</title><h1>Arrived</h1>'; } },
    apis: { '/held': { ms: HELD_MS, body: {} } },
  });
  return { ...app, visits: () => visits, arrivals: () => arrivals, dead };
};

const seen = async (tab: Driven): Promise<FullLook> => { const l = await tab.look(); if (!l.ok) throw new Error(l.error); return l.value; };
const refOf = (look: FullLook, name: string): string => look.kept.refs.find((r) => r.name === name)?.ref ?? '';
const linesOf = (look: FullLook): string => look.kept.lines.join('\n');
const made = async (tab: Driven, does: (look: FullLook) => ActStep): Promise<Acted> => {
  const basis = await seen(tab), did = await tab.act([does(basis)], basis);
  if (!did.ok) throw new Error(did.error);
  return did.value;
};

/** A press after which the page leaves during the read that follows: the document that came is what is read, served once. */
const leftUnder = async (tab: Driven, name: string, { served, shows, times = 1 }: { readonly served: () => number; readonly shows: (served: number) => string; readonly times?: number }): Promise<void> => {
  const look = await seen(tab), before = served(), ran = await tab.run([{ step: 'click', ref: refOf(look, name) }], look);
  expect(ran).toMatchObject({ ok: true, value: { error: '' } });
  expect(linesOf(await seen(tab))).toContain(shows(before + 1));
  expect(served() - before).toBe(times);
};

/** Code that adds a button once `wait` lets it go on, and returns how many buttons there are. */
const addingAfter = (wait: string): string => `await new Promise((r) => { ${wait} }); document.querySelector("h1").after(Object.assign(document.createElement("button"), { textContent: "Added" })); return document.querySelectorAll("button").length;`;
const adding = (ms: number): string => addingAfter(`setTimeout(r, ${String(ms)});`);
/** Where code held by the test keeps what lets it go on. */
const RELEASE = '__releasedByTest';
const addedIn = (look: FullLook): number => look.all.filter((l) => l.includes('"Added"')).length;

/** `ends`: whether the browser lets Briefy end what runs in a page; elsewhere the tab of a frozen one is closed. */
/** Chrome can go on with a program after its tab is closed, and put a later page of the site into the same process: these have a browser of their own. */
const FROZEN = ['code that never lets go of the page', 'code that keeps the page after a wait', 'code of a stopped goal that never lets go'];
const LEAVING = [
  'code that goes to another page', 'code whose answer was lost', 'code of a stopped goal, for the next goal in its tab', 'a dialog in a tab the user looks at', 'a click that goes to another page',
  'a page that leaves as it is read after a click', 'a page that loads itself again as it is read', 'a frame that is removed as the page is read', 'an address that cannot be reached', 'a tab that is closed', 'a tab whose page asks before it is left',
];
/** A close after Briefy let go of the tab, so no debugger of its own is on: the extension's alone. */
const LET_GO = ['a tab whose page asks before it is left, closed once Briefy let go of it'];
const casesWhere = ({ ends, names }: { readonly ends: boolean; readonly names: readonly string[] }): Cases<Eyes, Shop> => (s, chrome, f) => {
  const opened = async (does: (tab: Driven) => Promise<void>): Promise<ReturnType<typeof held>> => {
    const tab = await openTab(s.link(), `${f.origin}/`);
    if (!tab.ok) throw new Error(tab.error);
    try { await does(tab.value); } finally { tab.value.close(); }
    return held([['the page left', true]]);
  };
  /** Tabs of one caller whose next answer from code is lost once `loses` was called, the program itself gone out. */
  /** `told`: called as each wait is told, after it is kept in `waited`. */
  const cutOff = async (does: (o: { readonly open: (path: string, signal: AbortSignal, show?: boolean) => Promise<Driven>; readonly loses: (then?: () => void) => void; readonly waited: readonly string[]; readonly told: (then: (said: string) => void) => void }) => Promise<void>): Promise<ReturnType<typeof held>> => {
    const link = s.link(), tabs: Driven[] = [], waited: string[] = [];
    let losing: (() => void) | null = null, onTold: (said: string) => void = () => undefined;
    const open = async (path: string, signal: AbortSignal, show = false): Promise<Driven> => {
      const tab = await openTab({ ...link, ask: (call, o) => {
        const got = link.ask(call, o), then = losing;
        if (then === null || call.type !== 'cdp' || call.params?.['awaitPromise'] !== true) return got;
        losing = null;
        then();
        // A stop lets go of an answer that is still to come.
        return stopped(signal) ? got : Promise.resolve(err('the answer was lost'));
      } }, `${f.origin}${path}`, { caller: 'cut-off', signal, show, waiting: (said) => { waited.push(said); onTold(said); } });
      if (!tab.ok) throw new Error(tab.error);
      tabs.push(tab.value);
      return tab.value;
    };
    // The debugger is on the tab before an answer is lost.
    const first = async (path: string, signal: AbortSignal, show = false): Promise<Driven> => { const tab = await open(path, signal, show); if (tabs.length === 1 && !show) await made(tab, () => ({ step: 'code', js: 'return 1' })); return tab; };
    try { await does({ open: first, waited, loses: (then = () => undefined) => { losing = then; }, told: (then) => { onTold = then; } }); } finally { for (const tab of tabs) tab.close(); }
    return held([['the code ran once', true]]);
  };
  /** The goal goes on in the page where that can be freed, and the next goal has one that works. */
  const frozenBy = (js: string): ReturnType<typeof cutOff> => cutOff(async ({ open }) => {
    const signal = new AbortController().signal, tab = await open('/', signal), did = await made(tab, () => ({ step: 'code', js }));
    const [code] = did.receipts;
    // What it did before it was ended is not known: it is never told as nothing.
    expect(code?.outcome).toBe('unknown');
    expect(ends && code !== undefined && 'why' in code ? code.why : did.lost).toContain(ends ? 'what ran in it was ended' : 'its tab was closed');
    expect([did.lost === undefined, did.look.where, tab.code.runs()]).toEqual([ends, `${f.origin}/`, false]);
    expect(linesOf(await seen(await open('/next', signal)))).toContain('Arrived');
  });
  /** A page that asks whether to leave it, used for real so that the browser does ask. */
  const asksBeforeLeaving = async (tab: Driven): Promise<void> => {
    await made(tab, () => ({ step: 'code', js: `addEventListener('beforeunload', (e) => { e.preventDefault(); }); ${adding(0)}` }));
    await made(tab, (look) => ({ step: 'click', ref: refOf(look, 'Added') }));
    // A browser asks only where the page was really used.
    const used = await made(tab, () => ({ step: 'code', js: 'return navigator.userActivation.hasBeenActive' }));
    expect(used.receipts).toMatchObject([{ said: 'the code returned: true' }]);
  };
  const shut = async (tab: Driven): Promise<void> => {
    expect(await s.link().ask({ type: 'close', tabId: tab.tabId })).toMatchObject({ ok: true, value: { of: 'closed' } });
    expect((await tab.look()).ok).toBe(false);
  };
  const arrival = { kind: 'page', url: `${f.origin}/next` };
  const all: ReturnType<Cases<Eyes, Shop>> = [
    ['code that goes to another page', () => opened(async (tab) => {
      const before = f.arrivals(), did = await made(tab, () => ({ step: 'code', js: 'location.href = "/next"; await new Promise(() => undefined);' }));
      expect(did.receipts).toMatchObject([{ outcome: 'unknown', events: [arrival] }]);
      expect(did.receipts[0]).toHaveProperty('why', expect.stringContaining('the page left while it ran'));
      expect([did.lost, did.page.full, did.look.where]).toEqual([undefined, true, `${f.origin}/next`]);
      expect(did.page.lines.join('\n')).toContain('Arrived');
      expect(f.arrivals() - before).toBe(1);
    })],
    ['code whose answer was lost', () => cutOff(async ({ open, loses }) => {
      const tab = await open('/', new AbortController().signal), before = addedIn(await seen(tab));
      loses();
      const did = await made(tab, () => ({ step: 'code', js: adding(LEAVES_MS) }));
      expect(did.receipts.map((r) => [r.outcome, /^the code returned: \d+$/u.test(r.said ?? '')])).toEqual([['changed', true]]);
      expect([before, addedIn(did.look)]).toEqual([0, 1]);
    })],
    ['code of a stopped goal, for the next goal in its tab', () => cutOff(async ({ open, loses, waited, told }) => {
      const stop = new AbortController(), first = await open('/#one', stop.signal), basis = await seen(first);
      loses(() => { stop.abort(); });
      expect(await first.act([{ step: 'code', js: addingAfter(`globalThis.${RELEASE} = r;`) }], basis)).toMatchObject({ ok: true, value: { receipts: [{ outcome: 'unknown' }], lost: TURN_STOPPED } });
      expect([first.code.runs(), waited]).toEqual([true, []]);
      // The code goes on only once the next goal was told that it waits: no clock decides which comes first.
      const released: Promise<unknown>[] = [];
      told((said) => { if (said === RUNNING) released.push(s.link().ask({ type: 'cdp', tabId: first.tabId, method: 'Runtime.evaluate', params: { expression: `globalThis.${RELEASE}()` } })); });
      const next = await open('/#two', new AbortController().signal);
      expect(await Promise.all(released)).toMatchObject([{ ok: true }]);
      expect(next.left).toMatch(/^code that an earlier goal ran in this page has ended since: the code returned: \d+$/u);
      expect(waited).toEqual([RUNNING]);
      expect(addedIn(await seen(next))).toBe(addedIn(basis) + 1);
      const other = await open('/next', new AbortController().signal);
      expect(other.left).toBeUndefined();
    })],
    ['code that never lets go of the page', () => frozenBy('for (;;) {}')],
    ['code that keeps the page after a wait', () => frozenBy('await new Promise((r) => setTimeout(r, 100)); for (;;) {}')],
    ['code of a stopped goal that never lets go', () => cutOff(async ({ open }) => {
      const stop = new AbortController(), tab = await open('/', stop.signal), basis = await seen(tab);
      setTimeout(() => { stop.abort(); }, LEAVES_MS);
      await tab.act([{ step: 'code', js: 'for (;;) {}' }], basis);
      expect(linesOf(await seen(await open('/next', new AbortController().signal)))).toContain('Arrived');
    })],
    ['a dialog in a tab the user looks at', () => cutOff(async ({ open }) => {
      const tab = await open('/', new AbortController().signal, true), look = await seen(tab);
      expect(await tab.run([{ step: 'click', ref: refOf(look, 'Ask') }], look)).toMatchObject({ ok: true, value: { error: '' } });
      await sleep(LEAVES_MS * 2);
      expect([linesOf(await seen(tab)).includes('Kept'), tab.tabId]).toEqual([true, look.kept.tabId]);
    })],
    ['a click that goes to another page', () => opened(async (tab) => {
      const before = f.arrivals(), did = await made(tab, (look) => ({ step: 'click', ref: refOf(look, 'Next') }));
      expect([did.receipts.map((r) => [r.outcome, r.events]), did.lost]).toEqual([[['changed', [arrival]]], undefined]);
      expect([did.page.lines.join().includes('Arrived'), f.arrivals() - before]).toEqual([true, 1]);
    })],
    ['a page that leaves as it is read after a click', () => opened((tab) => leftUnder(tab, 'Later', { served: f.arrivals, shows: () => 'Arrived' }))],
    ['a page that loads itself again as it is read', () => opened((tab) => leftUnder(tab, 'Reload', { served: f.visits, shows: (visits) => `Visit ${String(visits)}` }))],
    ['a frame that is removed as the page is read', () => opened(async (tab) => {
      expect(linesOf(await seen(tab))).toContain('Within');
      await leftUnder(tab, 'Drop', { served: f.visits, shows: () => 'Visit', times: 0 });
      expect(linesOf(await seen(tab))).not.toContain('Within');
    })],
    ['an address that cannot be reached', () => opened(async (tab) => {
      const did = await made(tab, (look) => ({ step: 'click', ref: refOf(look, 'Dead'), gone: 'Dead' })), before = f.arrivals();
      expect(did.receipts).toMatchObject([{ outcome: 'changed', events: [{ kind: 'page', url: f.dead }] }]);
      expect([did.lost, did.look.unread, did.look.where]).toEqual([undefined, true, f.dead]);
      expect(did.page.lines.join()).toContain('ERR_CONNECTION_REFUSED');
      const on = await tab.act([{ step: 'keys', text: 'Enter' }], did.look), away = await tab.act([{ step: 'navigate', url: `${f.origin}/next` }], did.look);
      expect(on).toMatchObject({ ok: true, value: { receipts: [{ outcome: 'failed', why: UNREAD }] } });
      expect(away).toMatchObject({ ok: true, value: { receipts: [{ outcome: 'changed', events: [arrival] }] } });
      expect(f.arrivals() - before).toBe(1);
    })],
    ['a tab that is closed', () => opened(async (tab) => {
      await seen(tab);
      await shut(tab);
    })],
    ['a tab whose page asks before it is left', () => opened(async (tab) => {
      await asksBeforeLeaving(tab);
      await shut(tab);
    })],
    ['a tab whose page asks before it is left, closed once Briefy let go of it', () => opened(async (tab) => {
      await asksBeforeLeaving(tab);
      const asked: string[] = [], off = s.link().onFact((tabId, fact) => { if (tabId === tab.tabId && fact.kind === 'dialog' && fact.data.answer !== undefined) asked.push(`${fact.data.kind ?? ''} ${fact.data.answer}`); });
      await s.link().ask({ type: 'press', tabId: tab.tabId });
      // The attach a burst keeps for a while is dropped the way closing the bar by hand drops it, with no clock to wait on.
      const worker = await attachWorker(chrome);
      if (worker === null) throw new Error('the extension has no worker to ask');
      await evaluate(chrome, worker, `chrome.debugger.detach({ tabId: ${String(tab.tabId)} }).then(() => true, () => true)`);
      try { await shut(tab); } finally { off(); }
      // The page's own question was asked and answered once, so the close did not pass for want of one.
      expect(asked).toEqual(['beforeunload accept']);
    })],
  ];
  return all.filter(([name]) => names.includes(name));
};

onHost.each([
  { what: 'a page that leaves while it is worked in or read is gone on with in the one that came', names: LEAVING },
  { what: 'a page that code keeps busy does not hold up the goal or the next one', names: FROZEN },
].flatMap((group) => [
  { ...group, backend: 'the extension', run: () => onStand('page-left', served, casesWhere({ ends: false, names: group.names })) },
  { ...group, backend: 'Briefy\'s own window', run: () => onOwnChrome('page-left', served, casesWhere({ ends: true, names: group.names })) },
]).concat([{ what: 'a tab of Briefy\'s that its page asks about is closed with no debugger left on', names: LET_GO, backend: 'the extension', run: () => onStand('page-left', served, casesWhere({ ends: false, names: LET_GO })) }]))('$what, in $backend', async ({ names, run }) => {
  const groups = await run();
  expect(groups.flatMap((g) => g.samples.map((x) => [x.caseId, x.ok]))).toEqual(names.map((name) => [name, true]));
}, 600_000);
