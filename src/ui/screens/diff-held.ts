// What the diff pane holds of the selected task's change, and what its empty state says (split from
// `cockpit-live.ts` at the 300-line rule, task row 62). One reading of the client's `extra.diff` for both, so the
// pane's rows and its empty word cannot disagree about which task the change is.
import { ENDED } from '../tree-board.js';
import { isGoalRef } from '../../core/goal.js';
import { parseSpec } from '../../harness/spec.js';
import { clipLine } from '../paint/lay.js';
import { c, type Cell } from '../paint/model.js';
import { plural } from '../../core/words.js';
import type { Diff } from './cockpit.js';
import type { FrameInput } from './frame.js';
import type { Start } from './start-watch.js';

/** A commit as the diff pane names it: git's short form. */
const SHORT_SHA = 7;

/** The files the plan named at filing, or else the ones the brief's spec scopes: a plan may name `[]`, which is none. */
const filesOf = (start: Start, brief: string): readonly string[] =>
  start.files !== undefined && start.files.length > 0 ? start.files : parseSpec(start.brief ?? brief)?.files ?? [];

/** What the change will be, before there is any (S205): the files the plan, or else the brief's spec, says it touches,
 *  and the commit its branch forked from once a worker has one. Nothing where neither is known. */
export const plannedOf = (f: FrameInput, task: string): Pick<Diff, 'planned'> => {
  const t = f.live.tree.tasks[task];
  if (t === undefined) return {};
  const start = f.watched.starts?.[task] ?? {};
  const files = filesOf(start, t.brief);
  const base = (start.base ?? '').slice(0, SHORT_SHA);
  return files.length === 0 && base === '' ? {} : { planned: { files, base } };
};

/** The rows under `no changes yet · watching` while the change is only planned: a blank, how many files in the quiet
 *  ink, each file with its folders given up before its name (`clipLine`, as a result row's path), and the base. Each
 *  on a row of its own, so an 80x24 diff pane — seventeen columns — wraps none of them. */
export const plannedRows = (p: NonNullable<Diff['planned']>, cols: number): readonly (readonly Cell[])[] => [
  [],
  ...(p.files.length === 0 ? [] : [[c('t4', `${plural(p.files.length, 'file')} planned`)]]),
  ...p.files.map((file) => [c('t3', clipLine(file, Math.max(1, cols), { failed: true }))]),
  ...(p.base === '' ? [] : [[c('t4', `base ${p.base}`)]]),
];

/** What the client holds of this task's change: its hunks, and — from a daemon that lists them — every file and
 *  the ones the hunks are whole for (2026-09-24, #83). Another task's change is none of it. */
export const changeOf = (d: FrameInput['extra']['diff'], task: string): Pick<Diff, 'hunks' | 'files' | 'loaded' | 'quiet' | 'uncommitted'> => {
  if (d?.taskId !== task) return { hunks: [] };
  const beside = { ...(d.quiet === undefined ? {} : { quiet: d.quiet }), ...(d.uncommitted === undefined ? {} : { uncommitted: d.uncommitted }) };
  return d.files === undefined ? { hunks: d.hunks, ...beside } : { hunks: d.hunks, files: d.files, loaded: d.loaded ?? [], ...beside };
};

/** Whether nothing more is written to this change: a task that has ended, or a goal (`/diff g1` — it has no row here,
 *  `diff-fetch.ts goalRead`) none of whose tasks is still at work. */
const stopped = (f: FrameInput, id: string): boolean => {
  const { tasks } = f.live.tree;
  if (tasks[id] !== undefined || !isGoalRef(id)) return ENDED.has(tasks[id]?.state ?? '');
  return Object.values(tasks).filter((t) => t.goal === id).every((t) => ENDED.has(t.state));
};

/** A task whose clock has stopped writes nothing more (task row 62): its pane is `reading` until the client holds
 *  git's answer for it, `empty` when that answer was no change, and `unread` with the daemon's reason where no answer
 *  can come (the R20 review: a failed read left `reading the diff…` for good). A running task's pane is `watching`. */
export const endedOf = (f: FrameInput, task: string): Pick<Diff, 'ended' | 'unread'> => {
  if (!stopped(f, task)) return {};
  const held = f.extra.diff?.taskId === task ? f.extra.diff : null;
  if (held === null) return { ended: 'reading' };
  return held.unread === undefined ? { ended: 'empty' } : { ended: 'unread', unread: held.unread };
};
