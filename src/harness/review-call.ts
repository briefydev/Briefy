// The diff and the spec, findings back as JSON (fix 4 — review scaled, not skipped): the judge's `one-call` is a bounded
// job in a fresh reviewer session (`review-session.ts reviewerAsk`), its own task and worker, not a stateless call. That
// worker is a whole CLI session, so its request also carries the CLI's tools and system prompt and writes them to the
// cache, where nothing reads them back. It runs on a model that did not write the change where one is set up; a review
// by the same model beats none, so the writer's own model is the last resort and is named as such.
import { z } from 'zod';
import { REVIEW } from '../core/budgets.js';
import { collide, sameModel, splitIdentity } from '../workers/adapter.js';
import { err, ok, type Result } from '../core/result.js';
import { FINDING_PLACED, findingSchema, placeRead, type Finding } from '../workers/report.js';
import { isBlocking, SEVERITIES } from './severity.js';
import { reviewerAsk, type ReviewerJob } from './review-session.js';
import { lineOf } from '../providers/models.js';
import { findingCheckSchema, REVIEW_CHECK_EXAMPLE } from '../workers/review-check.js';
import { lostItemWhy, reviewJson } from './review-output.js';
import { isObject } from '../core/schema.js';

/** What one call found, and who it was put to (`<sign-in>:<model>`). Each must-fix carries its check. `session`: the
 *  reviewer asked for a reviewer session to read the branch, or named what it could not read (`unread`). */
export type Called = { readonly findings: readonly Finding[]; readonly by: string; readonly session?: true; readonly unread?: string };

/** What the call is given: the task's own review line (`review.ts reviewLineOf` — the ask, the owner's settled word
 *  on scope above the spec (S98), the spec, what to report), the repo's decisions (`review-state.ts decidedBlock`, '' for none — T27), the diff, and who wrote it. */
export type CallInput = { readonly line: string; readonly decided?: string; readonly diff: string; /** The touched files whole (`review-files.ts`), '' for none. */ readonly files?: string; readonly wrote: string; readonly job?: ReviewerJob };

const PREFIX = 'You are reviewing a change, not fixing it. You are shown the task, its spec, what the repo decided, the diff, and the files it touches as the branch leaves them — nothing else. A claim about code you were not shown is a guess, not a finding: where your worry turns on such code, add "session": true rather than drop it or write "if X does not exist", and a reviewer who can open the branch settles it. Answer with the JSON object asked for and nothing else: no prose, no fences.';
/** The severities come from `severity.ts`: the words the answer is judged by are the words it was asked for,
 *  and a vocabulary written twice is how a `must-fix` came back that no reader counted (T57 row 1). */
const SHAPE = `Answer: {"findings":[{"path":"src/x.ts","line":12,"severity":"${SEVERITIES.join('|')}","claim":"what is wrong, with the evidence","input":"sum([1, 2]) returns 4, not 3","reach":"common|rare","check":${JSON.stringify(REVIEW_CHECK_EXAMPLE)}}]} — each blocker or must-fix with its check, a test that fails while the defect is there; an empty findings list when nothing is wrong. Add "session": true where the request asks for a thorough review, or this diff alone cannot settle it: a reviewer session then reads the branch. ${FINDING_PLACED}`;
/** Each blocking finding names its own failing input and how often real use meets it: the reviewer weighs both in its
 *  severity, and `asSaid` below reads only whether an input was named. */
const CONFIRM = 'Before you call a finding blocker or must-fix, confirm it against the code shown: trace one concrete input through the changed lines to the wrong result, and put that input and result in "input". Then say in "reach" how often real use of this change meets that input: "common" for an ordinary call, value or command that real use makes; "rare" for an edge — numbers past 2^53, characters outside the Basic Multilingual Plane, unusual flags, aliases or wrappers, recursive or self-referencing corners, combinations nobody wrote a test for. List the common failure before the rare. A rare edge, a path you could not trace to a wrong result, a guess about code you were not shown, a style choice or a scope worry is a nit, never a blocker. An ask of the request the change leaves undone is no scope worry: it is a must-fix, with the ask quoted in "input".';

/** Every item a finding, or the answer is not one: an item with no claim or no severity is never dropped and the rest
 *  filed as the whole review. An answer that
 *  loses an item is the caller's cue for a session, like any answer that is not findings. */
const answerSchema = z.object({ session: z.boolean().optional(), unread: z.string().optional(), findings: z.array(z.preprocess(placeRead, findingSchema.extend({ input: z.string().optional(), reach: z.string().optional(), check: z.unknown().optional().transform((c) => (c === undefined ? undefined : findingCheckSchema.safeParse(c).data ?? null)) }))) });
type Answered = z.infer<typeof answerSchema>['findings'][number];

