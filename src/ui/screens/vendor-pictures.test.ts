// A worker terminal's pictures on its pane's lines (`vendor-pictures.ts`): placed on the line their top row is, or said.
import { describe, expect, it } from 'vitest';
import type { ScreenView } from '../../core/rpc.js';
import { vendorView } from './vendor-pictures.js';

const row = (t: string): ScreenView['rows'][number] => [{ t, fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, inverse: false, blink: false }];
const screen = (pictures: ScreenView['pictures']): ScreenView => ({
  rows: ['old 1', 'old 2', 'top', 'mid', 'end'].map(row), size: { cols: 40, rows: 3 }, cursor: { row: 0, col: 0, visible: true }, last: '', retired: 2, title: '',
  mouse: { tracking: 0, sgr: false }, clip: null, keys: { flags: 0, paste: false, focus: false }, pictures,
});
const picture = { id: 1, at: 3, col: 4, cols: 2, rows: 1, width: 20, height: 20 };
const text = (cells: readonly { readonly text: string }[] | undefined): string => (cells ?? []).map((c) => c.text).join('');

describe("a worker terminal's pictures on its pane", () => {
  it('places a picture on the line its top row is, counted from the rows that left the screen', () => {
    const view = vendorView(screen([{ ...picture, png: 'PNG' }]), 'kitty');
    expect(view.pictures).toEqual([null, null, null, { png: 'PNG', cols: 2, rows: 1, column: 4, height: 20 }, null]);
    expect(view.lines.map(text)).toEqual(['old 1', 'old 2', 'top', 'mid', 'end']);
  });

  it('says the picture in its place where the terminal draws none, and why where Briefy holds it without a PNG', () => {
    expect(text(vendorView(screen([{ ...picture, png: 'PNG' }]), 'none').lines[3])).toBe('mid picture, 20×20: cannot be shown here');
    expect(text(vendorView(screen([{ ...picture, at: 0, held: 'let go' }]), 'kitty').lines[0])).toBe('old picture, 20×20: let go');
  });
});
