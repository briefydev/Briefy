// A page that goes to its next document while an act runs in it or while it is read: the goal goes on in the document
// that came, a read is made again there, and nothing that was sent is sent twice.
import { expect } from 'vitest';
import { err } from '../core/result.js';
import type { Acted, ActStep, FullLook } from '../drive/hands.js';
import { serveApp, type Fixture } from '../evals/app-fixture.js';
import { onStand, type Cases, type Eyes } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onOwnChrome } from '../evals/own-stand.js';
import { onHost } from '../workers/jail-fixture.js';
import { UNREAD } from './act.js';
import { openTab, type Driven } from './execute.js';
import { RUNNING } from './page-code.js';
import { stopped, TURN_STOPPED } from './read.js';

/** A frame whose document is long in coming holds a read of the page up for up to a second: the page leaves in it. */
const HELD_MS = 3000, LEAVES_MS = 400;
const page = (visit: number, dead: string): string => `<!doctype html><title>Shop</title><main><h1>Visit ${String(visit)}</h1><button id="next">Next</button> <button id="later">Later</button> <button id="reload">Reload</button> <button id="drop">Drop</button> <a href="${dead}">Dead</a><iframe id="inner" src="/inner" title="Inner"></iframe></main><script>
const leave = (how) => { const f = document.createElement('iframe'); f.src = '/held'; document.body.append(f); setTimeout(how, ${String(LEAVES_MS)}); };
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

const adding = (ms: number): string => `await new Promise((r) => setTimeout(r, ${String(ms)})); document.querySelector("h1").after(Object.assign(document.createElement("button"), { textContent: "Added" })); return document.querySelectorAll("button").length;`;
const addedIn = (look: FullLook): number => look.all.filter((l) => l.includes('"Added"')).length;

const cases: Cases<Eyes, Shop> = (s, _chrome, f) => {
  const opened = async (does: (tab: Driven) => Promise<void>): Promise<ReturnType<typeof held>> => {
    const tab = await openTab(s.link(), `${f.origin}/`);
    if (!tab.ok) throw new Error(tab.error);
    try { await does(tab.value); } finally { tab.value.close(); }
    return held([['the page left', true]]);
  };
  /** Tabs of one caller whose next answer from code is lost once `loses` was called, the program itself gone out. */
  const cutOff = async (does: (o: { readonly open: (path: string, signal: AbortSignal) => Promise<Driven>; readonly loses: (then?: () => void) => void; readonly waited: readonly string[] }) => Promise<void>): Promise<ReturnType<typeof held>> => {
    const link = s.link(), tabs: Driven[] = [], waited: string[] = [];
    let losing: (() => void) | null = null;
    const open = async (path: string, signal: AbortSignal): Promise<Driven> => {
      const tab = await openTab({ ...link, ask: (call, o) => {
        const got = link.ask(call, o), then = losing;
        if (then === null || call.type !== 'cdp' || call.params?.['awaitPromise'] !== true) return got;
        losing = null;
        then();
        // A stop lets go of an answer that is still to come.
        return stopped(signal) ? got : Promise.resolve(err('the answer was lost'));
      } }, `${f.origin}${path}`, { caller: 'cut-off', signal, waiting: (said) => { waited.push(said); } });
      if (!tab.ok) throw new Error(tab.error);
      tabs.push(tab.value);
      return tab.value;
    };
    // The debugger is on the tab before an answer is lost.
    const first = async (path: string, signal: AbortSignal): Promise<Driven> => { const tab = await open(path, signal); if (tabs.length === 1) await made(tab, () => ({ step: 'code', js: 'return 1' })); return tab; };
    try { await does({ open: first, waited, loses: (then = () => undefined) => { losing = then; } }); } finally { for (const tab of tabs) tab.close(); }
    return held([['the code ran once', true]]);
  };
  const arrival = { kind: 'page', url: `${f.origin}/next` };
  return [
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
    ['code of a stopped goal, for the next goal in its tab', () => cutOff(async ({ open, loses, waited }) => {
      const stop = new AbortController(), first = await open('/#one', stop.signal), basis = await seen(first);
      loses(() => { stop.abort(); });
      expect(await first.act([{ step: 'code', js: adding(HELD_MS) }], basis)).toMatchObject({ ok: true, value: { receipts: [{ outcome: 'unknown' }], lost: TURN_STOPPED } });
      expect([first.code.runs(), waited]).toEqual([true, []]);
      const next = await open('/#two', new AbortController().signal);
      expect(next.left).toMatch(/^code that an earlier goal ran in this page has ended since: the code returned: \d+$/u);
      expect(waited).toEqual([RUNNING]);
      expect(addedIn(await seen(next))).toBe(addedIn(basis) + 1);
      const other = await open('/next', new AbortController().signal);
      expect(other.left).toBeUndefined();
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
      expect(await s.link().ask({ type: 'close', tabId: tab.tabId })).toMatchObject({ ok: true, value: { of: 'closed' } });
      expect((await tab.look()).ok).toBe(false);
    })],
  ];
};

onHost.each([
  { backend: 'the extension', run: () => onStand('page-left', served, cases) },
  { backend: 'Briefy\'s own window', run: () => onOwnChrome('page-left', served, cases) },
])('a page that leaves while it is worked in or read is gone on with in the one that came, in $backend', async ({ run }) => {
  const groups = await run();
  expect(groups.flatMap((g) => g.samples.map((x) => [x.caseId, x.ok]))).toEqual([
    ['code that goes to another page', true], ['code whose answer was lost', true], ['code of a stopped goal, for the next goal in its tab', true], ['a click that goes to another page', true], ['a page that leaves as it is read after a click', true],
    ['a page that loads itself again as it is read', true], ['a frame that is removed as the page is read', true],
    ['an address that cannot be reached', true], ['a tab that is closed', true],
  ]);
}, 180_000);
