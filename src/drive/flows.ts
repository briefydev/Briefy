// The flow cache (T22, T8; D3 "the browser is a compiler, not a runtime"): a goal that ran to done is kept as
// its steps — by the hands, the site and the goal's words — and the same goal on the same site runs them again
// with no planner turn and, when every check of its own holds, no validator either: zero model turns, the time
// the acts take. A kept step names its element by its words, never by a ref: a ref is one read's numbering, the
// words are the screen's. Beside each step, its print (D15): the words and the element's place in the document
// when it ran, so a step whose element moved is renewed while the flow stands — and a flow that was healed on
// the way supersedes the one it came from. On the daemon the cache is the store's `flows` table
// (`memory/store-flows.ts`) and outlives a restart; in memory for a test.
import { z } from 'zod';
import { step as browserStep, type Ref } from '../browser/protocol.js';
import { deviceStep } from '../device/protocol.js';
import { goalKey, type FlowRow, type FlowStore } from '../memory/store-flows.js';
import type { Look } from './hands.js';
import { byWords } from './heal.js';
import type { PlanStep } from './plan.js';
import { askStep, navigateStep } from './steps.js';

/** One step's print: the words its element was found under and where in the document it stood — null for a
 *  step that names no element (a wait, a check, a key, a navigate). */
/** `row`: what told it from another element of its role and name. `expect`, `gone`: the text the step was to bring or take
 *  away. */
export type Print = { readonly text: string; readonly path: string; readonly row?: string | undefined; readonly expect?: string | undefined; readonly gone?: string | undefined } | null;
/** A request the page made while the goal ran: what rung B replays (`browser/record-net.ts`). */
export type Request = { readonly method: string; readonly url: string; readonly type: string };
export type FlowKey = { readonly hands: string; readonly origin: string; readonly goal: string };
/** Whose flows a goal held as one conversation keeps and finds. The planner's are kept under the hands alone: it makes a kept
 *  step again without the row and the declaration that a conversation's step rests on, so neither may find the other's. */
export const talkedBy = (hands: string): string => `${hands} acts`;
/** A flow as it is kept: the row's id, its steps by their words, their prints, the requests, its module. */
export type Kept = { readonly id: number; readonly steps: readonly PlanStep[]; readonly prints: readonly Print[]; readonly requests: readonly Request[]; readonly module: string | null; readonly okRuns: number; /** Where the goal ended: '' when not known. */ readonly ended: string; /** The goal's plan declared that reaching it pays. */ readonly pays?: true };
/** A flow as it ran to done. */
export type Flow = { readonly start: string; readonly steps: readonly PlanStep[]; readonly prints: readonly Print[]; readonly requests: readonly Request[]; readonly ended?: string; readonly pays?: true };
/** One goal's flow on one site, as a workflow is learned from them (T9): the site, and the steps by their words. */
export type GoalFlow = { readonly origin: string; readonly steps: readonly PlanStep[] };

export type Flows = {
  readonly get: (key: FlowKey) => Kept | null;
  /** The goal's live flow on every site it ran to done, oldest first — this site's among them. */
  readonly everywhere: (key: FlowKey) => readonly GoalFlow[];
  /** Every live flow of one site, by its goal, the most used first: what the site's routines are read off (`routines.ts`). */
  readonly onSite: (hands: string, origin: string) => readonly { readonly goal: string; readonly steps: readonly PlanStep[]; readonly ended: string; readonly requests: readonly Request[]; readonly pays?: true }[];
  /** Kept; the flow this goal had before is superseded. The new row's id. */
  readonly put: (key: FlowKey, flow: Flow) => number;
  /** One more run to done, as it was. */
  readonly ran: (id: number) => void;
  /** Retired: the next run of its goal plans afresh. */
  readonly drop: (id: number) => void;
  readonly module: (id: number, path: string) => void;
};


/** The one place a kept flow's JSON becomes steps again: the two hands' grammars and the daemon's two (B7). */
const planStep = z.union([browserStep, deviceStep, navigateStep, askStep]);
const steps = z.array(planStep);
const print = z.object({ text: z.string(), path: z.string(), row: z.string().optional(), expect: z.string().optional(), gone: z.string().optional() }).nullable();
const prints = z.array(print);
const request = z.object({ method: z.string(), url: z.string(), type: z.string() });
const requests = z.array(request);

const parsed = <T>(schema: z.ZodType<T>, json: string, fallback: T): T => {
  try {
    const r = schema.safeParse(JSON.parse(json));
    return r.success ? r.data : fallback;
  } catch {
    return fallback;
  }
};

const keptOf = (row: FlowRow): Kept => ({ id: row.id, steps: parsed(steps, row.steps, []), prints: parsed(prints, row.fingerprint, []), requests: parsed(requests, row.requests, []), module: row.module, okRuns: row.okRuns, ended: row.ended, ...(row.pays === true ? { pays: true } : {}) });
/** A row that never recorded whether its goal pays is run by nobody: its goal is planned once more, and that plan
 *  declares it and each of its presses. */
