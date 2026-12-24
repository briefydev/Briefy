// The timeline overlay (T18 row 6, `^A t`; opencode's timeline dialog and fork-from-timeline): every turn of the
// worker in front of you, one line each — the same summary its pane folds it to (`turn-fold.ts`, R7) — with a
// bar you walk. Enter jumps the pane to that turn and opens it; `f` forks a new task from it; Esc closes.
//
// A fork is a fork of the **conversation**, not of the checkout: the new task starts on the same branch with
// what the worker did up to that turn as its own checkpoint — the sentences it said, the files it touched —
// and is told the turns after it were not carried. The daemon has no per-turn commits to reset to, and this
// says so on the card rather than pretending otherwise. It is undoable through `undo.ts` like any other act.
import { turnLines, type TurnLine } from './turn-fold.js';
import { options, type Key, type Option } from './dialog.js';
import type { Modal } from './cockpit.js';
import { plural } from '../../core/words.js';

export { turnLines, type TurnLine };

const WALK: Key = { key: '↑↓', word: 'walk' };
const TIMELINE_KEYS: readonly Key[] = [{ key: '↵', word: 'jump' }, { key: 'f', word: 'fork' }, WALK, { key: 'esc', word: 'close' }];
const FORK_KEYS: readonly Key[] = [{ key: '↵', word: 'fork' }, WALK, { key: 'esc', word: 'close' }];

/** The overlay as a dialog: `timeline · #12`, one option per turn, the bar on `at`. */
export const timelineDialog = (o: { readonly taskId: string; readonly turns: readonly TurnLine[]; readonly at: number; readonly wide: number; /** ↵ forks, as `f` was pressed. */ readonly fork?: boolean }): Modal => {
  const rows: readonly Option[] = o.turns.map((t) => ({ label: t.summary, ...(t.said === '' ? {} : { description: t.said }) }));
  return {
    id: 'timeline',
    kind: 'opened',
    title: `timeline · #${o.taskId}`,
    description: o.turns.length === 0 ? 'nothing yet' : `${plural(o.turns.length, 'turn')} · ${o.fork === true ? '↵ forks a task from this one' : '↵ jumps the pane there · f forks a task from it'}`,
    cells: options(rows, { bar: o.at, room: o.wide, kind: 'opened' }).flat(),
    at: o.at,
    keys: o.fork === true ? FORK_KEYS : TIMELINE_KEYS,
  };
};

/** The line the front is given to fork a task from a turn (row 6): the task, the turn, what stood at it, and
 *  what was not carried — one line, so the supervisor files it as the work it is. */
export const forkLine = (taskId: string, turn: TurnLine, before: readonly TurnLine[]): string => {
  const done = before.map((t) => t.said).filter((s) => s !== '');
  const files = [...new Set(before.flatMap((t) => t.files))];
  return [
    `fork #${taskId} from turn ${String(turn.n + 1)}: start a new task on #${taskId}'s branch, continuing from what it did up to there`,
    ...(done.length === 0 ? [] : [`done so far: ${done.join(' · ')}`]),
    ...(files.length === 0 ? [] : [`files touched: ${files.join(', ')}`]),
    'the turns after it were not carried — undo what they changed if it is in the way',
  ].join('; ');
};
