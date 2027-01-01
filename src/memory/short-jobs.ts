// A short job's input belongs to the request, never to the mutable task it reads.
import { z } from 'zod';
import type { Db } from './db.js';
import { attempt } from '../core/result.js';

export const SHORT_REVIEW = 'This is a short reviewer job.';
/** Whether a review's brief is a short reviewer job: one that reads only the evidence it is handed. */
export const isShortReview = (brief: string): boolean => brief.includes(`\n\n${SHORT_REVIEW} `);
export const LEFT_BEHIND = 'ended: the daemon that asked for it is gone — what it was for is asked again';
/** The word older versions left on such a row once its review had been asked again. */
export const ASKED_AGAIN = 'ended: the daemon that asked for it is gone — what it was for was asked again';

const inputState = z.object({
  reviewInput: z.string().min(1).optional(),
  branch: z.string().optional(),
  base: z.string().optional(),
  from: z.string().optional(),
  against: z.string().optional(),
  writers: z.array(z.string()).optional(),
  head: z.string().min(1).optional(),
  targetHead: z.string().min(1).optional(),
  answer: z.enum(['findings', 'notes']).optional(),
  batchId: z.string().min(1).optional(),
  batchSize: z.number().int().positive().optional(),
  runId: z.string().min(1).optional(),
}).strict();
export type JobInput = z.infer<typeof inputState>;

export const shortJobSchema = z.object({
  originalRequest: z.string().refine((s) => s.split(`\n\n${SHORT_REVIEW}`)[0]?.trim() !== '', 'the short job has no original request'),
  operation: z.enum(['review', 'recheck', 'answer']),
  targetId: z.string().min(1).nullable(),
  fixId: z.string().min(1).nullable(),
  goalId: z.string().min(1).nullable(),
  repo: z.string().nullable(),
  evidence: z.string(),
  inputState,
}).strict().refine((r) => r.operation !== 'recheck' || (r.fixId !== null && r.targetId !== null), 'a re-check needs its target and fix');
export type ShortJobRequest = z.infer<typeof shortJobSchema>;
export type ShortJobFiling = { readonly brief: string; readonly mode: string; readonly request: ShortJobRequest };
export type JobFields = Partial<Omit<ShortJobRequest, 'goalId' | 'repo'>> & { readonly shortRequest?: ShortJobRequest; readonly unreadableRequest?: true; readonly replacementId?: string };

/** v50: an immutable request, and the replacement linked by its own insert. The link is the trigger's, so filing a
 *  replacement stays one statement on the daemon's loop (design §4.1); a row it cannot replace aborts that insert. */
export const SHORT_JOBS_V50: readonly string[] = [
  'ALTER TABLE tasks ADD COLUMN short_request TEXT',
  'ALTER TABLE tasks ADD COLUMN replacement_id TEXT',
  'ALTER TABLE tasks ADD COLUMN replaces TEXT',
  `CREATE TRIGGER tasks_replace AFTER INSERT ON tasks WHEN NEW.replaces IS NOT NULL BEGIN
    UPDATE tasks SET replacement_id = NEW.id WHERE id = NEW.replaces AND replacement_id IS NULL AND short_request = NEW.short_request AND state = 'failed' AND summary = '${LEFT_BEHIND}';
    SELECT RAISE(ABORT, 'the short job cannot be replaced by this request') WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.replaces AND replacement_id = NEW.id);
  END`,
];

/** A stored request this version cannot validate (a key a later release added, a downgrade) is refused on its own row,
 *  which then reads as one with no request to replay: every other row, and the store, still open. */
const storedRequest = (text: unknown): ShortJobRequest | undefined => {
  if (typeof text !== 'string') return undefined;
  const json = attempt((): unknown => JSON.parse(text));
  const parsed = json.ok ? shortJobSchema.safeParse(json.value) : undefined;
  return parsed?.success === true ? parsed.data : undefined;
};

