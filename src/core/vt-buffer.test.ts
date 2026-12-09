import { describe, expect, it } from 'vitest';
import { cellAt, renderGrid } from './cell.js';
import { createTerminal } from './vt.js';

describe('compact screen storage', () => {
  it('repairs wide glyphs at both boundaries of an ASCII run and preserves REP', () => {
    const t = createTerminal({ cols: 8, rows: 2 });
    t.write('漢漢漢\u001b[1;2Habcd\u001b[2b');
    expect(renderGrid(t.grid())[0]).toBe(' abcddd ');
    expect(cellAt(t.grid(), 0, 0).ch).toBe(' ');
  });

  it('palette compaction keeps colours and cells already drawn', () => {
    const t = createTerminal({ cols: 8, rows: 2 });
    t.write('\u001b[31mA');
    for (let i = 0; i < 70000; i += 1) t.write(`\u001b[2;1H\u001b[38;2;${String(i % 256)};${String(Math.floor(i / 256) % 256)};1mx`);
    expect(cellAt(t.grid(), 0, 0)).toMatchObject({ ch: 'A', fg: 'red' });
    expect(cellAt(t.grid(), 1, 0).ch).toBe('x');
    t.write('\u001b[0mZ');
    expect(cellAt(t.grid(), 1, 1)).toMatchObject({ ch: 'Z', fg: '' });
  });

  it('a saturated history is chronological and snapshots stay unchanged as rows are reused', () => {
    const t = createTerminal({ cols: 8, rows: 2 });
    for (let i = 0; i < 500; i += 1) t.write(`${String(i)}\r\n`);
    const kept = t.scrollback();
    const first = kept[0]?.map((c) => c.ch).join('').trim();
    expect(kept.length).toBe(400);
    expect(first).toBe('99');
    t.write('next\r\n');
    expect(kept[0]?.map((c) => c.ch).join('').trim()).toBe(first);
    expect(t.scrollback()[0]?.map((c) => c.ch).join('').trim()).toBe('100');
  });
});
