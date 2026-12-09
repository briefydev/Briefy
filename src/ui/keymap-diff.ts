// ← and → slide the diff's code while the diff has the keys (2026-09-25, `screens/diff-slide.ts`): the keyboard's
// way to what the trackpad's sideways swipe and shift with the wheel do. **Only while a line in view is cut** —
// with everything in view fitting there is nothing to slide, and the arrows stay the draft's as they always were,
// so a wide screen never meets this. Tab or a click gives the diff the keys; its border turns the accent.
import { UI } from '../core/budgets.js';
import { DIFF_PANE, slidDiff, tabOf } from './cockpit-tree.js';
import { patch } from './keymap-cmd.js';
import type { Command, KeyContext } from './keymap.js';

/** One press is one notch of the wheel, in columns: the arrow and the wheel move the code the same distance. */
const STEP = UI.wheelLines * UI.slideCols;

/** A bare ← or →, with no menu of the draft's open to take it. */
const bareArrow = (c: KeyContext): boolean => (c.key.leftArrow || c.key.rightArrow) && !c.key.ctrl && !c.key.meta && !c.key.shift && c.popup === null;

/** The slide for a bare ← or →, or null for every key the diff leaves to everything else. */
export const diffKey = (c: KeyContext): Command[] | null => {
  const { cockpit } = c.ui;
  if (!bareArrow(c) || cockpit.front || tabOf(cockpit).focused !== DIFF_PANE) return null;
  const room = c.panes[DIFF_PANE];
  if (room?.wide === undefined) return null;
  return [patch({ cockpit: slidDiff(cockpit, c.key.leftArrow ? -STEP : STEP, room) })];
};
