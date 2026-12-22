// The terminal interpreter (M17 17.2): what a worker's bytes leave on the grid — the sequences a full-screen CLI
// leans on, the ones that cut across writes, and the edges where emulators disagree (deferred wrap, wide glyphs).
import { describe, expect, it } from 'vitest';
import { cellAt, renderGrid, type Grid } from './cell.js';
import { createTerminal, type Terminal } from './vt.js';
import { interpret } from './vt-fixture.js';
import { cellsIn } from './width.js';

const E = '\u001b';
const rows = (g: Grid): readonly string[] => renderGrid(g).map((l) => l.trimEnd());
const term = (cols = 10, lines = 4): Terminal => createTerminal({ cols, rows: lines });
const shown = (t: Terminal): readonly string[] => rows(t.grid());

describe('printing and the cursor', () => {
  it('prints text, honours CR LF, and wraps at the edge with the wrap deferred until the next glyph', () => {
    const t = term(5);
    t.write('abcde');
    expect(t.cursor()).toMatchObject({ row: 0, col: 4 });
    t.write('f');
    expect(shown(t)).toEqual(['abcde', 'f', '', '']);
    const u = term(5);
    u.write(`abcde\r\nX`);
    expect(shown(u)).toEqual(['abcde', 'X', '', '']);
  });

  it('moves the cursor: CUP, the four arrows, CHA, VPA, CNL, and ESC 7 / ESC 8 save and restore', () => {
    const t = term();
    t.write(`${E}[2;3Ha${E}[1Ab${E}[2Bc${E}[3Dd${E}[1Ce${E}[8Gf${E}[1dg`);
    expect(shown(t)).toEqual(['   b    g', '  a', '  d e  f', '']);
    t.write(`${E}[1;1H${E}7${E}[4;4H${E}8Z${E}[2EY`);
    expect(shown(t)).toEqual(['Z  b    g', '  a', 'Y d e  f', '']);
  });

  it('backspace, tab stops every eight columns, and a bell that draws nothing', () => {
    const t = term(20);
    t.write('ab\bC\tD');
    expect(shown(t)).toEqual(['aC      D', '', '', '']);
  });

  it('a wide glyph that does not fit wraps whole, and a combining mark joins the glyph before it', () => {
    const t = term(4);
    t.write('abc漢é');
    expect(shown(t)).toEqual(['abc', '漢é', '', '']);
    expect(cellAt(t.grid(), 1, 1).ch).toBe('');
    expect(cellAt(t.grid(), 1, 2).ch).toBe('é');
  });

  it('blanks the other half of a wide glyph a run lands on, at both ends of the run, and repeats the last glyph (REP)', () => {
    const t = term(8, 2);
    t.write(`漢漢漢${E}[1;2Habcd${E}[2b`);
    expect(renderGrid(t.grid())[0]).toBe(' abcddd ');
    expect(cellAt(t.grid(), 0, 0).ch).toBe(' ');
  });
});

