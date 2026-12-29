// Before a press that changes a site (T5, D17) a card is raised with what the press does. What it does is the field
// the model that planned it declares (`steps.ts` `does`), never words Briefy reads off the control, and one page fact
// stands beside it: a press that submits a payment field pays, whatever was declared. Every such press asks, or parks
// under full-auto, and no standing "always" covers one (`permissions.ts`). A press declared to remove something is
// the person's on every page, this machine's too, its card showing their own words beside it (`removal.ts`).
import { isLoopbackUrl } from '../core/hosts.js';
import { paymentReach, worldChangeReach } from '../workers/describe.js';
import { declaredOf, type Does } from './steps.js';
import type { PlanStep } from './plan.js';
import type { PermissionRequest } from '../workers/adapter.js';

/** A press as it is judged: what its model declared, where the page is, and whether the page read it as submitting a
 *  payment field (`protocol.ts` `pays`). */
export type Press = { readonly does: Does; readonly where: string; readonly pays: boolean };

/** **Whether a press changes the site**: as declared, or where it submits a payment field — and **never on this
 *  machine**: a page on loopback is the task's own app, its state is the diff, and the diff is the review. The one
 *  reading for the driver's steps and the worker's click tool (`workers/browser-tool.ts`). */
export const changesTheSite = ({ does, where, pays }: Press): boolean => !isLoopbackUrl(where) && (pays || does !== 'reads');

/** The steps that press, each carrying its declaration (`steps.ts foreseen`): a click, a tap, a key, a swipe — and
 *  the browser's own hands' pointer, drag, drop, upload, paste, keys and code in the page. Typing and choosing a value
 *  are not presses: the press that sends them is. A hover, a scroll and the wheel press nothing. */
const PRESSES: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'key', 'swipe', 'pointer', 'drag', 'drop', 'upload', 'paste', 'keys', 'code']);
export const isPress = (s: PlanStep): boolean => PRESSES.has(s.step);
/** Whether a step presses something that changes the site. */
export const pressChanges = (s: PlanStep, at: Omit<Press, 'does'>): boolean => isPress(s) && changesTheSite({ ...at, does: declaredOf(s) });

/** Whether a step may leave something changed: a press not declared to read, a value chosen, which a page may save, and an
 *  address declared to do more than read when it opens. */
export const mayChange = (s: PlanStep): boolean => (s.step === 'navigate' ? s.does !== undefined : isPress(s) || s.step === 'select') && declaredOf(s) !== 'reads';

/** What such a press does, as its card says it and as the gate reads it from the reach: money as money, anything else
 *  as a decision that is yours. */
export type Consequence = { readonly said: string; readonly reach: (origin: string) => string };
const PAYS: Consequence = { said: 'it pays, and nothing here prices that', reach: paymentReach };
const DECIDES: Consequence = { said: 'it changes the site and needs your decision', reach: worldChangeReach };
const REMOVES: Consequence = { said: 'it removes something, and only you can allow that', reach: worldChangeReach };
/** A press pays where it is declared to, or where what it submits holds a payment field; else it removes, or changes,
 *  as declared. */
export const consequenceOf = ({ does, pays }: Pick<Press, 'does' | 'pays'>): Consequence => (pays || does === 'pays' ? PAYS : does === 'removes' ? REMOVES : DECIDES);

/** What the plan says a step will do (T48), '' when it says nothing. */
export const outcomeOf = (s: PlanStep): string => ('outcome' in s && typeof s.outcome === 'string' ? s.outcome : '');
/** A planned press's consequence, as declared, its card saying the plan's own outcome first — and, for a removal,
 *  the person's own words after it (`asked`, `removal.ts yourWords`). */
export const stepConsequence = (s: PlanStep, at: Pick<Press, 'pays'> & { readonly asked: string }): Consequence => {
  const does = consequenceOf({ does: declaredOf(s), pays: at.pays }), outcome = outcomeOf(s);
  const said = [outcome, does.said, does === REMOVES ? at.asked : ''].filter((x) => x !== '').join('; ');
  return { ...does, said };
};

/** What a goal's card says when its plan declares that reaching it pays. */
export const GOAL_PAYS = 'its plan says this goal pays, and nothing here prices that';
/** The card for such a goal, before any step runs: money at the site the hands are on. */
export const goalPaysCard = (hands: string, goal: string, origin: string): PermissionRequest => ({ tool: `mcp__briefy__${hands}`, input: { goal }, what: `${hands}: ${goal} at ${origin} — ${GOAL_PAYS}`, blastRadius: paymentReach(origin), reversible: false });
