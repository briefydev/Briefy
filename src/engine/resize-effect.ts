// The attached worker's terminal follows its pane (17.3; rooms P1a, task row 15 — the reference's R8 and F11). The
// size went out 200 ms after the pane's last change, so with `stty` and the program's repaint a resized pane drew
// the old screen, cut at its edge or beside a margin, for about 0.3 s. Now the first change goes at once, a drag's
// changes at most one a frame, and the size the drag rests on last: the program has its new size by the next frame,
// and is never left wider than its pane. Its own file because `effects.ts` is at the 300-line rule.
//
// **Told until it is so** (the owner, 2026-10-14: "one never faces any scrolling issue ever"): task 187, switched
// from Codex to another CLI, ran at the default 78×40 under a 55×35 pane — the new terminal never heard its pane's
// size, and a full-screen CLI that asked for the mouse holds the wheel, so the header cut off above it could not be
// scrolled to. A terminal whose own size (its last frame's) is not its pane's is told again, whatever left it so —
// asked on every pane change and every screen that lands (`effects.ts` hands the fetch this effect).
import { FRAME_MS } from '../ui/coalesce.js';
import type { Client } from '../ui/client.js';
import { drawnTree, sizedOf, tabOf } from '../ui/cockpit-tree.js';
import { workPaneSize } from '../ui/screens/cockpit.js';
import { dockRowsOf } from '../ui/screens/cockpit-live.js';
import type { Session } from './session.js';

type Told = { readonly taskId: string; readonly cols: number; readonly rows: number };
type Size = Omit<Told, 'taskId'>;
type St = ReturnType<Session['state']>;

/** The size the pane draws the task's terminal at. **The terminal's own columns, and whether the diff pane is open**
 *  — what the field is solved from (found by driving it, R27): on a 203-column window with the diff open the worker
 *  was told 173 columns for a pane that shows 107, and its own lines ran under the diff pane's border. And **the pane
 *  it is drawn in**: a split tab gives it a part of the work area, not all of it. */
const paneSizeOf = (st: St, taskId: string): Size => {
  const tab = tabOf(st.ui.cockpit);
  const id = Object.keys(tab.panes).find((p) => tab.panes[p]?.subject === taskId);
  return workPaneSize({ rows: st.size.rows, columns: st.size.cols, ...sizedOf(st.ui, st.size.cols), dock: dockRowsOf({ columns: st.size.cols, rows: st.size.rows, ui: st.ui }), ...(id === undefined ? {} : { pane: { tree: drawnTree(tab), id } }) });
};
const said = (size: Size | undefined): string => (size === undefined ? '' : `${String(size.cols)}x${String(size.rows)}`);

export const resizeEffect = (s: Pick<Session, 'state' | 'derived'>, client: Pick<Client, 'call'>): (() => void) => {
  let asked = '';
  /** A frame since the last size went out: a change inside it waits in `next` for the frame's end, newest kept. */
  let frame: ReturnType<typeof setTimeout> | null = null;
  let next: Told | null = null;
  const tell = (told: Told): void => {
    void client.call('task.resize', told).then((r) => {
      // Refused — the program's terminal is gone or not there yet — so the same size is asked again on the next change.
      if (!r.ok) asked = '';
    });
    frame = setTimeout(() => {
      frame = null;
      const held = next;
      next = null;
      if (held !== null) tell(held);
    }, FRAME_MS);
  };
  return () => {
    const st = s.state();
    // **The terminal you have open**, which is the only one there is (P1): a headless worker has no terminal to
    // size, and asking to size one is an error answered on every pane change.
    const taskId = st.ui.attached;
    if (taskId === null) return;
    const row = s.derived().rows.find((r) => r.taskId === taskId);
    if (row?.state !== 'running') return;
    const size = paneSizeOf(st, taskId);
    // What the terminal says it is, from its last frame: the key moves when either does.
    const is = st.extra.screens[taskId]?.size;
    const key = `${taskId}:${said(size)}:${said(is)}`;
    if (key === asked) return;
    asked = key;
    // Already its pane's size: nothing to send, and a size still waiting for the frame's end is stale.
    if (said(is) === said(size)) {
      next = null;
      return;
    }
    if (frame === null) tell({ taskId, ...size });
    else next = { taskId, ...size };
  };
};
