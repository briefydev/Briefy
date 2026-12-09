// The pointer in one place (R25): a click picks a row, a drag from a task onto a group's rule (or onto a task in
// another group) issues the same command a `/pause` or `/merge` sends, and a wheel report is consumed so it
// never lands in the draft. Pure apart from the ref that remembers what is being dragged.
import { columnOf, dropCommand, type BoardColumn } from '../core/board.js';
import { hitTest, parseMouse, type Hit } from './mouse.js';
import type { RowHit } from './paint/model.js';
import { ADD_HIT, REPO_HIT } from './screens/cockpit-sidebar.js';
import type { Tree } from './tree.js';

/** What a press picked up: the task, and the column it was in when the drag started. */
export type Held = { readonly taskId: string; readonly column: BoardColumn };

export type PointerInput = {
  /** The frame as it is drawn right now: one owner per row, top to bottom (screens/frame.ts), and the screen
   *  column those rows begin at — a hit's span is in the row's own columns, not the terminal's. */
  readonly geometry: { readonly hits: readonly (RowHit | null)[]; readonly left: number };
  /** What the board knows: a task's current column, and which tasks are blocked on the developer. */
  readonly board: { readonly tree: Tree; readonly waiting: ReadonlySet<string>; readonly selected: string | null };
  readonly held: { current: Held | null };
  readonly act: { readonly select: (taskId: string) => void; /** A repo's row was clicked: this session moves there. */ readonly repo: (path: string) => void; /** `+ add a folder` was clicked: the same act ⏎ on that stop performs (31.2a). */ readonly add: () => void; readonly say: (text: string) => void; readonly call: (method: string, params?: unknown) => void; readonly scroll: (at: { readonly rows: number; readonly column: number; /** Over the rail: whether the pointer is in the repos half — the halves scroll apart (herdr's 0.5 split, 2026-09-05). */ readonly overRepos: boolean }) => void; readonly hover: (at: { readonly row: number; readonly column: number }) => void };
};

/** Reads one mouse report; answers whether it was one (anything else is a keypress). */
/** Rows one notch of the wheel moves the room: three, the desktop's own step. */
const WHEEL_ROWS = 3;

export const createPointer = (i: PointerInput): ((input: string) => boolean) => {
  const { geometry, board, held, act } = i;
  /** Which half of the rail a row is in, read from the frame that was drawn (E35's rule — never an arithmetic
   *  copy): the nearest entry at or above it. A repo or the add stop says the repos half; a task says the crew;
   *  nothing above at all is the repos heading. The divider's own three rows read as the half above them. */
  const overRepos = (row: number): boolean => {
    for (let at = row; at >= 0; at -= 1) {
      const h = geometry.hits[at];
      if (h?.kind === 'task') return h.id === ADD_HIT || h.id.startsWith(REPO_HIT);
    }
    return true;
  };
  const columnOfTask = (taskId: string): BoardColumn => columnOf(board.tree.tasks[taskId]?.state ?? 'queued', { waiting: board.waiting.has(taskId) });
  const columnAt = (hit: NonNullable<Hit>): BoardColumn => (hit.kind === 'column' ? hit.column : columnOfTask(hit.taskId));

  const press = (hit: Hit): void => {
    const under = hit?.kind === 'row' ? hit.taskId : null;
    // Neither the add row nor a repo row is a task: each does its own thing rather than selecting a phantom.
    if (under === ADD_HIT) {
      held.current = null;
      act.add();
      return;
    }
    if (under?.startsWith(REPO_HIT) === true) {
      held.current = null;
      act.repo(under.slice(REPO_HIT.length));
      return;
    }
    if (under !== null) act.select(under);
    const taskId = under ?? board.selected;
    held.current = taskId === null || hit === null ? null : { taskId, column: columnOfTask(taskId) };
  };

  const release = (hit: Hit): void => {
    const from = held.current;
    held.current = null;
    if (from === null || hit === null) return;
    const to = columnAt(hit);
    if (to === from.column) return;
    const drop = dropCommand(from.column, to);
    if ('refused' in drop) act.say(`#${from.taskId}: ${drop.refused}`);
    // A drag is not a confirmation: what the rule table marks as needing one is named, not done (R20 review).
    else if (drop.confirm !== null) act.say(`#${from.taskId}: ${drop.label} needs your word — ${drop.confirm} Use /${drop.method.replace('task.', '')} ${from.taskId}.`);
    else act.call(drop.method, { taskId: from.taskId });
  };

  return (input) => {
    const at = parseMouse(input);
    if (at === null) return false;
    const column = at.column - geometry.left;
    if (at.kind === 'wheel') {
      // The other axis is consumed and moves nothing: nothing here scrolls sideways (`mouse.ts`).
      if (at.sideways) return true;
      act.scroll({ rows: at.wheelUp ? WHEEL_ROWS : -WHEEL_ROWS, column, overRepos: overRepos(at.row) });
      return true;
    }
    if (at.kind === 'move') {
      act.hover({ row: at.row, column });
      return true;
    }
    const hit = hitTest({ hits: geometry.hits, left: geometry.left, at });
    if (at.kind === 'down') press(hit);
    else release(hit);
    return true;
  };
};
