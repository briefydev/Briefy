import { partWaiver, requireCompletedGoalParts } from './goal-parts-completion.js';
import { requireGoalParts } from './goal-parts.js';
import { goalRequirements } from './goal-requirements.js';
// A goal's report binds its judgment and branch checks to the same request and crew that were judged.
import { z } from 'zod';
import { hashOf } from '../core/prefix.js';
import { attempt, type Result } from '../core/result.js';
import type { GoalRow, Store } from './store.js';
import type { CompletionPolicy } from './store-transitions.js';
import { completionRequest } from './task-completion.js';

type Book = Pick<Store, 'goalTasks' | 'events' | 'findReceipt' | 'keepReceipt' | 'workRequest' | 'findRequest' | 'task' | 'recent'>;
export const goalRequest = (book: Pick<Book, 'goalTasks' | 'events' | 'workRequest' | 'findRequest' | 'findReceipt' | 'recent'>, row: GoalRow): string => {
  const rows = book.goalTasks(row.id);
  if (!rows.ok) throw rows.error;
  return hashOf(JSON.stringify([
    row.id, row.at, row.repo, row.line, row.owner, row.plan, row.branch, row.base, row.worktree,
    goalRequirements(book, row),
    rows.value.filter((r) => r.operation !== 'answer').map((r) => [r.id, r.at, completionRequest(book, r), r.state, r.workerId, r.report, r.summary]),
  ]));
};
/** Releasing a completed checkout does not change the judged delivery request. */
export const goalDelivery = (book: Pick<Book, 'goalTasks' | 'events' | 'workRequest' | 'findRequest' | 'findReceipt' | 'recent'>, row: GoalRow): string => goalRequest(book, { ...row, worktree: null });
const proofSchema = z.object({
  request: z.string(), delivery: z.string().optional(), report: z.string(), summary: z.string(),
  state: z.enum(['done', 'failed']), done: z.number(), failed: z.number(), notes: z.number(),
  revision: z.object({ head: z.string().regex(/^[0-9a-f]{40}$/u), tree: z.string().regex(/^[0-9a-f]{40}$/u) }).nullable(),
  checks: z.object({
    passed: z.boolean(), text: z.string(),
    reportOnly: z.literal(true).optional(),
    checks: z.array(z.object({ name: z.string(), ok: z.boolean(), evidence: z.string() }).loose()).optional(),
  }).nullable(),
  /** `noted`: the judge did not find it met, or could not answer, and the goal finished with what it said as a note. */
  judgment: z.object({ verdict: z.enum(['met', 'noted']), gap: z.string(), waivedParts: z.array(partWaiver).optional() }).nullable(),
});
export type GoalProof = z.infer<typeof proofSchema>;
const keyOf = (body: string): string => `goal-completion:${hashOf(body)}`;
export const keepGoalCompletion = (book: Book, row: GoalRow, proof: GoalProof): Result<string, Error> => attempt(() => {
  const parsed = proofSchema.parse(proof), body = JSON.stringify(parsed), key = keyOf(body);
  const saved = book.keepReceipt({ key, repo: row.repo ?? '', head: parsed.revision?.head ?? '', tree: parsed.revision?.tree ?? '', name: 'goal-completion', at: Date.now(), body });
  if (!saved.ok) throw saved.error;
  return key;
});

const revisionMatches = (kept: NonNullable<GoalProof['revision']>, proof: GoalProof): boolean =>
  kept.head === (proof.revision?.head ?? '') && kept.tree === (proof.revision?.tree ?? '');