const declares = (row: FlowRow): boolean => row.pays !== null;

/** Steps that act on one element, and steps that act on the page when they name none. */
const ON_ELEMENT: ReadonlySet<string> = new Set(['click', 'hover', 'type', 'select', 'tap']), ON_PAGE: ReadonlySet<string> = new Set(['scroll', 'swipe']);
/** Whether a kept step can find its element again on a later visit: by its words, never by a ref, which is one read's;
 *  an element with no name has nothing to be found by. */
export const findsAgain = (s: PlanStep): boolean => {
  const ref = 'ref' in s && s.ref !== undefined, name = 'name' in s && s.name !== undefined && s.name !== '';
  return ON_ELEMENT.has(s.step) ? name && !ref : !(ON_PAGE.has(s.step) && ref);
};
/** A kept flow with a step that cannot find its element again is run by nobody: its goal is planned once more. */
const runnable = (kept: Kept): Kept | null => (kept.steps.every(findsAgain) ? kept : null);

const found = (refs: readonly Ref[], role: string, name: string): Ref | undefined => {
  const want = name.toLowerCase();
  const among = refs.filter((r) => (role === '' ? r.plain !== true : r.role === role));
  return among.find((r) => r.name.toLowerCase() === want) ?? among.find((r) => r.name.toLowerCase().includes(want));
};

/** The element a step names, as the tree lists it: by its ref in the tree the plan was written on, else by
 *  its words in the tree it ran on. */
const elementOf = (step: PlanStep, written: Look, before: Look): Ref | undefined => {
  if ('ref' in step && step.ref !== undefined) return written.kept.refs.find((r) => r.ref === step.ref);
  return 'name' in step && step.name !== undefined ? found(before.kept.refs, step.role ?? '', step.name) : undefined;
};

/** A step by its words alone: the ref it carried dropped, once the words are there. */
const wordsOnly = (step: PlanStep, written: Look): PlanStep => {
  const named = byWords(step, written);
  if (named === null || !('ref' in named)) return step;
  const { ref: dropped, ...rest } = named;
  return dropped === undefined ? named : rest;
};

/** A step as a flow keeps it: by its words — and its print, from the tree it ran on. */
export const keptStep = (step: PlanStep, written: Look, before: Look): { readonly step: PlanStep; readonly print: Print } => {
  const el = elementOf(step, written, before);
  return { step: wordsOnly(step, written), print: el === undefined ? null : { text: el.name, path: el.path ?? '' } };
};

/** Whether the prints of a run match the flow's: a mismatch is a step whose element moved (D15) — the flow is
 *  renewed with the prints as they are now, and stands. */
export const samePrints = (a: readonly Print[], b: readonly Print[]): boolean => a.length === b.length && a.every((p, i) => JSON.stringify(p) === JSON.stringify(b[i]));

export const sameSteps = (a: readonly PlanStep[], b: readonly PlanStep[]): boolean => a.length === b.length && a.every((s, i) => JSON.stringify(s) === JSON.stringify(b[i]));

/** On the store: what the daemon runs on. A write that fails is the store's to say (it does, once); the flow
 *  is then the planner's again next time, which costs a turn and nothing else. */
export const flowsOn = (store: Omit<FlowStore, 'flowSites'>): Flows => ({
  get: (key) => {
    const row = store.flowOf(key.hands, key.origin, goalKey(key.goal));
    return row.ok && row.value !== null && declares(row.value) ? runnable(keptOf(row.value)) : null;
  },
  everywhere: (key) => {
    const rows = store.flowsOfGoal(key.hands, goalKey(key.goal));
    return rows.ok ? rows.value.map((row) => ({ origin: row.origin, steps: keptOf(row).steps })).filter((f) => f.steps.every(findsAgain)) : [];
  },
  onSite: (hands, origin) => {
    const rows = store.flowsOf(hands, origin);
    return rows.ok ? rows.value.filter(declares).sort((a, b) => b.okRuns - a.okRuns).map((row) => ({ goal: row.goal, ...keptOf(row) })).filter((f) => f.steps.every(findsAgain)) : [];
  },
  put: (key, flow) => {
    const id = store.keepFlow({ hands: key.hands, origin: key.origin, goalKey: goalKey(key.goal), goal: key.goal, start: flow.start, steps: JSON.stringify(flow.steps), fingerprint: JSON.stringify(flow.prints), requests: JSON.stringify(flow.requests), ended: flow.ended ?? '', pays: flow.pays === true }, Date.now());
    return id.ok ? id.value : 0;
  },
  ran: (id) => {
    store.flowRan(id, Date.now());
  },
  drop: (id) => {
    store.retireFlow(id);
  },
  module: (id, path) => {
    store.setFlowModule(id, path);
  },
});
