// Complete verdict history, older than attach's transcript tail too. Read beside the pane's other reads, once.
import { TASK_EVENT_LIMIT, taskEventsParams } from '../core/rpc.js';
import { tabOf, type Cockpit } from '../ui/cockpit-tree.js';
import type { Client } from '../ui/client.js';
import { CHECK_EVENTS, verificationPage, verificationRead, type CheckEvent, type Verification } from '../ui/verification.js';
import type { Watched } from '../ui/screens/live-worker.js';
import { err, ok, type Result } from '../core/result.js';
import { oncePerAttachment } from './attached-reads.js';
import type { Tree } from '../ui/tree.js';

type State = {
  readonly attached_seq: number;
  readonly ui: { readonly selected: string | null; readonly cockpit: Cockpit };
  readonly watched: Watched;
  readonly tree?: Tree;
};
/** A queued task has no events to read; its first started state makes the key due. */
export const checksReadDue = (tree: Tree | undefined, taskId: string): boolean =>
  taskId !== '' && tree?.tasks[taskId]?.state !== 'queued';
type Deps = {
  readonly client: Pick<Client, 'call'>;
  readonly state: () => State;
  readonly setWatched: (watched: Watched) => void;
  readonly changed: () => void;
  readonly wanted?: () => readonly string[];
};
type Asked = { readonly taskId: string; readonly seq: number };
// A restored folder's metadata lands under the same sequence; its pending read still belongs here.
const isHere = (d: Deps, from: Asked): boolean => d.state().attached_seq === from.seq;
const failedRead = (was: Verification | undefined, error: string): Verification => ({
  verdict: was?.verdict ?? null, seqs: was?.seqs ?? [], ...(was?.merge === undefined ? {} : { merge: was.merge }), error,
});

const land = (d: Deps, from: Asked, answer: Result<unknown, string>): void => {
  const now = d.state();
  if (!isHere(d, from)) return;
  const was = now.watched.verification?.[from.taskId];
  const read = answer.ok ? verificationRead(was, from.taskId, answer.value) : answer;
  const held = read.ok ? read.value : failedRead(was, read.error);
  const checksPending = Object.fromEntries(Object.entries(now.watched.checksPending ?? {}).filter(([id]) => id !== from.taskId));
  d.setWatched({ ...now.watched, checksPending, verification: { ...now.watched.verification, [from.taskId]: held } });
  d.changed();
};

/** Only verifier milestones cross this read, never the worker's potentially long stream or its sealed tape. */
const history = async (d: Deps, from: Asked): Promise<Result<readonly CheckEvent[], string>> => {
  const events: CheckEvent[] = [];
  let before: number | undefined;
  while (isHere(d, from)) {
    const params = taskEventsParams.safeParse({ taskId: from.taskId, types: [...CHECK_EVENTS], ...(before === undefined ? {} : { before }) });
    if (!params.success) return err('invalid checks history request');
    const answer = await d.client.call('task.events', params.data);
    if (!answer.ok) return answer;
    const page = verificationPage(from.taskId, answer.value);
    if (!page.ok) return page;
    if (page.value.some((e) => e.seq >= (before ?? Infinity))) return err('checks history did not page backwards');
    events.push(...page.value);
    if (page.value.length < TASK_EVENT_LIMIT) return ok(events);
    before = Math.min(...page.value.map((e) => e.seq));
  }
  return err('checks attachment changed');
};

export const checksEffect = (d: Deps): (() => void) => {
  let pendingSeq = -1;
  const run = oncePerAttachment({
    seq: () => d.state().attached_seq,
    wanted: () => {
      const st = d.state();
      const shown = [st.ui.selected, ...Object.values(tabOf(st.ui.cockpit).panes).map((p) => p.subject), ...(d.wanted?.() ?? [])];
      return [...new Set(shown)].filter((id): id is string => id !== null && checksReadDue(st.tree, id) && st.watched.verification?.[id]?.loaded !== true);
    },
    read: (taskId, seq) => {
      const from = { taskId, seq };
      const answer = history(d, from);
      // Record the sent read without changing the board's verdict dependency.
      const st = d.state();
      d.setWatched({ ...st.watched, checksPending: { ...st.watched.checksPending, [taskId]: true } });
      void answer.then((result) => { land(d, from, result); }, (error: unknown) => { land(d, from, err(error instanceof Error ? error.message : String(error))); });
    },
  });
  return () => {
    const st = d.state();
    if (st.attached_seq !== pendingSeq) {
      pendingSeq = st.attached_seq;
      if (st.watched.checksPending !== undefined && Object.keys(st.watched.checksPending).length > 0) {
        d.setWatched({ ...st.watched, checksPending: {} });
      }
    }
    run();
  };
};
