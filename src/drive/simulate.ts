// Simulate before irreversible (T5, D17): before a step that cannot be taken back — a press on Delete, Pay,
// Send, Publish, Confirm — the planner is asked what happens if, once, and whether that is what the goal asks;
// only then the step runs, or a card is raised with the predicted outcome on it. A look ahead that did not
// answer is a card too: the safe direction, never a guess. Since T48 the planner says the outcome in the plan's
// own turn (`steps.ts foreseen`) and this second call is paid only for a step that carries none — a flow kept
// before, a plan that left it off (`driver.ts foreseen`).
import { z } from 'zod';
import { GOAL } from '../core/budgets.js';
import { objectIn } from '../core/json.js';
import type { Once } from '../harness/answerer.js';
import type { Profile } from '../core/profile.js';
import { isLoopbackUrl } from '../harness/hosts.js';
import { movesMoney } from '../harness/modes.js';
import type { PlanStep } from './plan.js';

/** Words on a control that mean the page changes the world: matched on the element's line in the tree. */
const IRREVERSIBLE = /\b(delete|remove|erase|destroy|wipe|reset|pay|purchase|buy|checkout|place order|order now|send|publish|post|transfer|withdraw|confirm|approve|unsubscribe|cancel (?:subscription|order|account)|deactivate|revoke|merge|deploy|release)\b/iu;
/** Submit was not in the legacy classifier: extend the worker policy without changing the off path. */
const SUBMIT = /\bsubmit\b/iu;
type WorldChangePolicy = { readonly worker?: boolean };

/** **Whether pressing this control changes the world**, read on the control's own words — never on the selector
 *  that addresses it — and **never on this machine**: a page on loopback is the task's own app, its state is the
 *  diff, and the diff is the review (task #81; the owner, 2026-09-20). The one reading for the driver's steps and
 *  the worker's click tool (`workers/browser-tool.ts`): the two hands agree on what a press can do. */
export const changesTheWorld = (where: string, line: string | null, o: WorldChangePolicy = {}): boolean => line !== null && !isLoopbackUrl(where) && (IRREVERSIBLE.test(line) || movesMoney(line) || (o.worker === true && SUBMIT.test(line)));

/** Whether a step presses something that cannot be taken back, read from the line the tree lists it under. A
 *  hover (T41) presses nothing: never. */
/** The steps that press: a click, a tap, a key — and the browser's own hands' press and keys (2026-09-24). */
const PRESSES: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'key', 'pointer', 'keys']);
export const irreversible = (s: PlanStep, line: string | null, where: string, o: WorldChangePolicy = {}): boolean => PRESSES.has(s.step) && changesTheWorld(where, line, o);

export type Simulated = { readonly proceed: boolean; readonly outcome: string };

/** The worker may describe the outcome, but its own prediction is never permission to press. */
export const WORKER_LOOK_AHEAD: Simulated = { proceed: false, outcome: 'irreversible action needs your decision' };

const lookSchema = z.object({ outcome: z.string(), serves: z.boolean() });

const RULES = 'Before a step that cannot be taken back, predict what it does. Answer one JSON object only: {"outcome": "what happens, one line", "serves": true|false} — serves is true only when the outcome is what the goal asks for, and false when it goes beyond the goal, hits something else, or you cannot tell.';

const simulatePrompt = (i: { readonly goal: string; readonly step: string; readonly line: string; readonly where: string }): string => [RULES, '', `Goal: ${i.goal}`, `Screen: ${i.where}`, `Step: ${i.step}`, `On: ${i.line}`].join('\n');

/** The look ahead: proceed when the model says the outcome serves the goal; a card otherwise, or when it did not answer. */
export const simulate = async (once: Once, i: { readonly goal: string; readonly step: string; readonly line: string; readonly where: string }): Promise<Simulated> => {
  const said = await once(simulatePrompt(i), GOAL.judgeTokens, GOAL.judgeMs);
  if (!said.ok) return { proceed: false, outcome: `no look ahead: ${said.error}` };
  const shaped = lookSchema.safeParse(objectIn(said.value));
  if (!shaped.success) return { proceed: false, outcome: 'no look ahead: the answer was not in its schema' };
  return { proceed: shaped.data.serves, outcome: shaped.data.outcome };
};

/** The driver's existing prediction rules: a worker's prediction is unsettled, money always needs a decision,
 *  and the off path retains its carried outcomes and separate look-ahead. `once` counts only a paid turn. */
export const foreseen = (once: Once, i: { readonly goal: string; readonly step: string; readonly line: string; readonly where: string; readonly outcome: string; readonly profile: () => Profile; readonly own: () => boolean; readonly worker: boolean }): Promise<Simulated> => {
  if (movesMoney(i.line)) return Promise.resolve({ proceed: false, outcome: 'it pays, and nothing here prices that' });
  if (i.worker) return Promise.resolve(WORKER_LOOK_AHEAD);
  if (i.outcome !== '' && (i.profile() !== 'full-auto' || i.own())) return Promise.resolve({ proceed: i.profile() === 'full-auto', outcome: i.outcome });
  return simulate(once, i);
};
