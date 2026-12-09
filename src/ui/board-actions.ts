// Named board actions, shared by pointer targets and the board's eventual key bindings.
import { BOARD_PANE, DIFF_PANE, focusPane } from './cockpit-tree.js';
import type { Command, KeyContext } from './keymap.js';
import { BOARD_SECTIONS, type BoardSection } from './screens/board-types.js';
import { laneClosed } from './screens/board-lanes.js';

type Context = Pick<KeyContext, 'ui' | 'board' | 'boardAll'>;
const currentRow = (c: Context, key?: string) => {
  const rows = c.boardAll ?? c.board ?? [];
  const wanted = key ?? c.ui.boardAt ?? rows[0]?.key;
  return rows.find((r) => r.key === wanted);
};
export const boardDetails = (c: Context, key?: string): readonly Extract<Command, { readonly type: 'patch' | 'say' }>[] => {
  const row = currentRow(c, key);
  if (row === undefined) return [{ type: 'say', text: 'that item is no longer on the board' }];
  if (row.opens === '') return [{ type: 'say', text: 'this row has no worker to peek at — Enter opens it in the chat' }];
  const cockpit = c.ui.cockpit;
  const peek = cockpit.boardView?.peek === row.key ? undefined : row.key;
  return [{ type: 'patch', patch: {
    boardAt: row.key,
    cockpit: focusPane({ ...cockpit, boardView: { ...cockpit.boardView, peek } }, cockpit.front ? BOARD_PANE : DIFF_PANE),
  } }];
};

type Action = Extract<Command, { readonly type: 'patch' | 'say' }>;
const selectedSection = (c: Context): BoardSection | undefined =>
  c.ui.boardAt === null ? undefined : currentRow(c)?.section;
const foldSelection = (c: Context, section: BoardSection): string | null => {
  const rows = c.boardAll ?? c.board ?? [];
  const selected = selectedSection(c);
  return rows.find((r) => r.section !== undefined && r.section !== section && !laneClosed(c.ui.cockpit.boardView, r.section, selected))?.key ?? null;
};
const foldedPatch = (c: Context, section: BoardSection): Action => {
  const cockpit = c.ui.cockpit;
  const closed = !laneClosed(cockpit.boardView, section, selectedSection(c));
  const boardAt = closed && currentRow(c)?.section === section ? foldSelection(c, section) : c.ui.boardAt;
  return { type: 'patch', patch: { boardAt, cockpit: {
    ...cockpit, boardView: { ...cockpit.boardView, folded: { ...cockpit.boardView?.folded, [section]: closed } },
  } } };
};
/** An optional target names the current row's lane; unknown and empty lanes report their refusal. */
export const boardFold = (c: Context, target?: string): readonly Action[] => {
  const name = target ?? currentRow(c)?.section;
  const section = BOARD_SECTIONS.find((s) => s === name);
  if (section === undefined) return [{ type: 'say', text: 'choose a board lane to fold' }];
  const rows = c.boardAll ?? c.board ?? [];
  if (!rows.some((r) => r.section === section)) return [{ type: 'say', text: 'that lane has no items to fold' }];
  return [foldedPatch(c, section)];
};
