// One call, the diff, the other model (fix 4 — review scaled, not skipped). A `small` change is not worth a
// reviewer's own session on the branch — 51 s and $0.78 of a 170 s README line (tasks 2026-09-16, measured) —
// and not worth nothing either. So the judge's `one-call` is exactly that: the diff and the spec put to one
// stateless call on a model that did not write the change, findings back as JSON, no worker row on the rail.
//
// The model is a rung of the front's own ladder (`ladder.ts`), the cheapest one whose model is not the writer's:
// the front's aside is the one provider path every stateless call already rides (`answerer.ts Once`), and a
// review by the same model beats none, so the writer's own model is the last resort and is named as such.
import { z } from 'zod';
import { REVIEW } from '../core/budgets.js';
import { collide, sameModel, splitIdentity } from '../workers/adapter.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { FINDING_PLACED, findingSchema, type Finding } from '../workers/report.js';
import { isBlocking, setDown, SEVERITIES } from './severity.js';
import type { Rung } from './ladder.js';
import { reviewerAsk, type ReviewerJob } from './review-session.js';
import { prepareReviewers } from './review-filing.js';
import { lineOf } from '../providers/models.js';
import { CHECK_REFUSAL, REVIEW_CHECK_EXAMPLE, type ReviewCheckAnswer } from '../workers/review-check.js';
import { checkAnswer, lostItemWhy, reviewJson } from './review-output.js';
import { isObject } from '../core/schema.js';

/** What one call found, and who it was put to (a rung's name: `<sign-in>:<model>`). */
export type Called = { readonly findings: readonly Finding[]; readonly by: string; readonly reviewInput?: string; readonly check?: ReviewCheckAnswer };

/** A batch publishes one verdict and executes one check supplied by that verdict's reviewer. */
export const combinedReviews = (parts: readonly Called[], input?: string): Called => {
  const by = parts[0]?.by ?? '';
  const check = parts.find((part) => part.by === by && part.check !== undefined)?.check;
  return { findings: parts.flatMap((part) => part.findings), by, ...(check === undefined ? {} : { check }), ...(input === undefined ? {} : { reviewInput: input }) };
};

/** What the call is given: the task's own review line (`review.ts reviewLineOf` — the ask, the owner's settled word
 *  on scope above the spec (S98), the spec, what to report), the repo's decisions (`decided.ts decidedBlock`, '' for none — T27), the diff, and who wrote it. */
export type CallInput = { readonly line: string; readonly decided?: string; readonly diff: string; /** The touched files whole (`review-files.ts`), '' for none. */ readonly files?: string; readonly wrote: string; readonly rungs: readonly Rung[]; readonly job?: ReviewerJob };

const PREFIX = 'You are reviewing a change, not fixing it. You are shown the task, its spec, what the repo decided, the diff, and the files it touches as the branch leaves them — nothing else. A claim about code you were not shown is a guess, not a finding: leave it out rather than write "if X does not exist". Answer with the JSON object asked for and nothing else: no prose, no fences.';
/** The severities come from `severity.ts`: the words the answer is judged by are the words it was asked for,
 *  and a vocabulary written twice is how a `must-fix` came back that no reader counted (T57 row 1). */
const SHAPE = `Answer: {"findings":[{"path":"src/x.ts","line":12,"severity":"${SEVERITIES.join('|')}","claim":"what is wrong, with the evidence","input":"sum([1, 2]) returns 4, not 3","reach":"common|rare"}],"review_check":${JSON.stringify(REVIEW_CHECK_EXAMPLE)}} — return check source or {"reason":"why no check can run"} in review_check; an empty findings list when nothing is wrong. ${FINDING_PLACED}`;
/** **Only a confirmed, ordinary failure blocks** (the review race of 2026-12-03: 8 of 43 good diffs refused, every
 *  blocker on an edge real use seldom meets or on a path the diff does not run). Each blocking finding names its own
 *  failing input and how often real use meets it; `confirmedOnly` below reads those two words, not the prose. */
const CONFIRM = 'Before you call a finding blocker or must-fix, confirm it against the code shown: trace one concrete input through the changed lines to the wrong result, and put that input and result in "input". Then say in "reach" how often real use of this change meets that input: "common" for an ordinary call, value or command that real use makes; "rare" for an edge — numbers past 2^53, characters outside the Basic Multilingual Plane, unusual flags, aliases or wrappers, recursive or self-referencing corners, combinations nobody wrote a test for. List the common failure before the rare. A rare edge, a path you could not trace to a wrong result, a guess about code you were not shown, a style choice or a scope worry is a nit, never a blocker.';

