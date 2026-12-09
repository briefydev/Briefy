// A clean code verdict needs an executed independent check, not a claimed command in a report.
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import type { Finding } from '../core/hunks.js';
import { sameKey } from '../core/same-path.js';
import { browserTruth } from '../browser/chrome-find.js';
import { hashOf } from '../core/prefix.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { identityOf, sameModel, splitIdentity } from '../workers/adapter.js';
import { ownersWord } from './answers.js';
import { protectedTaskGoal } from './goal-requirements.js';
import { inputBasis } from './task-completion.js';
import { failing, proveClean, type Proof } from './prove.js';
import type { Rung } from './ladder.js';
import { fileReviewTask, reviewerResult, reviewerUnavailable, type ReviewerJob } from './review-session.js';
import { git } from './results.js';
import { atReviewedHead, currentReview, currentReviewPair, reviewedCodePath } from './review-state.js';
import { OWN_CHECK, reviewFact } from './severity.js';
import type { recheckFix } from './recheck.js';
import { decisionBasis, taskRevertedDecisions } from './decided.js';
import type { ReviewCheck, ReviewCheckAnswer } from '../workers/review-check.js';

const INPUT = 'review-input', CHECK = 'independent-review-check';
const HISTORY = 100;
const binding = z.object({ kind: z.literal(INPUT), taskId: z.string(), taskAt: z.number(), request: z.string(), brief: z.string(), writer: z.string(), repo: z.string(), base: z.string().nullable(), decisions: z.string() });
type Binding = z.infer<typeof binding>;
const checked = z.object({ execution: z.literal('file-case-v1'), input: z.string(), head: z.string(), by: z.string(), command: z.string().min(1), source: z.string().min(1), evidence: z.string() });
type Deps = { readonly store: Store; readonly bus: EventBus; readonly repo: string };
// What a task's review is bound to: its brief, its goal's words and accepted plan, and the owner's word — not a part
// joined to the goal later for another task (`goal-parts.ts partsFor`), which is that task's requirement.
const scope = (store: Store, row: TaskRow): string => [row.brief, protectedTaskGoal(store, row.id, { review: true }), ownersWord(store, row.id)].filter((line) => line !== '').join('\n\n');
const readInput = (store: Store, key: string): Binding => {
  const read = store.findReceipt(key);
  if (!read.ok) throw read.error;
  if (read.value?.name !== INPUT) throw new Error('the review has no captured request');
  const parsed = binding.parse(JSON.parse(read.value.body));
  if (key !== `${INPUT}:${hashOf(JSON.stringify(parsed))}`) throw new Error('the captured review input changed');
  return parsed;
};
/** Save before filing/dispatch. Repeated captures of the same immutable input share one receipt. */
export const captureReviewInput = (d: Deps, row: TaskRow): string => {
  const captured = d.store.transaction(() => attempt(() => {
    const live = taskIn(d.store, row.id);
    if (live?.at !== row.at || live.brief !== row.brief) throw new Error('the task changed before review input capture');
    const input: Binding = { kind: INPUT, taskId: row.id, taskAt: row.at, request: inputBasis(d.store, row.id).request, brief: scope(d.store, live), writer: live.adapter === null ? '' : identityOf(live.adapter, live.model), repo: d.repo, base: live.base, decisions: decisionBasis(d, live) };
    const key = `${INPUT}:${hashOf(JSON.stringify(input))}`;
    const saved = d.store.keepReceipt({ key, name: INPUT, head: '', tree: '', repo: d.repo, at: Date.now(), body: JSON.stringify(input) });
    if (!saved.ok) throw saved.error;
    readInput(d.store, key);
    return key;
  }));
  if (!captured.ok) throw captured.error;
  return captured.value;
};

