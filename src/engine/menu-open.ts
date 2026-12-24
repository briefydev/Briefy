// Where a row's menu opens (§3, task row 74): on the row a right click landed on, or — from the board's keys — on its
// lit row, just under it, so the row it is about stays in sight. Only on a row: a right click on nothing is nothing.
import { targetAt, type Target } from '../ui/screens/cockpit-hit.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { endedMenu } from '../ui/screens/row-menu.js';
import { boardKindOf } from './menus.js';
import { rectsOf } from './rects.js';
import type { Ui } from '../ui/keymap.js';
import type { Session } from './session.js';

type At = { readonly column: number; readonly row: number };

/** Where a board row's words start: the pane's border and its column of air. */
const INSIDE = 2;

/** The menu a right click opens on what it landed on: a repo or a worker of the sidebar — a worker that has ended is
 *  offered no pause and no stop, each could only be refused (the owner, 2026-10-05) — or a row of the board, which it
 *  lights as a click does, so the detail under the list speaks for the row the menu is about. A board row's menu opens
 *  just under it: a box drawn over its own row hid which task a merge or a stop was about (seen in the picture). */
export const menuOn = (s: Session, target: Target | null, at: At, crew: readonly { readonly taskId: string }[]): Partial<Ui> | null => {
  const spot = { x: at.column, y: at.row, at: 0 };
  if (target === null) return null;
  if (target.kind === 'repo') return { rowMenu: { ...spot, kind: 'repo', index: target.index } };
  if (target.kind === 'worker') return { rowMenu: { ...spot, kind: 'worker', index: target.index, ...endedMenu(stateOf(s, crew[target.index]?.taskId)) } };
  return target.kind === 'paneRow' && target.hit.kind === 'board' ? boardMenu(s, target.hit.key, { ...spot, y: at.row + 1 }) : null;
};

const stateOf = (s: Session, taskId: string | undefined): string | undefined => (taskId === undefined ? undefined : s.state().tree.tasks[taskId]?.state);

/** A board row's menu, on the kind the board draws it as now; a row the board no longer has opens nothing. */
const boardMenu = (s: Session, key: string, spot: { readonly x: number; readonly y: number; readonly at: number }): Partial<Ui> | null => {
  const of = boardKindOf(s, key);
  if (of === undefined) return null;
  const st = s.state();
  // Hidden only where the daemon said there is none: a repo not read yet keeps the entry.
  const noOrigin = st.extra.repos.find((r) => r.repo === st.attached.folder)?.origin === false;
  return { rowMenu: { ...spot, kind: 'board', key, of, ...(noOrigin ? { noOrigin } : {}) }, boardAt: key };
};

/** The board's lit row's menu, from the keys (`.`): read off the frame that was drawn — the row whose hit says it is
 *  lit — and opened under it at its first words, as a right click there opens it. */
export const litMenu = (s: Session): Partial<Ui> | null => {
  const st = s.state();
  const view = cockpitFrom(s.frame());
  // The board stands where the diff stands on a worker's tab (`cockpit.ts drawDiff`): its rectangle is the diff's.
  if (view.board === undefined) return null;
  const rect = rectsOf(s).diff;
  const size = { cols: st.size.cols, rows: st.size.rows };
  const x = rect.x + INSIDE;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    const t = targetAt(view, x, y, size);
    if (t?.kind === 'paneRow' && t.hit.kind === 'board' && t.hit.lit) return menuOn(s, t, { column: x, row: y }, []);
  }
  return null;
};