describe('erasing and scrolling', () => {
  it('ED and EL erase with the pen background (xterm BCE)', () => {
    const t = term(6, 3);
    t.write(`abcdef\r\nghijkl\r\nmnopqr${E}[2;3H${E}[48;2;1;2;3m${E}[K`);
    expect(shown(t)).toEqual(['abcdef', 'gh', 'mnopqr']);
    expect(cellAt(t.grid(), 1, 4).bg).toBe('#010203');
    t.write(`${E}[1K`);
    expect(shown(t)).toEqual(['abcdef', '', 'mnopqr']);
    t.write(`${E}[0m${E}[1;4H${E}[J`);
    expect(shown(t)).toEqual(['abc', '', '']);
    t.write(`${E}[2J`);
    expect(shown(t)).toEqual(['', '', '']);
  });

  it('a line feed on the region\'s last row scrolls only the region; RI at its first row scrolls down', () => {
    const t = term(3, 5);
    t.write('a\r\nb\r\nc\r\nd\r\ne');
    t.write(`${E}[2;4r${E}[4;1H\nX`);
    expect(shown(t)).toEqual(['a', 'c', 'd', 'X', 'e']);
    t.write(`${E}[2;1H${E}MY`);
    expect(shown(t)).toEqual(['a', 'Y', 'c', 'd', 'e']);
    t.write(`${E}[2S`);
    expect(shown(t)).toEqual(['a', 'd', '', '', 'e']);
  });

  it('inserts and deletes lines inside the region, and characters inside a row', () => {
    const t = term(6, 4);
    t.write('aaa\r\nbbb\r\nccc\r\nddd');
    t.write(`${E}[2;1H${E}[L`);
    expect(shown(t)).toEqual(['aaa', '', 'bbb', 'ccc']);
    t.write(`${E}[M`);
    expect(shown(t)).toEqual(['aaa', 'bbb', 'ccc', '']);
    t.write(`${E}[1;2H${E}[2@`);
    expect(shown(t)).toEqual(['a  aa', 'bbb', 'ccc', '']);
    t.write(`${E}[1;1H${E}[1P`);
    expect(shown(t)).toEqual(['  aa', 'bbb', 'ccc', '']);
    t.write(`${E}[3G${E}[1X`);
    expect(shown(t)).toEqual(['   a', 'bbb', 'ccc', '']);
  });
});

