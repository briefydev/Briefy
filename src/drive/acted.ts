// What a goal's runs may have done to the site, for a goal that ends unfinished: whoever asked for it reads which presses
// ran before asking again, or a message goes out twice. It is read off the steps and how each run ended, never off the
// page: a press counts unless its plan declared that it only reads, and a run whose end nobody heard may have pressed.
import type { ActingHands, Hands, Look, Ran, Receipt } from './hands.js';
import { byWords, failedKind } from './heal.js';
import { stepSaid, type PlanStep, type RunStep } from './plan.js';
import { isPress, outcomeOf } from './simulate.js';
import { declaredOf } from './steps.js';
import type { Took } from './took.js';

/** `meant`: what its plan meant it to do, '' where it gave none. */
type Press = { readonly said: string; readonly meant: string; readonly ran: boolean };
type Ending = { readonly done: boolean; readonly line: string };
export type Acted = {
  /** The hands, each run's presses kept in order. */
  readonly on: (h: Hands) => Hands;
  /** The same of hands that answer each act. */
  readonly acting: (h: ActingHands) => ActingHands;
  /** The presses for a later goal of the same request. */
  readonly took: () => readonly Took[];
  /** The presses in words, '' for none. */
  readonly said: () => string;
  /** An unfinished ending with the presses in its line; a finished one as it is. */
  readonly ending: <T extends Ending>(o: T) => T;
  /** The goal is done: whoever goes on has nothing to be told of its presses. */
  readonly over: () => void;
};

/** The most presses one line names. */
const NAMED = 10;
const listed = (presses: readonly string[]): string => `${presses.length > NAMED ? `(the last ${String(NAMED)} of ${String(presses.length)}; the ones before are not kept) ` : ''}${presses.slice(-NAMED).join('; ')}`;

/** Choosing a value counts as a press here: a page may save it as it is chosen. */
const mayChange = (s: RunStep): boolean => (isPress(s) || s.step === 'select') && declaredOf(s) !== 'reads';
/** Steps that put something of the user's in: said by where, never by what. */
const FILLS: ReadonlySet<PlanStep['step']> = new Set(['select', 'paste', 'keys']);
const whereSaid = (s: PlanStep): string => [s.step, 'ref' in s ? s.ref : undefined, 'name' in s && s.name !== undefined ? `"${s.name}"` : undefined].filter((x) => x !== undefined).join(' ');
/** A press by the words the screen had for it. */
const pressOf = (s: RunStep, basis?: Look): Omit<Press, 'ran'> => {
  const step = (basis === undefined ? null : byWords(s, basis)) ?? s;
  return { said: FILLS.has(step.step) ? whereSaid(step) : stepSaid(step), meant: outcomeOf(s) };
};
const withMeaning = ({ said, meant }: Press): string => (meant === '' ? said : `${said} (meant to do: ${meant})`);
/** For words kept past the goal: a plan's own sentence can quote what was typed. */
const alone = ({ said }: Press): string => said;
/** Whether the step that failed was refused before anything was sent to the page. */
const refused = (ran: Ran): boolean => ran.needsObservation === true || failedKind(ran.error) !== 'failed';

const pressed = (s: PlanStep): s is RunStep => s.step !== 'navigate' && s.step !== 'ask' && mayChange(s);
const answered = (receipts: readonly Receipt[], basis: Look): readonly Press[] =>
  receipts.flatMap(({ step, outcome }) => (pressed(step) && outcome !== 'failed' && outcome !== 'held' ? [{ ...pressOf(step, basis), ran: outcome !== 'unknown' }] : []));

const kept = (steps: readonly RunStep[], ran: Ran, basis?: Look): readonly Press[] => {
  const failedAt = ran.error === '' || refused(ran) ? -1 : ran.done;
  return steps.flatMap((s, i) => (mayChange(s) && (i < ran.done || i === failedAt) ? [{ ...pressOf(s, basis), ran: i < ran.done }] : []));
};

/** `keep` hears the presses by their controls alone each time they change, before the run that makes them starts; '' for none. */
export const actedOn = (keep: (said: string) => void = () => undefined): Acted => {
  const presses: Press[] = [];
  let last = '';
  const words = (of: (p: Press) => string): string => {
    const ran = presses.filter((p) => p.ran).map(of);
    const maybe = [...new Set(presses.filter((p) => !p.ran).map(of).filter((w) => !ran.includes(w)))];
    if (presses.length === 0) return '';
    return [
      ...(ran.length === 0 ? [] : [`these steps ran on the page, their effect not confirmed: ${listed(ran)}`]),
      ...(maybe.length === 0 ? [] : [`these may have run: ${listed(maybe)}`]),
      'look at the page before doing any of them again',
    ].join(' · ');
  };
  const said = (): string => words(withMeaning);
  const tell = (): void => {
    const now = words(alone);
    if (now === last) return;
    last = now;
    keep(now);
  };
  return {
    on: (h) => ({
      ...h,
      run: async (steps, basis) => {
        const from = presses.length;
        // Kept as unknown until the run says how it ended, so a goal cut off in the middle of one still names them.
        presses.push(...steps.filter(mayChange).map((s) => ({ ...pressOf(s, basis), ran: false })));
        tell();
        const ran = await h.run(steps, basis);
        if (ran.ok) presses.splice(from, presses.length, ...kept(steps, ran.value, basis));
        tell();
        return ran;
      },
    }),
    acting: (h) => ({
      ...h,
      act: async (steps, basis) => {
        const from = presses.length;
        presses.push(...steps.filter(pressed).map((s) => ({ ...pressOf(s, basis), ran: false })));
        tell();
        const did = await h.act(steps, basis);
        presses.splice(from, presses.length, ...(did.ok ? answered(did.value.receipts, basis) : []));
        tell();
        return did;
      },
    }),
    took: () => presses.map((p) => ({ what: p.said, seen: p.ran ? 'changed' : 'unknown' })),
    said,
    ending: (o) => (o.done || presses.length === 0 ? o : { ...o, line: `${o.line} · ${said()}` }),
    over: () => { presses.length = 0; tell(); },
  };
};
/** The caller's own record, or one for this goal alone. */
export const actedIn = (given: Acted | undefined): Acted => given ?? actedOn();