/** Every item a finding, or the answer is not one: an item with no path or line was dropped here and the rest filed
 *  as the whole review, so the one thing the reviewer could not place was the one thing nobody saw. An answer that
 *  loses an item is the caller's cue for a session, like any answer that is not findings. */
const answerSchema = z.object({ findings: z.array(findingSchema.extend({ input: z.string().optional(), reach: z.string().optional() })) });
type Answered = z.infer<typeof answerSchema>['findings'][number];

/** **A blocker stands only on its own confirmation** (the race above). One that answers the confirmation but names no
 *  failing input, or says only a rare edge meets it, is set down to a nit that says why — kept, never deleted. One in
 *  the older shape, with neither word, says nothing either way and stands as it was said. */
const confirmedOnly = (found: readonly Answered[]): readonly Finding[] => found.map(({ input, reach, ...f }): Finding => {
  if (!isBlocking(f.severity) || (input === undefined && reach === undefined)) return f;
  const shown = input?.trim() ?? '';
  if (shown === '') return setDown(f, 'it names no input that goes wrong');
  return reach?.trim().toLowerCase() === 'common' ? f : setDown(f, `no ordinary use is shown to meet it, only ${shown}`);
});
const looseSchema = z.object({ findings: z.array(z.unknown()) });
const saidIn = (item: unknown, key: string): string | null => (isObject(item) && typeof item[key] === 'string' ? item[key] : null);
/** Why an answer is no findings: one that is a list with an item out of place says so, and what the list held. */
const notFindings = (by: string, text: string): string => {
  const loose = reviewJson(text, looseSchema);
  if (loose === null) return `${by} answered something other than findings`;
  const kept = loose.findings.flatMap((item) => findingSchema.safeParse(item).data ?? []);
  const unplaced = loose.findings.flatMap((item) => {
    const claim = findingSchema.safeParse(item).success ? null : saidIn(item, 'claim');
    return claim === null ? [] : [`${saidIn(item, 'severity') ?? 'finding'} — ${claim}`];
  });
  return lostItemWhy(`${by}'s`, kept, unplaced);
};

/** The diff, never past the budget: what a cut loses is the tail of the patch, and the answer says so. */
const within = (diff: string): string => (diff.length <= REVIEW.oneCallChars ? diff : `${diff.slice(0, REVIEW.oneCallChars)}\n… diff cut at ${String(REVIEW.oneCallChars)} characters`);
const promptOf = (i: CallInput): string => [PREFIX, i.line, ...(i.decided === undefined || i.decided === '' ? [] : [i.decided]), SHAPE, CONFIRM, `The diff:\n${within(i.diff)}`, ...(i.files === undefined || i.files === '' ? [] : [`The files it touches, whole:\n${i.files}`])].join('\n\n');

/** Goal checks prefer their own reviewer and substitute an unused owner-named or same-line model; when none
 *  qualifies, the existing rule below takes the first unused rung and the selection says so. The caller supplies
 *  authorized rungs in its existing fallback order (cheapest first). */
export type ReviewerOptions = {
  readonly preferred: string;
  readonly writers: readonly string[];
  readonly permitted: readonly string[];
};
export type ReviewerSelection = { readonly identity: string; readonly reason: string; readonly rung: Rung };

const knownIdentity = (identity: string): boolean => {
  const { adapter, model } = splitIdentity(identity);
  return adapter !== '' && model !== '' && !/\s/u.test(identity);
};

/** A writer used a rung's model: the same model through any sign-in, and a side that names no model fails closed on
 *  its own adapter (`collide`), so a bare route is kept only when no writer is on that adapter. */
const usedBy = (writer: string, rung: string): boolean => {
  const w = splitIdentity(writer).model;
  const r = splitIdentity(rung).model;
  return collide(writer, rung) || (w !== '' && r !== '' && sameModel(r, w));
};

/** Why the configured reviewer did not review: a writer used its model, or no authorized route offers it. */
const missedBecause = (options: ReviewerOptions, writers: readonly string[]): string => {
  if (!knownIdentity(options.preferred)) return 'no reviewer model is configured';
  return `${options.preferred} ${writers.some((w) => usedBy(w, options.preferred)) ? 'was used by a writer' : 'is unavailable'}`;
};

