// The box an act that cannot be undone asks first (task row 74, the owner, 2026-10-06: "if the action is not revertable
// we double verify it from user through a modal because someone may have clicked it accidentally"). Pure: the act a
// menu resolved, the task it names and the dial in → what the box says out.
//
// Only what cannot be taken back asks (`row-menu.ts AskKind`): a merge lands on your branch, a pull request pushes, a
// stop cuts a step short, a removal does not come back. Everything a click only shows, or that
// a second click undoes — a diff, a pause, a try again — runs at once, or the box would be a nag nobody reads.
//
// **The modes** (the owner: "remember we follow modes, because full auto auto merges"): on full-auto a finished task
// merges by itself (`disposition.ts disposeOf`), so a merge row there is one full-auto held back on purpose — a review's
// must-fix, no checks to vouch, a model that reviewed its own work — and the box says which before you overrule it. On
// every other dial finished work waits for you, and the box says where it lands. A box asks about your click, never
// about what a worker may do alone, so it asks on every dial.
import { CONFIRM_NO, type AskKind, type Confirm, type RowMenuAct } from './screens/row-menu.js';
import type { TaskNode } from './tree.js';
import { rowTitle } from './work-title.js';
import { workLabel } from '../core/goal.js';
import { stopResumes } from '../core/words.js';

/** What the box says: its edge, the risk, the question over the answers, and its answers. */
type Words = Pick<Confirm, 'title' | 'risk' | 'question' | 'no' | 'yes' | 'other'>;

/** What the words are read from: the task the act names, and whether the dial is on full-auto. */
type Facts = { readonly id: string; readonly task: TaskNode | undefined; readonly auto: boolean };

/** The sentence full-auto writes on a finished row it did not take (`disposition.ts held`). */
const HELD = 'not taken — ';

/** Why full-auto left it for you, as it said so on the row; '' where the row says something else by now. */
const heldWhy = (t: TaskNode | undefined): string => (t?.lastAction.startsWith(HELD) === true ? t.lastAction.slice(HELD.length) : '');

/** The branch the work lands on and its own, as the box names them (task row 123): "your branch" and "it" where the row
 *  has not said them — one filed before they were kept. */
const namesOf = (t: TaskNode | undefined): { readonly onto: string; readonly work: string } => ({ onto: t === undefined || t.landsOn === '' ? 'your branch' : t.landsOn, work: t === undefined || t.branch === '' ? 'it' : t.branch });

/** **Another branch, from the box itself** (task row 123): a task of its own — not a goal's, which lands with its goal —
 *  is offered to land elsewhere; that box asks this one again once the branch is changed. */
const elsewhere = (f: Facts): Pick<Confirm, 'other'> =>
  f.task?.goal !== '' ? {} : { other: { label: 'No, land it on another branch…', act: { kind: 'form', form: 'into', taskId: f.id } } };

const merged = (f: Facts): Words => {
  // A goal is merged by its own id (`g1`), never as a task's `#g1`.
  const title = `Merge ${workLabel(f.id)}`;
  const { onto, work } = namesOf(f.task);
  if (!f.auto) return { title, risk: `lands on ${onto} now · undo is a revert commit`, question: `Merge ${work} into ${onto}?`, no: 'No, not yet', yes: 'Yes, merge it', ...elsewhere(f) };
  const why = heldWhy(f.task);
  // Without the row's own reason the box claims none: the work may be finished a moment ago, with full-auto's review
  // still to come, and "held back" would be a guess. A reason that names full-auto itself is said as it is: "full-auto held
  // it back: full-auto not switched on" said it twice (the sixth walk, 2026-11-29).
  return { title, risk: why === '' ? 'full-auto has not merged it' : why.startsWith('full-auto ') ? why : `full-auto held it back: ${why}`, question: `Merge ${work} into ${onto} anyway?`, no: 'No, not yet', yes: 'Yes, merge anyway', ...elsewhere(f) };
};

/** A stop says what it costs this row: a task still in the queue only leaves it, a room's CLI closes for good, a paused
 *  task closes where it stands, and a running one is cut mid-step with its files kept, where a resume goes on (`tasks.ts kill`). */
const stopped = (f: Facts): Words => {
  const state = f.task?.state ?? '';
  if (state === 'queued') return { title: `Cancel #${f.id}`, risk: 'leaves the queue before it starts', question: 'Cancel it?', no: 'No, keep it', yes: 'Yes, cancel it' };
  if (f.task?.room === true) return { title: `Stop #${f.id} for good`, risk: 'CLI closes for good · checkout and branch stay', question: 'Stop it for good?', no: 'No, keep it', yes: 'Yes, stop it for good' };
  const risk = state === 'paused' ? 'closes where it stands · worktree stays' : `stops mid-step · files stay · ${stopResumes()}`;
  return { title: `Stop #${f.id}`, risk, question: 'Stop it now?', no: 'No, keep it', yes: 'Yes, stop it' };
};

/** A removal is for good: the row does not come back to the board or the crew. An agent's CLI still open closes first
 *  (`crew.ts endRoom`). */
const removed = (f: Facts): Words => {
  const open = f.task?.room === true && f.task.state !== 'done' && f.task.state !== 'merged' && f.task.state !== 'failed';
  const risk = open ? 'CLI closes · row leaves board and crew for good' : 'row leaves board and crew for good';
  return { title: `Remove #${f.id}`, risk, question: `Remove it? /report ${f.id} still knows it.`, no: 'No, keep it', yes: 'Yes, remove it' };
};

const WORDS: Readonly<Record<AskKind, (f: Facts) => Words>> = {
  merge: merged,
  pr: (f) => ({ title: `Pull request for #${f.id}`, risk: 'pushes its branch to GitHub · cannot be taken back', question: 'Push and open the pull request?', no: 'No, not now', yes: 'Yes, push and open it' }),
  stop: stopped,
  remove: removed,
};

/** The task's own words, as the board titles it (`board-model.ts`): your name for it, then what was asked — or its title
 *  (`work-title.ts`), so Briefy's own work is said by what it does, never by its prompt. */
const aboutOf = (id: string, tasks: Readonly<Record<string, TaskNode>>): string => rowTitle(id, { tasks, goals: undefined });

/** The box an act asks first, or null for one that runs at once. The act kept is the one resolved now, so `yes` runs
 *  exactly what you picked (`menus.ts`: a `yes` runs it, never asks again). */
export const confirmOf = (act: RowMenuAct, o: { readonly tasks: Readonly<Record<string, TaskNode>>; readonly auto: boolean }): Confirm | null => {
  const asks = act.asks;
  if (asks === undefined) return null;
  const task = o.tasks[asks.taskId];
  const words = WORDS[asks.kind]({ id: asks.taskId, task, auto: o.auto });
  // Its third answer's box asks this one again once it is taken: the merge, now onto the branch you named.
  const other = words.other?.act.kind === 'form' ? { other: { ...words.other, act: { ...words.other.act, then: act } } } : {};
  return { act, ...words, ...other, about: aboutOf(asks.taskId, o.tasks), at: CONFIRM_NO };
};
