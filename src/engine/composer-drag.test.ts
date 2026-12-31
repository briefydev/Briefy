// Drag-selection, driven (1.38): the real pointer over the real frame, real SGR reports in, and the editor read
// back afterwards. The clock is injected — the same one the wheel's smoothing reads — so a double-click eighty
// milliseconds apart and two separate clicks a second apart are both exactly reproducible without sleeping.
import { describe, expect, it } from 'vitest';
import { dialogPointer } from './dialog-pointer.js';
import { createApply } from '../ui/commands.js';
import { createSubmit } from '../ui/commands.js';
import { pointerStand } from './loop-fixture.js';
import { selectedText } from './select.js';
import { DOCK_PANE, focusPane, tabOf } from '../ui/cockpit-tree.js';
import { routeKey, NO_KEYS } from '../ui/keymap.js';
import { rangeOf, reduceEditor, type Editor } from '../ui/editor.js';
import type { Session } from './session.js';

const COLS = 120;
const ROWS = 40;
const ESC = String.fromCharCode(27);
/** SGR: the button, then the cell, counting from one. `M` presses, `m` releases, and the motion flag rides on
 *  the button — which mode 1002 sends only while a button is down, which is the drag. */
const DOWN = 0;
const MOTION = 32;
const sgr = (button: number, col: number, row: number, up = false): string => `${ESC}[<${String(button)};${String(col + 1)};${String(row + 1)}${up ? 'm' : 'M'}`;

/** Two presses inside this are one gesture; the click clock's own window is 400 ms. */
const QUICK = 80;
const APART = 1000;

type Rig = {
  readonly s: Session;
  readonly press: (cell: number, row?: number) => void;
  readonly moveTo: (cell: number, row?: number) => void;
  readonly release: (cell: number, row?: number) => void;
  readonly at: (ms: number) => void;
  readonly raw: (report: string) => void;
  readonly editor: () => Editor;
  readonly set: (text: string) => void;
  readonly rows: () => readonly string[];
  readonly spans: (row: number) => readonly { readonly text: string; readonly inverse?: boolean }[];
  /** Both read off the frame every time they are asked: the composer moves up the dock as the draft grows. */
  readonly top: () => number;
  readonly left: () => number;
};

/** A mounted cockpit with a draft in the composer, and the column its first character is actually drawn at —
 *  **read off the frame**, never counted a second time here (E35's rule). */
const rig = (text: string, copy: (text: string) => void = () => undefined): Rig => {
  const { s, build, at } = pointerStand({ size: { cols: COLS, rows: ROWS } });
  s.updateEditor((e) => reduceEditor(e, { type: 'set', text }));
  const editorRef = { current: s.state().editor };
  const update = (f: (e: Editor) => Editor): void => {
    s.updateEditor(f);
    editorRef.current = s.state().editor;
  };
  const apply = (): ReturnType<typeof createApply> =>
    createApply({
      newTask: () => undefined,
      session: { patch: s.patch, say: () => undefined, call: () => undefined, quit: () => undefined, defer: () => undefined },
      editor: { update, submit: createSubmit({ editor: { ref: editorRef, update }, popup: null, run: () => undefined }), cols: s.draftCols },
      view: BLANK_VIEW,
    });
  const dialog = dialogPointer(s, apply);
  const onMouse = build({ modal: dialog.modal, composer: dialog.composer, copy });
  const rows = (): readonly string[] => s.plan().map((p) => p.line.map((sp) => sp.text).join(''));
  const top = (): number => rows().findIndex((r) => r.includes('❯'));
  const left = (): number => (rows()[top()] ?? '').indexOf('❯') + 2;
  const feed = (button: number, cell: number, row: number, up = false): void => {
    onMouse(sgr(button, left() + cell, row, up));
  };
  return {
    s,
    press: (cell, row = top()) => { feed(DOWN, cell, row); },
    moveTo: (cell, row = top()) => { feed(DOWN + MOTION, cell, row); },
    release: (cell, row = top()) => { feed(DOWN, cell, row, true); },
    at,
    raw: (report) => { onMouse(report); },
    editor: () => s.state().editor,
    set: (next) => { s.updateEditor((e) => reduceEditor(e, { type: 'set', text: next })); },
    rows,
    spans: (row) => s.plan()[row]?.line ?? [],
    top,
    left,
  };
};

