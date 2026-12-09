// E147's cases (2026-09-24, the owner: "a Briefy group in the browser — smooth and extremely performant"): Briefy's
// tabs live in one collapsed group, "Briefy", in the window the person works in — no window of their own, nothing
// the person is on taken from them, a caller's tab reused, the group gone with its last tab; a tab that must be
// sized is moved out first, so the person's window is never sized; a goal they asked to watch opens the group on
// its tab; and a goal in the group's background tab runs as fast as one in a tab in front.
import { z } from 'zod';
import { readPage } from '../../browser/read.js';
import { createFlows } from '../../drive/flows.js';
import type { Fixture } from '../app-fixture.js';
import { goalRig, inWorker, type Eyes } from '../browser-stand.js';
import type { Chrome } from '../browser-fixture.js';
import { all, asOutcome, held, summarize, write, type Checks } from '../kit.js';
import { listFlow } from '../list-app.js';

type Case = Checks & { readonly ok: boolean };
/** The person's window as the worker reads it: how many windows, which tab is in front, its size. */
const front = z.object({ windows: z.number(), frontId: z.number(), w: z.number(), h: z.number(), id: z.number().optional() });
/** A tab of Briefy's as the worker reads it: its group — named, folded, how many tabs — and its window's front. */
const tabSeen = front.extend({ group: z.number(), title: z.string(), collapsed: z.boolean(), tabs: z.number(), active: z.boolean() });
type Front = z.infer<typeof front>;
type Seen = z.infer<typeof tabSeen>;
const NONE: Seen = { windows: -1, frontId: -1, w: 0, h: 0, group: -1, title: '', collapsed: false, tabs: 0, active: false };
const TWO = 2;
const SAID_CHARS = 200;

const RUNS = 3;
/** The background tab may be this much slower than a tab in front before the gate says so: under load the two
 *  runs differ by noise alone. */
const SLACK = 1.5;
const SLACK_MS = 250;

/** The tab on `url` as the worker sees it: its group, the window's front tab and size, how many windows there are. */
const seen = async (chrome: Chrome, url: string): Promise<Seen> => {
  const got = await inWorker(chrome, `(async () => { const ts = await chrome.tabs.query({}); const t = ts.find((x) => x.url === ${JSON.stringify(url)}); if (t === undefined) return null; const g = t.groupId === -1 ? null : await chrome.tabGroups.get(t.groupId); const w = await chrome.windows.get(t.windowId); const front = ts.find((x) => x.windowId === t.windowId && x.active); const all = await chrome.windows.getAll({ windowTypes: ['normal'] }); return { windows: all.length, group: t.groupId, title: g?.title ?? '', collapsed: g?.collapsed ?? false, tabs: ts.filter((x) => x.groupId === t.groupId && t.groupId !== -1).length, active: t.active, frontId: front?.id ?? -1, w: w.width ?? 0, h: w.height ?? 0 }; })()`);
  const parsed = tabSeen.safeParse(got);
  return parsed.success ? parsed.data : NONE;
};

/** The person's window before Briefy does anything: how many windows, which tab is in front, its size — read again
 *  later by its id, never as the last focused: on Linux a window Briefy made unfocused is the last focused (CI). */
const before = async (chrome: Chrome, windowId?: number): Promise<Front> => {
  const which = windowId === undefined ? `chrome.windows.getLastFocused({ windowTypes: ['normal'] })` : `chrome.windows.get(${String(windowId)})`;
  const got = await inWorker(chrome, `(async () => { const w = await ${which}; const front = (await chrome.tabs.query({ windowId: w.id, active: true }))[0]; const all = await chrome.windows.getAll({ windowTypes: ['normal'] }); return { windows: all.length, frontId: front?.id ?? -1, w: w.width ?? 0, h: w.height ?? 0, id: w.id }; })()`);
  const parsed = front.safeParse(got);
  return parsed.success ? parsed.data : { windows: -1, frontId: -1, w: 0, h: 0 };
};

const read = (s: Eyes, url: string, caller: string): Promise<unknown> => readPage(s.link(), url, { caller });

/** Two callers in one collapsed "Briefy" group in the person's window, their front tab untouched, no window made,
 *  a caller's tab reused, the group gone with its last tab. */
const grouped = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const start = await before(chrome);
  const a = `${f.origin}/list?for=a`;
  const b = `${f.origin}/list?for=b`;
  const readA = await read(s, a, 'e147-a');
  await read(s, b, 'e147-b');
  const first = await seen(chrome, a);
  const second = await seen(chrome, b);
  await read(s, a, 'e147-a');
  const again = await seen(chrome, a);
  await s.link().ask({ type: 'close', caller: 'e147-b' });
  const one = await seen(chrome, a);
  await s.link().ask({ type: 'close', caller: 'e147-a' });
  const gone = await inWorker(chrome, `chrome.tabGroups.query({ title: 'Briefy' }).then((g) => g.length)`);
  // What the browser said, where a case reads nothing back: a build without tab groups, or a read that failed (CI, Linux).
  const said = `read: ${JSON.stringify(readA).slice(0, SAID_CHARS)} · tab groups: ${String(await inWorker(chrome, 'typeof chrome.tabGroups'))}`;
  return held([...firstTab(start, first, said), ...lifeOf({ first, second, again, one, gone })]);
};