const substitutionReason = (options: ReviewerOptions, writers: readonly string[], picked: Rung): string => {
  const permission = options.permitted.some((id) => sameModel(splitIdentity(id).model, splitIdentity(picked.name).model)) ? 'named by an owner role' : 'in the reviewer model family';
  return `${missedBecause(options, writers)}; unused model ${permission}`;
};

/** The existing rule (A11): the first rung whose model is not the one that wrote the change, else the first of all. */
const firstIndependent = (rungs: readonly Rung[], wrote: string): Rung | null => {
  const writer = splitIdentity(wrote).model;
  return rungs.find((r) => writer === '' || !sameModel(splitIdentity(r.name).model, writer)) ?? rungs[0] ?? null;
};

/** The configured reviewer, else an unused model an owner role names or of its line; undefined when none qualifies. */
const permittedRung = (independent: readonly Rung[], options: ReviewerOptions, writers: readonly string[]): ReviewerSelection | undefined => {
  if (!knownIdentity(options.preferred)) return undefined;
  const preferred = splitIdentity(options.preferred);
  const exact = independent.find((r) => splitIdentity(r.name).adapter === preferred.adapter && sameModel(splitIdentity(r.name).model, preferred.model));
  if (exact !== undefined) return { identity: exact.name, rung: exact, reason: 'configured reviewer; no writer used this model' };
  const picked = independent.find((r) => {
    const model = splitIdentity(r.name).model;
    return lineOf(model).line === lineOf(preferred.model).line || options.permitted.some((id) => sameModel(splitIdentity(id).model, model));
  });
  return picked === undefined ? undefined : { identity: picked.name, rung: picked, reason: substitutionReason(options, writers, picked) };
};

/** What a task's review says where the writer's own model reviews it (`disposition.ts`): the goal's row says the same,
 *  and, where several models are offered and each was a writer's, which of them it is. */
const ONLY_MODEL = 'reviewed in a fresh session of the only model set up';
const WRITERS_MODEL = 'reviewed in a fresh session of a writer’s own model';

/** **No independent route is no review skipped** (the owner's decision 6, 2026-11-16: "Never skip or block review for
 *  want of a second model"; the plan: "A fresh session can use the same subscription. Another model is optional").
 *  Where every offered route is a writer's, the goal takes task review's own last resort (`firstIndependent`): the
 *  writer's model, in a fresh session, and its row says so. It refused here (A11, 2026-11-03), which with own calls on
 *  left every goal on a machine with one coding CLI waiting for good. */
const onlyModel = (offered: readonly Rung[], wrote: string, why: string): Result<ReviewerSelection, string> => {
  const rung = firstIndependent(offered, wrote);
  if (rung === null) return err(`${why}: no independent reviewer is available`);
  const one = offered.every((r) => sameModel(splitIdentity(r.name).model, splitIdentity(rung.name).model));
  return ok({ identity: rung.name, rung, reason: `${why}: ${one ? ONLY_MODEL : WRITERS_MODEL}` });
};

/** None qualifies: the existing rule, on the rungs no writer used, and the row says which it took and why; with none
 *  unused, the last resort above. */
const fallbackRung = (on: { readonly independent: readonly Rung[]; readonly offered: readonly Rung[] }, wrote: string, options: ReviewerOptions, writers: readonly string[]): Result<ReviewerSelection, string> => {
  const fallback = firstIndependent(on.independent, wrote);
  const missed = missedBecause(options, writers);
  if (fallback === null) return onlyModel(on.offered, wrote, `${missed}, and every offered model was used by a writer`);
  const why = knownIdentity(options.preferred) ? `${missed}; no unused model is named by an owner role or in its family, so` : `${missed}, so`;
  return ok({ identity: fallback.name, rung: fallback, reason: `${why} the existing fallback took the cheapest unused model` });
};

/** Without options, retain the existing one-writer / same-model-last-resort convention.
 *  Goal policy prefers independence: its fallback is that rule over the rungs no writer used, and a writer's model only
 *  where no route is unused (`onlyModel`, decision 6). A preferred identity without a model only skips the preference. */