export const referenceReviewInput = (d: Deps, taskId: string, reviewId: string, { key, price }: { readonly key: string | undefined; readonly price: { readonly ms: number; readonly costUsd: number; readonly tokens: number } }): void => {
  if (key !== undefined) readInput(d.store, key);
  const saved = d.store.writeRowEvent({ kind: 'task', id: taskId, patch: {} }, { type: 'review.priced', taskId, reviewTaskId: reviewId, ...price, ...(key === undefined ? {} : { inputReceipt: key }), repo: d.repo, at: Date.now() }, d.bus.inject);
  if (!saved.ok) throw saved.error;
};
export const sessionReviewInput = (store: Store, taskId: string, reviewId: string): string | undefined => {
  const events = store.events(taskId, HISTORY, ['review.priced']);
  if (!events.ok) return undefined;
  const event = events.value.findLast((item) => item.type === 'review.priced' && item.reviewTaskId === reviewId);
  return event?.type === 'review.priced' ? event.inputReceipt : undefined;
};
const currentInput = (store: Store, input: Binding): boolean => {
  const row = taskIn(store, input.taskId);
  return row?.at === input.taskAt && scope(store, row) === input.brief && inputBasis(store, input.taskId).request === input.request && row.base === input.base && decisionBasis({ store, repo: input.repo }, row) === input.decisions;
};
const checkBody = (store: Store, key: string): z.infer<typeof checked> | null => {
  const saved = store.findReceipt(key);
  if (!saved.ok || saved.value?.name !== CHECK) return null;
  const body = saved.value.body;
  const read = attempt(() => checked.parse(JSON.parse(body)));
  return read.ok && saved.value.head === read.value.head ? read.value : null;
};
const reusable = (store: Store, key: string, at: { readonly input: string; readonly head: string; readonly by: string }): boolean => {
  const body = checkBody(store, key);
  return body !== null && key === `${CHECK}:${hashOf(JSON.stringify(at))}` && body.input === at.input && body.head === at.head && body.by === at.by;
};
/** Review awaits retain the same task incarnation, owner and stop generation. */
export const reviewOwnerCurrent = (store: Store, row: TaskRow): boolean => {
  const live = taskIn(store, row.id);
  return live?.at === row.at && live.state === row.state && live.ownerRevision === row.ownerRevision && live.ownerToken === row.ownerToken && live.stopRevision === row.stopRevision;
};
const reviewInputCurrent = (store: Store, key: string | undefined): boolean => {
  const current = attempt(() => currentInput(store, readInput(store, key ?? '')));
  return current.ok && current.value;
};
export const reviewCheckCurrent = (store: Store, key: string, head: string | null | undefined, by: string): boolean => {
  const body = checkBody(store, key);
  return body !== null && reusable(store, key, { input: body.input, head: head ?? '', by }) && reviewInputCurrent(store, body.input);
};
const matchesTask = (input: Binding, row: TaskRow, repo: string): boolean => input.taskId === row.id && input.taskAt === row.at && sameKey(input.repo, repo);
/** Cached readers bind the receipt to this task incarnation, never merely to some current task. */
export const reviewCheckFor = (store: Store, row: TaskRow, at: { readonly receipt: string; readonly head: string; readonly by: string; readonly repo: string }): boolean => {
  const read = store.findReceipt(at.receipt);
  if (!read.ok || read.value === null) return false;
  const saved = read.value;
  const body = attempt(() => checked.parse(JSON.parse(saved.body)));
  if (!body.ok) return false;
  const input = attempt(() => readInput(store, body.value.input));
  return input.ok && matchesTask(input.value, row, at.repo) && reviewCheckCurrent(store, at.receipt, at.head, at.by);
};
type CheckAt = { readonly input?: string; readonly head?: string | null; readonly by: string; readonly row: TaskRow; readonly check?: ReviewCheckAnswer; readonly job: ReviewerJob; readonly current?: () => boolean };
const prepareCheck = async (d: Deps, at: CheckAt) => {
  const input = attempt(() => readInput(d.store, at.input ?? ''));
  if (!input.ok || !matchesTask(input.value, at.row, d.repo) || !reviewInputCurrent(d.store, at.input)) return err('the review request is missing or changed; review the current request again');
  if (!at.head || !at.row.base) return err('the clean review has no immutable comparison');
  const current = await currentReview(d.repo, at.row, at.head);
  if (!current.ok) return current;
  const paths = await reviewedCodePath(d.repo, at.row.base, at.head);
  if (!paths.ok) return paths;
  const path = paths.value;
  return ok({ input: input.value, path, head: at.head });
};
const independent = (by: string, writer: string): boolean => {
  const model = splitIdentity(by).model;
  return model !== '' && splitIdentity(writer).model !== '' && !sameModel(model, splitIdentity(writer).model);
};
/** The writer's own model checks it only where the owner's roles give no other (`review-session.ts sessionAsk`). */
const mayCheck = (at: Pick<CheckAt, 'by' | 'job'>, writer: string): boolean =>
  independent(at.by, writer) || reviewerUnavailable(writer, at.job.session?.reviewerFor?.(writer) ?? '') !== null;
