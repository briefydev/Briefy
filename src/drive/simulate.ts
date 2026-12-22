// Before a step that cannot be taken back (T5, D17) — a press on Delete, Pay, Send, Publish, Confirm — a card is raised
// with what the step does on it. The worker's own prediction is never permission to press, so no model is asked to
// look ahead first: every such press asks, or parks under full-auto, and no standing "always" covers one
// (`permissions.ts`). Money is named as money only where the page shows the press submits a payment field.
import { isLoopbackUrl } from '../core/hosts.js';
import { paymentReach, worldChangeReach } from '../workers/describe.js';
import type { PlanStep } from './plan.js';

/** Words on a control that mean the page changes the world: matched on the element's line in the tree. */
const IRREVERSIBLE = /\b(delete|remove|erase|destroy|wipe|reset|pay|purchase|buy|checkout|place order|order now|send|publish|post|transfer|withdraw|confirm|approve|unsubscribe|cancel (?:subscription|order|account)|deactivate|revoke|merge|deploy|release)\b/iu;
const SUBMIT = /\bsubmit\b/iu;

/** **Whether pressing this control changes the world**, read on the control's own words — never on the selector
 *  that addresses it — and **never on this machine**: a page on loopback is the task's own app, its state is the
 *  diff, and the diff is the review (task #81; the owner, 2026-09-20). The one reading for the driver's steps and
 *  the worker's click tool (`workers/browser-tool.ts`): the two hands agree on what a press can do. */
/** A press as it is read: the line the tree lists its control under, where the page is, and whether the page read it
 *  as submitting a payment field. */
type Press = { readonly line: string | null; readonly where: string; readonly pays: boolean };
export const changesTheWorld = ({ line, where, pays }: Press): boolean => line !== null && !isLoopbackUrl(where) && (pays || IRREVERSIBLE.test(line) || SUBMIT.test(line));

/** Whether a step presses something that cannot be taken back, read from the line the tree lists it under. A
 *  hover (T41) presses nothing: never. */
/** The steps that press: a click, a tap, a key — and the browser's own hands' press and keys (2026-09-24). */
const PRESSES: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'key', 'pointer', 'keys']);
export const irreversible = (s: PlanStep, press: Press): boolean => PRESSES.has(s.step) && changesTheWorld(press);

/** What such a press does, as its card says it and as the gate reads it from the reach: money as money, anything else
 *  as a decision that is yours. */
export type Consequence = { readonly said: string; readonly reach: (origin: string) => string };
const PAYS: Consequence = { said: 'it pays, and nothing here prices that', reach: paymentReach };
const DECIDES: Consequence = { said: 'irreversible action needs your decision', reach: worldChangeReach };
/** A press pays where what it submits holds a payment field (`protocol.ts` `pays`). A one-click buy with a payment
 *  method the account already holds shows no such field: it is a decision, asked press by press. */
export const consequenceOf = ({ pays }: Pick<Press, 'pays'>): Consequence => (pays ? PAYS : DECIDES);