/** How a blocker that answered the confirmation with no failing input begins: said first, where no row clips it. */
export const UNCONFIRMED = 'unconfirmed, as its reviewer named no input that goes wrong — ';
/** **The severity is the reviewer's.** A blocker that answers the confirmation but names no failing input stays a
 *  blocker and says so; one in the older shape, with neither field, stands as it was said. What settles a blocker is
 *  its own check, run after its fix round (`round-check.ts`). */
const asSaid = (found: readonly Answered[]): readonly Finding[] => found.map(({ input, reach, ...f }): Finding => {
  const unnamed = isBlocking(f.severity) && (input !== undefined || reach !== undefined) && (input?.trim() ?? '') === '';
  return unnamed ? { ...f, claim: `${UNCONFIRMED}${f.claim}` } : f;
});
const looseSchema = z.object({ findings: z.array(z.unknown()) });
const saidIn = (item: unknown, key: string): string | null => (isObject(item) && typeof item[key] === 'string' ? item[key] : null);
/** Why an answer is no findings: one that is a list with an item out of place says so, and what the list held. */
const notFindings = (by: string, text: string): string => {
  const loose = reviewJson(text, looseSchema);
  if (loose === null) return `${by} answered something other than findings`;
  const items = loose.findings.map(placeRead), kept = items.flatMap((item) => findingSchema.safeParse(item).data ?? []);
  const unranked = items.flatMap((item) => {
    const claim = findingSchema.safeParse(item).success ? null : saidIn(item, 'claim');
    return claim === null ? [] : [`${saidIn(item, 'severity') ?? 'finding'} — ${claim}`];
  });
  return lostItemWhy(`${by}'s`, kept, unranked);
};

/** The diff, never past the budget: what a cut loses is the tail of the patch, and the answer says so. */
const within = (diff: string): string => (diff.length <= REVIEW.oneCallChars ? diff : `${diff.slice(0, REVIEW.oneCallChars)}\n… diff cut at ${String(REVIEW.oneCallChars)} characters`);
/** The one call's whole prompt: what a reviewer is shown, in the order it reads it. */
export const oneCallPrompt = (i: CallInput): string => [PREFIX, i.line, ...(i.decided === undefined || i.decided === '' ? [] : [i.decided]), SHAPE, CONFIRM, `The diff:\n${within(i.diff)}`, ...(i.files === undefined || i.files === '' ? [] : [`The files it touches, whole:\n${i.files}`])].join('\n\n');

/** Goal checks prefer their own reviewer and substitute an unused owner-named or same-line model; when none
 *  qualifies, the existing rule below takes the first unused model and the selection says so. The caller supplies
 *  authorized models in its existing fallback order (cheapest first). */
export type ReviewerOptions = {
  readonly preferred: string;
  readonly writers: readonly string[];
  readonly permitted: readonly string[];
};
export type ReviewerSelection = { readonly identity: string; readonly reason: string };
/** A model a reviewer is picked from, by its `<sign-in>:<model>` name. */
type Offered = { readonly name: string };

const knownIdentity = (identity: string): boolean => {
  const { adapter, model } = splitIdentity(identity);
  return adapter !== '' && model !== '' && !/\s/u.test(identity);
};

/** A writer used an offered model: the same model through any sign-in, and a side that names no model fails closed on
 *  its own adapter (`collide`), so a bare route is kept only when no writer is on that adapter. */
const usedBy = (writer: string, offered: string): boolean => {
  const w = splitIdentity(writer).model;
  const r = splitIdentity(offered).model;
  return collide(writer, offered) || (w !== '' && r !== '' && sameModel(r, w));
};

/** Why the configured reviewer did not review: a writer used its model, or no authorized route offers it. */
const missedBecause = (options: ReviewerOptions, writers: readonly string[]): string => {
  if (!knownIdentity(options.preferred)) return 'no reviewer model is configured';
  return `${options.preferred} ${writers.some((w) => usedBy(w, options.preferred)) ? 'was used by a writer' : 'is unavailable'}`;
};

const substitutionReason = (options: ReviewerOptions, writers: readonly string[], picked: Offered): string => {
  const permission = options.permitted.some((id) => sameModel(splitIdentity(id).model, splitIdentity(picked.name).model)) ? 'named by an owner role' : 'in the reviewer model family';
  return `${missedBecause(options, writers)}; unused model ${permission}`;
};

/** The existing rule (A11): the first model that is not the one that wrote the change, else the first of all. */
const firstIndependent = (offered: readonly Offered[], wrote: string): Offered | null => {
  const writer = splitIdentity(wrote).model;
  return offered.find((r) => writer === '' || !sameModel(splitIdentity(r.name).model, writer)) ?? offered[0] ?? null;
};

