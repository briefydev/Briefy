// The mouse, the program's (task row 7): with a worker's terminal attached and its keys yours, a program that asked
// for mouse reports gets them at the cell of its own screen the pointer is on — found by the text the frame drew
// there, never by a second arithmetic — and one that asked for nothing, or a press with shift held, is Briefy's.
import { selectedText } from './select.js';
import { routeKey, NO_KEYS } from '../ui/keymap.js';
import { describe, expect, it } from 'vitest';
import { keysCall, keysIn, keysParams, screenResult } from '../core/rpc.js';
import { selectedIn } from '../ui/cockpit-tree.js';
import { pointerStand, sgrReport, taskStarted } from './loop-fixture.js';

const ESC = '\u001b';
const ID = '71';
const SIZE = { cols: 160, rows: 44 };
const SCREEN_ROWS = 10;
const SHIFT = 4;
const WHEEL_DOWN = 65;

const run = (text: string) => [{ t: text, fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, inverse: false, blink: false }];

const attachedTo = (tracking: 0 | 1000 | 1002 | 1003) => {
  const { s, painter, build } = pointerStand({ size: SIZE });
  const keys: string[] = [];
  const copied: string[] = [];
  const onMouse = build({ copy: (text) => copied.push(text), call: (method, params) => { const sent = method === 'task.keys' ? keysParams.safeParse(params) : null; if (sent?.success === true) keys.push(Buffer.from(keysIn(sent.data)).toString('latin1')); } });
  for (const e of taskStarted({ taskId: ID, workerId: 'w71', repo: '/demo', brief: 'drive the menu' })) s.event(e);
  s.patch({ selected: ID, cockpit: selectedIn(s.state().ui.cockpit, ID), attached: ID, focus: 'pty' });
  const screen = screenResult.parse({ rows: Array.from({ length: SCREEN_ROWS }, (_, i) => run(`item ${String(i)}`)), size: { cols: 80, rows: SCREEN_ROWS }, cursor: { row: 0, col: 0, visible: false }, last: '', mouse: { tracking, sgr: true } });
  s.setExtra((x) => ({ ...x, screens: { [ID]: screen } }));
  /** The screen cell the frame drew `needle` at: where a developer would point. */
  const cellOf = (needle: string): { readonly x: number; readonly y: number } => {
    painter.paintNow();
    const rows = painter.frame();
    const y = rows.findIndex((r) => r.includes(needle));
    if (y < 0) throw new Error(`no row says ${needle}`);
    return { x: rows[y]?.indexOf(needle) ?? -1, y };
  };
  return { s, onMouse, keys, cellOf, copied };
};

describe('the mouse over a worker terminal that asked for it', () => {
  it('sends a press and its release to the program, at the cell of its own screen', () => {
    const { onMouse, keys, cellOf } = attachedTo(1002);
    const at = cellOf('item 3');
    expect(onMouse(sgrReport(0, at.x + 2, at.y))).toBe(true);
    expect(onMouse(sgrReport(0, at.x + 2, at.y, 'm'))).toBe(true);
    // `item 3` is the program's fourth row, drawn from its first column: the third glyph is column 3, 1-based.
    expect(keys).toEqual([`${ESC}[<0;3;4M`, `${ESC}[<0;3;4m`]);
  });

  it('sends the wheel to the program instead of scrolling its pane', () => {
    const { onMouse, keys, cellOf } = attachedTo(1000);
    const at = cellOf('item 0');
    onMouse(sgrReport(WHEEL_DOWN, at.x, at.y));
    expect(keys).toEqual([`${ESC}[<65;1;1M`]);
  });

  it('keeps a press with shift held, and every report of a program that asked for nothing, for Briefy', () => {
    const shifted = attachedTo(1003);
    const at = shifted.cellOf('item 5');
    shifted.onMouse(sgrReport(SHIFT, at.x, at.y));
    expect(shifted.keys).toEqual([]);
    const deaf = attachedTo(0);
    const there = deaf.cellOf('item 5');
    deaf.onMouse(sgrReport(0, there.x, there.y));
    deaf.onMouse(sgrReport(WHEEL_DOWN, there.x, there.y));
    expect(deaf.keys).toEqual([]);
  });
});

