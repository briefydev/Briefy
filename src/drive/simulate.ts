// Before a step that cannot be taken back (T5, D17) — a press on Delete, Pay, Send, Publish, Confirm — a card is raised
// with what the step does on it. The worker's own prediction is never permission to press, so no model is asked to
// look ahead first: every such press asks, or parks under full-auto. Money is named as money (§13).
import { isLoopbackUrl } from '../harness/hosts.js';
import { movesMoney } from '../harness/modes.js';
import type { PlanStep } from './plan.js';

/** Words on a control that mean the page changes the world: matched on the element's line in the tree. */
const IRREVERSIBLE = /\b(delete|remove|erase|destroy|wipe|reset|pay|purchase|buy|checkout|place order|order now|send|publish|post|transfer|withdraw|confirm|approve|unsubscribe|cancel (?:subscription|order|account)|deactivate|revoke|merge|deploy|release)\b/iu;
const SUBMIT = /\bsubmit\b/iu;

/** **Whether pressing this control changes the world**, read on the control's own words — never on the selector
 *  that addresses it — and **never on this machine**: a page on loopback is the task's own app, its state is the
 *  diff, and the diff is the review (task #81; the owner, 2026-09-20). The one reading for the driver's steps and
 *  the worker's click tool (`workers/browser-tool.ts`): the two hands agree on what a press can do. */
export const changesTheWorld = (where: string, line: string | null): boolean => line !== null && !isLoopbackUrl(where) && (IRREVERSIBLE.test(line) || movesMoney(line) || SUBMIT.test(line));

/** Whether a step presses something that cannot be taken back, read from the line the tree lists it under. A
 *  hover (T41) presses nothing: never. */
/** The steps that press: a click, a tap, a key — and the browser's own hands' press and keys (2026-09-24). */
const PRESSES: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'key', 'pointer', 'keys']);
export const irreversible = (s: PlanStep, line: string | null, where: string): boolean => PRESSES.has(s.step) && changesTheWorld(where, line);

/** What the card says such a press does: money as money, anything else as a decision that is yours. */
export const pressSaid = (line: string): string => (movesMoney(line) ? 'it pays, and nothing here prices that' : 'irreversible action needs your decision');