const readProof = (book: Book, key: string, row: GoalRow): GoalProof => {
  const found = book.findReceipt(key);
  if (!found.ok) throw found.error;
  const kept = found.value;
  if (kept?.name !== 'goal-completion' || kept.key !== keyOf(kept.body) || kept.repo !== (row.repo ?? '')) throw new Error('goal completion receipt not saved');
  const proof = proofSchema.parse(JSON.parse(kept.body));
  if (!revisionMatches(kept, proof)) throw new Error('goal completion revision does not match its receipt');
  return proof;
};
const passed = (row: GoalRow, proof: GoalProof): boolean => {
  if (proof.state !== 'done' || proof.failed !== 0 || proof.judgment === null) return false;
  return !row.worktree || (proof.revision !== null && proof.checks?.passed === true);
};
/** How a hold on a goal is said (`harness/dispose-goal.ts holdGoal`), on its row after the summary that was judged. */
export const NOT_TAKEN = 'not taken — ';
/** The row's summary is the one judged: that exactly, or that followed by Briefy's own hold note, which is written
 *  after the judgment and changes nothing judged — read as a changed summary, it refused `/pr gN` for good once a
 *  finished goal had been held. Any other difference, before the note or without it, is a changed outcome. */
const summaryStands = (judged: string, row: string): boolean => row === judged || row.startsWith(judged === '' ? NOT_TAKEN : `${judged} · ${NOT_TAKEN}`);
type Done = Extract<Parameters<CompletionPolicy>[0]['event'], { readonly type: 'goal.done' }>;
const eventMatches = (row: GoalRow, event: Done, proof: GoalProof): boolean =>
  event.goalId === row.id && (event.repo ?? '') === (row.repo ?? '') &&
  event.summary === proof.summary && event.done === proof.done && event.failed === proof.failed && event.notes === proof.notes;
const requestMatches = (book: Book, before: GoalRow, row: GoalRow, proof: GoalProof): boolean =>
  proof.request === goalRequest(book, before) && proof.request === goalRequest(book, row) && proof.report === row.report && summaryStands(proof.summary, row.summary) &&
  (proof.delivery === undefined || (proof.delivery === goalDelivery(book, before) && proof.delivery === goalDelivery(book, row)));

const deliveryMatches = (book: Book, row: GoalRow, proof: GoalProof): boolean => proof.delivery === undefined || Boolean(row.worktree)
  ? requestMatches(book, row, row, proof)
  : proof.delivery === goalDelivery(book, row) && proof.report === row.report && summaryStands(proof.summary, row.summary);

const publicationHead = (proof: GoalProof): string => {
  if (proof.checks?.reportOnly === true) throw new Error('this browser goal produced a report and has no code artifact to publish');
  if (proof.revision === null || proof.checks?.passed !== true) throw new Error('goal completion has no verified publication artifact');
  return proof.revision.head;
};

/** Publication needs the same complete persisted proof, including an actual checked artifact revision. */
export const goalCompletionBasis = (book: Book, row: GoalRow, event: Done): Result<{ readonly key: string; readonly head: string }, Error> => attempt(() => {
  requireGoalParts(book, row);
  if (row.state !== 'done' && row.state !== 'merged') throw new Error('planned work is not complete');
  if (event.state !== 'done' || event.completion === undefined) throw new Error('goal completion receipt required');
  const proof = readProof(book, event.completion, row);
  requireCompletedGoalParts(book, row, proof.judgment?.waivedParts);
  if (![passed(row, proof), eventMatches(row, event, proof), deliveryMatches(book, row, proof)].every(Boolean)) throw new Error('goal completion evidence no longer matches its outcome');
  return { key: event.completion, head: publicationHead(proof) };
});

export const goalCompletionPolicy = (book: Book, extra?: CompletionPolicy): CompletionPolicy => (c) => {
  const checked = attempt(() => {
    if (c.kind !== 'goal' || c.patch.state !== 'done') return;
    if (c.event.type !== 'goal.done' || c.event.state !== 'done' || c.event.completion === undefined) throw new Error('goal completion receipt required');
    requireGoalParts(book, c.before);
    const row = { ...c.before, ...c.patch }, proof = readProof(book, c.event.completion, row);
    requireCompletedGoalParts(book, row, proof.judgment?.waivedParts);
    if (![passed(row, proof), eventMatches(row, c.event, proof), requestMatches(book, c.before, row, proof)].every(Boolean)) throw new Error('goal completion evidence does not match its persisted outcome');
  });
  return checked.ok ? (extra?.(c) ?? checked) : checked;
};