/** The first tab: in a folded group named Briefy, in the background of the person's window, no window made. */
const firstTab = (start: Front, first: Seen, said: string): readonly (readonly [string, boolean])[] => [
  [`the tab is in a group named Briefy, folded: ${JSON.stringify(first)} · ${said}`, all([first.title === 'Briefy', first.collapsed, !first.active])],
  [`no window was made for it: ${String(start.windows)} → ${String(first.windows)}`, first.windows === start.windows],
  [`the tab the person was on is still in front: ${String(start.frontId)} → ${String(first.frontId)}`, first.frontId === start.frontId],
];

/** The group over the callers' lives: joined, kept, taken, gone. */
const lifeOf = (g: { readonly first: Seen; readonly second: Seen; readonly again: Seen; readonly one: Seen; readonly gone: unknown }): readonly (readonly [string, boolean])[] => [
  [`a second caller joins the same group: ${String(g.second.group)} = ${String(g.first.group)}, ${String(g.second.tabs)} tabs`, all([g.second.group === g.first.group, g.second.tabs === TWO, g.second.collapsed])],
  [`the same caller keeps its tab: ${String(g.again.tabs)} tabs`, g.again.tabs === TWO],
  [`a caller done takes its tab: ${String(g.one.tabs)} left`, g.one.tabs === 1],
  [`the group goes with its last tab: ${String(g.gone)} groups`, g.gone === 0],
];

/** A tab asked for a size of its own is moved to a window of its own: the person's window keeps its size. */
const ownSize = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const start = await before(chrome);
  const url = `${f.origin}/list?for=sized`;
  await read(s, url, 'e147-sized');
  const tab = await inWorker(chrome, `chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === ${JSON.stringify(url)})?.id ?? -1)`);
  const sized = await s.link().ask({ type: 'viewport', tabId: typeof tab === 'number' ? tab : -1, width: 800, height: 600 });
  const after = await before(chrome, start.id);
  const moved = await seen(chrome, url);
  await s.link().ask({ type: 'close', caller: 'e147-sized' });
  const ok = sized.ok && sized.value.of === 'viewport';
  return held([
    [`the viewport was set: ${sized.ok ? JSON.stringify(sized.value) : sized.error}`, ok],
    [`the person's window kept its size: ${String(start.w)}×${String(start.h)} → ${String(after.w)}×${String(after.h)}`, after.w === start.w && after.h === start.h],
    [`the tab left the group for a window of its own: group ${String(moved.group)}`, moved.group === -1],
  ]);
};

/** A goal the person asked to watch opens the group on its tab. */
const watched = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/list?for=shown`;
  const r = goalRig(s, { caller: 'e147-shown', plan: () => ({ steps: [{ step: 'expect', fact: 'text', value: 'List' }] }) });
  const done = asOutcome(await r.goals.do('open the list', url, { show: true }));
  const shown = await seen(chrome, url);
  await s.link().ask({ type: 'close', caller: 'e147-shown' });
  return held([
    [`the goal ran: ${done.line}`, done.done],
    [`its tab is in front, the group open: ${JSON.stringify(shown)}`, all([shown.active, !shown.collapsed])],
  ]);
};

/** The six-act flow `RUNS` times in the group's background tab and in a tab in front: the background one is no
 *  slower than noise. The browser's share of each (T49 `handsMs`) is what is compared — the planner is a script. */
const asFast = async (s: Eyes, f: Fixture): Promise<Case> => {
  const timed = async (caller: string, how: { readonly show: boolean }): Promise<readonly number[]> => {
    const out: number[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      const r = goalRig(s, { caller, plan: listFlow, flows: createFlows() });
      const o = asOutcome(await r.goals.do('add Buy milk, then save the theme Dark', `${f.origin}/list`, { show: how.show }));
      out.push(o.done ? o.handsMs : Number.POSITIVE_INFINITY);
    }
    await s.link().ask({ type: 'close', caller });
    return out;
  };
  const back = summarize(await timed('e147-back', { show: false })).p50;
  const ahead = summarize(await timed('e147-front', { show: true })).p50;
  write(`  six acts, browser time p50: background ${String(Math.round(back))} ms · in front ${String(Math.round(ahead))} ms`);
  return held([[`the background tab is as fast as one in front: ${String(Math.round(back))} ms vs ${String(Math.round(ahead))} ms`, back <= ahead * SLACK + SLACK_MS]]);
};

export const e147Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e147-grouped', () => grouped(s, chrome, f)],
  ['e147-own-size', () => ownSize(s, chrome, f)],
  ['e147-watched', () => watched(s, chrome, f)],
  ['e147-as-fast', () => asFast(s, f)],
];
