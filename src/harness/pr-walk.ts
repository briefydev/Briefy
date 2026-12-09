// **Reach, then use** (plan step 1a). A film of a web app was one goal planned on the app's first page: the clicks
// that use the change were written for a page nobody had seen yet, so proof runs 13, 14 and 15 reached the Orders
// page and never clicked one of its tabs. Now the walk goes to where the change can be seen first, and the clicks
// that use it are planned on that page, as it stands — the driver plans from the page it is on (`drive.ts`).
import type { Goals } from '../browser/goals.js';
import { ok, type Result } from '../core/result.js';
import type { Outcome } from '../drive/drive.js';
import { demoWords, type Demo } from './pr-demo.js';

/** Where the change can be seen, and no further: a film's first step, and the whole of a film that only reaches it. */
export const reachGoal = (line: string): string => `In this app, go to where this change can be seen and stop there: ${line}`;

/** The change used on the page the walk reached — what it was built to do on the screen (the owner, 2026-09-26: "the
 *  feature which it worked, if it needs to show ui it should show") — told what to show and the words it may name. */
export const useGoal = (line: string, demo: Demo): string =>
  `On this page, show this change working the way a reviewer would check it: use it — click, type, switch what it offers — and stop on the result: ${line}. Plan the clicks and the typing that show it from what this page shows, and end with at most one expect step, on text you can already see: the film itself is the proof.${demoWords(demo)}`;

/** Two goals, said as the one walk the film is: the second's ending, both costs and clocks, every word either read. */
const both = (a: Outcome, b: Outcome): Outcome => ({
  ...b,
  cost: { usd: a.cost.usd + b.cost.usd, turns: a.cost.turns + b.cost.turns },
  thoughtMs: a.thoughtMs + b.thoughtMs,
  modelMs: a.modelMs + b.modelMs,
  handsMs: a.handsMs + b.handsMs,
  calls: a.calls + b.calls,
  said: [...(a.said ?? []), ...(b.said ?? [])],
});

/** The walk of one side: reached, then — where it is to be used — used from the page it reached. A use that could not
 *  be planned is the walk not done, never the film's error: the reach-only retake still shows where the change is. */
export const walkOn = async (goals: Pick<Goals, 'do'>, at: { readonly line: string; readonly use: boolean; readonly demo: Demo }, url: string): Promise<Result<Outcome, string>> => {
  const reached = await goals.do(reachGoal(at.line), url);
  if (!at.use || !reached.ok || !reached.value.done) return reached;
  // Where the reach landed, or the app where it names no page of the web — a tab that never committed. The extension's
  // hands said `about:blank` here until 2026-09-30, and every film went back to reach-only (E149, 2026-09-26).
  const landed = /^https?:\/\//u.test(reached.value.at ?? '') ? (reached.value.at ?? url) : url;
  const used = await goals.do(useGoal(at.line, at.demo), landed);
  return ok(used.ok ? both(reached.value, used.value) : { ...reached.value, done: false, why: used.error });
};
