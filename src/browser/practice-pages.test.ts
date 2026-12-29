// Pages that are hard for a browser goal, each driven to its end on the real extension by a scripted model and
// judged by what the page itself took: the act asked for, once, and nothing else. Each goal is then asked for again, as a
// user does on a later visit, where the steps kept from the first may answer it without a model.
import { expect } from 'vitest';
import { onStand, untilMs } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { servePractice } from '../evals/shared/practice/pages.js';
import { LOOKED_AGAIN, PLAYS, type Play, type Shown } from '../evals/shared/practice/plays.js';
import { ok } from '../core/result.js';
import { onHost } from '../workers/jail-fixture.js';
import { flowsOn } from '../drive/flows.js';
import { openedAt } from '../workers/fixture.js';
import type { Backend } from './backend.js';
import { goalsOn } from './goals.js';

/** Pages no goal finishes yet, and why. */
const UNFINISHED: ReadonlyMap<string, string> = new Map([
  ['scroll', 'the page tree reaches its length limit before the button of the story asked for'],
  ['hover', 'a planned hover with a wait after it is never made with the real pointer, and styles open the menu for no other'],
]);
/** Second visits that need the model again. A pointer, wheel or keys step is good for one visit, so its goal keeps no steps;
 *  a kept step whose name several elements share is planned anew, and so is part of the calendar's way to its month. */
const NOT_KEPT: ReadonlyMap<string, number> = new Map([['virtual', 2], ['board', 1], ['canvas', 1], ['editor', 1], ['slider', 1]]);
const HEALED: ReadonlyMap<string, number> = new Map([['calendar', 3], ['confirm', 2], ['shop', 2]]);
/** What a second visit takes today where it should take nothing: a kept step names its element by role and name, so the
 *  one row left stands for the row that was asked for. */
const TAKES_ANOTHER: ReadonlyMap<string, readonly unknown[]> = new Map([['rows', [{ archived: 'Eve' }]]]);
/** The acts the page takes today where a second goal of the same line is only to look: one too many, since that goal is told
 *  the user's whole line and nothing of what the first did. */
const LOOKING_ACTS = 2;
/** What the second visit was: whether the kept steps started it, and how many model calls it took. */
type Again = { readonly page: string; readonly kept: boolean; readonly calls: number; readonly done: boolean; readonly took: readonly unknown[] };
/** A page shows that an act is done as it sends its record, so the record may come after the goal has ended. */
const RECORD_MS = 2000;
type Taken = (name: string) => readonly unknown[];
const takenSince = async (taken: Taken, name: string, before: number, acts: number): Promise<readonly unknown[]> => {
  await untilMs(() => taken(name).length >= before + acts, RECORD_MS);
  return taken(name).slice(before);
};
/** A model that cannot get on stops here, not at the goal's own limits. */
const TURNS = 12;

/** The page in a planner's prompt: what stands from its last tree on. */
const shownIn = (prompt: string): Shown & { readonly page: string } => {
  const page = prompt.slice(prompt.lastIndexOf('\n\nTree:\n'));
  const refs = (words: string, from = page): readonly string[] => from.split('\n').flatMap((line) => (line.includes(words) ? /\[([\w.]+)\]/u.exec(line)?.slice(1) ?? [] : []));
  return {
    page, has: (words) => page.includes(words), refs: (words) => refs(words),
    ref: (words, after = '') => refs(words, page.slice(Math.max(0, page.indexOf(after))))[0] ?? 'none',
  };
};

/** The goals of one page, on a store of its own: a site's other goals lend their steps to a new one, and every page here is
 *  of one site. */
const driven = async (name: string, play: Play, link: () => Backend) => {
  const log: string[] = [], model = { turns: 0, calls: 0, last: '' }, store = await openedAt(`practice-${name}.sqlite`);
  const goals = goalsOn({
    link, caller: `practice/${name}`, mode: 'browse', zoom: null, looks: null, sites: null, workflows: null,
    flows: flowsOn(store),
    once: (prompt) => {
      const on = shownIn(prompt), move = model.turns < TURNS ? play.next(on) : { steps: [], last: true };
      model.turns += 1; model.calls += 1; model.last = on.page;
      return Promise.resolve(ok(JSON.stringify({ steps: move.steps, ...(move.last ? {} : { observe: true }) })));
    },
    cheap: () => { model.calls += 1; return Promise.resolve(ok(JSON.stringify({ pass: false, reason: 'the page does not show the result' }))); },
    profile: () => 'full-auto', memory: () => [], question: () => Promise.resolve(''), spent: () => 0, log: (line) => { log.push(line); }, card: () => Promise.resolve('allowed'),
  });
  return { goals, log, model };
};

