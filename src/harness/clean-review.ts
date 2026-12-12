// A verdict speaks for the captured request and the exact head it read: its input is saved before the review is filed,
// and it is published only while both are current. No model's word or extra check stands between it and its row.
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import type { Finding } from '../core/hunks.js';
import { sameKey } from '../core/same-path.js';
import { hashOf } from '../core/prefix.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { identityOf, sameModel, splitIdentity } from '../workers/adapter.js';
import { ownersWord } from './answers.js';
import { protectedTaskGoal } from './goal-requirements.js';
import { inputBasis } from './task-completion.js';
import type { Rung } from './ladder.js';
import { fileReviewTask, reviewerUnavailable, type ReviewerJob } from './review-session.js';
import { atReviewedHead } from './review-state.js';
import { reviewFact } from './severity.js';
import { decisionBasis, taskRevertedDecisions } from './decided.js';

const INPUT = 'review-input';
const HISTORY = 100;
const binding = z.object({ kind: z.literal(INPUT), taskId: z.string(), taskAt: z.number(), request: z.string(), brief: z.string(), writer: z.string(), repo: z.string(), base: z.string().nullable(), decisions: z.string() });
type Binding = z.infer<typeof binding>;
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
/** Review awaits retain the same task incarnation, owner and stop generation. */
export const reviewOwnerCurrent = (store: Store, row: TaskRow): boolean => {
  const live = taskIn(store, row.id);
  return live?.at === row.at && live.state === row.state && live.ownerRevision === row.ownerRevision && live.ownerToken === row.ownerToken && live.stopRevision === row.stopRevision;
};
const reviewInputCurrent = (store: Store, key: string | undefined): boolean => {
  const current = attempt(() => currentInput(store, readInput(store, key ?? '')));
  return current.ok && current.value;
};
const matchesTask = (input: Binding, row: TaskRow, repo: string): boolean => input.taskId === row.id && input.taskAt === row.at && sameKey(input.repo, repo);

type VerdictBinding = { readonly by: string; readonly of: TaskRow; readonly reviewTaskId: string; readonly upTo?: string | null; readonly reviewInput?: string };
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
  readonly publish: (next: V) => void;
  readonly stale: (why: string) => void;
};
const staleIfCurrent = (o: { readonly current: () => boolean; readonly stale: (why: string) => void }, why: string): void => {
  if (o.current()) o.stale(why);
};
const publishAdmission = <V extends VerdictBinding>(d: Deps, v: V, o: Admission<V>, input: string | undefined): void => {
  const saved = d.store.transaction(() => attempt(() => {
    if (!o.current()) return;
    if (!reviewInputCurrent(d.store, input)) throw new Error('the captured request or decisions changed before verdict publication');
    o.publish(v);
  }));
  if (!saved.ok) staleIfCurrent(o, saved.error.message);
};
/** One admission path for sessions, short calls and recovered calls: published only at the head the review read. */
export const admitReview = async <V extends VerdictBinding & { readonly found: readonly Finding[] }>(d: Deps, row: TaskRow, v: V, o: Admission<V>): Promise<void> => {
  if (!o.current()) return;
  const input = v.reviewInput ?? sessionReviewInput(d.store, row.id, v.reviewTaskId);
  await atReviewedHead(d.repo, taskIn(d.store, row.id) ?? row, { head: v.upTo, stale: (why) => { staleIfCurrent(o, why); }, publish: () => { publishAdmission(d, v, o, input); } });
};


type ReviewDeps = Deps & Parameters<typeof fileReviewTask>[0];
export const capturedReviewJob = (d: ReviewDeps, row: TaskRow, settings: Pick<ReviewerJob, 'folder' | 'config' | 'stopped'>): ReviewerJob => {
  const input = captureReviewInput(d, row);
  return { ...settings, inputState: { reviewInput: input }, session: d, of: row, ...(row.branch === null ? {} : { from: row.branch }), wrote: row.adapter === null ? '' : identityOf(row.adapter, row.model), onFiled: (id) => { referenceReviewInput(d, row.id, id, { key: input, price: { ms: 0, costUsd: 0, tokens: 0 } }); } };
};
export const fileCapturedReview = (d: ReviewDeps, brief: string, mode: Parameters<typeof fileReviewTask>[2], opts: Parameters<typeof fileReviewTask>[3] & { readonly of: TaskRow; readonly price?: { readonly ms: number; readonly costUsd: number; readonly tokens: number } }): Result<string, string> => {
  const captured = attempt(() => mode === 'review' ? captureReviewInput(d, opts.of) : undefined);
  if (!captured.ok) return err(captured.error.message);
  const input = captured.value;
  return fileReviewTask(d, brief, mode, { ...opts, ...(mode !== 'review' ? {} : { onFiled: (id) => { referenceReviewInput(d, opts.of.id, id, { key: input, price: opts.price ?? { ms: 0, costUsd: 0, tokens: 0 } }); } }) });
};