/** Every view action the apply table needs and no case here uses. */
const BLANK_VIEW = { tour: () => undefined,
  transcript: () => undefined, pick: () => undefined, unqueue: () => undefined, sendNow: () => undefined, pressHovered: () => undefined, copySelection: () => undefined, jumpTurn: () => undefined, editPlan: () => undefined, editDraft: () => undefined, pastePicture: () => undefined, openCheckout: () => undefined,
  signIn: () => undefined, roomSignIn: () => undefined, dismissLogin: () => undefined, attachRepo: () => undefined, review: () => undefined,
  reviewKey: () => undefined, rowMenu: () => undefined, boardMenu: () => undefined, menuAct: () => undefined, browse: () => undefined, fileTask: () => undefined, openRoom: () => undefined, goRoom: () => undefined, openSwitch: () => undefined, switchTask: () => undefined, chats: () => undefined, openLine: () => undefined, lineBox: () => undefined, settingsKeep: () => undefined,
  scrollModal: () => undefined, runLine: () => undefined,
};

/** A whole drag: press on one cell, move across, let go. */
const drag = (r: Rig, from: number, to: number): void => {
  r.press(from);
  r.moveTo(to);
  r.release(to);
};

/** One click at a cell, at a moment: press and release, which is what a terminal sends and what the click clock
 *  counts. */
const clickAt = (r: Rig, cell: number, ms: number, row?: number): void => {
  r.at(ms);
  r.press(cell, row);
  r.release(cell, row);
};

/** A draft with `some` selected — the range four of these cases start from. */
const withSome = (): Rig => {
  const r = rig('select some of this');
  drag(r, 7, 11);
  return r;
};

describe('a drag over the draft', () => {
  it('selects the range it was dragged across', () => {
    const r = withSome();
    expect(rangeOf(r.editor())).toEqual({ from: 7, to: 11 });
    // The caret is at the end the drag is at, so the range has a direction you can see.
    expect(r.editor().cursor).toBe(11);
  });

  it('draws it inverse, and nothing else on the row', () => {
    const r = withSome();
    const painted = r.spans(r.top()).filter((sp) => sp.inverse === true && sp.text.trim() !== '');
    expect(painted.map((sp) => sp.text)).toEqual(['some']);
  });

  it('keeps the pointer when the drag wanders off the composer, and moves no repo', () => {
    const r = rig('select some of this');
    const before = r.rows();
    r.press(11);
    // Out of the composer entirely and over the sidebar, where a bare press would switch repo.
    r.raw(sgr(DOWN + MOTION, 3, 10));
    r.release(3, 10);
    // Above the first row drawn is the start of it: a drag upwards reaches earlier text, never a repo row.
    expect(rangeOf(r.editor())).toEqual({ from: 0, to: 11 });
    expect(r.rows()[0]).toBe(before[0]);
  });

  it('takes a drag below the last row to the end of the draft', () => {
    const r = rig('select some of this');
    r.press(7);
    r.raw(sgr(DOWN + MOTION, r.left(), ROWS - 1));
    r.release(0, ROWS - 1);
    expect(rangeOf(r.editor())).toEqual({ from: 7, to: 'select some of this'.length });
  });

  it('never splits a two-cell glyph', () => {
    // `世界` is four cells and two characters; a drag that ends on the right half of `界` takes the whole glyph.
    const r = rig('世界x');
    r.press(0);
    r.moveTo(3);
    r.release(3);
    expect(rangeOf(r.editor())).toEqual({ from: 0, to: 1 });
    const painted = r.spans(r.top()).filter((sp) => sp.inverse === true && sp.text.trim() !== '');
    expect(painted.map((sp) => sp.text)).toEqual(['世']);
  });
});

describe('a second and a third press', () => {
  it('takes the word, then the line', () => {
    const r = rig('take one word\nand not this line');
    clickAt(r, 5, 0);
    clickAt(r, 5, QUICK);
    expect(rangeOf(r.editor())).toEqual({ from: 5, to: 8 });
    clickAt(r, 5, QUICK * 2);
    expect(rangeOf(r.editor())).toEqual({ from: 0, to: 'take one word'.length });
  });

  it('leaves punctuation beside a word out of it', () => {
    const r = rig('done, then');
    clickAt(r, 1, 0);
    clickAt(r, 1, QUICK);
    expect(rangeOf(r.editor())).toEqual({ from: 0, to: 4 });
  });

  it('takes a word that straddles the end of a wrapped row, whole', () => {
    // The hard one: the word is cut across two rows by the wrap. Rows break after a space, so only a word wider
    // than the row is cut; this one is four cells wider. A double-click on its first row must take all of it,
    // because a word is a run of the *draft* and the break is a fact about the box. The width is measured off
    // the frame rather than assumed, so the case cannot rot with the layout.
    const r = rig('x'.repeat(300));
    const field = (r.rows()[r.top()] ?? '').trimEnd().length - r.left();
    const word = `${'x'.repeat(field - 4)}finality`;
    const text = `${word} end`;
    r.set(text);
    // Four cells before the break: `fina` is on the first row and `lity` on the second.
    const onFirst = field - 3;
    clickAt(r, onFirst, 0);
    clickAt(r, onFirst, QUICK);
    const range = rangeOf(r.editor());
    expect(text.slice(range?.from ?? 0, range?.to ?? 0)).toBe(word);
  });

  it('is two carets when the two presses are a second apart', () => {
    const r = rig('take one word');
    clickAt(r, 5, 0);
    clickAt(r, 5, APART);
    expect(rangeOf(r.editor())).toBeNull();
    expect(r.editor().cursor).toBe(5);
  });
});