export const jobFields = (row: Record<string, unknown>): JobFields => {
  const replacement = row['replacement_id'];
  const raw = row['short_request'];
  const parsed = storedRequest(raw);
  return {
    ...(parsed === undefined ? {} : { ...parsed, shortRequest: parsed }),
    ...(raw !== null && raw !== undefined && parsed === undefined ? { unreadableRequest: true as const } : {}),
    ...(typeof replacement === 'string' ? { replacementId: replacement } : {}),
  };
};

/** One of the goal's own tasks. Its planner or judge (`operation: 'answer'`) carries the goal's id only so its caller can
 *  rejoin it after a restart: counted as goal work, the goal's step started it and its finish and merge waited on it. */
export const goalWork = (row: { readonly goalId: string | null; readonly operation?: ShortJobRequest['operation'] }, goalId: string): boolean =>
  row.goalId === goalId && row.operation !== 'answer';

export const pendingJob =(row: { readonly summary: string; readonly replacementId?: string }): boolean =>
  row.summary === LEFT_BEHIND && row.replacementId === undefined;

const columns = (request: ShortJobRequest | undefined): readonly [string | null, string | null, string | null, string | null] => {
  if (request === undefined) return [null, null, null, null];
  const job = shortJobSchema.parse(request);
  return [JSON.stringify(job), job.goalId, job.repo, job.fixId ?? job.targetId];
};

/** The `upkeep` mark (as `store-memories.ts MEMORY_HIGH`) holding the highest task id ever filed. The next id was the
 *  highest row's plus one, so forgetting the newest rows handed their ids out again: the tour's task was #18, its rows
 *  went when the tour ended, and the next agent you opened was #18 too (the first-time walk, 2026-11-28). */
const TASK_HIGH = 'task_high';

/** v70: the mark starts above every task id a row or an event names (a higher one already there stands), and every
 *  insert raises it in its own statement — whichever path files the row, `ensureTask`'s named ids included. */
export const TASKS_HIGH_V70: readonly string[] = [
  `INSERT INTO upkeep (name, value) SELECT '${TASK_HIGH}', COALESCE(MAX(n), 0) FROM (SELECT MAX(CAST(id AS INTEGER)) AS n FROM tasks WHERE id GLOB '[0-9]*' UNION ALL SELECT MAX(CAST(task_id AS INTEGER)) FROM events WHERE task_id GLOB '[0-9]*' UNION ALL SELECT value FROM upkeep WHERE name = '${TASK_HIGH}') WHERE true ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value)`,
  `CREATE TRIGGER tasks_high AFTER INSERT ON tasks WHEN NEW.id GLOB '[0-9]*' BEGIN
    INSERT INTO upkeep (name, value) VALUES ('${TASK_HIGH}', CAST(NEW.id AS INTEGER)) ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value);
  END`,
];

/** The insertion takes the id under SQLite's write lock — past the mark and past every row, so a forgotten id is never
 *  filed again; replacement and link (`tasks_replace`) and the mark (`tasks_high`) commit together. */
export const shortJobWriter = (db: Db): ((brief: string, mode: string, request?: ShortJobRequest, replaces?: string) => string) => {
  const insert = db.prepare(`INSERT INTO tasks (id, at, updated_at, brief, mode, short_request, goal_id, repo, review_of, replaces) SELECT CAST(MAX(COALESCE(MAX(CAST(id AS INTEGER)), 0), COALESCE((SELECT value FROM upkeep WHERE name = '${TASK_HIGH}'), 0)) + 1 AS TEXT), ?, ?, ?, ?, ?, ?, ?, ?, ? FROM tasks WHERE id GLOB '[0-9]*' RETURNING id`);
  return (brief, mode, request, replaces) => {
    const row = insert.get(Date.now(), Date.now(), brief, mode, ...columns(request), replaces ?? null);
    if (row === undefined) throw new Error('the task was not filed');
    return String(row['id']);
  };
};
