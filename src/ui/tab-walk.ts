// The tabs walked with ← and → (the owner, 2026-10-05: "the tabs should also scrollable with left and right keyboard").
// The arrows belong to whatever holds the keys — a CLI's own prompt, the caret in a line you are writing — so they walk
// the tabs only where they have nothing else to do: **Briefy's own line, empty**. That is the Briefy tab's composer,
// and the line `ctrl+q` opens over an agent. Arriving at an agent keeps that line open over it, so the next arrow walks
// on; Enter or Esc on the empty line hands the keys to the agent you stopped on (`room-keys.ts keysDue`). So
// `ctrl+q ← ← ⏎` is a tab switcher, and no arrow is ever taken from a CLI. The strip centres on the tab in front.
import { DOCK_PANE, stepTab, tabOf, workerOfTab } from './cockpit-tree.js';
import { call, patch } from './keymap-cmd.js';
import type { Command, KeyContext } from './keymap.js';
import { openRoom } from './tree.js';

type Walk = Pick<KeyContext, 'key' | 'editor' | 'popup' | 'ui' | 'rows'>;

/** The keys are on Briefy's line itself: the one opened over an agent, or the composer of the dock — never a pane that
 *  reads the arrows as its own, the diff's sideways slide among them. */
const onLine = (c: Walk): boolean => c.ui.prompting === true || tabOf(c.ui.cockpit).focused === DOCK_PANE;

/** Which way a bare arrow on an empty line walks, with tabs to walk to; null for any other key there. */
const wayOf = (c: Walk): -1 | 1 | null => {
  const k = c.key;
  const bare = !k.ctrl && !k.meta && !k.shift && c.editor.text === '' && c.popup === null && c.ui.cockpit.tabs.length > 0 && onLine(c);
  if (!bare) return null;
  return k.leftArrow ? -1 : k.rightArrow ? 1 : null;
};

/** The agent a tab shows whose CLI is open to take the keys, or null. */
const roomOn = (c: Walk, taskId: string | null): string | null => {
  const row = taskId === null ? undefined : c.rows.find((r) => r.taskId === taskId);
  return row !== undefined && openRoom(row) && row.closed !== true ? row.taskId : null;
};

/** ← or → on Briefy's empty line: the tab that way, round the strip — or null, where the arrow is the line's own. */
export const walkTabs = (c: Walk): readonly Command[] | null => {
  const way = wayOf(c);
  if (way === null) return null;
  const next = stepTab(c.ui.cockpit, way);
  const to = next.front ? null : workerOfTab(next);
  const room = roomOn(c, to);
  const was = c.ui.attached;
  const left: readonly Command[] = was !== null && was !== room ? [call('task.detach', { taskId: was })] : [];
  // An agent: its line stays open over it, the agent addressed, so the next arrow is still the walk's.
  if (room !== null) return [...left, patch({ cockpit: { ...next, dockCollapsed: true }, attached: room, selected: room, prompting: true, focus: 'input', away: null }), ...(was === room ? [] : [call('task.attach', { taskId: room })])];
  return [...left, patch({ cockpit: next, attached: null, prompting: false, ...(to === null ? {} : { selected: to }) })];
};
