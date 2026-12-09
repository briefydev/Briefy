// Only the right region's tabs and local cursors; Board's task actions remain in keymap-board.
import { BOARD_TABS, boardLocalOf, boardLocalTo, boardTabOf, selectBoardTab } from './cockpit-tree.js';
import type { Command, KeyContext } from './keymap.js';
import { TYPED } from './keymap-board.js';
import { filesOf } from './screens/diff.js';
import { activeFindings } from './review.js';
import { selectedCheck } from './screens/checks.js';

const selectedFile = (c: KeyContext, by: number): string => {
  const read = c.boardPane?.reading;
  const files = read?.files ?? filesOf(read?.hunks ?? []);
  const selected = boardLocalOf(c.ui.cockpit)?.selected;
  const at = Math.max(0, files.findIndex((file) => file.file === selected));
  return files[Math.max(0, Math.min(files.length - 1, at + by))]?.file ?? '';
};
const itemCount = (c: KeyContext): number => boardTabOf(c.ui.cockpit) === 'review'
  ? activeFindings(c.boardPane?.reading?.review?.findings ?? []).length
  : c.boardPane?.verification?.verdict?.checks.length ?? 0;
const selectedItem = (c: KeyContext, last: number): number => {
  const selected = boardLocalOf(c.ui.cockpit)?.selected;
  if (boardTabOf(c.ui.cockpit) === 'checks') return selectedCheck({
    ...(c.boardPane?.verification === undefined ? {} : { verification: c.boardPane.verification }),
    ...(selected === undefined ? {} : { selected: Number(selected) }),
  });
  return Math.max(0, Math.min(last, Number(selected ?? 0)));
};
const moveItem = (c: KeyContext): Command[] => {
  const by = c.key.upArrow ? -1 : 1;
  const last = itemCount(c) - 1;
  const selected = boardTabOf(c.ui.cockpit) === 'changes' ? selectedFile(c, by) : String(Math.max(0, Math.min(last, selectedItem(c, last) + by)));
  return [{ type: 'patch', patch: { cockpit: boardLocalTo(c.ui.cockpit, { selected, top: 0 }) } }];
};
const cycled = (c: KeyContext): Command[] => {
  const at = BOARD_TABS.indexOf(boardTabOf(c.ui.cockpit));
  const active = BOARD_TABS[(at + (c.input === '[' ? BOARD_TABS.length - 1 : 1)) % BOARD_TABS.length] ?? 'board';
  return [{ type: 'patch', patch: { cockpit: selectBoardTab(c.ui.cockpit, active) } }];
};
const expanded = (c: KeyContext): Command[] => {
  const local = boardLocalOf(c.ui.cockpit);
  return [{ type: 'patch', patch: { cockpit: boardLocalTo(c.ui.cockpit, { ...local, whole: local?.whole !== true, top: 0 }) } }];
};
const passed = (c: KeyContext): boolean => c.key.ctrl || c.key.meta || c.key.super === true || c.key.tab || c.key.pageUp || c.key.pageDown;
export const boardTabKey = (c: KeyContext): Command[] | typeof TYPED | null => {
  if (passed(c)) return null;
  if (c.input === '[' || c.input === ']') return cycled(c);
  if (c.key.return && boardTabOf(c.ui.cockpit) === 'changes') return expanded(c);
  return c.key.upArrow || c.key.downArrow ? moveItem(c) : c.input === '' ? [] : TYPED;
};