describe('modes and strings', () => {
  // §2, found by driving it on a real worker: a coding CLI prints its whole transcript on the **alternate**
  // screen, and nothing there reached the scrollback — so every worker pane had `total === shown`, drew no bar,
  // and had nowhere for the wheel to go. A terminal emulator is right to keep no alt-screen history; a pane
  // that is Briefy's window onto a worker is not a terminal's viewport.
  it('keeps what scrolls off the alternate screen, which is where a coding CLI prints', () => {
    const t = term(6, 3);
    t.write(`${E}[?1049h`);
    for (const line of ['one', 'two', 'three', 'four', 'five']) t.write(`${line}\r\n`);
    expect(t.scrollback().map((row) => row.map((c) => c.ch).join('').trimEnd())).toEqual(['one', 'two', 'three']);
    // A program scrolling a region of its own is drawing, not producing history: nothing is kept for that.
    const region = term(6, 4);
    region.write(`${E}[?1049h${E}[2;4r${E}[4;1Ha\n b\n c\n`);
    expect(region.scrollback()).toEqual([]);
  });

  it('keeps the newest rows past its cap, oldest first, and a row it handed out never changes as more scroll by', () => {
    const t = term(8, 2);
    for (let i = 0; i < 500; i += 1) t.write(`${String(i)}\r\n`);
    const kept = t.scrollback();
    const first = kept[0]?.map((c) => c.ch).join('').trim();
    expect(kept.length).toBe(400);
    expect(first).toBe('99');
    expect(t.retired()).toBe(499);
    t.write('next\r\n');
    expect(kept[0]?.map((c) => c.ch).join('').trim()).toBe(first);
    expect(t.scrollback()[0]?.map((c) => c.ch).join('').trim()).toBe('100');
  });

  it('the alternate screen starts blank and gives the main screen back with its cursor', () => {
    const t = term(5, 2);
    // The cursor stays where the main screen left it, as xterm keeps it on 1049.
    t.write(`main${E}[?1049hALT`);
    expect(t.modes().alt).toBe(true);
    expect(shown(t)).toEqual(['    A', 'LT']);
    t.write(`${E}[?1049l!`);
    expect(t.modes().alt).toBe(false);
    expect(shown(t)).toEqual(['main!', '']);
  });

  it('tracks bracketed paste, the cursor\'s visibility and autowrap; a full reset clears all of it', () => {
    const t = term(3, 2);
    t.write(`${E}[?2004h${E}[?25l${E}[?7labcd`);
    expect(t.modes().paste).toBe(true);
    expect(t.cursor().visible).toBe(false);
    expect(shown(t)).toEqual(['abd', '']);
    t.write(`${E}c`);
    expect(t.modes().paste).toBe(false);
    expect(t.cursor()).toEqual({ row: 0, col: 0, visible: true });
    expect(shown(t)).toEqual(['', '']);
  });

  // `ESC # 8` is not among them: it fills the screen with E (DECALN), as xterm draws it.
  it('skips OSC, DCS, APC, charset designators and the other intermediates, and a doubled escape', () => {
    const t = term();
    t.write(`${E}]0;first\u0007a${E}]2;second${E}\\b${E}P+q544e${E}\\c${E}_x${E}\\d${E}(Be${E}[>1u${E}[<uf${E}[>4;2mg${E}%Gh${E}#3i${E}${E}[1mj`);
    expect(shown(t)).toEqual(['abcdefghij', '', '', '']);
    expect(cellAt(t.grid(), 0, 9).bold).toBe(true);
  });

  it('keeps an empty parameter in its place, takes a colon sub-parameter as its base, stops a move at the region, unpairs a wide glyph, repeats', () => {
    const t = term(6, 5);
    t.write(`${E}[;5Ha${E}[1m${E}[4:3mb`);
    expect(shown(t)).toEqual(['    ab', '', '', '', '']);
    expect(cellAt(t.grid(), 0, 5)).toMatchObject({ bold: true, underline: true });
    t.write(`${E}[2;4r${E}[3;1H${E}[9AX${E}[9BY`);
    expect(shown(t)).toEqual(['    ab', 'X', '', ' Y', '']);
    t.write(`${E}[5;1H漢字${E}[5;2Hx`);
    expect(shown(t)).toEqual(['    ab', 'X', '', ' Y', ' x字']);
    t.write(`${E}[1;1Hz${E}[3b`);
    expect(shown(t)).toEqual(['zzzzab', 'X', '', ' Y', ' x字']);
  });

  it('applies SGR: attributes, named, indexed and truecolor inks, and the resets', () => {
    const t = term();
    t.write(`${E}[1;31ma${E}[38;5;200mb${E}[48;2;10;20;30mc${E}[22;39;49md${E}[me`);
    const g = t.grid();
    expect(cellAt(g, 0, 0)).toMatchObject({ ch: 'a', bold: true, fg: 'red' });
    expect(cellAt(g, 0, 1)).toMatchObject({ ch: 'b', fg: 'i200', bold: true });
    expect(cellAt(g, 0, 2)).toMatchObject({ ch: 'c', bg: '#0a141e' });
    expect(cellAt(g, 0, 3)).toMatchObject({ ch: 'd', bold: false, fg: '', bg: '' });
    expect(cellAt(g, 0, 4)).toMatchObject({ ch: 'e', bold: false });
  });

  it('reads colon sub-parameters as xterm does: truecolour with its colour space empty or named, indexed, a ground, underline style 0 as none', () => {
    const t = term();
    t.write(`${E}[38:2::10:20:30ma${E}[38:2:1:40:50:60mb${E}[38:5:200mc${E}[48:2::1:2:3md${E}[4:3me${E}[4:0mf`);
    const g = t.grid();
    expect(cellAt(g, 0, 0)).toMatchObject({ ch: 'a', fg: '#0a141e' });
    expect(cellAt(g, 0, 1)).toMatchObject({ ch: 'b', fg: '#28323c' });
    expect(cellAt(g, 0, 2)).toMatchObject({ ch: 'c', fg: 'i200' });
    expect(cellAt(g, 0, 3)).toMatchObject({ ch: 'd', bg: '#010203' });
    expect(cellAt(g, 0, 4)).toMatchObject({ ch: 'e', underline: true });
    expect(cellAt(g, 0, 5)).toMatchObject({ ch: 'f', underline: false });
  });

  it("draws DEC's line-drawing set designated into G0, or into G1 and shifted out; ASCII again after, and after a reset", () => {
    const t = term();
    t.write(`${E}(0lqk${E}(Bq\r\n${E})0x\u000ex\u000fx`);
    expect(shown(t)).toEqual(['┌─┐q', 'x│x', '', '']);
    t.write(`${E}(0${E}cq`);
    expect(shown(t)).toEqual(['q', '', '', '']);
  });
});

