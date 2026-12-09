// The wheel's two axes over the diff (2026-09-25, `diff-slide.ts`). The diff is the one region whose code slides
// sideways, so it is the one region where a report's axis matters — and a trackpad's two-finger scroll is never
// on one axis alone: a scroll down lands sideways reports among its own (T52, the owner's recording), and a swipe
// along a line lands downward ones among its own. Paid as they came, reading down a change would nudge its code
// sideways, and reading along a line would nudge it down.
//
// So a gesture over the diff belongs to **the axis most of its last few reports are on**, and a report on the
// other axis is drift: consumed, and nothing moves. The first report of a gesture — after a pause of
// `STREAM_MS` — decides it, and a tie keeps whoever had it, so one stray report never takes a gesture over; a
// real turn from one axis to the other takes it within a few reports, even through a flick still coasting.
//
// A mouse has no sideways wheel: shift and the wheel is the sideways wheel on every desktop, and here too, over
// the diff. Anywhere else a report stays what it was — the sideways axis and shift consumed, nothing moved.
import { UI } from '../core/budgets.js';
import { DIFF_PANE, slidDiff, tabOf } from '../ui/cockpit-tree.js';
import type { Mouse } from '../ui/mouse.js';
import type { Session } from './session.js';
import { keyOf, NO_GESTURE, rowsOwed, STREAM_MS } from './wheel.js';

type AxisName = 'x' | 'y';

/** The last few reports' axes, newest last; which axis has the gesture; and when the last report came. */
export type Axis = { readonly recent: string; readonly owner: AxisName; readonly at: number };
export const NO_AXIS: Axis = { recent: '', owner: 'y', at: -Infinity };

/** How many of the latest reports the axis is judged on: enough that drift is outvoted, few enough that a real
 *  turn from one axis to the other is felt within a handful of reports. */
const RECENT = 6;
const TWICE = 2;

/** Whether a report on `axis` belongs to the gesture, and the gesture with it counted. */
export const axisTakes = (a: Axis, axis: AxisName, now: number): { readonly axis: Axis; readonly takes: boolean } => {
  const fresh = now - a.at > STREAM_MS;
  const recent = `${fresh ? '' : a.recent}${axis}`.slice(-RECENT);
  const xs = recent.split('').filter((r) => r === 'x').length;
  const owner: AxisName = xs * TWICE > recent.length ? 'x' : xs * TWICE < recent.length ? 'y' : fresh ? axis : a.owner;
  return { axis: { recent, owner, at: now }, takes: owner === axis };
};

/** The diff's code slid `by` columns, held inside what the rows in view run past the field — and no patch at
 *  all where that moves nothing: a frame rebuilt for a picture that did not change is the cost to avoid. */
const slide = (s: Session, by: number, pane: string): void => {
  const room = s.rooms()[pane];
  if (room?.wide === undefined) return;
  const before = s.state().ui.cockpit;
  const after = slidDiff(before, by, room, pane);
  if ((tabOf(after).panes[pane]?.left ?? 0) !== (tabOf(before).panes[pane]?.left ?? 0)) s.patch({ cockpit: after });
};

/** What a wheel report does: `rows`, the vertical wheel as it always was — or `taken` here: the diff's code
 *  slid, drift dropped, or a sideways report consumed where nothing slides. `diff` says the report is over the
 *  diff with no dialog on top of it, which is the one place its axis is read. */
export const createAxes = (s: Session, now: () => number): ((at: Mouse, diff: boolean, pane?: string) => 'rows' | 'taken') => {
  let axis = NO_AXIS;
  let gesture = NO_GESTURE;
  return (at, diff, pane = DIFF_PANE) => {
    const sideways = at.sideways || at.shift;
    if (!diff) return sideways ? 'taken' : 'rows';
    const t = now();
    const next = axisTakes(axis, sideways ? 'x' : 'y', t);
    axis = next.axis;
    if (!next.takes) return 'taken';
    if (!sideways) return 'rows';
    // Left (66, or shift and up) is back towards the first column; the step is the vertical wheel's, in columns.
    const spin = { up: at.wheelUp };
    const owed = rowsOwed(gesture, keyOf(pane, spin), t);
    gesture = owed.gesture;
    slide(s, (spin.up ? -1 : 1) * owed.rows * UI.slideCols, pane);
    return 'taken';
  };
};
