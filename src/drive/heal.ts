// The stuck ladder (T5, D8 "no endless loops"): one way, once per obstacle — re-read → text match → choose →
// direct URL → re-plan → report — the same on a page and on a phone (T22). A rung is a change of strategy, never
// a retry of the same thing hoping for a different page: re-read retries only when the page moved since, text
// match retries the step by the element's words in place of its ref, choose (T47) asks the cheapest model for
// the one element the step means on the tree as it stands — one small call, a ref or none — direct URL goes
// where the goal names and plans again, and the one re-plan (recovery depth one) is the last strategy before
// the report. Every stop says which rungs were tried, in one line. A covered
// element (T37) climbs a shorter ladder: the element is there and named right, so its words would find it under
// the same cover — re-read once, for a banner on its way out, then straight to the re-plan with the cover's line.
// A target whose meaning changed needs a fresh plan. Reading it again refreshes the runner's guard, but
// does not make the old choice valid. Never retry that choice through a locator or navigation fallback.
import { refOfLine } from '../browser/frames.js';
import type { Result } from '../core/result.js';
import type { Look, Ran } from './hands.js';
import { isHand } from '../browser/hand-steps.js';
import { isAct, stepSaid, type Act, type PlanStep } from './plan.js';
import { urlsIn } from './scope.js';

export type Rung = 're-read' | 'text match' | 'choose' | 'direct URL' | 're-plan';

/** What the ladder decides for an obstacle: run the same step again (the page moved), the step patched to its
 *  words, the step put to the choose call (`choose.ts`), a navigate to a URL the goal names, one more planner
 *  turn, or the report. */
export type Healing = { readonly rung: 're-read' } | { readonly rung: 'text match'; readonly step: PlanStep } | { readonly rung: 'choose'; readonly step: Act } | { readonly rung: 'direct URL'; readonly url: string } | { readonly rung: 're-plan' } | { readonly rung: null; readonly why: string };

/** A step that failed on the page, or a page that would not move — the same acts refused, or two batches
 *  leaving the same fingerprint: re-reading and re-naming an element mend the first, never the second. A click
 *  refused for what was over the element (T37) is a failure of its own kind: re-read mends it, re-naming never.
 *  An act refused because the element means something else now needs a fresh decision. */
export type ObstacleKind = 'failed' | 'stuck' | 'covered' | 'changed';

/** The runner's words for them (`extension/content-runner.ts COVERED`, `CHANGED`). */
const COVERED = ' is covered by ';
const CHANGED = ' changed since it was read: ';
/** What a failed step's own word says it was: a covered element, a changed one, else a failure like any other. */
export const failedKind = (error: string): ObstacleKind => (error.includes(COVERED) ? 'covered' : error.includes(CHANGED) ? 'changed' : 'failed');

/** What a run's failed step was. One that may have reached the page is planned anew from what the page shows now, whatever
 *  its error says: no rung makes it again. */
export const kindOf = (ran: Ran): ObstacleKind => (ran.needsObservation === true || ran.sent === true ? 'changed' : failedKind(ran.error));

export type Obstacle = {
  readonly step: PlanStep;
  readonly error: string;
  readonly kind: ObstacleKind;
  /** The page before the batch and as it stands now — re-read retries only when the two differ — and the tree
   *  the plan was written against, where the step's ref has its line. */
  readonly before: Look;
  readonly now: Look;
  readonly written: Look;
  readonly goal: string;
  readonly visited: ReadonlySet<string>;
  /** The rungs already tried on this obstacle, and whether a re-plan is still on offer. */
  readonly tried: ReadonlySet<Rung>;
  readonly mayReplan: boolean;
};

const LINE = /^\s*(\S+) "([^"]*)"/u;

/** The rows of a screen that its list had no room for. A search lists them, so a step can name one. */
export const unlisted = (look: Look): readonly string[] => {
  const listed = new Set(look.kept.lines.map(refOfLine));
  return (look.all ?? []).filter((l) => refOfLine(l) !== null && !listed.has(refOfLine(l)));
};
/** The line of a ref, listed or not, or null for one the screen does not have. */
export const lineOf = (look: Look, ref: string | undefined): string | null => {
  const isOf = (l: string): boolean => refOfLine(l) === ref;
  return ref === undefined ? null : look.kept.lines.find(isOf) ?? unlisted(look).find(isOf) ?? null;
};

/** What the tree called the element on a line: its role and its name, or null for a line with no name. */
export const wordsOn = (line: string | null): { readonly role: string; readonly name: string } | null => {
  const named = line === null ? null : LINE.exec(line);
  const name = named?.[2];
  return named === null || name === undefined || name === '' ? null : { role: named[1] ?? '', name };
};
/** The step by its words: what the tree called the ref, so the runner finds it wherever it moved to — and what
 *  a kept flow (`flows.ts`) is made of. Null for a step with no ref, or one named already. */
