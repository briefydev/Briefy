// The arbiter (the owner's fix 3, 2026-09-16): **one judge, called only at gates**, and by Briefy's code alone. The
// worker's own session holds every judgement a model could add, so no model is asked here:
//
//   (a) a report the verifier refused → `retry(note)` · `accept` · `ask` · `kill`: the loop's own retry until it is
//       spent, and **the same check failing twice with the same output never runs a third time** — that is the
//       owner's rule. A spent loop asks where somebody can be asked (not full-auto).
//   (c) a task done → `none` · `one-call` · `session`: the review the task's size alone earns (`review.ts`).
import { KILL } from '../core/budgets.js';
import { unclocked } from '../core/check-words.js';

export type Size = 'trivial' | 'small' | 'large';
const SIZES: readonly Size[] = ['trivial', 'small', 'large'];
export const asSize = (text: string): Size | null => SIZES.find((s) => s === text.trim()) ?? null;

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
  /** Somebody can be asked: the dial is below full-auto. */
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
const defaultRecourse = (ask: Pick<RecourseAsk, 'repeated' | 'retries'>): Recourse => {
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

/** A line measured with every number masked whole, its decimals with it: a duration that grew a digit never moves
 *  a cut (`verify.ts tail`), and a pid in a temp path is no other failing case (`own-cases.ts`). */
export const numbersMasked = (text: string): string => text.replaceAll(/\d+(?:\.\d+)?/gu, '#');

/** What a failed round is compared on across rounds: each red check's words with only its clock masked
 *  (`check-words.ts unclocked`). Whatever else changed — a count, a name, in any runner's words — is progress, never
 *  the same failure: a wrong "progress" costs one bounded round, a wrong "same" ends work that was moving. */
export const failureKey = (checks: readonly { readonly name: string; readonly ok: boolean; readonly evidence: string }[]): string =>
  checks.filter((c) => !c.ok).map((c) => `${c.name}: ${unclocked(c.evidence)}`).join('\n');