const recordCheck = async (d: Deps, key: string, where: { readonly input: string; readonly head: string; readonly by: string }, proof: Proof): Promise<Result<string, string>> => {
  if (proof.test === null) return err('the check has no executed test');
  const tree = await git(d.repo, ['rev-parse', `${where.head}^{tree}`]);
  if (!tree.ok) return tree;
  const body = { ...where, execution: 'file-case-v1', command: proof.test.run, source: proof.test.content, evidence: proof.evidence };
  const saved = d.store.keepReceipt({ key, name: CHECK, repo: d.repo, head: where.head, tree: tree.value.trim(), at: Date.now(), body: JSON.stringify(body) });
  return saved.ok && reusable(d.store, key, where) ? ok(key) : err('the independent check receipt could not be committed');
};
/** **A check that could not be written is a refusal on the row, never a crash** (bench, 2026-11-16, fix #9's check
 *  #11): its writer put the JSON in summary and left notes empty, the strict reader threw, nothing caught it, and in
 *  the daemon the crash guard exits. Caught as the fix re-check catches its proof (`recheck.ts proofAt`), on every route. */
const checkActive = (at: CheckAt): boolean => at.current?.() !== false && at.job.current?.() !== false;
/** A reason that says the machine has no browser is put beside Briefy's own look (`chrome-find.ts browserTruth`). */
const checkSource = async (check: ReviewCheckAnswer | undefined): Promise<Result<ReviewCheck | null, string>> => {
  if (check !== undefined && 'reason' in check) return err(`the independent clean check could not be written — ${await browserTruth(check.reason)}`);
  return ok(check ?? null);
};
const NO_PROOF = 'the independent clean check gave no proof';
/** **A check that proved nothing says why in the runner's own words** (bench, 2026-11-23: two clean reviews were refused
 *  as "did not run on the captured reviewer route" and the cause, a file of one comment line, was nowhere on the row). */
const noProof = (evidence: string): string => {
  const said = evidence.split('\n').map((line) => line.trim()).filter((line) => line !== '').join(' · ');
  return said === '' ? NO_PROOF : `${NO_PROOF} — ${said}`;
};
const ranCheck = async (d: Deps, at: CheckAt, o: { readonly head: string; readonly path: string; readonly requirement: string }): Promise<Result<Proof & { readonly test: NonNullable<Proof['test']> }, string>> => {
  if (!checkActive(at)) return err('the review loop is stopped');
  const source = await checkSource(at.check);
  if (!source.ok) return source;
  const ran = await reviewerResult(proveClean({ cwd: d.repo, by: at.by, check: source.value }, o), { strict: true });
  if (!ran.ok) return err(`the independent clean check could not be written — ${ran.error}`);
  const { by, proof } = ran.value;
  if (proof === null) return err('the independent clean check could not be written — the reviewer left no valid check in its answer');
  if (by !== at.by) return err('the independent clean check did not run on the captured reviewer route');
  const test = proof.test;
  return test !== null && (proof.verdict === 'passed' || failing(proof.verdict)) ? ok({ ...proof, test }) : err(noProof(proof.evidence));
};
/** **A check that ran and failed is the review's finding, not its refusal** (decision 27, 2026-11-16): it went the
 *  refusal's way (`stale`) to "nothing was read", the worker was never told, and h-375 was called done. Now it is one
 *  must-fix carrying the test and what it printed, which the verdict sends back into the worker's own session (decision
 *  22, `fix-line.ts fixInSession`). Only a check that could not be written or run is a refusal on the row (#254). */