export function reviewerRung(rungs: readonly Rung[], wrote: string): Rung | null;
export function reviewerRung(rungs: readonly Rung[], wrote: string, options: ReviewerOptions): Result<ReviewerSelection, string>;
export function reviewerRung(rungs: readonly Rung[], wrote: string, options?: ReviewerOptions): Rung | null | Result<ReviewerSelection, string> {
  if (options === undefined) return firstIndependent(rungs, wrote);
  const writers = [...options.writers, ...(wrote === '' ? [] : [wrote])].filter((w) => splitIdentity(w).adapter !== '');
  // A role choice that names no model permits no tier; a writer that names none rules out its whole adapter.
  const named = { ...options, permitted: options.permitted.filter(knownIdentity) };
  const offered = rungs.filter((r) => splitIdentity(r.name).adapter !== '' && !/\s/u.test(r.name));
  const independent = offered.filter((r) => writers.every((w) => !usedBy(w, r.name)));
  if (independent.length === 0 && offered.length > 0 && offered.every((r) => !knownIdentity(r.name))) {
    return onlyModel(offered, wrote, 'no offered route names a model, and each shares its sign-in with a writer');
  }
  const permitted = permittedRung(independent, named, writers);
  return permitted === undefined ? fallbackRung({ independent, offered }, wrote, named, writers) : ok(permitted);
}

/** A direct goal check uses the live role on its authorized ladder, whose adapters can differ from workers'. */
export const goalReviewerRung = (rungs: readonly Rung[], reviewerFor: ((against: string) => string) | undefined, writers: readonly string[]): Result<ReviewerSelection, string> => {
  if (rungs.length === 0) return err('no reviewer model is available');
  const against = writers.at(-1) ?? '';
  const configured = reviewerFor?.(against) ?? '';
  const model = splitIdentity(configured).model;
  const preferred = rungs.find((r) => r.name === configured) ?? rungs.find((r) => model !== '' && sameModel(splitIdentity(r.name).model, model));
  return reviewerRung(rungs, against, { preferred: preferred?.name ?? configured, writers, permitted: [] });
};

/** The review, in one call. An error is the caller's cue to fall back to a session: a review that could not be
 *  made is not a review that found nothing. */
const askOf = (i: CallInput): { readonly job: ReviewerJob | undefined; readonly prompt: string; readonly tokens: number } =>
  ({ job: i.job === undefined ? undefined : { ...i.job, wrote: i.wrote, answer: 'findings' }, prompt: promptOf(i), tokens: REVIEW.oneCallTokens });

/** Every call's request saved together, exactly as each will ask it, before the first is asked (`prepareReviewers`);
 *  each call then starts its own saved row. Calls with no job, or direct ones, are given back as they came. */
export const preparedCalls = (inputs: readonly CallInput[]): Result<readonly CallInput[], string> => {
  const asks = inputs.flatMap((i) => { const a = askOf(i); return a.job === undefined ? [] : [{ ...a, job: a.job }]; });
  if (asks.length === 0 || asks.length < inputs.length) return ok(inputs);
  const ids = prepareReviewers(asks);
  if (!ids.ok) return ids;
  const saved = ids.value;
  return ok(saved === undefined ? inputs : inputs.map((i, n) => (i.job === undefined ? i : { ...i, job: { ...i.job, prepared: saved[n] ?? '' } })));
};

const capturedInput = (job: ReviewerJob | undefined): string | undefined => job?.replay?.inputState?.reviewInput ?? job?.inputState?.reviewInput;

/** What one call asks, whole: the same key is the same question to the same reviewer, so an answer started early
 *  (`review.ts early`) stands for the call made at the task's end only where nothing it was shown has moved. */
export const callKey = (i: CallInput): string => JSON.stringify([promptOf(i), i.wrote, i.rungs.map((r) => r.name), i.job?.inputState?.reviewInput ?? '']);

export const reviewInOneCall = async (i: CallInput): Promise<Result<Called, string>> => {
  const rung = reviewerRung(i.rungs, i.wrote);
  const asked = askOf(i);
  const said = await reviewerAsk(asked.job, rung, asked.prompt, asked.tokens);
  if (!said.ok) return said;
  const read = reviewJson(said.value.text, answerSchema);
  if (read === null) return err(notFindings(said.value.by, said.value.text));
  const input = capturedInput(i.job);
  const readCheck = attempt(() => checkAnswer(said.value.text));
  if (!readCheck.ok) return err(`${CHECK_REFUSAL} — ${readCheck.error.message}`);
  const check = readCheck.value;
  return ok({ findings: confirmedOnly(read.findings), by: said.value.by, ...(input === undefined ? {} : { reviewInput: input }), ...(check === null ? {} : { check }) });
};
