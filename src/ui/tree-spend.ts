// What a worker's usage adds to the tree's figures, beside `tree.ts` (which is at its line cap): the tokens a worker
// has spent, and the task's turn under way at list price (step 4, 2026-10-13: a key worker read `$0.00` all turn).
import type { Stamped } from '../core/events.js';
import type { WorkerNode } from './tree.js';

type Usage = Extract<Stamped, { type: 'worker.usage' }>;

export const tokensOf = (w: WorkerNode | undefined, u: Usage['usage']): WorkerNode['tokens'] => ({
  input: (w?.tokens.input ?? 0) + u.input,
  output: (w?.tokens.output ?? 0) + u.output,
  cacheRead: (w?.tokens.cacheRead ?? 0) + u.cacheRead,
});

/** The task's estimate after a usage: a mid-turn estimate replaces the last; a billed usage ends it; a bare context
 *  reading — no price, no tokens — leaves it. */
export const estimateAfter = (task: { readonly estimateUsd: number } | undefined, e: Usage): number => e.estimateUsd ?? (e.costUsd > 0 || e.usage.input + e.usage.output > 0 ? 0 : (task?.estimateUsd ?? 0));