describe('what a selection does to the keys', () => {
  const typed = (r: Rig, text: string): void => {
    r.s.updateEditor((e) => reduceEditor(e, { type: 'insert', text }));
  };

  it('is replaced by what you type, and the ring is not touched', () => {
    const r = rig('select some of this');
    drag(r, 7, 12);
    typed(r, 'all');
    expect(r.editor().text).toBe('select allof this');
    expect(r.editor().cursor).toBe('select all'.length);
    expect(r.editor().killed).toBe('');
    expect(rangeOf(r.editor())).toBeNull();
  });

  it('is replaced by Backspace, in one step', () => {
    const r = rig('select some of this');
    drag(r, 7, 12);
    r.s.updateEditor((e) => reduceEditor(e, { type: 'backspace' }));
    expect(r.editor().text).toBe('select of this');
    expect(r.editor().ring).toEqual([]);
  });

  it('is what ^K kills, and ^Y puts it back', () => {
    const r = withSome();
    r.s.updateEditor((e) => reduceEditor(e, { type: 'killToEnd' }));
    expect(r.editor().text).toBe('select  of this');
    expect(r.editor().ring).toEqual(['some']);
    r.s.updateEditor((e) => reduceEditor(e, { type: 'yank' }));
    expect(r.editor().text).toBe('select some of this');
  });

  it('comes back selected when the replace is undone', () => {
    const r = withSome();
    typed(r, 'x');
    expect(r.editor().text).toBe('select x of this');
    r.s.updateEditor((e) => reduceEditor(e, { type: 'undo' }));
    expect(r.editor().text).toBe('select some of this');
    expect(rangeOf(r.editor())).toEqual({ from: 7, to: 11 });
  });

  it('is dropped by a move, and by a press outside the composer', () => {
    const r = withSome();
    r.s.updateEditor((e) => reduceEditor(e, { type: 'left' }));
    expect(rangeOf(r.editor())).toBeNull();
    drag(r, 7, 11);
    expect(rangeOf(r.editor())).not.toBeNull();
    r.at(APART * 2);
    r.raw(sgr(DOWN, 3, 10));
    expect(rangeOf(r.editor())).toBeNull();
  });
});


it('a composer press gives the selected draft the keys, so typing and Backspace edit it', () => {
  const r = rig('select some of this');
  r.s.patch({ focus: 'input', cockpit: focusPane(r.s.state().ui.cockpit, 'p1') });
  r.press(7);
  expect(r.s.state().ui.dragging).toBe('composer');
  expect(r.editor().cursor).toBe(7);
  r.moveTo(11);
  expect(rangeOf(r.editor())).toEqual({ from: 7, to: 11 });
  r.release(11);
  expect(tabOf(r.s.state().ui.cockpit).focused).toBe(DOCK_PANE);
  expect(rangeOf(r.editor())).toEqual({ from: 7, to: 11 });
  expect(selectedText(r.s)).toBe('some');
  expect(routeKey(r.s.keyContext('c', { ...NO_KEYS, ctrl: true }))).toEqual([{ type: 'copy-selection' }]);
  for (const c of routeKey(r.s.keyContext('', { ...NO_KEYS, backspace: true }))) {
    if (c.type === 'edit') r.s.updateEditor((e) => reduceEditor(e, c.action));
  }
  expect(r.editor().text).toBe('select  of this');
});


it('puts a completed composer selection on the clipboard without a terminal copy key', () => {
  const copied: string[] = [];
  const r = rig('copy this sentence', (text) => copied.push(text));
  r.press(0);
  r.release(0);
  expect(copied).toEqual([]);
  drag(r, 0, 4);
  expect(copied).toEqual(['copy']);
  expect(r.editor().anchor).toBe(0);
  expect(r.editor().cursor).toBe(4);
});

it('copies Briefy composer ranges while the agent address remains attached', () => {
  const r = rig('copy');
  r.s.patch({ attached: '71', focus: 'input' });
  drag(r, 0, 4);
  expect(rangeOf(r.editor())).toEqual({ from: 0, to: 4 });
  expect(r.spans(r.top()).some((span) => span.inverse === true)).toBe(true);
  expect(selectedText(r.s)).toBe('copy');
  expect(routeKey(r.s.keyContext('c', { ...NO_KEYS, ctrl: true }))).toEqual([{ type: 'copy-selection' }]);
});