export type CheckFinding = Finding & { readonly severity: 'must-fix' };
const checkFinding = (path: string, test: { readonly file: string; readonly run: string; readonly content: string }, evidence: string): CheckFinding =>
  ({ path, line: 1, severity: 'must-fix', claim: `${OWN_CHECK}${test.file}, run as \`${test.run}\`\n${test.content}\nIt failed with:\n${evidence}` });
/** Briefy's own extra test that proved nothing: a note, never the review's end (go-http, 2026-12-05). */ type Unproven = { readonly unproven: string };
const executeCheck = async (d: Deps, at: CheckAt, prepared: { readonly input: Binding; readonly path: string; readonly head: string }): Promise<Result<string | CheckFinding | Unproven, string>> => {
  const { input, path, head } = prepared;
  const where = { input: at.input ?? '', head, by: at.by };
  const key = `${CHECK}:${hashOf(JSON.stringify(where))}`;
  if (reusable(d.store, key, where)) return reviewInputCurrent(d.store, at.input) ? ok(key) : err('the review request changed');
  const ran = await ranCheck(d, at, { head, path, requirement: input.brief });
  if (at.current?.() === false) return err('the review loop is stopped');
  if (!ran.ok) return checkActive(at) ? ok({ unproven: ran.error }) : ran;
  if (!reviewInputCurrent(d.store, at.input)) return err('the request changed during its independent check');
  return ran.value.verdict === 'passed' ? recordCheck(d, key, where, ran.value) : ok(checkFinding(path, ran.value.test, ran.value.evidence));
};
/** Returns a receipt key, null for prose-only work, the finding of a check that ran and failed, or a refusal. No old
 *  missing input is reconstructed here. */
export const cleanReviewCheck = async (d: Deps, at: CheckAt): Promise<Result<string | null | CheckFinding | Unproven, string>> => {
  if (at.current?.() === false) return err('the review loop is stopped');
  const prepared = await prepareCheck(d, at);
  if (!prepared.ok) return prepared;
  if (at.current?.() === false) return err('the review loop is stopped');
  const { input, path, head } = prepared.value;
  if (path === undefined) return reviewInputCurrent(d.store, at.input) ? ok(null) : err('the review request changed');
  if (!mayCheck(at, input.writer)) return err('the clean check needs the actual independent reviewer identity');
  return executeCheck(d, at, { input, path, head });
};


type VerdictBinding = { readonly by: string; readonly of: TaskRow; readonly reviewTaskId: string; readonly upTo?: string | null; readonly reviewInput?: string; readonly check?: ReviewCheckAnswer; readonly checkReceipt?: string; readonly rootHead?: string; readonly fixHead?: string };
export const reviewWriter = (row: TaskRow): string => row.adapter === null ? '' : identityOf(row.adapter, row.model);
type ReviewerAt = { readonly workers: boolean; readonly configured: () => string; readonly rungs: readonly Rung[] };
const independentReviewer = (wrote: string, at: ReviewerAt): boolean =>
  at.workers ? reviewerUnavailable(wrote, at.configured()) === null : at.rungs.some((rung) => !sameModel(splitIdentity(wrote).model, splitIdentity(rung.name).model));
/** **A small change's one call needs a model to make it, not a second model** (the owner's go, 2026-12-03). In the
 *  final race every builder task ran on one model, so each of its 8 changes got a full reviewer session (about 65 s and
 *  225k tokens), though 7 of them moved 17 to 137 lines. With workers on, the call is a short job in a fresh session:
 *  on another model where the owner's roles give one, else on the writer's own (`review-session.ts sessionAsk`), and
 *  `own` has the row say which. A writer whose model is unknown, and a run with no workers and no rung of another
 *  model, keep the full session. `disclose`: the caller about to spend the call says that the writer's own model
 *  reads it, as the full session says it (`review-warnings.ts before`). */
