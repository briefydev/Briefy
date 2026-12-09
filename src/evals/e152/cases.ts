// E152's cases (2026-09-24, "beat Jev in every area"), on the real extension: a line's page loaded ahead is read with
// no second navigate; a search done once is a routine — a second search of its kind answered from the site's own API
// with no tab, or, where the answers carry no words, one navigate to the address with the new words; and a site's
// search found in a throwaway browser.
import { discoverSearch, inThrowaway } from '../../browser/discover.js';
import { createFlows } from '../../drive/flows.js';
import type { Fixture } from '../app-fixture.js';
import type { Asked } from '../../browser/protocol.js';
import { goalRig, type Eyes, type Script } from '../browser-stand.js';
import { preopen, readPage } from '../../browser/read.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import type { Chrome } from '../browser-fixture.js';

type Case = Checks & { readonly ok: boolean };

const navigates = (calls: readonly Asked[]): readonly string[] => calls.flatMap((c) => (c.type === 'navigate' ? [c.url] : []));

/** A search typed into the box its label names, Enter, and a check that the results show the word. */
const searchPlan = (label: string, text: string, check: string): Script => (p) => ({ steps: [{ step: 'type', ref: refIn(p, new RegExp(`(?:searchbox|textbox) "${label}" \\[(e\\d+)\\]`, 'u')), text }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'route' }, { step: 'wait', signal: 'text', value: check }, { step: 'expect', fact: 'text', value: check }] });

/** The line's page loaded ahead: the read that follows takes the tab, and navigates nowhere again. */
const ahead = async (s: Eyes, f: Fixture): Promise<Case> => {
  const calls: Asked[] = [];
  const link = { ask: (c: Asked, o?: { readonly extraMs?: number }) => { calls.push(c); return s.link().ask(c, o); }, onFact: s.link().onFact };
  await preopen(link, `${f.origin}/shop`, 'e152');
  const page = await readPage(link, `${f.origin}/shop`, { caller: 'e152' });
  return held([
    [`read after the page was loaded ahead: ${page.ok ? page.value.url : page.error}`, page.ok],
    [`one navigate in all: ${navigates(calls).join(', ')}`, navigates(calls).length === 1],
  ]);
};

/** A search done once; the next of its kind answered from the site's own API — no tab, no planner turn. */
const api = async (s: Eyes, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { plan: searchPlan('Search the shop', 'red socks', 'red socks — size M'), flows: createFlows() });
  const first = asOutcome(await r.goals.do('search the shop for red socks', `${f.origin}/shop`));
  const before = navigates(r.calls).length;
  const second = asOutcome(await r.goals.do('search the shop for blue hats', `${f.origin}/shop`));
  return held([
    [`the first search is done on the planner's turn: ${first.line}`, all([first.done, r.planned.length === 1])],
    [`the second is the routine, from the site's own answers: ${second.line}`, all([second.done, second.line.includes("from the site's own answers"), r.planned.length === 1])],
    [`no tab was opened for it, and its words are the new ones: ${(second.said ?? []).find((l) => l.includes('blue hats')) ?? 'none'}`, all([navigates(r.calls).length === before, (second.said ?? []).some((l) => l.includes('blue hats — size M'))])],
  ]);
};

/** A search whose answers carry no words: the routine goes straight to its address with the new words. */
const address = async (s: Eyes, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { plan: searchPlan('Look up a name', 'Ada Lovelace', 'Found Ada Lovelace'), flows: createFlows() });
  const first = asOutcome(await r.goals.do('look up Ada Lovelace', `${f.origin}/lookup`));
  const second = asOutcome(await r.goals.do('look up Grace Hopper', `${f.origin}/lookup`));
  const went = navigates(r.calls).at(-1) ?? '';
  return held([
    [`the first is done on the planner's turn: ${first.line}`, all([first.done, r.planned.length === 1])],
    [`the second is the routine, straight to its address: ${went}`, all([second.done, went.endsWith('/found?name=Grace+Hopper'), r.planned.length === 1])],
    [`the site's own answers fell first, said: ${r.logged.find((l) => l.includes('answers fell')) ?? 'nothing logged'}`, r.logged.some((l) => l.includes("the site's own answers fell for a routine"))],
    [`the validator judged the routine: ${second.line}`, second.line.includes('a routine of “look up Ada Lovelace”')],
  ]);
};

/** The shop's search found in a throwaway browser: the address carries the probe word. */
const discovered = async (chrome: Chrome, f: Fixture): Promise<Case> => {
  const found = await inThrowaway(() => Promise.resolve(chrome.binary), () => undefined, (b) => discoverSearch(b, `${f.origin}/shop`));
  return held([
    [`the search is found: ${found?.ended ?? 'none'}`, found?.ended.endsWith('/search?q=briefy') === true],
    [`kept under its goal, by the box's words: ${found?.goal ?? ''}`, all([/^search 127\.0\.0\.1:\d+ for briefy$/u.test(found?.goal ?? ''), found?.steps[0]?.step === 'type'])],
  ]);
};

export const e152Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e152-ahead', () => ahead(s, f)],
  ['e152-api', () => api(s, f)],
  ['e152-address', () => address(s, f)],
  ['e152-discover', () => discovered(chrome, f)],
];
