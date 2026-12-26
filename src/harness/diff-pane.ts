// The diff pane's one call, `task.hunks`: the change one piece at a time, what the review pane steps through. One call
// answers everything the pane needs, and nothing of it is parsed from prose.
//
// **Diffs on change**: the pane asks on every beat of a worker's stream, and each full answer costs a tree of the checkout,
// a listing and a diff in git, with the task's newest events parsed. It is answered again only when the task moved — its
// row, a stored event of its own, its checkout's git files — or the answer is `PANE_FRESH_MS` old.
import { LIVE_EVENTS, type EventBus } from '../core/events.js';
import { hunksParams } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import { taskIn, type Store } from '../memory/store.js';
import { checkoutStamp } from '../workers/diff-hub.js';
import { shelf } from '../workers/kept-answers.js';
import { hunksAnswer } from './branch-diff.js';
import { paneOf, reviewerOf } from './findings.js';
import type { Handler } from './taking.js';

/** The longest a pane's answer is given again while nothing it knows of moved: an edit by hand in a task's checkout
 *  moves none of it, so this is how stale such an edit may be on screen. */
const PANE_FRESH_MS = 15_000;

/** `task.hunks` for one attachment: `inRepo` answers with why where the attachment is on no repo. */
export const paneHandler = (o: { readonly store: Store; readonly bus: EventBus; readonly inRepo: <T>(then: (root: string) => Promise<Result<T, string>>) => Promise<Result<T, string>> }): Handler => {
  const moved = new Map<string, number>();
  o.bus.subscribe((e) => {
    if ('taskId' in e && typeof e.taskId === 'string' && !LIVE_EVENTS.has(e.type)) moved.set(e.taskId, e.seq);
  });
  const panes = shelf<unknown>({ freshMs: PANE_FRESH_MS });
  return async (params) => {
    const p = hunksParams.safeParse(params);
    if (!p.success) return err('task.hunks needs {taskId}');
    const ask = p.data;
    return o.inRepo(async (root) => {
      const row = taskIn(o.store, ask.taskId);
      const checkout = row?.worktree ?? '';
      const stamp = JSON.stringify([row?.updatedAt ?? null, moved.get(ask.taskId) ?? 0, checkout === '' ? '' : await checkoutStamp(checkout)]);
      // The pane's first answer is the whole list and the files that fit; a file is fetched when it is opened, and the
      // review pane asks for every hunk (2026-09-24, #83).
      // A running task's last diff is handed back at once while the one it moved to is read (`kept-answers.ts stale`):
      // its pane asks again on the worker's next beat (`diff-fetch.ts`), so what it wrote since follows within a beat.
      return panes[row?.state === 'running' ? 'fresher' : 'kept'](ask.taskId, `${ask.file ?? ''}:${String(ask.all === true)}`, stamp, async () => {
        const read = await hunksAnswer(o.store, root, ask);
        return read.ok ? ok({ ...paneOf(o.store, ask.taskId), reviewer: reviewerOf(o.store, ask.taskId), ...read.value }) : read;
      });
    });
  };
};
