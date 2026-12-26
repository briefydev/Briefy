// One task's row as a client reads it (moved out of `rpc.ts` in scale step 6b): the board's answer, and since step 6b
// the `task.row` event that says a row changed, share it — and `events.ts` cannot import `rpc.ts`'s neighbours.
import { z } from 'zod';
import { wireEnum } from './schema.js';
import { meterSchema } from './meter.js';
import { waitReason } from './wait.js';

/** Board and goal rows share the head the store gives them (R7). */
const rowHead = { id: z.string(), at: z.number(), updatedAt: z.number() };

const count = z.number().int().nonnegative();
/** What the work changed, as `changes.ts changedIn` counts it: the quiet files left out (board data, 2026-10-24). */
export const rowChange = z.object({ added: count, removed: count, files: count });
/** What its review said: `failed` is a review that read nothing (`reviewed.ts`). `other` is neither blocking nor overruled;
 *  `upTo` is the head it read, '' where the review does not know it. */
export const rowReview = z.object({ state: wireEnum(['none', 'reviewed', 'failed']), blocking: count, other: count, confidence: z.number().min(0).max(1).nullable(), upTo: z.string() });
/** Its worker's plan: the steps done of all it holds (`worker-plan.ts`). */
export const rowPlan = z.object({ done: count, total: count });
export type RowChange = z.infer<typeof rowChange>;
/** What an open tab waits for, or lacks, as its status bar says it: its CLI starts, or installs something of its own first,
 *  or Briefy's hook is switched off in it. */
export const tabNote = wireEnum(['starting', 'installing', 'hook-off']);
export type TabNote = z.infer<typeof tabNote>;
/** What a session has to say of its tab. One that is closed has nothing. */
export const tabOf = (h: { readonly state: string; readonly tab?: TabNote | undefined } | undefined): { readonly tab?: TabNote } => (h?.tab === undefined || h.state === 'closed' ? {} : { tab: h.tab });
/** **Whether work has nothing of its own to merge**: a review, which commits nothing, and an investigation, until files of
 *  it are on its branch — the row's count of them (`row-news.ts`), read from the same commits `/merge` lands. */
export const nothingToMerge = (t: { readonly mode?: string | undefined; readonly change?: Pick<RowChange, 'files'> | undefined }): boolean =>
  t.mode === 'review' || (t.mode === 'investigate' && (t.change?.files ?? 0) === 0);
/** Whether no merge is offered for it: nor for a task that changed nothing. Only an offer reads that: it is as old as the
 *  task's last verdict, so it never says that a branch can go (`harness/set-aside.ts`). */
export const noMergeToOffer = (t: Parameters<typeof nothingToMerge>[0] & { readonly unchanged?: true | undefined }): boolean => nothingToMerge(t) || t.unchanged === true;
export type RowReview = z.infer<typeof rowReview>;
export type RowPlan = z.infer<typeof rowPlan>;
type Facts = { readonly change?: RowChange; readonly review?: RowReview; readonly plan?: RowPlan; readonly mergedAt?: number; readonly goalLandedAt?: number; readonly unchanged?: true; readonly tokensSpent?: number };
/** A row's facts, each only where it has one: what the kept row holds and the board answers, one reading (R7). */
export const factsOf = (row: { readonly [K in keyof Facts]?: Facts[K] | undefined }): Facts => ({
  ...(row.change === undefined ? {} : { change: row.change }), ...(row.review === undefined ? {} : { review: row.review }), ...(row.plan === undefined ? {} : { plan: row.plan }),
  ...(row.mergedAt === undefined ? {} : { mergedAt: row.mergedAt }), ...(row.goalLandedAt === undefined ? {} : { goalLandedAt: row.goalLandedAt }), ...(row.unchanged === undefined ? {} : { unchanged: row.unchanged }), ...(row.tokensSpent === undefined ? {} : { tokensSpent: row.tokensSpent }),
});

