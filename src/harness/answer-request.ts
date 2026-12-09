// Goal callers can rejoin a request by identity, including every linked replacement.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { EventBus } from '../core/events.js';
import { parseWorkerOutput } from '../workers/report.js';
import type { Store, TaskRow } from '../memory/store.js';
import { LEFT_BEHIND, pendingJob } from '../memory/short-jobs.js';
import { err, ok, type Result } from '../core/result.js';
import { followRequest, kept } from './job-request.js';

/** A request id rejoins that exact answer; a goal's boot finds its interrupted planner or judge automatically. */
export type AnswerAt = { readonly parentRequest?: RequestIdentity; readonly goalAt?: number; readonly mode: 'investigate' | 'review'; readonly from?: string; readonly writers?: readonly string[]; readonly goalId?: string; readonly requestId?: string };
const TERMINAL = new Set(['done', 'merged', 'failed', 'dropped']);
const belongsTo = (row: TaskRow, at: AnswerAt): boolean =>
  row.operation === 'answer' && row.mode === at.mode && row.goalId === (at.goalId ?? null);
const outstanding = (row: TaskRow): boolean => pendingJob(row) || !TERMINAL.has(row.state);

const followAnswer = (store: Store, root: TaskRow, at: AnswerAt): Result<TaskRow, string> => {
  const followed = followRequest(store, root, 'answer');
  if (!followed.ok) return followed;
  const row = followed.value;
  if (!belongsTo(row, at)) return err('the answer request belongs to a different caller');
  return ok(row);
};

/** A goal has one planner or judge, rejoined whatever its reassembled prompt says; a goalless ask is known only by its
 *  prompt, so an unrelated one never takes over another caller's request or reads its answer. */
const askedAs = (row: TaskRow, at: AnswerAt, prompt: string | undefined): boolean =>
  at.goalId !== undefined || row.originalRequest === prompt;

/** A request the restart ended, or kept because no worker had it yet (`kept`): the caller awaits that row's answer.
 *  The cheap columns come first: `operation` and the request are whole-row reads on a board snapshot. */
const recoveringAnswer = (store: Store, at: AnswerAt, prompt: string | undefined): Result<TaskRow | undefined, string> => {
  const rows = store.tasks();
  if (!rows.ok) return err(rows.error.message);
  for (const root of rows.value.filter((r) => (r.summary === LEFT_BEHIND || kept(store, r)) && belongsTo(r, at) && askedAs(r, at, prompt))) {
    const followed = followAnswer(store, root, at);
    if (!followed.ok) return followed;
    if (outstanding(followed.value)) return followed;
  }
  return ok(undefined);
};

/** `prompt`: what a caller without a request id asks now; by id, the row is read alone, never the whole board. */
export const originalAnswer = (store: Store, at: AnswerAt, prompt?: string): Result<TaskRow | undefined, string> => {
  if (at.requestId === undefined) return recoveringAnswer(store, at, prompt);
  const read = store.task(at.requestId);
  if (!read.ok) return err(read.error.message);
  const row = read.value;
  if (row === null) return err('no such answer request');
  if (!belongsTo(row, at)) return err('the answer request belongs to a different caller');
  return followAnswer(store, row, at);
};

/** A recovered answer remains available by id; it cannot judge a newer goal commit. */
export const currentAnswer = (answer: Result<string, string>, row: TaskRow | undefined, at: AnswerAt): Result<string, string> =>
  row !== undefined && at.requestId === undefined && row.inputState?.from !== at.from
    ? err('the answer read an earlier state of this work; ask again for the current commit')
    : answer;

/** Subscribe before reading the row, so a completion between joining and listening cannot be missed. */
export const awaitAnswer = (store: Store, bus: EventBus, at: AnswerAt): Promise<Result<string, string>> => new Promise((resolve) => {
  const check = (): void => {
    const read = originalAnswer(store, at);
    if (!read.ok) { off(); resolve(read); return; }
    const row = read.value;
    if (row === undefined || pendingJob(row)) return;
    if (row.state === 'failed') { off(); resolve(err(row.summary)); return; }
    if (row.state !== 'done') return;
    const report = parseWorkerOutput(row.report ?? '');
    off();
    resolve(report?.kind === 'report' ? ok(report.notes ?? '') : err('the answer request has no readable report'));
  };
  const off = bus.subscribe(check);
  check();
});
