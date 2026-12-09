// **A room's tab is its CLI** (the owner, 2026-10-05: "i am in a codex room but when i am typing its getting typed in
// briefy composer"). Being on a room's tab and holding its CLI's keys were two facts nothing kept together: the ways in
// handed the keys over, and some twenty-five others — a daemon restart, coming back to a project, a click on a room's
// row, `^A h j k l`, a CLI that closed and came back — left you looking at the CLI with the keys on Briefy's composer.
// Warp shipped the same bug (warp#14128); every multiplexer avoids it with one keyboard owner, the pane in front.
//
// So one rule, read after every change rather than written into every path: **on a room's tab, its CLI open, the CLI
// holds the keys** — unless something you opened is up over it (a dialog, a card, Briefy's line, `?`), the keys are on
// another pane of a split, or its CLI is closed (its own reopen line has them). Nothing that arrives moves them; only
// where you are does. And the accent border goes where the keys are, not where the tab's focus was left
// (`breakpoint.ts keysAt`).
import { holdingKeys } from './breakpoint.js';
import { DOCK_PANE, panesIn, tabOf, type Cockpit } from './cockpit-tree.js';
import type { Command, KeyContext, Ui } from './keymap.js';
import { attachTo, ptyKeys } from './keymap-cockpit.js';
import { patch } from './keymap-cmd.js';
import { closedRoom, openRoom } from './tree.js';

/** How a task reads here: a room or not, its state, and its row's head word (`closed`). */
type Task = (taskId: string) => { readonly room?: boolean; readonly state: string; readonly lastAction: string } | undefined;

/** The room the tab in front is, where the keys are on it: on the room's own pane, or on the dock of a tab that shows
 *  nothing but that room. A split with Briefy's own worker beside it keeps its dock — there it is the composer you
 *  chose. Its CLI open and not closed. Null anywhere else, the Briefy tab included. */
export const roomInFront = (cockpit: Cockpit, task: Task): string | null => {
  const on = keysOn(cockpit);
  const t = on === null ? undefined : task(on);
  return on !== null && t?.room === true && openRoom(t) && !closedRoom(t) ? on : null;
};

/** What the keys rest on in the tab in front: its focused pane's worker, or — on the dock — the one worker every pane
 *  of the tab shows. Null on the Briefy tab, and on the dock of a split with more than one worker. */
const keysOn = (cockpit: Cockpit): string | null => {
  if (cockpit.front) return null;
  const tab = tabOf(cockpit);
  if (tab.focused !== DOCK_PANE) return tab.panes[tab.focused]?.subject ?? null;
  const subjects = new Set(panesIn(tab.tree).map((id) => tab.panes[id]?.subject ?? null));
  return subjects.size === 1 ? ([...subjects][0] ?? null) : null;
};

/** Nothing of yours is between you and the tab: the keys are where they rest (the composer's focus), no `^A` is
 *  armed, Briefy's line is shut, and no summoned card is waiting to give them back (`card-home.ts keysBack`). */
const resting = (ui: Ui): boolean => ui.focus === 'input' && !ui.prefix && ui.prompting !== true && (ui.keysBack ?? null) === null && ui.rowMenu === null;

/** The room whose CLI should have the keys and does not — or null. `up`: a dialog or a card is drawn here. */
export const keysDue = (ui: Ui, o: { readonly up: boolean; readonly task: Task }): string | null => (holdingKeys(ui) || o.up || !resting(ui) ? null : roomInFront(ui.cockpit, o.task));

/** The keys into that room's CLI: back on it where it is still addressed (a card answered, Briefy's line shut), else
 *  the `^A a` way, leaving whatever else was addressed. */
export const giveKeys = (ui: Pick<Ui, 'attached' | 'cockpit'>, taskId: string): readonly Command[] => {
  if (ui.attached === taskId) return [patch({ focus: 'pty' })];
  const left: readonly Command[] = ui.attached === null ? [] : [{ type: 'call', method: 'task.detach', params: { taskId: ui.attached } }];
  return [...left, ...attachTo(taskId, ui.cockpit)];
};