onHost('drives each practice page to what was asked, done once', async () => {
  const plays = Object.entries(PLAYS).filter(([name]) => process.env['PRACTICE_PAGES']?.split(',').includes(name) ?? true);
  const ended: { readonly page: string; readonly done: boolean; readonly took: readonly unknown[] }[] = [];
  const again: Again[] = [], said: string[] = [], looked: (readonly unknown[])[] = [], late: string[] = [];
  await onStand('practice', servePractice, (s, _chrome, f) => [...plays.map(([name, play]) => [name, async () => {
    const { goals, log, model } = await driven(name, play, () => s.link());
    const visit = () => goals.do(play.line, `${f.origin}/${name}`);
    const outcome = await visit(), done = outcome.ok && outcome.value.done, took = await takenSince(f.took, name, 0, done ? 1 : 0);
    ended.push({ page: name, done, took });
    const right = done && JSON.stringify(took) === JSON.stringify([play.want]);
    if (!right) said.push(`${name}: ${outcome.ok ? outcome.value.line : outcome.error}\n${log.join('\n')}\n${model.last.slice(0, 2500)}`);
    if (right) {
      const logged = log.length;
      model.turns = 0; model.calls = 0;
      const second = await visit(), secondDone = second.ok && second.value.done;
      again.push({ page: name, kept: log.slice(logged).some((line) => line.includes('a known flow')), calls: model.calls, done: secondDone, took: await takenSince(f.took, name, took.length, secondDone ? 1 : 0) });
      said.push(`${name}, second visit: ${second.ok ? second.value.line : second.error}\n${log.slice(logged).join('\n')}`);
    }
    return held([['the page took what was asked, once', right]]);
  }] as const), ...plays.filter(([name]) => name === LOOKED_AGAIN.page).map(([name, play]) => ['a second goal that only looks', async () => {
    const { goals, log } = await driven('looked', play, () => s.link()), before = f.took(name).length;
    for (const goal of LOOKED_AGAIN.goals) await goals.do(goal, `${f.origin}/${name}`, { said: LOOKED_AGAIN.line });
    looked.push(await takenSince(f.took, name, before, LOOKING_ACTS));
    said.push(`a second goal that only looks:\n${log.join('\n')}`);
    return held([['the page took the act', looked[0]?.length !== 0]]);
  }] as const), ['nothing came late', () => {
    const counted = (name: string): number => [...ended, ...again].reduce((n, e) => n + (e.page === name ? e.took.length : 0), 0) + (name === LOOKED_AGAIN.page ? looked.flat().length : 0);
    late.push(...plays.flatMap(([name]) => (f.took(name).length === counted(name) ? [] : [name])));
    return Promise.resolve(held([['no page took an act after its goals were judged', late.length === 0]]));
  }] as const]);
  const drivable = plays.filter(([name]) => !UNFINISHED.has(name)), all = said.join('\n\n');
  expect.soft(ended.filter((e) => !UNFINISHED.has(e.page)), all).toEqual(drivable.map(([name, play]) => ({ page: name, done: true, took: [play.want] })));
  expect.soft(again.filter((e) => !TAKES_ANOTHER.has(e.page)), all).toEqual(drivable.filter(([name]) => !TAKES_ANOTHER.has(name)).map(([name, play]) => ({ page: name, kept: !NOT_KEPT.has(name), calls: NOT_KEPT.get(name) ?? HEALED.get(name) ?? 0, done: true, took: [play.want] })));
  expect.soft(late, all).toEqual([]);
  // Those below fail once a page works: its entry above then goes.
  expect.soft(looked, all).toEqual(plays.flatMap(([name, play]) => (name === LOOKED_AGAIN.page ? [Array.from({ length: LOOKING_ACTS }, () => play.want)] : [])));
  expect.soft(again.filter((e) => TAKES_ANOTHER.has(e.page)).map((e) => [e.page, e.took]), all).toEqual([...TAKES_ANOTHER].filter(([name]) => plays.some(([played]) => played === name)));
  expect(ended.filter((e) => UNFINISHED.has(e.page) && e.done)).toEqual([]);
}, 400_000);
