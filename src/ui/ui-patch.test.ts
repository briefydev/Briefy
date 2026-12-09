// Where a patch lands (task row 80): a tab brought to the front remembers the one it took over from — what `^A ;` goes
// back to (`keymap-cockpit.test.ts`) — and the selection still moves the pane that shows it.
import { describe, expect, it } from 'vitest';
import { patchedUi } from './ui-patch.js';
import { initialUi } from './derive.js';
import { boardLocalTo, focusPane, newTab, openingCockpit, panesIn, selectBoardTab, selectedIn, showIn, split, tabOf, type Cockpit } from './cockpit-tree.js';
import type { Ui } from './keymap.js';
import { emptyEditor, reduceEditor } from './editor.js';
import { draftOf } from './new-form.js';

/** The Briefy tab in front, and two agents' tabs: `t2` shows #141, `t3` #142. */
const two: Cockpit = ['141', '142'].reduce((c, task) => ({ ...showIn(newTab(c, { label: `⬢ #${task}` }), task), front: true }), openingCockpit);
const ui = (cockpit: Cockpit = two): Ui => ({ ...initialUi({ profile: 'manual', fronts: null, mouse: true }), cockpit });

it('keeps draft edits across choice changes but resets them for a new, prefilled or closed form', () => {
  const draft = reduceEditor(emptyEditor(), { type: 'insert', text: 'draft' });
  const editing = patchedUi(ui(), { newTask: draft.text, newDraft: draft });
  expect(draftOf(patchedUi(editing, { newPick: { on: 'codex', offers: [], model: 0, effort: 0 } }))).toBe(draft);
  for (const newTask of ['', 'draft', 'prefilled', null]) {
    const next = patchedUi(editing, { newTask });
    expect(next.newDraft).toBeNull();
    expect(draftOf(next).undo).toEqual([]);
    expect(draftOf(next).cursor).toBe(newTask?.length ?? 0);
  }
});

describe('the tab before this one', () => {
  it('is remembered whenever another tab comes to the front, whatever brought it', () => {
    const onFirst = patchedUi(ui(), { cockpit: { ...two, at: 0, front: false } });
    expect(onFirst.tabBefore).toBe('briefy');
    const onSecond = patchedUi(onFirst, { cockpit: { ...two, at: 1, front: false } });
    expect(onSecond.tabBefore).toBe(tabOf({ ...two, at: 0, front: false }).id);
  });

  it('stays as it was when the tab in front does not change', () => {
    const was = { ...ui(), tabBefore: 't9' };
    expect(patchedUi(was, { boardAt: '7' }).tabBefore).toBe('t9');
    expect(patchedUi(was, { cockpit: { ...was.cockpit, collapsed: true } }).tabBefore).toBe('t9');
    const selected = { ...was, boardAt: '7', cockpit: boardLocalTo(selectBoardTab(was.cockpit, 'changes'), { selected: 'src/a.ts', top: 8 }) };
    const hidden = patchedUi(selected, { cockpit: selectBoardTab(selected.cockpit, 'board') });
    expect(patchedUi(hidden, { boardAt: '8' }).cockpit.briefy.boardLocal).toEqual({});
    expect(patchedUi(hidden, { boardAt: '7' }).cockpit.briefy.boardLocal?.changes).toEqual({ selected: 'src/a.ts', top: 8 });
  });
  it('remembers when the board was left and keeps that reading until the next departure', () => {
    const away = patchedUi(ui(), { cockpit: { ...two, front: false } }, 1_000);
    expect(away.cockpit.boardSeen).toBe(1_000);
    const back = patchedUi(away, { cockpit: { ...away.cockpit, front: true } }, 2_000);
    expect(back.cockpit.boardSeen).toBe(1_000);
    expect(patchedUi(back, { cockpit: { ...back.cockpit, front: false } }, 3_000).cockpit.boardSeen).toBe(3_000);
  });

  it('leaves the selection moving its pane, as the session always did', () => {
    const destination = boardLocalTo(selectBoardTab({ ...two, at: 1, front: false }, 'review'), { selected: '2', top: 4 });
    const was = ui({ ...destination, at: 0 });
    expect(patchedUi(was, { selected: '142' }).cockpit).toEqual(selectedIn(was.cockpit, '142'));
    expect(tabOf(patchedUi(was, { selected: '142' }).cockpit).boardLocal?.review).toEqual({ selected: '2', top: 4 });
    const divided = showIn(split(destination, 'beside'), '143');
    const first = panesIn(tabOf(divided).tree)[0] ?? '';
    const otherHome = focusPane(divided, first);
    expect(tabOf(patchedUi(ui({ ...otherHome, at: 0 }), { selected: '143' }).cockpit).boardLocal).toEqual({});
    const reused = boardLocalTo(showIn(newTab(openingCockpit), '141'), { selected: 'old.ts', top: 8 });
    expect(tabOf(patchedUi(ui(reused), { selected: '143' }).cockpit).boardLocal).toEqual({});
    // A patch that says where things are is taken as said.
    expect(patchedUi(was, { selected: '142', cockpit: was.cockpit }).cockpit).toBe(was.cockpit);
  });
});

describe('arriving at a worker tab', () => {
  const open = { ...two, dockCollapsed: false };

  it('folds the dock an answer opened elsewhere, zoomed or not', () => {
    expect(patchedUi(ui(open), { cockpit: { ...open, at: 0, front: false } }).cockpit.dockCollapsed).toBe(true);
    const zoomed = { ...open, at: 0, front: false, dockZoomed: true };
    const next = patchedUi(ui(zoomed), { cockpit: { ...zoomed, at: 1 } }).cockpit;
    expect([next.dockCollapsed, next.dockZoomed]).toEqual([true, false]);
  });

  it('leaves the dock as you set it on the tab you are on, and on a tab with no worker', () => {
    const here = { ...open, at: 0, front: false };
    expect(patchedUi(ui(here), { cockpit: here, boardAt: '7' }).cockpit.dockCollapsed).toBe(false);
    const empty = newTab(open);
    expect(patchedUi(ui(open), { cockpit: empty }).cockpit.dockCollapsed).toBe(false);
  });
});
