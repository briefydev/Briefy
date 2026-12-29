// Eighteen pages that are hard for a browser goal, each driven to its end on the real extension by a scripted model and
// judged by what the page itself took: the act asked for, once, and nothing else. Each goal is then asked for again, as a
// user does on a later visit, where the steps kept from the first may answer it without a model.
import { expect } from 'vitest';
import { onStand } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { servePractice } from '../evals/shared/practice/pages.js';
import { PLAYS, type Shown } from '../evals/shared/practice/plays.js';
import { ok } from '../core/result.js';
import { onHost } from '../workers/jail-fixture.js';
import { flowsOn } from '../drive/flows.js';
import { openedAt } from '../workers/fixture.js';
import { goalsOn } from './goals.js';

/** Pages whose controls are plain elements, which the page's tree lists without a ref: no plan can name them. */
const UNNAMED: ReadonlySet<string> = new Set(['combo', 'covered', 'board', 'calendar', 'hover']);
/** What the second visit was: whether the kept steps started it, and how many model calls it took. */
type Again = { readonly page: string; readonly kept: boolean; readonly calls: number; readonly done: boolean; readonly took: readonly unknown[] };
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

onHost('drives each practice page to what was asked, done once', async () => {
  const plays = Object.entries(PLAYS).filter(([name]) => process.env['PRACTICE_PAGES']?.split(',').includes(name) ?? true);
  const ended: { readonly page: string; readonly done: boolean; readonly took: readonly unknown[] }[] = [];
  const again: Again[] = [], said: string[] = [];
  await onStand('practice', servePractice, (s, _chrome, f) => plays.map(([name, play]) => [name, async () => {
    const log: string[] = [];
    let turns = 0, calls = 0, last = '';
    // Its own store: a site's other goals lend their steps to a new one, and every page here is of one site.
    const store = await openedAt(`practice-${name}.sqlite`);
    const goals = goalsOn({
      link: () => s.link(), caller: `practice/${name}`, mode: 'browse', zoom: null, looks: null, sites: null, workflows: null,
      flows: flowsOn(store),
      once: (prompt) => {
        const on = shownIn(prompt), move = turns < TURNS ? play.next(on) : { steps: [], last: true };
        turns += 1; calls += 1; last = on.page;
        return Promise.resolve(ok(JSON.stringify({ steps: move.steps, ...(move.last ? {} : { observe: true }) })));
      },
      cheap: () => { calls += 1; return Promise.resolve(ok(JSON.stringify({ pass: false, reason: 'the page does not show the result' }))); },
      profile: () => 'full-auto', memory: () => [], question: () => Promise.resolve(''), spent: () => 0, log: (line) => { log.push(line); }, card: () => Promise.resolve('allowed'),
    });
    const visit = () => goals.do(play.line, `${f.origin}/${name}`);
    const outcome = await visit(), done = outcome.ok && outcome.value.done, took = f.took(name);
    ended.push({ page: name, done, took });
    const right = done && JSON.stringify(took) === JSON.stringify([play.want]);
    if (!right) said.push(`${name}: ${outcome.ok ? outcome.value.line : outcome.error}\n${log.join('\n')}\n${last.slice(0, 2500)}`);
    if (right) {
      const logged = log.length;
      turns = 0; calls = 0;
      const second = await visit();
      again.push({ page: name, kept: log.slice(logged).some((line) => line.includes('a known flow')), calls, done: second.ok && second.value.done, took: f.took(name).slice(took.length) });
      said.push(`${name}, second visit: ${second.ok ? second.value.line : second.error}\n${log.slice(logged).join('\n')}`);
    }
    return held([['the page took what was asked, once', right]]);
  }] as const));
  const drivable = plays.filter(([name]) => !UNNAMED.has(name)), all = said.join('\n\n');
  expect.soft(ended.filter((e) => !UNNAMED.has(e.page)), all).toEqual(drivable.map(([name, play]) => ({ page: name, done: true, took: [play.want] })));
  expect.soft(again, all).toEqual(drivable.map(([name, play]) => ({ page: name, kept: true, calls: 0, done: true, took: [play.want] })));
  // A page that is done although no plan can name its controls was named after all: it belongs with the others.
  expect(ended.filter((e) => UNNAMED.has(e.page) && e.done)).toEqual([]);
}, 400_000);
