// Board semantics as data (R25): a drag is a command the daemon already understands, and both clients — the
// Deck's argument step and the TUI's mouse — read this one table. E34 asserts every rule maps to the right RPC and
// every other drop is refused with a reason; E35 asserts the terminal's drops arrive here too.
export type BoardColumn = 'inbox' | 'running' | 'needs you' | 'ready' | 'done' | 'failed';

export const BOARD_COLUMNS: readonly BoardColumn[] = ['inbox', 'running', 'needs you', 'ready', 'done', 'failed'];

type DropRule = { readonly from: readonly BoardColumn[]; readonly to: BoardColumn; readonly method: string; readonly confirm: string | null; readonly label: string };

const DROP_RULES: readonly DropRule[] = [
  { from: ['inbox'], to: 'running', method: 'task.resume', confirm: null, label: 'start now' },
  { from: ['running', 'needs you'], to: 'inbox', method: 'task.pause', confirm: null, label: 'pause at the next checkpoint' },
  { from: ['inbox', 'running', 'needs you'], to: 'failed', method: 'task.kill', confirm: 'Stop this task? Its worktree stays.', label: 'stop' },
  { from: ['ready'], to: 'done', method: 'task.merge', confirm: 'Merge this task into the branch its line names?', label: 'merge' },
  { from: ['failed'], to: 'running', method: 'task.resume', confirm: null, label: 'resume from its checkpoint' },
];

/** The column a board row belongs to. A finished review is done, not work waiting to be taken (17.3: the rail's
 *  repo row and the strip counted the same task two ways). */
export const columnOf = (state: string, { waiting, review }: { readonly waiting: boolean; readonly review?: boolean }): BoardColumn => {
  if (waiting) return 'needs you';
  if (state === 'running' || state === 'verifying') return 'running';
  if (state === 'done') return review === true ? 'done' : 'ready';
  if (state === 'merged') return 'done';
  return state === 'failed' ? 'failed' : 'inbox';
};

/** **A row nothing will start**: queued, with no worker, no goal and no review to start it. A boot finds such rows
 *  stranded — whatever would have started them died with the daemon that filed them — and tells each how it starts
 *  (`harness/restart.ts aged`); a wait on one (`clients/wait.ts`) ends with those words rather than waiting on a row
 *  that will not move. One reading for the daemon and the clients (R7). */
export const stranded = (r: { readonly state: string; readonly workerId: string | null; readonly goalId: string | null; readonly reviewOf: string | null }): boolean => r.state === 'queued' && r.workerId === null && !startedByGoal(r);

/** Whether a task's goal starts it: a goal's own work does, while a review and the fix it asks for are started by what
 *  filed them. What the boot carries back (`harness/restart.ts standalone`) reads the same. */
export const startedByGoal = (r: { readonly goalId: string | null; readonly reviewOf: string | null }): boolean => r.goalId !== null && r.reviewOf === null;

/** How a task parked before any worker opens its row's words: they name their own way back. */
export const NOT_STARTED = 'not started — ';

/** **Whether a row's words say how it starts**: `/resume N`, or a park's own `not started — …`. A boot writes such
 *  words on every stranded row that lacks them (`harness/restart.ts aged`), and a resume taken clears them (row 41) —
 *  so a stranded row that still says them is one nothing has set going since. */
export const namesWayBack = (r: { readonly lastAction: string }): boolean => /\/resume \d+/u.test(r.lastAction) || r.lastAction.startsWith(NOT_STARTED);

export type Drop = { readonly method: string; readonly confirm: string | null; readonly label: string } | { readonly refused: string };

/** What a drop means, or why it is refused. */
export const dropCommand = (from: BoardColumn, to: BoardColumn): Drop => {
  if (from === to) return { refused: 'same column' };
  const rule = DROP_RULES.find((r) => r.to === to && r.from.includes(from));
  return rule ? { method: rule.method, confirm: rule.confirm, label: rule.label } : { refused: `nothing moves a task from "${from}" to "${to}"` };
};
