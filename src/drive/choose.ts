// The choose rung (T47): jev's whole loop is "pick one index from this table", answered in 178 ms; here it is
// one rung of the ladder (`heal.ts`), between text match and direct URL. A stalled step whose element the words
// could not find gets one small call on the cheapest door — the goal, the step, the tree as it stands — and the
// answer is one ref or `none`: a ref on that tree patches the step and it runs again; anything else is none, and
// the ladder climbs on. No re-plan turn is paid for a button that was merely renamed.
import { GOAL } from '../core/budgets.js';
import type { Once } from '../harness/answerer.js';
import type { Look } from './hands.js';
import { lineOf } from './heal.js';
import type { Act } from './plan.js';

const RULES = 'A step of a plan could not find its element on the screen. From the tree below — one element per line, its ref in brackets — pick the one element the step means, for the goal given. Answer with that ref alone, e.g. e9, or the word none when no line is it. Never guess between two.';

const choosePrompt = (i: { readonly goal: string; readonly step: string; readonly look: Look }): string => [RULES, '', `Goal: ${i.goal}`, `Step: ${i.step}`, `Screen: ${i.look.where}`, '', `Tree:\n${i.look.kept.lines.join('\n')}`].join('\n');

const REF = /\be\d+\b/u;
const NAME = /^\S+ "([^"]*)"/u;

/** What the rung picked: the step patched to the ref, and the ref with the name the tree lists it under, for the log. */
export type Chosen = { readonly step: Act; readonly ref: string; readonly name: string };

/** The one element the step means, off the tree as it stands — or null: no answer, no ref in it, or a ref the
 *  tree does not list (a guess is refused, never run). */
export const chooseRef = async (cheap: Once, i: { readonly goal: string; readonly step: Act; readonly said: string; readonly look: Look }): Promise<Chosen | null> => {
  const answered = await cheap(choosePrompt({ goal: i.goal, step: i.said, look: i.look }), GOAL.chooseTokens, GOAL.chooseMs);
  if (!answered.ok) return null;
  const ref = REF.exec(answered.value)?.[0];
  const line = lineOf(i.look, ref);
  if (ref === undefined || line === null) return null;
  return { step: { ...i.step, ref }, ref, name: NAME.exec(line)?.[1] ?? '' };
};
