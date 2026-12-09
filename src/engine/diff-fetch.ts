// What the pane you own draws (31.8): the selected task's diff, as git tells it. Keyed on the row's state as well as
// its id, so a working task's diff grows and a merged one is asked for once. Nothing here comes from the worker's
// mouth — that is the whole rule the pane is worth having for. **Asked only while the pane is drawn**: the Briefy tab
// stands the board where the diff would be, and a fold or a pin closes it — every refresh asked git for hunks no one
// could see. The key is kept while it is closed, so opening it asks once for whatever moved meanwhile.
import { UI } from '../core/budgets.js';
import { isGoalRef } from '../core/goal.js';
import { diffOpen, type Cockpit } from '../ui/cockpit-tree.js';
import type { Ui } from '../ui/keymap.js';
import type { Extra } from '../ui/live.js';
import { reviewAnswer } from '../ui/review-wire.js';
import { filesOf } from '../ui/screens/diff.js';
import type { Tree } from '../ui/tree.js';
import type { Theme } from '../core/theme.js';
import { askedFrom, newestWins, routedRead } from './attached-reads.js';
import { diffFilesEffect, diffFromAnswer, type EffectDeps } from './diff-files.js';
import { openedFolds } from './diff-open.js';

type Reads = { readonly attached_seq: number; readonly tree: Tree; readonly size?: { readonly cols: number; readonly rows: number }; readonly theme?: Theme; readonly ui: Pick<Ui, 'selected' | 'diffPin' | 'diffFolds'> & { readonly cockpit: Pick<Cockpit, 'front'> } };
type Holds = Pick<Extra, 'diff'>;
type Deps<X extends Holds> = EffectDeps<Reads, X> & { readonly patch: (p: Partial<Ui>) => void };

/** The diff pane is on screen: a worker tab with the pane open by the selection or by its pin. */
const diffShown = (ui: Reads['ui']): boolean => !ui.cockpit.front && diffOpen(ui.diffPin, ui.selected);

/** A queued task has written nothing. A merged one was closed here too (31.8, when the pane closed with it), but
 *  the pane stays up now and its branch still answers (A14): left out, it said `no changes yet · watching` over
 *  a merged change of 14 files (the owner's #83, 2026-09-25). */
const CLOSED: ReadonlySet<string> = new Set(['queued']);
export const diffReadDue = (tree: Tree, taskId: string): boolean =>
  taskId !== '' && !CLOSED.has(tree.tasks[taskId]?.state ?? '');

/** **How far into the task's own activity we are**, so the pane grows as the worker writes rather than only when the
 *  row changes state. §B8 asks for "the moment the worker writes a file"; the client's own knowledge of that moment
 *  is the worker's last event, and `UI.diffPollMs` is the floor under how often git is asked, so a chatty worker
 *  costs one diff a beat rather than one a token. */
const activityOf = (tree: Tree, task: { readonly workers: readonly string[] } | undefined): number => Math.max(0, ...(task?.workers ?? []).map((id) => tree.workers[id]?.lastAt ?? 0));

/** **A room writes no worker events** (play-test, 2026-09-30): its diff pane said `no changes yet · watching` after
 *  the room had committed, because nothing in the key moved. Its lines are its news — each call it makes, each turn's
 *  end — so the pane asks again at every one. A working turn's lines were one key while the pane read only commits;
 *  it reads the checkout as it stands now (task row 112), so a file the agent writes shows with the call that wrote it. */
const turnOf = (task: { readonly room?: boolean; readonly lastAction: string } | undefined): string => (task?.room === true ? task.lastAction : '');

/** **A goal's change is read too** (`/diff g1`, the first-run walk, 2026-11-28): a goal has no row of its own here — its
 *  work is its tasks', landed on its branch — so the pane that read a change only for an id with a row said `no changes
 *  yet · watching` over a finished goal of seven commits. Its key moves as each of its tasks moves. */
export const goalRead = (tree: Tree, id: string): boolean => tree.tasks[id] === undefined && isGoalRef(id);
const goalState = (tree: Tree, goal: string): string => Object.values(tree.tasks).filter((t) => t.goal === goal).map((t) => `${t.taskId}=${t.state}`).join(',');

/** What the fetch keys on: the row, its state, how many workers it has had, the attachment, and the activity beat. */
export const diffKey = (st: Reads, taskId = st.ui.selected ?? ''): { readonly taskId: string; readonly key: string } => {
  const task = st.tree.tasks[taskId];
  const state = goalRead(st.tree, taskId) ? goalState(st.tree, taskId) : task?.state ?? '';
  if (!diffReadDue(st.tree, taskId)) return { taskId, key: '' };
  const beat = Math.floor(activityOf(st.tree, task) / UI.diffPollMs);
  return { taskId, key: `${taskId}:${state}:${String(task?.workers.length ?? 0)}:${String(st.attached_seq)}:${String(beat)}:${turnOf(task)}:${JSON.stringify([st.size, st.theme])}` };
};

export const diffEffect = <X extends Holds>(d: Deps<X>): (() => void) => {
  let diffAsked = '';
  /** Every ask numbered, and the newest answer drawn: two asks a moment apart can come back in either order, and the
   *  older drew over what the worker had written since, until something else moved the key (task row 112). */
  const order = newestWins();
  const ask = (): void => {
    const st = d.state();
    const { taskId, key } = diffKey(st);
    if (key === '') {
      if (diffAsked !== '' && st.extra.diff !== null) d.setExtra((x) => ({ ...x, diff: null }));
      diffAsked = '';
      return;
    }
    if (!diffShown(st.ui)) return;
    const to = askedFrom(d, taskId);
    if (key === diffAsked) return;
    diffAsked = key;
    const current = (): boolean => !to.here() || diffAsked === key;
    const route = {
      ...to,
      valid: () => current() && to.valid?.() !== false,
      put: (f: (x: X) => X) => current() && to.put(f),
      failed: (message: string) => {
        if (to.put((x) => ({ ...x, diff: { taskId, hunks: [], unread: message } }))) d.changed();
      },
    };
    void routedRead({ ...d, asked: () => route }, order, {
      method: 'task.hunks', params: { taskId }, subject: taskId, schema: reviewAnswer,
      put: (x, answer, reused) => reused && x.diff?.taskId === taskId ? x : { ...x, diff: diffFromAnswer(x.diff, taskId, answer) },
    }).then((answer) => {
      if (answer === null) return;
      const opened = openedFolds(d.state().ui.diffFolds, taskId, answer.files ?? filesOf(answer.hunks));
      if (opened !== null) d.patch({ diffFolds: opened });
      d.changed();
    });
  };
  const files = diffFilesEffect(d);
  return () => {
    ask();
    if (diffShown(d.state().ui)) files();
  };
};
