// One cell object for each look (rooms P1a, task row 15): a room's screen and scrollback hold references to a few
// hundred shared cells, not 80,000 of their own — and a program that prints every colour still reads right.
import { describe, expect, it } from 'vitest';
import { createTerminal } from './vt.js';

const E = '\u001b';
/** Past `LOOKS_MAX` distinct looks, so the kept looks are let go at least once on the way. */
const EVERY_COLOUR = 70_000;
const BYTE = 256;

describe('cells shared by look', () => {
  it('gives the same glyph in the same paint one object, on every row and in every terminal', () => {
    const a = createTerminal({ cols: 10, rows: 3 });
    const b = createTerminal({ cols: 10, rows: 3 });
    a.write(`${E}[1;31mab${E}[0m\r\n${E}[1;31ma`);
    b.write(`${E}[31;1ma`);
    const [first, second] = [a.grid().cells[0], a.grid().cells[10]];
    expect(first).toMatchObject({ ch: 'a', fg: 'red', bold: true });
    expect(second).toBe(first);
    expect(b.grid().cells[0]).toBe(first);
    // A blank on the same ground is one object too, and a different paint is a different cell.
    expect(a.grid().cells[3]).toBe(a.grid().cells[4]);
    expect(a.grid().cells[1]).not.toBe(first);
  });

  it('reads every colour right past the looks it keeps', () => {
    const t = createTerminal({ cols: 20, rows: 2 });
    const colour = (i: number): string => `${String(Math.floor(i / BYTE / BYTE) % BYTE)};${String(Math.floor(i / BYTE) % BYTE)};${String(i % BYTE)}`;
    for (let i = 0; i < EVERY_COLOUR; i += 1) t.write(`${E}[38;2;${colour(i)}mx\r`);
    t.write(`${E}[38;2;1;2;3my`);
    expect(t.grid().cells[0]).toMatchObject({ ch: 'y', fg: '#010203' });
  });
});
