// Owner choices operate on the actual reviewed row; the question remains routed through the original work.
import type { Store, TaskRow } from '../memory/store.js';
import type { StartTask, TaskControls } from '../tools/types.js';
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { findingsOf } from './findings.js';
import { workNamed } from './review-name.js';
import { blockingIn, reviewFact } from './severity.js';
import { fileReviewTask } from './review-session.js';
import type { Round } from './review-history.js';

type Options = { readonly store: Store; readonly bus: EventBus; readonly start: StartTask; readonly plan?: TaskControls['plan'] };
type Actions = {
  readonly followups: (row: TaskRow) => Result<string, string>;
  readonly split: (row: TaskRow) => Result<string, string>;
  readonly accept: (row: TaskRow, tasks: string, previous: Round | undefined) => Result<void, string>;
};

export const reviewActions = (o: Options): Actions => ({
  followups: (row: TaskRow): Result<string, string> => {
    const rows = o.store.tasks();
    if (!rows.ok) return err(rows.error.message);
    const ids: string[] = [];
    for (const f of blockingIn(findingsOf(o.store, row.id))) {
      const brief = `Review follow-up for ${workNamed(row.id, row.brief)} at ${row.review?.upTo ?? ''}:\n${f.path}:${String(f.line)} ${f.claim}\nConstraint: continue from branch ${row.branch ?? ''} and preserve the original requirements.\n${row.brief}`;
      const existing = rows.value.find((r) => r.brief === brief);
      const filed = existing === undefined ? fileReviewTask(o, brief, 'implement', { from: row.branch ?? '' }) : ok(existing.id);
      if (!filed.ok) return filed;
      ids.push(filed.value);
    }
    return ok(ids.map((id) => `#${id}`).join(', '));
  },
  split: (row: TaskRow): Result<string, string> => {
    const line = `Split the remaining work for ${workNamed(row.id, row.brief)} on branch ${row.branch ?? ''} into independently reviewable tasks. Preserve the completed work and these requirements:\n${row.brief}\nOpen findings:\n${JSON.stringify(blockingIn(findingsOf(o.store, row.id)))}`;
    const goals = o.store.goals();
    if (!goals.ok) return err(goals.error.message);
    const existing = goals.value.find((g) => g.line === line);
    if (existing !== undefined) return ok(existing.id);
    const planned = o.plan?.(line, 'Split requested on the review decision card.');
    return planned === undefined ? err('the planner is unavailable') : planned.ok ? ok(planned.value.goalId) : planned;
  },
  accept: (row: TaskRow, tasks: string, previous: Round | undefined): Result<void, string> => {
    if (previous === undefined) return err('the preceding review is unavailable');
    const findings = findingsOf(o.store, row.id);
    const accepted = findings.map((f) => blockingIn([f]).length === 0 ? f : { ...f, superseded: `Accepted by the owner; follow-up tasks ${tasks}` });
    const saved = o.store.updateTask(row.id, { reviewFindings: JSON.stringify(accepted), review: reviewFact(accepted, { upTo: row.review?.upTo ?? '', confidence: row.review?.confidence ?? null }) });
    if (!saved.ok) return err(saved.error.message);
    o.bus.emit({ type: 'task.review-accepted', taskId: row.id, reviewTaskId: previous.reviewTaskId, adapter: previous.adapter, upTo: row.review?.upTo ?? '', followups: tasks, findings: [...blockingIn(findings)] });
    return ok(undefined);
  },
});