export const quickReviewer = (wrote: string, at: ReviewerAt & { readonly disclose?: () => void }): { readonly callable: boolean; readonly own: boolean } => {
  const independent = independentReviewer(wrote, at);
  const own = !independent && at.workers && splitIdentity(wrote).model !== '';
  if (own) at.disclose?.();
  return { callable: independent || own, own };
};
export const reviewVerdictFact = (findings: readonly Finding[], at: { readonly confidence?: number | null | undefined; readonly upTo?: string | null }): ReturnType<typeof reviewFact> =>
  reviewFact(findings, { confidence: at.confidence ?? null, upTo: at.upTo ?? '' });
type Rechecked = Awaited<ReturnType<typeof recheckFix>>;
const recheckedHead = (of: TaskRow, result: Rechecked): string => result.head === '' ? of.review?.upTo ?? '' : result.head;
export const recheckedVerdict = (of: TaskRow, fix: TaskRow, result: Rechecked, at: { readonly rootHead: string; readonly job: ReviewerJob | undefined }): VerdictBinding & { readonly found: readonly Finding[]; readonly confidence: number | null; readonly settled?: 'no' } => {
  const input = at.job?.inputState?.reviewInput;
  return { rootHead: result.rootHead ?? at.rootHead, ...(result.head === '' ? {} : { fixHead: result.head }), ...(input === undefined ? {} : { reviewInput: input }), ...(result.check === undefined ? {} : { check: result.check }), found: result.found, by: result.by, reviewTaskId: '', of: fix, confidence: of.review?.confidence ?? null, upTo: recheckedHead(of, result), ...(result.why === '' ? {} : { settled: 'no' }) };
};
/** Every verdict path derives citations from the captured basis and exact head, including batches. */
export const decisionVerdict = async <V extends VerdictBinding>(d: Deps, row: TaskRow, v: V): Promise<Result<V & { readonly cited: readonly Finding[]; readonly reviewInput?: string }, string>> => {
  const input = v.reviewInput ?? sessionReviewInput(d.store, row.id, v.reviewTaskId);
  const captured = attempt(() => readInput(d.store, input ?? ''));
  if (!captured.ok || !matchesTask(captured.value, row, d.repo) || !reviewInputCurrent(d.store, input)) return err('the captured request or decisions are missing or changed');
  const cited = await tryCatch(() => taskRevertedDecisions(d, row, v.upTo ?? ''));
  if (!cited.ok) return err(cited.error.message);
  if (!reviewInputCurrent(d.store, input)) return err('the captured request or decisions changed during the decision check');
  return ok({ ...v, cited: cited.value, ...(input === undefined ? {} : { reviewInput: input }) });
};
type Admission<V extends VerdictBinding> = {
  readonly current: () => boolean;
  readonly required: () => boolean;
  readonly check: (input: string | undefined) => Promise<Result<string | null | CheckFinding | Unproven, string>>;
  readonly publish: (next: V) => void;
  readonly stale: (why: string) => void;
};
/** A passing check's receipt goes with the clean verdict; a failed one's finding joins what the verdict found. */
const checkedVerdict = <V extends VerdictBinding & { readonly found: readonly Finding[] }>(v: V, checked: string | null | CheckFinding | Unproven): V =>
  checked === null || (typeof checked === 'object' && 'unproven' in checked) ? v : typeof checked === 'string' ? { ...v, checkReceipt: checked } : { ...v, found: [...v.found, checked] };