export const byWords = (step: PlanStep, before: Look): PlanStep | null => {
  // A hand's point is where on the element, not which by its words: it heals by re-read and re-plan, never here.
  if (isHand(step)) return null;
  if (!('ref' in step) || step.ref === undefined || step.name !== undefined) return null;
  const words = wordsOn(lineOf(before, step.ref));
  return words === null ? null : { ...step, ...words };
};

/** A URL the goal spells out and the goal has not been to. */
const directUrl = (goal: string, visited: ReadonlySet<string>): string | null => urlsIn(goal).find((u) => !visited.has(u)) ?? null;

/** The two rungs that mend a failed step in place: the page moved, so the same step is tried once more; the
 *  ref went, so the step is tried by the exact words the tree listed it under. Neither for a page that would not
 *  move; only the first for a covered element (T37). A step by its words that the page no longer has under them
 *  is never patched to a name that resembles them: choosing which element it means now is the choose rung's. An
 *  element whose meaning changed is handled before these locator repairs. */
const mended = (o: Obstacle): Healing | null => {
  if (o.kind === 'stuck') return null;
  if (!o.tried.has('re-read') && o.now.kept.fingerprint !== o.before.kept.fingerprint) return { rung: 're-read' };
  if (o.kind === 'covered') return null;
  const patched = o.tried.has('text match') ? null : byWords(o.step, o.written);
  return patched === null ? null : { rung: 'text match', step: patched };
};

/** A step that names an element — by its ref or by its words: what the choose rung can pick for. */
const namesOne = (s: PlanStep): s is Act => isAct(s) && (s.ref !== undefined || s.name !== undefined);

/** The words could not find it (T47): one small call picks the element off the tree, or says none. Not for a
 *  page that would not move, and not for a covered element — both are found already. */
const choosing = (o: Obstacle): Healing | null => (!o.tried.has('choose') && o.kind !== 'stuck' && o.kind !== 'covered' && namesOne(o.step) ? { rung: 'choose', step: o.step } : null);

const replanOrStop = (o: Obstacle): Healing => !o.tried.has('re-plan') && o.mayReplan ? { rung: 're-plan' } : { rung: null, why: o.error };

export const heal = (o: Obstacle): Healing => {
  // The driver has already read the current page. Only the planner can reconsider the changed meaning
  // against the goal; the existing recovery permission and one-replan budget still apply.
  if (o.kind === 'changed') return replanOrStop(o);
  const mend = mended(o) ?? choosing(o);
  if (mend !== null) return mend;
  // A covered element is on the page the goal is on: the cover is what must go, not the address.
  const url = o.kind === 'covered' || o.tried.has('direct URL') ? null : directUrl(o.goal, o.visited);
  if (url !== null) return { rung: 'direct URL', url };
  return replanOrStop(o);
};

const MS_PER_S = 1000;

/** The one line every stop says: what stopped it, what was tried, how long it took. */
export const whyLine = (error: string, tried: readonly string[], ms: number): string => `${error} — tried ${tried.length === 0 ? 'nothing else' : tried.join(' · ')} in ${String(Math.round(ms / MS_PER_S))} s`;

/** A step that acts on the page. A wait or a check only observes it: it makes no second run of the same acts new, and
 *  alone it repeats nothing. */
export const actsOnPage = (step: PlanStep): boolean => step.step !== 'wait' && step.step !== 'expect';
/** A batch as the never-repeat set keys it: the page, its fingerprint, and the acts in order. */
export const repeatKey = (url: string, fingerprint: string, steps: readonly PlanStep[]): string => `${url}|${fingerprint}|${steps.filter(actsOnPage).map(stepSaid).join(' ; ')}`;
type Batch = { readonly url: string; readonly fingerprint: string; readonly steps: readonly PlanStep[] };
/** Whether these acts ran on this very screen before; they are remembered as run. */
export const repeated = (seen: Set<string>, now: Batch): boolean => {
  const key = repeatKey(now.url, now.fingerprint, now.steps), again = seen.has(key);
  if (now.steps.some(actsOnPage)) seen.add(key);
  return again;
};
/** A batch whose first step was refused before any input did not run, so its acts may still be tried on this screen. One
 *  that failed any other way may have acted, and stays remembered. */
export const forgetUnrun = async (seen: Set<string>, now: Batch, running: Promise<Result<Ran, string>>): Promise<Result<Ran, string>> => {
  const ran = await running;
  if (ran.ok && ran.value.needsObservation === true && ran.value.done === 0) seen.delete(repeatKey(now.url, now.fingerprint, now.steps));
  return ran;
};
