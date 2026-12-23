import { expect, it } from 'vitest';
import { canvasOf, type Canvas } from './canvas.js';
import type { Modal } from './cockpit.js';
import { drawModal, type Where } from './cockpit-dialog.js';

const COLS = 80;
const ROWS = 24;
const WHERE: Where = {
  held: { x: 0, y: 0, w: COLS, h: 20 }, size: { cols: COLS, rows: ROWS }, dock: { x: 0, y: 20, w: COLS, h: 4 },
  tray: { line: { x: 2, y: 20, w: 70, h: 1 }, pane: 0, top: 1, shown: 12, kept: false },
};
const MODAL: Omit<Modal, 'id'> = { kind: 'opened', title: 'title', cells: [1, 2, 3, 4, 5].map((n) => [{ ink: 't1', text: `row ${String(n)} of the words` }]), keys: [{ key: 'esc', word: 'close' }] };

/** The ground of every column of every row. */
const groundsOf = (canvas: Canvas): readonly (readonly string[])[] =>
  canvas.rowsOut().map((row) => row.cells.flatMap((cell) => Array.from(cell.text, () => cell.surface ?? row.surface)));

// A rim runs through the middle of its cells: a body on another ground stops half a cell inside it and shows a band.
it.each<readonly [string, Modal]>([
  ['the usage sheet', { ...MODAL, id: 'usage', glass: true }],
  ['a card', { ...MODAL, id: 'card', tray: true }],
  ['the + box', { ...MODAL, id: 'newTask', capsule: { width: 40, tallest: 8, under: [], zones: [] } }],
  ['a centred dialog', { ...MODAL, id: 'settings' }],
])('is one shape on one ground, rim and body, over rows painted on their own: %s', (_name, modal) => {
  const canvas = canvasOf(COLS, ROWS, 'none');
  for (const y of [9, 12, 13, 17]) canvas.ground({ x: 0, y, w: COLS, h: 1 }, 'focus');
  const before = groundsOf(canvas);
  const at = drawModal(canvas, modal, WHERE);
  expect(at.h).toBeGreaterThan(MODAL.cells.length);
  const inside = (x: number, y: number): boolean => x >= at.x && x < at.x + at.w && y >= at.y && y < at.y + at.h;
  const after = groundsOf(canvas);
  expect(new Set(after.flatMap((row, y) => row.filter((_, x) => inside(x, y)))).size).toBe(1);
  // Nor does it paint beside itself: a dark column down its right side read as a bar stuck to the rim.
  const beside = (grounds: readonly (readonly string[])[]): readonly (readonly string[])[] => grounds.map((row, y) => row.filter((_, x) => !inside(x, y)));
  expect(beside(after)).toEqual(beside(before));
});
