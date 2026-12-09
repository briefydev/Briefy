// The rectangles this frame was laid into, as the pointer reads them: the one `layout()` every reading shares (R7),
// and a pane's own rectangle in it. Split out of `pointing.ts` when the board's menu came to need them too (task row
// 74): the keys open it where its lit row is drawn, which is where a right click there would have opened it.
import { layout, type Rect, type Rects } from '../ui/screens/layout.js';
import { paneRects } from '../ui/screens/cockpit-panes.js';
import { BOARD_PANE, DIFF_PANE, DOCK_PANE, sizedOf } from '../ui/cockpit-tree.js';
import { dockRowsIn, riseIn } from '../ui/screens/cockpit-live.js';
import type { Session } from './session.js';

/** The rectangles this frame was laid into, from the one `layout()` every reading shares (R7). */
export const rectsOf = (s: Session): Rects => {
  const st = s.state();
  const { cols, rows } = st.size;
  return layout(cols, rows, { ...sizedOf(st.ui, cols), dock: dockRowsIn(s.frame()), rise: riseIn(s.frame()) });
};

/** The rectangle a pane was drawn in: the dock's, the diff's — which the board stands in on the Briefy tab — or one
 *  of the work area's. */
export const paneRectOf = (id: string, r: Rects, tree: Parameters<typeof paneRects>[0]): Rect | undefined => (id === DOCK_PANE ? r.dock : id === DIFF_PANE || id === BOARD_PANE ? r.diff : paneRects(tree, r.work).find((p) => p.id === id)?.rect);