/** The configured reviewer, else an unused model an owner role names or of its line; undefined when none qualifies. */
const permittedPick = (independent: readonly Offered[], options: ReviewerOptions, writers: readonly string[]): ReviewerSelection | undefined => {
  if (!knownIdentity(options.preferred)) return undefined;
  const preferred = splitIdentity(options.preferred);
  const exact = independent.find((r) => splitIdentity(r.name).adapter === preferred.adapter && sameModel(splitIdentity(r.name).model, preferred.model));
  if (exact !== undefined) return { identity: exact.name, reason: 'configured reviewer; no writer used this model' };
  const picked = independent.find((r) => {
    const model = splitIdentity(r.name).model;
    return lineOf(model).line === lineOf(preferred.model).line || options.permitted.some((id) => sameModel(splitIdentity(id).model, model));
  });
  return picked === undefined ? undefined : { identity: picked.name, reason: substitutionReason(options, writers, picked) };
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
const onlyModel = (offered: readonly Offered[], wrote: string, why: string): Result<ReviewerSelection, string> => {
  const first = firstIndependent(offered, wrote);
  if (first === null) return err(`${why}: no independent reviewer is available`);
  const one = offered.every((r) => sameModel(splitIdentity(r.name).model, splitIdentity(first.name).model));
  return ok({ identity: first.name, reason: `${why}: ${one ? ONLY_MODEL : WRITERS_MODEL}` });
};

/** None qualifies: the existing rule, on the models no writer used, and the row says which it took and why; with none
 *  unused, the last resort above. */
const fallbackPick = (on: { readonly independent: readonly Offered[]; readonly offered: readonly Offered[] }, wrote: string, options: ReviewerOptions, writers: readonly string[]): Result<ReviewerSelection, string> => {
  const fallback = firstIndependent(on.independent, wrote);
  const missed = missedBecause(options, writers);
  if (fallback === null) return onlyModel(on.offered, wrote, `${missed}, and every offered model was used by a writer`);
  const why = knownIdentity(options.preferred) ? `${missed}; no unused model is named by an owner role or in its family, so` : `${missed}, so`;
  return ok({ identity: fallback.name, reason: `${why} the existing fallback took the cheapest unused model` });
};

/** Goal policy prefers independence: its fallback is the existing rule over the models no writer used, and a writer's
 *  model only where no route is unused (`onlyModel`, decision 6). A preferred identity without a model only skips the
 *  preference. */
export const pickReviewer = (models: readonly Offered[], wrote: string, options: ReviewerOptions): Result<ReviewerSelection, string> => {
  const writers = [...options.writers, ...(wrote === '' ? [] : [wrote])].filter((w) => splitIdentity(w).adapter !== '');
  // A role choice that names no model permits no tier; a writer that names none rules out its whole adapter.
  const named = { ...options, permitted: options.permitted.filter(knownIdentity) };
  const offered = models.filter((r) => splitIdentity(r.name).adapter !== '' && !/\s/u.test(r.name));
  const independent = offered.filter((r) => writers.every((w) => !usedBy(w, r.name)));
  if (independent.length === 0 && offered.length > 0 && offered.every((r) => !knownIdentity(r.name))) {
    return onlyModel(offered, wrote, 'no offered route names a model, and each shares its sign-in with a writer');
  }
  const permitted = permittedPick(independent, named, writers);
  return permitted === undefined ? fallbackPick({ independent, offered }, wrote, named, writers) : ok(permitted);
};

/** The review, in one call. An error is the caller's cue to fall back to a session: a review that could not be
 *  made is not a review that found nothing. */
const askOf = (i: CallInput): { readonly job: ReviewerJob | undefined; readonly prompt: string; readonly tokens: number } =>
  ({ job: i.job === undefined ? undefined : { ...i.job, wrote: i.wrote, answer: 'findings' }, prompt: oneCallPrompt(i), tokens: REVIEW.oneCallTokens });

/** One call's answer read as its findings, each at its reviewer's severity; an answer that is not findings is
 *  the caller's cue for a session. */
export const calledFrom = (said: { readonly text: string; readonly by: string }): Result<Called, string> => {
  const read = reviewJson(said.text, answerSchema);
  if (read === null) return err(notFindings(said.by, said.text));
  const unread = read.unread ?? '';
  return ok({ findings: asSaid(read.findings), by: said.by, ...(read.session === true || unread !== '' ? { session: true as const } : {}), ...(unread === '' ? {} : { unread }) });
};

export const reviewInOneCall = async (i: CallInput): Promise<Result<Called, string>> => {
  const asked = askOf(i);
  const said = await reviewerAsk(asked.job, asked.prompt, asked.tokens);
  return said.ok ? calledFrom(said.value) : said;
};