describe('chunks', () => {
  it('a sequence cut between two writes lands whole — CSI, OSC and a surrogate pair alike', () => {
    const t = term();
    t.write(`${E}[3`);
    t.write('1mX');
    t.write(`${E}]0;ti`);
    t.write('tleY');
    t.write('\ud83d');
    t.write('\ude00Z');
    expect(cellAt(t.grid(), 0, 0)).toMatchObject({ ch: 'X', fg: 'red' });
    expect(shown(t)).toEqual(['XY😀Z', '', '', '']);
  });

  it('interpret() seeds from a grid and applies bytes on top of it', () => {
    const start = interpret('abc', { cols: 4, rows: 1 });
    const next = interpret(`${E}[1;2HZ`, { cols: 4, rows: 1 }, start);
    expect(rows(next)).toEqual(['aZc']);
  });
});

describe('widths', () => {
  it('lays a glyph out by the same width the pane draws it with, a joined emoji as one cell of its own', () => {
    for (const glyph of ['⚠️', '👍🏽', '👩‍💻', 'e\u0301', '中', '🥲']) {
      const g = interpret(`${glyph}|`, { cols: 10, rows: 1 });
      expect(cellAt(g, 0, 0).ch).toBe(glyph);
      expect(renderGrid(g)[0]?.indexOf('|')).toBe(glyph.length);
      expect(g.cells.findIndex((c) => c.ch === '|')).toBe(cellsIn(glyph));
    }
  });

  it('gives a glyph wider than one cell can span every column it takes, so what follows keeps its column', () => {
    const g = interpret('क्षत्रिय|', { cols: 10, rows: 1 });
    expect(g.cells.findIndex((c) => c.ch === '|')).toBe(cellsIn('क्षत्रिय'));
    expect(renderGrid(g)[0]?.startsWith('क्षत्रिय|')).toBe(true);
  });
});