const staleIfCurrent =(o: { readonly current: () => boolean; readonly stale: (why: string) => void }, why: string): void => {
  if (o.current()) o.stale(why);
};
const publishAdmission = <V extends VerdictBinding>(d: Deps, v: V, o: Admission<V>, captured: { readonly input: string | undefined; readonly required: boolean }): void => {
  const saved = d.store.transaction(() => attempt(() => {
    if (!o.current()) return;
    if (!reviewInputCurrent(d.store, captured.input)) throw new Error('the captured request or decisions changed before verdict publication');
    if (o.required() && !captured.required) throw new Error('the review request changed before verdict publication');
    const by = v.reviewTaskId === '' ? v.by : identityOf(v.of.adapter ?? '', v.of.model);
    if (v.checkReceipt !== undefined && !reviewCheckCurrent(d.store, v.checkReceipt, v.upTo, by)) throw new Error('the independent check evidence changed before verdict publication');
    o.publish(v);
  }));
  if (!saved.ok) staleIfCurrent(o, saved.error.message);
};
/** One admission path for sessions, short calls, recovered calls and fix rechecks. */
export const admitCleanReview = async <V extends VerdictBinding & { readonly found: readonly Finding[] }>(d: Deps, row: TaskRow, v: V, o: Admission<V>): Promise<void> => {
  if (!o.current()) return;
  const input = v.reviewInput ?? sessionReviewInput(d.store, row.id, v.reviewTaskId);
  const required = o.required();
  const checked = required ? await o.check(input) : ok(null);
  if (!o.current()) return;
  if (!checked.ok) { staleIfCurrent(o, checked.error); return; }
  if (checked.value !== null && typeof checked.value === 'object' && 'unproven' in checked.value) d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: `review: kept as the reviewer read it — Briefy's own extra test proved nothing: ${checked.value.unproven}` });
  const next = checkedVerdict(v, checked.value);
  const commit = async () => {
    if (v.fixHead !== undefined) {
      const pair = await currentReviewPair(d.repo, { root: { ...row, head: v.rootHead ?? v.upTo }, fix: { ...v.of, head: v.fixHead } });
      if (!pair.ok) { staleIfCurrent(o, pair.error); return; }
    }
    publishAdmission(d, next, o, { input, required });
  };
  const publish = () => atReviewedHead(d.repo, taskIn(d.store, row.id) ?? row, { head: v.rootHead ?? v.upTo, stale: (why) => { staleIfCurrent(o, why); }, publish: commit });
  if (v.fixHead === undefined) await publish();
  else await atReviewedHead(d.repo, v.of, { head: v.fixHead, stale: (why) => { staleIfCurrent(o, why); }, publish });
};


type ReviewDeps = Deps & Parameters<typeof fileReviewTask>[0];
export const capturedReviewJob = (d: ReviewDeps, row: TaskRow, of: TaskRow, settings: Pick<ReviewerJob, 'folder' | 'config' | 'stopped'>): ReviewerJob => {
  const input = captureReviewInput(d, of);
  return { ...settings, inputState: { reviewInput: input }, session: d, of, ...(row.id === of.id ? {} : { fix: row }), ...(row.branch === null ? {} : { from: row.branch }), wrote: row.adapter === null ? '' : identityOf(row.adapter, row.model), onFiled: (id) => { referenceReviewInput(d, of.id, id, { key: input, price: { ms: 0, costUsd: 0, tokens: 0 } }); } };
};
export const fileCapturedReview = (d: ReviewDeps, brief: string, mode: Parameters<typeof fileReviewTask>[2], opts: Parameters<typeof fileReviewTask>[3] & { readonly of: TaskRow; readonly price?: { readonly ms: number; readonly costUsd: number; readonly tokens: number } }): Result<string, string> => {
  const captured = attempt(() => mode === 'review' ? captureReviewInput(d, opts.of) : undefined);
  if (!captured.ok) return err(captured.error.message);
  const input = captured.value;
  return fileReviewTask(d, brief, mode, { ...opts, ...(mode !== 'review' ? {} : { onFiled: (id) => { referenceReviewInput(d, opts.of.id, id, { key: input, price: opts.price ?? { ms: 0, costUsd: 0, tokens: 0 } }); } }) });
};