/** **A closed room opens again when you arrive at it** (2026-10-05): its tab coming to the front — a click on its row, a
 *  tab key, the next `briefy` landing on it — takes its CLI up again on its session, as a browser tab put to sleep
 *  wakes when it is clicked, rather than standing on `closed · ctrl+a a opens it again`. Only arriving does it: a room
 *  closed while you look at it — its CLI's own `/exit`, `close its CLI` on its row — stays closed until you open it
 *  (Enter, `ctrl+a a`) or come back to it. `last`: the room in front as last read, `undefined` before any. */
export const arrived = (cockpit: Cockpit, task: Task, last: string | null | undefined): { readonly front: string | null | undefined; readonly reopen: string | null } => {
  const on = keysOn(cockpit);
  const t = on === null ? undefined : task(on);
  // A room the board has not told us of yet is not arrived at: read again once it has.
  if (on !== null && t === undefined) return { front: last, reopen: null };
  return { front: on, reopen: on !== last && on !== null && t?.room === true && closedRoom(t) ? on : null };
};

/** Its CLI again, the `ctrl+a a` way: the daemon takes a closed room up on its session (`rooms.ts attach`). */
export const reopenRoom = (taskId: string): readonly Command[] => [{ type: 'call', method: 'task.attach', params: { taskId } }];

/** Briefy's line left behind: open over a room whose tab is no longer in front — a click took you to another. It shuts,
 *  and the room is left the `ctrl+q` way, so the next tab's own rule reads a clean slate. Null while it is where it was. */
export const strayLine = (ui: Ui, task: Task): readonly Command[] | null => {
  if (ui.prompting !== true || (ui.attached !== null && roomInFront(ui.cockpit, task) === ui.attached)) return null;
  return [patch({ prompting: false, attached: null }), ...(ui.attached === null ? [] : [{ type: 'call' as const, method: 'task.detach', params: { taskId: ui.attached } }])];
};

/** Briefy's line over a room (decision 1, 2026-10-05): `ctrl+q` opens it in place, the CLI still addressed and running.
 *  Enter sends a line and shuts it, Esc or Enter on nothing shuts it, and the keys go back (`keysDue`). */
export const openLine = (): readonly Command[] => [patch({ prompting: true, focus: 'input', answering: null })];
export const shutLine = (): readonly Command[] => [patch({ prompting: false })];

/** How long a held ^C waits for the second that goes through: long enough to read the line that says why. */
const GUARD_MS = 3000;
const RAW_CTRL_C = '\u0003';

/** **A ^C into a room at rest is held once** (2026-10-05). A CLI at its own prompt takes ^C as its way out — Codex on a
 *  single press — and the owner closed a room reaching for ^C ^C to leave Briefy. So the first is held and says what the
 *  second does and the key that leaves it running; the second, inside `GUARD_MS`, goes through. A CLI at work, or asking
 *  you something, takes every ^C at once: stopping a turn is never a key away. Null is any other key, or no room. */
export const closeGuard = (c: KeyContext): readonly Command[] | null => {
  const room = c.ui.attached;
  const row = room === null ? undefined : c.rows.find((r) => r.taskId === room);
  const ctrlC = (c.key.ctrl && c.input === 'c') || c.input === RAW_CTRL_C;
  if (!ctrlC || row?.resting !== true) return null;
  if (c.now - (c.ui.roomCtrlC ?? 0) < GUARD_MS) return [patch({ roomCtrlC: 0 }), ...ptyKeys(c)];
  const cli = row.adapter === '' ? 'its CLI' : row.adapter;
  return [patch({ roomCtrlC: c.now }), { type: 'say', text: `ctrl+c again closes ${cli} · ctrl+q leaves it running` }];
};