describe('resize (M17 17.3)', () => {
  it('the grid follows the new size and keeps what fits, top-left', () => {
    const t = createTerminal({ cols: 10, rows: 3 });
    t.write('XYZ\r\nQRS');
    t.resize({ cols: 5, rows: 4 });
    const g = t.grid();
    expect([g.cols, g.rows, g.cells.length]).toEqual([5, 4, 20]);
    expect(renderGrid(g).map((l) => l.trimEnd())).toEqual(['XYZ', 'QRS', '', '']);
    expect(t.size).toEqual({ cols: 5, rows: 4 });
  });

  it('keeps the rows a shorter screen pushes off its top, and counts them retired', () => {
    const t = createTerminal({ cols: 10, rows: 6 });
    t.write('r1\r\nr2\r\nr3\r\nr4\r\nr5\r\nr6');
    t.resize({ cols: 10, rows: 2 });
    expect(renderGrid(t.grid()).map((l) => l.trimEnd())).toEqual(['r5', 'r6']);
    expect(t.scrollback().map((row) => row.map((c) => c.ch).join('').trimEnd())).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(t.retired()).toBe(4);
  });

  it('keeps the normal screen’s rows a shorter pane pushes off while the program is on the alternate screen', () => {
    const t = createTerminal({ cols: 10, rows: 6 });
    t.write(`n1\r\nn2\r\nn3\r\nn4\r\nn5\r\nn6${E}[?1049h${E}[Ha1`);
    t.resize({ cols: 10, rows: 2 });
    t.write(`${E}[?1049l`);
    expect(renderGrid(t.grid()).map((l) => l.trimEnd())).toEqual(['n5', 'n6']);
    expect(t.scrollback().map((row) => row.map((c) => c.ch).join('').trimEnd())).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  const past = (t: Terminal): readonly string[] => t.scrollback().map((row) => row.map((c) => c.ch).join('').trimEnd());

  it('keeps the rows a narrower screen pushes off its top: a wrapped line is rewrapped, and what no longer fits is history', () => {
    const t = createTerminal({ cols: 10, rows: 6 });
    t.write('AAAAAAAAAABBBBBBBBBBCCCCC\r\nline2\r\nline3\r\nline4');
    t.resize({ cols: 5, rows: 6 });
    expect([...past(t), ...shown(t)]).toEqual(['AAAAA', 'AAAAA', 'BBBBB', 'BBBBB', 'CCCCC', 'line2', 'line3', 'line4']);
    expect([past(t).length, t.retired()]).toEqual([2, 2]);
    // Narrower and shorter at once is the same path: rewrapped, then the top rows kept.
    const both = createTerminal({ cols: 10, rows: 6 });
    both.write(['0123456789ab', 'two', 'three', 'four', 'five'].join('\r\n'));
    both.resize({ cols: 6, rows: 3 });
    expect([past(both), shown(both)]).toEqual([['012345', '6789ab', 'two'], ['three', 'four', 'five']]);
  });

  it('rewraps the line the cursor is on with the rest, cutting nothing off its end', () => {
    const t = createTerminal({ cols: 10, rows: 4 });
    t.write('AAAAAAAAAABBBBBBBBBBCCC');
    t.resize({ cols: 5, rows: 4 });
    expect([...past(t), ...shown(t)]).toEqual(['AAAAA', 'AAAAA', 'BBBBB', 'BBBBB', 'CCC']);
  });

  it('rewraps wide glyphs whole: a CJK glyph or an emoji that does not fit a row starts the next', () => {
    const cjk = createTerminal({ cols: 10, rows: 4 });
    cjk.write('漢字漢字漢字漢字\r\nx');
    expect(shown(cjk)).toEqual(['漢字漢字漢', '字漢字', 'x', '']);
    cjk.resize({ cols: 5, rows: 4 });
    expect([...past(cjk), ...shown(cjk)]).toEqual(['漢字', '漢字', '漢字', '漢字', 'x']);
    const emoji = createTerminal({ cols: 10, rows: 3 });
    emoji.write('😀😀👩‍💻👩‍💻ab\r\nx\r\ny');
    emoji.resize({ cols: 5, rows: 3 });
    expect([...past(emoji), ...shown(emoji)]).toEqual(['😀😀', '👩‍💻👩‍💻a', 'b', 'x', 'y']);
  });

  it('keeps the normal screen’s rewrapped rows a narrower pane pushes off while the program is on the alternate screen', () => {
    const t = createTerminal({ cols: 10, rows: 3 });
    t.write(`AAAAAAAAAABBBB\r\nn2${E}[?1049h${E}[Ha1`);
    t.resize({ cols: 5, rows: 3 });
    t.write(`${E}[?1049l`);
    expect([...past(t), ...shown(t)]).toEqual(['AAAAA', 'AAAAA', 'BBBB', 'n2']);
    expect(past(t)).toHaveLength(1);
  });

  it('ends a frame the program was drawing whole: it was drawn for the old size (task row 15)', () => {
    const t = createTerminal({ cols: 10, rows: 3 });
    t.write(`${E}[?2026hhalf a fra`);
    expect(t.said().sync).toBe(true);
    t.resize({ cols: 8, rows: 3 });
    expect(t.said().sync).toBe(false);
  });
});

describe('a control string longer than a sequence in flight (rooms task row 2)', () => {
  /** A 120 KB copy (OSC 52) as a program sends it, cut into the 4 KiB chunks a pty hands over. */
  const chunked = (text: string, terminator: string): readonly string[] => {
    const whole = `${E}]52;c;${Buffer.from(text).toString('base64')}${terminator}after`;
    return Array.from({ length: Math.ceil(whole.length / 4096) }, (_, i) => whole.slice(i * 4096, (i + 1) * 4096));
  };

  it('is skipped to its end, never printed across the pane, and what follows it is drawn', () => {
    const t = term(60, 10);
    for (const chunk of chunked('x'.repeat(90_000), '\u0007')) t.write(chunk);
    expect(shown(t)).toEqual(['after', '', '', '', '', '', '', '', '', '']);
  });

  it('ends on an ST cut in two between chunks', () => {
    const t = term(60, 3);
    const chunks = chunked('y'.repeat(90_000), `${E}\\`);
    const whole = chunks.join('');
    const cut = whole.indexOf(`${E}\\`) + 1;
    t.write(whole.slice(0, cut));
    t.write(whole.slice(cut));
    expect(shown(t)).toEqual(['after', '', '']);
  });
});
