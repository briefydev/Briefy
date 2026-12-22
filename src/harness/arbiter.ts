// The arbiter: **one judge, called only at gates**. Two gates are code; one asks a model:
//
//   (a) a report the verifier refused → `retry(note)` · `accept` · `ask` · `kill`: the loop's own retry until it is
//       spent, and **the same check failing twice with the same output never runs a third time** — that is the
//       owner's rule. A spent loop asks where somebody can be asked (not full-auto).
//   (b) a declared check red the same way before the task began → whether the task asked for it to pass: one call on
//       the judge's model, since only the task's own words can say so (`recourse.ts answered`).
//   (c) a task done → `none` · `one-call` · `session`: the review the task's size alone earns (`review.ts`).
import { z } from 'zod';
import { GOAL, KILL } from '../core/budgets.js';
import { unclocked } from '../core/check-words.js';
import { err, ok, type Result } from '../core/result.js';
import type { Once } from './answerer.js';
import { reviewJson } from './review-output.js';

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

/** A declared check red the same way before the task began: the task as it was filed, what its owner has said to it since
 *  (`goal-requirements.ts ownerSaid`, '' for nothing), and the check by name and command. */
type WantedAsk = { readonly taskId: string; readonly task: string; readonly owner: string; readonly check: string; readonly run: string };
/** The judge's model, asked on a task's behalf: its spend is that task's. */
export type JudgeModel = (taskId: string) => Once;

export type Arbiter = {
  readonly recourse: (ask: RecourseAsk) => Promise<Recourse>;
  /** Whether the task asked for this check to pass; null where no model is set up, so nobody was asked; or why the judge's model gave no answer. */
  readonly wanted: (ask: WantedAsk) => Promise<Result<boolean | null, string>>;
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

const wantedSchema = z.object({ asked: z.boolean() });
const wantedPrompt = (a: WantedAsk): string => [
  'A coding task was finished with one of the repository\'s own declared checks red, and that check was red the same way before the task began.',
  'Say whether the task asked for this check to pass: to make it green, or to fix what it tests. Answer with {"asked": true} or {"asked": false} and nothing else.',
  `The task, as it was filed:\n${a.task}`,
  ...(a.owner === '' ? [] : [`What its owner has said to it since, which wins over the filed words:\n${a.owner}`]),
  `The check: ${a.check}, which runs \`${a.run}\``,
].join('\n\n');

/** Gate (b) on `model`, the judge's, its answer one line of JSON; with no model nobody is asked, null, and the caller says so. */
const wantedOn = (model: JudgeModel | undefined) => async (a: WantedAsk): Promise<Result<boolean | null, string>> => {
  if (model === undefined) return ok(null);
  const said = await model(a.taskId)(wantedPrompt(a), GOAL.judgeTokens);
  if (!said.ok) return said;
  const answer = reviewJson(said.value, wantedSchema);
  return answer === null ? err('its model answered something other than {"asked": true} or {"asked": false}') : ok(answer.asked);
};

/** The judge's gates: a spent loop asks where somebody can, a red-before check is put to `model`, and the review is the size's. */
export const arbiterOn = (model?: JudgeModel): Arbiter => ({
  recourse: (ask) => {
    const fallback = defaultRecourse(ask);
    return Promise.resolve(fallback.kind === 'kill' && ask.canAsk ? { kind: 'ask' } : fallback);
  },
  wanted: wantedOn(model),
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
