// A goal reached before, made again without the model for as long as the page answers as it did: each act by the words of
// its element and of the row it stands in, and checked like any other. At the first difference the model goes on from there.
import type { Ref } from '../browser/protocol.js';
import type { Kept, Print } from './flows.js';
import type { FullLook, Receipt } from './hands.js';
import type { Done, MoveStep } from './move.js';
import type { PlanStep } from './plan.js';
import { isPress } from './simulate.js';

/** An act as it went out; `before`: the screen it was judged on. */
type Act = { readonly r: Receipt; readonly named: PlanStep; readonly before: FullLook };
type KeptAct = { readonly step: PlanStep; readonly print: Print };

/** What tells an element from another of its role and name: its own state and the words of the row, form or dialog around
 *  it, and the nearest text. Undefined on a screen that says neither. */
const rowOf = (el: Ref): string | undefined => (el.guard === undefined ? undefined : `${el.guard} ${el.look?.near ?? ''}`.trim());

/** Whether an act did what it was for; one held for a payment was sent again once cleared. */
const worked = ({ r }: Pick<Act, 'r'>): boolean => r.outcome === 'changed' || r.outcome === 'expected' || r.outcome === 'held' || (r.outcome === 'nothing changed' && !isPress(r.step));

const keptAct = ({ r, named, before }: Act): KeptAct => {
  const { ref, ...step } = { ref: undefined, ...named, mayPay: undefined, expect: undefined, gone: undefined };
  const el = ref === undefined ? undefined : before.kept.refs.find((x) => x.ref === ref), checks = { expect: r.step.expect, gone: r.step.gone };
  if (el !== undefined) return { step, print: { text: el.name, path: el.path ?? '', row: rowOf(el), ...checks } };
  return { step, print: checks.expect ?? checks.gone ? { text: '', path: '', ...checks } : null };
};

/** What a reached goal keeps for the next time: its acts, and the texts that proved it as closing checks. Null where an
 *  act went wrong on the way: what is made again is a way that worked. */
export const keepable = (made: readonly Act[], done: Done): readonly KeptAct[] | null => {
  if (made.length === 0 || done.shows.length === 0 || done.gone.length > 0 || !made.every(worked)) return null;
  return [...made.filter(({ r }) => r.outcome !== 'held').map(keptAct), ...done.shows.map((value) => ({ step: { step: 'expect' as const, fact: 'text' as const, value }, print: null }))];
};

const elementFor = (o: { readonly name: string; readonly role?: string | undefined }, row: string | undefined, look: FullLook): Ref | null => {
  if (row === undefined) return null;
  const [el, other] = look.kept.refs.filter((x) => x.role === o.role && x.name === o.name && rowOf(x) === row);
  return el === undefined || other !== undefined ? null : el;
};
/** A kept act for the screen as it is: its element is the only one with its role, its name and its row's words. */
const actOn = (step: PlanStep, print: Print, look: FullLook): MoveStep | null => {
  const checks = { expect: print?.expect, gone: print?.gone };
  if (!('name' in step) || step.name === undefined) return 'ref' in step && step.ref !== undefined ? null : { ...step, ...checks };
  const { name, role, ...rest } = step, el = elementFor({ name, role }, print?.row, look);
  return el === null ? null : { ...rest, ref: el.ref, ...checks };
};

const isProof = (s: PlanStep | undefined): s is Extract<PlanStep, { step: 'expect' }> => s?.step === 'expect' && s.fact === 'text';
/** The acts, and the texts that proved the goal when it was kept. */
const partsOf = (kept: Kept): { readonly acts: number; readonly shows: readonly string[] } => {
  const acts = kept.steps.findLastIndex((s) => !isProof(s)) + 1;
  return { acts, shows: kept.steps.slice(acts).flatMap((s) => (isProof(s) ? [s.value] : [])) };
};

export type ReplayOn<End> = {
  readonly look: () => FullLook;
  readonly relook: () => Promise<unknown>;
  readonly made: readonly Act[];
  readonly run: (steps: readonly MoveStep[]) => Promise<{ readonly end: End } | { readonly end: null; readonly whole: boolean }>;
};
/** `shows`: every act was made and worked, and these texts proved the goal then. Null where the page differed. */
export type Replayed<End> = { readonly end: End | null; readonly shows: readonly string[] | null };

/** One kept act for the page as it is; read once more where it is not there, as what the act before led to may still
 *  have been on its way. */
const found = async <End>(kept: Kept, at: number, o: ReplayOn<End>): Promise<MoveStep | null> => {
  const step = kept.steps[at], print = kept.prints[at] ?? null;
  if (step === undefined) return null;
  const now = actOn(step, print, o.look());
  if (now !== null) return now;
  await o.relook();
  return actOn(step, print, o.look());
};

export const replay = async <End>(kept: Kept, o: ReplayOn<End>): Promise<Replayed<End>> => {
  const { acts, shows } = partsOf(kept), differs = { end: null, shows: null };
  for (let at = 0; at < acts;) {
    const act = await found(kept, at, o), next = kept.steps[at + 1];
    if (act === null) return differs;
    const steps = next?.step === 'dialog' ? [act, next] : [act], from = o.made.length, ran = await o.run(steps);
    if (ran.end !== null) return { end: ran.end, shows: null };
    if (o.made.length === from || !o.made.slice(from).every(worked)) return differs;
    at += steps.length;
  }
  return { end: null, shows };
};
