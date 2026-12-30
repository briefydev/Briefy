// Test-only: the model door as the driver's tests script it (R7): one `Once` that answers a fixed text and
// keeps every prompt it was given, so a test reads what the planner, the validator or the look ahead was told.
import { err, ok, type Result } from '../core/result.js';
import type { Once } from '../harness/answerer.js';
import { expect, vi } from 'vitest';
import type { DriveDeps } from './drive.js';
import { findsAgain, type FlowKey, type Flows, type Kept } from './flows.js';
import { goalKey } from '../memory/store-flows.js';
import type { Answer, Asked } from '../browser/protocol.js';
import type { Acted } from './hands.js';
import type { Backend } from '../browser/backend.js';
import { createCalls } from '../browser/calls.js';
import { inTurn, TURN_STOPPED } from '../browser/read.js';
import type { WorkerDrive } from './worker.js';

/** Immediate route facts, with a test-controlled load and answer for each recorded browser call. */
export const scriptedBrowser = (tabId: number, answer: (call: Asked) => Result<Answer, string> | Promise<Result<Answer, string>>, options: { readonly loaded: () => boolean; readonly left?: () => void }): { readonly link: Backend; readonly asked: Asked[] } => {
  const calls = createCalls();
  const asked: Asked[] = [];
  const ask: Backend['ask'] = (call) => {
    asked.push(call);
    if (call.type === 'navigate') {
      calls.pushed(tabId, { kind: 'route', data: { url: call.url } });
      if (options.loaded()) calls.pushed(tabId, { kind: 'loaded', data: { url: call.url } });
    }
    return Promise.resolve(answer(call));
  };
  return { asked, link: { ask, onFact: (listen) => {
    const leave = calls.onFact(listen);
    return () => { options.left?.(); leave(); };
  } } };
};

/** Each pending page wait owns one timer; cancelling it returns the public stopped result. */
export const cancelBrowserWait = async (waiting: Promise<Result<unknown, string>>, stop: AbortController): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  stop.abort();
  expect(await waiting).toEqual(err(TURN_STOPPED));
};

/** Finish actual lane work before restoring the test clock, even when an assertion failed. */
export const finishCancelledTurn = async (stop: AbortController, caller: string, release?: () => void): Promise<void> => {
  stop.abort();
  release?.();
  try { await inTurn(caller, () => Promise.resolve()); } finally { vi.useRealTimers(); }
};

/** What came of each act of a batch, in order. */
export const outcomes = (a: Acted): readonly string[] => a.receipts.map((r) => r.outcome);

/** A conversation whose model answers each message with the move `next` makes of it. */
export const conversing = (next: (text: string) => object): NonNullable<WorkerDrive['converse']> => (tool) => {
  const never = new AbortController();
  return Promise.resolve(ok({ say: ({ text }) => Promise.resolve(ok({ move: tool.shape.parse(next(text)) })), signal: () => never.signal, close: () => Promise.resolve() }));
};

/** A door that says `text` to every prompt, and keeps the prompts in `prompts`. */
export const saying = (text: string, prompts: string[] = []): Once => (prompt: string): Promise<Result<string, string>> => {
  prompts.push(prompt);
  return Promise.resolve(ok(text));
};

const OPEN_MS = 13_000;
const FIRST_LOOK_MS = 17_000;
const PLAN_MS = 200;
const VERDICT_MS = 300;
const RUN_MS = 700;
const LOOK_MS = 1100;

/** T49 (2026-09-20): charge distinct, controlled time inside the real model and hands awaits.
 *  Only Date is fake: the browser's wire, route and idle events still run as scripted. */
export const withGoalClock = async <T>(deps: DriveDeps, run: (deps: DriveDeps) => Promise<T>): Promise<T> => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  const during = async <A>(ms: number, work: () => Promise<A>): Promise<A> => {
    const answer = await work();
    vi.setSystemTime(Date.now() + ms);
    return answer;
  };
  try {
    return await run({
      ...deps,
      once: (...args) => during(PLAN_MS, () => deps.once(...args)),
      cheap: (...args) => during(VERDICT_MS, () => deps.cheap(...args)),
      open: async (url) => {
        const opened = await during(OPEN_MS, () => deps.open(url));
        if (!opened.ok) return opened;
        const hands = opened.value;
        let first = true;
        return ok({
          ...hands,
          look: () => {
            const ms = first ? FIRST_LOOK_MS : LOOK_MS;
            first = false;
            return during(ms, () => hands.look());
          },
          run: (steps, basis) => during(RUN_MS, () => hands.run(steps, basis)),
        });
      },
    });
  } finally {
    vi.useRealTimers();
  }
};

const keyOf = (k: FlowKey): string => [k.hands, k.origin, goalKey(k.goal)].join('|');
const sansOrigin = (keyed: string): string => keyed.split('|').filter((_, i) => i !== 1).join('|');
/** The same key without its site: one goal on whichever hands, wherever it ran. */
const goalOf = (k: FlowKey): string => [k.hands, goalKey(k.goal)].join('|');
/** Flows kept in memory, for a test with no store. */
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
    // The store's rule: a flow with a step that cannot find its control again is given to nobody.
    get: (key) => { const row = kept.get(keyOf(key)); return row?.steps.every(findsAgain) === true ? row : null; },
    onSite: (hands, origin) => [...kept.entries()].filter(([k, row]) => k.startsWith(`${hands}|${origin}|`) && row.steps.every(findsAgain)).sort(([, a], [, b]) => b.okRuns - a.okRuns).map(([k, row]) => ({ goal: goals.get(k) ?? '', steps: row.steps, ended: row.ended, requests: row.requests, ...(row.pays === true ? { pays: true } : {}) })),
    everywhere: (key) =>
      [...kept.entries()].filter(([k, row]) => sansOrigin(k) === goalOf(key) && row.steps.every(findsAgain)).sort(([, a], [, b]) => a.id - b.id).map(([k, row]) => ({ origin: origins.get(k) ?? '', steps: row.steps })),
    put: (key, flow) => {
      next += 1;
      const before = kept.get(keyOf(key));
      kept.set(keyOf(key), { id: next, steps: flow.steps, prints: flow.prints, requests: flow.requests, module: before?.module ?? null, okRuns: 1, ended: flow.ended ?? '', ...(flow.pays === true ? { pays: true } : {}) });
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

/** Advance the goal's clock while browser and model timeout timers still run normally. */
export const withDateClock = async (run: () => Promise<void>): Promise<void> => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  try { await run(); } finally { vi.useRealTimers(); }
};
