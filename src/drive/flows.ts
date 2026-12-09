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
export type Print = { readonly text: string; readonly path: string } | null;
/** A request the page made while the goal ran: what rung B replays (`browser/record-net.ts`). */
export type Request = { readonly method: string; readonly url: string; readonly type: string };
export type FlowKey = { readonly hands: string; readonly origin: string; readonly goal: string };
/** A flow as it is kept: the row's id, its steps by their words, their prints, the requests, its module. */
export type Kept = { readonly id: number; readonly steps: readonly PlanStep[]; readonly prints: readonly Print[]; readonly requests: readonly Request[]; readonly module: string | null; readonly okRuns: number; /** Where the goal ended: '' when not known. */ readonly ended: string };
/** A flow as it ran to done. */
export type Flow = { readonly start: string; readonly steps: readonly PlanStep[]; readonly prints: readonly Print[]; readonly requests: readonly Request[]; readonly ended?: string };
/** One goal's flow on one site, as a workflow is learned from them (T9): the site, and the steps by their words. */
export type GoalFlow = { readonly origin: string; readonly steps: readonly PlanStep[] };

export type Flows = {
  readonly get: (key: FlowKey) => Kept | null;
  /** The goal's live flow on every site it ran to done, oldest first — this site's among them. */
  readonly everywhere: (key: FlowKey) => readonly GoalFlow[];
  /** Every live flow of one site, by its goal, the most used first: what the site's routines are read off (`routines.ts`). */
  readonly onSite: (hands: string, origin: string) => readonly { readonly goal: string; readonly steps: readonly PlanStep[]; readonly ended: string; readonly requests: readonly Request[] }[];
  /** Kept; the flow this goal had before is superseded. The new row's id. */
  readonly put: (key: FlowKey, flow: Flow) => number;
  /** One more run to done, as it was. */
  readonly ran: (id: number) => void;
  /** Retired: the next run of its goal plans afresh. */
  readonly drop: (id: number) => void;
  readonly module: (id: number, path: string) => void;
};

const keyOf = (k: FlowKey): string => [k.hands, k.origin, goalKey(k.goal)].join('|');
/** The same key without its site: one goal on whichever hands, wherever it ran. */
const goalOf = (k: FlowKey): string => [k.hands, goalKey(k.goal)].join('|');
const sansOrigin = (keyed: string): string => keyed.split('|').filter((_, i) => i !== 1).join('|');

/** The one place a kept flow's JSON becomes steps again: the two hands' grammars and the daemon's two (B7). */
const planStep = z.union([browserStep, deviceStep, navigateStep, askStep]);
const steps = z.array(planStep);
const print = z.object({ text: z.string(), path: z.string() }).nullable();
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

const keptOf = (row: FlowRow): Kept => ({ id: row.id, steps: parsed(steps, row.steps, []), prints: parsed(prints, row.fingerprint, []), requests: parsed(requests, row.requests, []), module: row.module, okRuns: row.okRuns, ended: row.ended });

const found = (refs: readonly Ref[], role: string, name: string): Ref | undefined => {
  const want = name.toLowerCase();
  const among = refs.filter((r) => role === '' || r.role === role);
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

/** In memory: a test's, or a daemon with no store. */
export const createFlows = (): Flows => {
  const kept = new Map<string, Kept>();
  const ids = new Map<number, string>();
  let next = 0;
  const patch = (id: number, change: (row: Kept) => Kept): void => {
    const k = ids.get(id);
    const row = k === undefined ? undefined : kept.get(k);
    if (k !== undefined && row !== undefined) kept.set(k, change(row));
  };
  const origins = new Map<string, string>();
  const goals = new Map<string, string>();
  return {
    get: (key) => kept.get(keyOf(key)) ?? null,
    onSite: (hands, origin) => [...kept.entries()].filter(([k]) => k.startsWith(`${hands}|${origin}|`)).sort(([, a], [, b]) => b.okRuns - a.okRuns).map(([k, row]) => ({ goal: goals.get(k) ?? '', steps: row.steps, ended: row.ended, requests: row.requests })),
    everywhere: (key) =>
      [...kept.entries()].filter(([k]) => sansOrigin(k) === goalOf(key)).sort(([, a], [, b]) => a.id - b.id).map(([k, row]) => ({ origin: origins.get(k) ?? '', steps: row.steps })),
    put: (key, flow) => {
      next += 1;
      const before = kept.get(keyOf(key));
      kept.set(keyOf(key), { id: next, steps: flow.steps, prints: flow.prints, requests: flow.requests, module: before?.module ?? null, okRuns: 1, ended: flow.ended ?? '' });
      ids.set(next, keyOf(key));
      origins.set(keyOf(key), key.origin);
      goals.set(keyOf(key), key.goal);
      return next;
    },
    ran: (id) => {
      patch(id, (row) => ({ ...row, okRuns: row.okRuns + 1 }));
    },
    drop: (id) => {
      const k = ids.get(id);
      if (k !== undefined) kept.delete(k);
    },
    module: (id, path) => {
      patch(id, (row) => ({ ...row, module: path }));
    },
  };
};

/** On the store: what the daemon runs on. A write that fails is the store's to say (it does, once); the flow
 *  is then the planner's again next time, which costs a turn and nothing else. */
export const flowsOn = (store: Omit<FlowStore, 'flowSites'>): Flows => ({
  get: (key) => {
    const row = store.flowOf(key.hands, key.origin, goalKey(key.goal));
    return row.ok && row.value !== null ? keptOf(row.value) : null;
  },
  everywhere: (key) => {
    const rows = store.flowsOfGoal(key.hands, goalKey(key.goal));
    return rows.ok ? rows.value.map((row) => ({ origin: row.origin, steps: keptOf(row).steps })) : [];
  },
  onSite: (hands, origin) => {
    const rows = store.flowsOf(hands, origin);
    return rows.ok ? [...rows.value].sort((a, b) => b.okRuns - a.okRuns).map((row) => ({ goal: row.goal, ...keptOf(row) })) : [];
  },
  put: (key, flow) => {
    const id = store.keepFlow({ hands: key.hands, origin: key.origin, goalKey: goalKey(key.goal), goal: key.goal, start: flow.start, steps: JSON.stringify(flow.steps), fingerprint: JSON.stringify(flow.prints), requests: JSON.stringify(flow.requests), ended: flow.ended ?? '' }, Date.now());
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