export const boardRow = z.object({
  ...rowHead,
  brief: z.string(),
  mode: z.string(),
  state: z.string(),
  workerId: z.string().nullable(),
  adapter: z.string().nullable(),
  model: z.string().nullable(),
  /** Its last answer's vendor named no model, so `model` is what it was asked for; absent where one was named, and from an older daemon. */
  modelUnnamed: z.literal(true).optional().catch(undefined),
  contextTokens: z.number(),
  costUsd: z.number(),
  lastAction: z.string(),
  /** Bounded executor termination evidence; absent on older rows and before any executor ends. */
  executorExit: z.string().optional(),
  checks: z.string().default(''),
  /** What the check's last red run said, bounded (`harness/progress.ts`); absent while it is green, and from an older daemon. */
  excerpt: z.string().optional(),
  /** Legacy bodies parse from older daemons; current board rows omit them. */
  checkpoint: z.string().nullable().default(null),
  rulesHash: z.string(),
  cardHash: z.string(),
  summary: z.string(),
  worktree: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
  report: z.string().nullable().default(null),
  /** The saved body is fetched only through board.report; absent from older daemons. */
  reported: z.boolean().optional(),
  goalId: z.string().nullable().default(null),
  dependsOn: z.string().nullable().default(null),
  base: z.string().nullable().default(null),
  reviewOf: z.string().nullable().default(null),
  /** The door it was filed through and what caused it (`memory/work-origin.ts`); absent where none was kept, and from an older daemon. */
  origin: z.object({ kind: z.string(), ref: z.string(), /** What its goal's plan calls it; absent where the plan gave it no title. */ facts: z.object({ title: z.string().optional() }).optional() }).optional(),
  /** When the row was removed from the crew (row 20); 0 while it is in it. */
  dismissedAt: z.number().default(0),
  /** The session a room owns (rooms P1b, task row 4); '' for a task that is not a room, and from an older daemon. */
  room: z.string().default(''),
  /** Your name for it (task row 66); '' while it has none, and from an older daemon. */
  name: z.string().default(''),
  /** The branch it lands on (task row 123, `lands-on.ts`); null on a row filed before it was kept, absent from an older daemon. */
  landsOn: z.string().nullable().optional(),
  /** What its agent's CLI last said it has left (task row 115): the daemon's own, never stored — absent where none spoke. */
  meter: meterSchema.optional(),
  /** What its tab waits for or lacks: the daemon's own as well, absent where there is nothing to say. */
  tab: tabNote.optional(),
  /** Absent from an older daemon, and where nothing has counted it yet: unknown, never a zero. */
  change: rowChange.optional(),
  review: rowReview.optional(),
  plan: rowPlan.optional(),
  /** The successful merge's time, independent of later row writes; absent where an older daemon never kept it. */
  mergedAt: z.number().nonnegative().optional(),
  /** When finished work last landed on its goal's branch, while the goal itself is not merged; absent where it did not, and from an older daemon. */
  goalLandedAt: z.number().nonnegative().optional(),
  /** Finished, and its branch holds no work, so there is nothing to merge (`memory/landings.ts UNCHANGED`); absent where it does, and from an older daemon. */
  unchanged: z.literal(true).optional(),
  /** The weighted tokens the task has spent over all its runs, as its watch counts them
   *  (`watch.ts Before.kept`): absent before its first leg spends, and from an older daemon — unknown, never a zero. */
  tokensSpent: count.optional(),
  /** What its calls that billed nothing would cost at API prices, an estimate and never billed money: null where a model
   *  has no price or a count is not whole; absent on a task not at work, and from an older daemon. */
  listUsd: z.number().nullable().optional(),
  /** What holds it while it waits and what lifts it (E4, `harness/row-wait.ts`): absent while it is not waiting, and from an older daemon. */
  wait: waitReason.optional(),
  /** Its work is finished and Briefy's own review of it is still out (`harness/review-out.ts`): said by the whole board
   *  (`board.list` asked for no page), and absent on every other row, in a `task.row`, and from an older daemon. */
  reviewing: z.boolean().optional(),
  /** Its work is finished and Briefy is deciding on it, reading it or merging it by itself (`harness/board-list.ts hands`): said on
   *  every read and in a `task.row`; absent on every other row, and from an older daemon. */
  inHand: z.boolean().optional(),
});
