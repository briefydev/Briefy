// The arbiter (the owner's fix 3, 2026-09-16): **one judge, called only at gates**, and by Briefy's code alone. The
// worker's own session holds every judgement a model could add, so no model is asked here:
//
//   (a) a report the verifier refused → `retry(note)` · `accept` · `ask` · `kill`: the loop's own retry until it is
//       spent, and **the same check failing twice with the same output never runs a third time** — that is the
//       owner's rule. A spent loop asks where somebody can be asked (not full-auto, no `never ask me`).
//   (c) a task done → `none` · `one-call` · `session`: the review the task's size alone earns (`review.ts`).
//
// `harness/judge.ts` is P11's judge: the owner's standing rules against one act, a table that refuses. This is the
// pipeline's. Two judges, two questions, and the names say which.
import { KILL } from '../core/budgets.js';

export type Size = 'trivial' | 'small' | 'large';
const SIZES: readonly Size[] = ['trivial', 'small', 'large'];
export const asSize = (text: string): Size | null => SIZES.find((s) => s === text.trim()) ?? null;

/** The size, and — where the line asks for no change to the repo at all — what it is instead ("a greeting"), else
 *  empty. Asked here, before anything is expanded, so a worker can start once the line is sized (S205). */
export type Sized = { readonly size: Size; readonly nothing: string; readonly sizeReason?: string };
/** How much review a finished task is worth. `session` is today's reviewer task; `one-call` is one provider
 *  call with the diff (fix 4); `none` is the row saying so. */
type Depth = 'none' | 'one-call' | 'session';

/** What becomes of a report the verifier refused. `retry` carries the note the next leg reads; `ask` is the
 *  owner's card; `kill` is the task failing on the verifier's word, as it did once the loop was spent. */
export type Recourse = { readonly kind: 'retry'; readonly note: string } | { readonly kind: 'accept'; readonly why: string } | { readonly kind: 'ask' } | { readonly kind: 'kill'; readonly why: string };

type RecourseAsk = {
  /** This same failure came back after a retry: the same check, the same output. Retry is not on offer. */
  readonly repeated: boolean;
  /** Reports sent back so far this run. */
  readonly retries: number;
  /** Somebody can be asked: the dial is below full-auto and no `never ask me` is kept. */
  readonly canAsk: boolean;
};

type DepthAsk = { readonly size: Size };

export type Arbiter = {
  readonly recourse: (ask: RecourseAsk) => Promise<Recourse>;
  readonly depth: (ask: DepthAsk) => Promise<Depth>;
};

/** The code half of gate (a): whether a retry is on offer at all. **The same check failing twice with the same
 *  output never runs a third time** — that is the owner's rule, and the loop it replaces ran it three times. */
const mayRetry = (ask: Pick<RecourseAsk, 'repeated' | 'retries'>): boolean => !ask.repeated && ask.retries < KILL.verifyRetries;

/** What the verifier's own send-back says, which is the note the loop always gave. */
const LOOP_NOTE = 'fix what the verifier refused and report again';

/** The default of gate (a): the loop as it was, one round shorter where the failure repeated. */
export const defaultRecourse = (ask: Pick<RecourseAsk, 'repeated' | 'retries'>): Recourse => {
  if (mayRetry(ask)) return { kind: 'retry', note: LOOP_NOTE };
  return { kind: 'kill', why: ask.repeated ? 'the same check refused it twice with the same output' : 'the retries are spent' };
};

/** The default of gate (c): the review the size alone earns. */
const defaultDepth = (size: Size): Depth => {
  if (size === 'trivial') return 'none';
  return size === 'small' ? 'one-call' : 'session';
};

/** The judge's two gates, in code: a spent loop asks where somebody can, and the review is the size's. */
export const arbiterOn = (): Arbiter => ({
  recourse: (ask) => {
    const fallback = defaultRecourse(ask);
    return Promise.resolve(fallback.kind === 'kill' && ask.canAsk ? { kind: 'ask' } : fallback);
  },
  depth: (ask) => Promise.resolve(defaultDepth(ask.size)),
});

/** Output as it compares across rounds: numbers vary run to run — a duration, a pid, a port — and the same
 *  failure with a different millisecond count is the same failure. A number is masked whole, its decimals with
 *  it: `0.9ms` one round and `12ms` the next are one duration, not two failures. */
export const numbersMasked = (text: string): string => text.replaceAll(/\d+(?:\.\d+)?/gu, '#');

/** The line a failed check's evidence is compared on across rounds, its numbers masked. */
export const failureKey = (checks: readonly { readonly name: string; readonly ok: boolean; readonly evidence: string }[]): string =>
  checks
    .filter((c) => !c.ok)
    .map((c) => `${c.name}: ${numbersMasked(c.evidence)}`)
    .join('\n');