describe('the mouse while a dialog you opened is up over the room (2026-10-01)', () => {
  it('is the dialog\'s: the press and its release never reach the program, even when the press closed the dialog', () => {
    const { s, onMouse, keys, cellOf } = attachedTo(1003);
    const at = cellOf('item 3');
    s.patch({ newTask: '' });
    onMouse(sgrReport(0, at.x + 2, at.y));
    // A click outside the box is its Esc: the box is gone before the button comes up.
    s.patch({ newTask: null });
    onMouse(sgrReport(0, at.x + 2, at.y, 'm'));
    expect(keys).toEqual([]);
    // The next press is the program's again.
    onMouse(sgrReport(0, at.x + 2, at.y));
    expect(keys).toHaveLength(1);
  });
});


it('selects and copies vendor output when the CLI does not request mouse reports', () => {
  const { s, onMouse, keys, cellOf, copied } = attachedTo(0);
  const at = cellOf('item 5');
  onMouse(sgrReport(0, at.x, at.y));
  onMouse(sgrReport(32, at.x + 5, at.y));
  onMouse(sgrReport(0, at.x + 5, at.y, 'm'));
  expect(selectedText(s)).toBe('item 5');
  expect(copied).toEqual(['item 5']);
  expect(routeKey(s.keyContext('c', { ...NO_KEYS, super: true }))).toEqual([{ type: 'copy-selection' }]);
  const selection = s.state().ui.selection;
  s.patch({ selection: null });
  expect(routeKey(s.keyContext('c', { ...NO_KEYS, super: true }))).toEqual([]);
  s.patch({ selection });
  expect(keys).toEqual([]);
  expect(routeKey(s.keyContext('c', { ...NO_KEYS, ctrl: true }))).toEqual([{ type: 'copy-selection' }]);
  expect(routeKey(s.keyContext('', { ...NO_KEYS, backspace: true }))).toContainEqual({ type: 'call', method: 'task.keys', params: keysCall('71', '\u007f') });
});


it('copies whole wide glyphs and joined emoji when a drag begins on their second column', () => {
  const { s, onMouse, cellOf } = attachedTo(0);
  for (const text of ['A界B', 'A👨‍👩‍👧B', 'Ae\u0301B']) {
    s.setExtra((x) => {
      const screen = x.screens[ID];
      return screen === undefined ? x : { ...x, screens: { ...x.screens, [ID]: { ...screen, rows: [run(text), ...screen.rows.slice(1)] } } };
    });
    const next = cellOf('item 1');
    const at = { x: next.x, y: next.y - 1 };
    // The accent is one cell; the other glyphs are two.
    const from = text.includes('e') ? 1 : 2;
    onMouse(sgrReport(0, at.x + from, at.y));
    onMouse(sgrReport(32, at.x + 3, at.y));
    onMouse(sgrReport(0, at.x + 3, at.y, 'm'));
    expect(selectedText(s)).toBe(text.slice(1));
  }
});


it('double-clicks an agent word and triple-clicks its line, copying each on release', () => {
  const { s, onMouse, cellOf, copied } = attachedTo(0);
  const at = cellOf('item 5');
  for (let i = 0; i < 3; i += 1) {
    onMouse(sgrReport(0, at.x + 1, at.y));
    onMouse(sgrReport(0, at.x + 1, at.y, 'm'));
  }
  expect(copied).toEqual(['item', 'item 5']);
  expect(selectedText(s)).toBe('item 5');
});


it('keeps the clipboard intact when a drag selects only blank padding', () => {
  const { onMouse, cellOf, copied } = attachedTo(0);
  const at = cellOf('item 5');
  onMouse(sgrReport(0, at.x + 15, at.y));
  onMouse(sgrReport(32, at.x + 18, at.y));
  onMouse(sgrReport(0, at.x + 18, at.y, 'm'));
  expect(copied).toEqual([]);
});
