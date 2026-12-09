// The pane title's Board tab is the worker's way back. The standalone diff keeps its own title and counter,
// without the retired top-right link taking their space.
import { describe, expect, it } from 'vitest';
import { diffPane } from './cockpit.js';
import { drawPane } from './cockpit-panes.js';
import { canvasOf } from './canvas.js';

const rect = (w: number) => ({ x: 0, y: 0, w, h: 10 });
const topAt = (w: number): string => {
  const canvas = canvasOf(w, 10, 'none');
  drawPane(canvas, diffPane({ task: '110', hunks: [] }, rect(w)), rect(w));
  return canvas.rowsOut()[0]?.cells.map((cell) => cell.text).join('') ?? '';
};

describe('the standalone diff without the retired board link', () => {
  it('leaves the right end clear', () => {
    expect(topAt(46)).toMatch(/^. diff · #110 ─+.$/u);
  });

  it('keeps the whole task title on either side of the former link’s width threshold', () => {
    expect(topAt(25)).toContain('diff · #110');
    expect(topAt(24)).toContain('diff · #110');
  });

  it('keeps the retired link off the border', () => {
    expect(topAt(46)).not.toContain('‹ board');
  });
});
