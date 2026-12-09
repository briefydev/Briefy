// Plan step 1a: a film reaches the page first and plans the clicks that use the change on that page (proof runs
// 13–15 reached Orders and never clicked a tab, the clicks having been planned on the app's first page).
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Outcome } from '../drive/drive.js';
import { reachGoal, useGoal, walkOn } from './pr-walk.js';

const DEMO = { shows: ['when the Pending tab is clicked, it should list pending orders'], text: ['Pending'], labels: [] };
const APP = 'http://127.0.0.1:5173/';
const ORDERS = 'http://127.0.0.1:5173/orders';

const outcome = (o: Partial<Outcome>): Outcome => ({ done: true, line: '', findings: [], cost: { usd: 0.01, turns: 1 }, thoughtMs: 5, why: '', modelMs: 10, handsMs: 20, calls: 1, ...o });

/** Goals that answer in turn, and remember each goal and where it was started. */
const goalsOf = (...answers: readonly Result<Outcome, string>[]): { readonly asked: { goal: string; url: string | undefined }[]; readonly goals: { readonly do: (goal: string, url?: string) => Promise<Result<Outcome, string>> } } => {
  const asked: { goal: string; url: string | undefined }[] = [];
  return {
    asked,
    goals: {
      do: (goal, url) => {
        asked.push({ goal, url });
        return Promise.resolve(answers[asked.length - 1] ?? err('no more answers'));
      },
    },
  };
};

describe('what each step of the walk is told', () => {
  // Run 12: a walk told to use the change planned a step on a screen it had not seen, missed, and two PRs had no
  // video — so it is told what to show and the words it may name, and the reach alone is its own goal.
  it('uses the change told what to show, and reaches it with nothing else', () => {
    const none = { shows: [], text: [], labels: [] };
    expect(useGoal('add status tabs', none)).toContain('use it — click, type, switch what it offers');
    // The film is the proof: one expect at most, on text already seen — a walk that acted is never thrown away for a check.
    expect(useGoal('add status tabs', none)).toContain('end with at most one expect step, on text you can already see');
    expect(useGoal('add status tabs', { ...none, shows: ['when a tab is clicked, it should filter'], text: ['Pending'] })).toContain('Show these one after another, as far as the page lets you: when a tab is clicked, it should filter. Text the change puts on the screen: "Pending"');
    expect(reachGoal('add status tabs')).toBe('In this app, go to where this change can be seen and stop there: add status tabs');
  });
});

describe('a film walks to the change, then uses it from the page it reached', () => {
  it('plans the use on the page the reach landed on, and says the two goals as one walk', async () => {
    const { asked, goals } = goalsOf(ok(outcome({ at: ORDERS, said: ['Orders'] })), ok(outcome({ line: 'Pending listed', said: ['Pending'], cost: { usd: 0.02, turns: 2 } })));
    const walked = await walkOn(goals, { line: 'add order tabs', use: true, demo: DEMO }, APP);
    expect(asked).toEqual([{ goal: reachGoal('add order tabs'), url: APP }, { goal: useGoal('add order tabs', DEMO), url: ORDERS }]);
    expect(asked[1]?.goal).toContain('from what this page shows');
    expect(walked.ok && walked.value).toMatchObject({ done: true, line: 'Pending listed', said: ['Orders', 'Pending'], cost: { turns: 3 } });
  });

  it('starts the use at the app where the reach names no page of the web it landed on', async () => {
    for (const at of ['', 'about:blank']) {
      const { asked, goals } = goalsOf(ok(outcome({ at })), ok(outcome({})));
      const walked = await walkOn(goals, { line: 'add order tabs', use: true, demo: DEMO }, APP);
      expect(asked[1]?.url).toBe(APP);
      expect(walked.ok && walked.value.done).toBe(true);
    }
  });

  it('only reaches, one goal, where the film is not to use it', async () => {
    const { asked, goals } = goalsOf(ok(outcome({ at: ORDERS })));
    await walkOn(goals, { line: 'add order tabs', use: false, demo: DEMO }, APP);
    expect(asked).toHaveLength(1);
  });

  it('plans no use where the page was never reached', async () => {
    const { asked, goals } = goalsOf(ok(outcome({ done: false, why: 'no Orders page' })));
    const walked = await walkOn(goals, { line: 'add order tabs', use: true, demo: DEMO }, APP);
    expect(asked).toHaveLength(1);
    expect(walked.ok && walked.value.done).toBe(false);
  });

  it('reads a use that could not run as the walk not done, never the film failing', async () => {
    const { goals } = goalsOf(ok(outcome({ at: ORDERS })), err('the planner did not answer'));
    const walked = await walkOn(goals, { line: 'add order tabs', use: true, demo: DEMO }, APP);
    expect(walked.ok && walked.value).toMatchObject({ done: false, why: 'the planner did not answer' });
  });
});
