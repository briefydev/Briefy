// UITodo WP-B3: the terminal is always handed back. Every mode that goes on comes off in reverse on close, a
// resize reaches its listener, the mouse toggles without a restart, and a hand-over leaves the screen and
// takes it back — all on fake streams, so the test never touches this process's own tty.
import { interpret } from '../core/vt-fixture.js';
import { describe, expect, it } from 'vitest';
import { MOUSE_OFF, MOUSE_ON, openTerminal } from './terminal.js';
import { Exited, fakeTermIo, spyExit, type FakeIo } from './loop-fixture.js';

const ESC = '';
const eio = (): never => {
  throw Object.assign(new Error('write EIO'), { code: 'EIO' });
};

/** A tty with every mode asked for, and what its opening wrote. */
const everything = (): { readonly io: FakeIo; readonly term: ReturnType<typeof openTerminal>; readonly entered: string } => {
  const io = fakeTermIo({ tty: true });
  const term = openTerminal(io, { alt: true, mouse: true, kitty: true });
  return { io, term, entered: io.written.join('') };
};

/** What closing writes, and only that. */
const closed = (io: { readonly written: string[] }, term: { readonly close: () => void }): string => {
  io.written.length = 0;
  term.close();
  return io.written.join('');
};

describe('the terminal lifecycle', () => {
  it('exits on a hang-up even when the gone terminal refuses the modes back (the orphans of 2026-10-14)', () => {
    // A revoked tty: every write after the hang-up throws, as the owner's orphans' did (EIO).
    let gone = false;
    const base = fakeTermIo({ tty: true });
    const io: FakeIo = { ...base, stdout: { ...base.stdout, write: (text: string) => (gone ? eio() : base.stdout.write(text)) } };
    const term = openTerminal(io, { alt: true, mouse: true, kitty: true });
    // The exit is stood in for by a throw of its own (`spyExit`), and the hang-up's handler called as the process
    // would: the old road — EIO out of the handler, the exit never reached — reads as that EIO here.
    const exit = spyExit();
    const hangUp = process.listeners('SIGHUP').at(-1);
    try {
      gone = true;
      expect(() => hangUp?.('SIGHUP')).toThrow(Exited);
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      exit.mockRestore();
      gone = false;
      term.close();
    }
  });

  it('turns every mode on at open and off in reverse at close, and hands raw mode back', () => {
    const { io, term, entered } = everything();
    expect(entered).toContain(`${ESC}[?1049h`);
    expect(entered).toContain(`${ESC}[?2004h`);
    expect(entered).toContain(`${ESC}[?1004h`);
    expect(entered).toContain(`${ESC}[>1u`);
    expect(entered).toContain(MOUSE_ON);
    expect(entered).toContain(`${ESC}[?2026$p`);
    // The pointer-shape probe rides with the sync query, once (T20): a terminal that speaks OSC 22 answers with
    // its default shape's name, and the painter reads the answer.
    expect(entered.split(']22;?__default__')).toHaveLength(2);
    expect(entered.split('\u001b[16t')).toHaveLength(2);
    expect(io.raw).toEqual([true]);
    const left = closed(io, term);
    expect(left.indexOf(MOUSE_OFF)).toBeLessThan(left.indexOf(`${ESC}[<u`));
    expect(left.indexOf(`${ESC}[<u`)).toBeLessThan(left.indexOf(`${ESC}[?1004l`));
    expect(left.indexOf(`${ESC}[?2004l`)).toBeLessThan(left.indexOf(`${ESC}[?25h`));
    expect(left.endsWith(`${ESC}[?1049l`)).toBe(true);
    expect(io.raw).toEqual([true, false]);
  });

  // The owner, 2026-10-14: after a stop the screen showed the tab strip twice and a row drawn over the row under it —
  // the terminal had scrolled a line under a painter that writes only what changed.
  it('turns wrap off while the screen is its own, so a row drawn a cell too wide never scrolls it, and on again after', () => {
    const { io, term, entered } = everything();
    expect(entered).toContain(`${ESC}[?7l`);
    const size = { cols: 20, rows: 4 };
    // Three cells written from the last row's second-to-last column: one past the edge (a real escape, not `ESC`).
    const at = (row: number, col: number): string => `\u001b[${String(row)};${String(col)}H`;
    const g = interpret(`${entered}${at(1, 1)}top row${at(4, 19)}xyz`, size);
    const rowOf = (y: number): string => g.cells.slice(y * size.cols, (y + 1) * size.cols).map((c) => c.ch).join('');
    expect(rowOf(0).startsWith('top row')).toBe(true);
    expect(rowOf(3).endsWith('xz')).toBe(true);
    const left = closed(io, term);
    expect(left.indexOf(`${ESC}[?7h`)).toBeGreaterThanOrEqual(0);
    expect(left.indexOf(`${ESC}[?7h`)).toBeLessThan(left.indexOf(`${ESC}[?1049l`));
  });

  it('leaves the alternate screen alone in screen-reader mode and asks for no mouse when told not to', () => {
    const io = fakeTermIo({ tty: true });
    const term = openTerminal(io, { alt: false, mouse: false, kitty: false });
    const entered = io.written.join('');
    expect(entered).not.toContain('1049');
    // Printed lines are the terminal's to wrap: a reader's screen keeps it.
    expect(entered).not.toContain(`${ESC}[?7l`);
    expect(entered).not.toContain(MOUSE_ON);
    expect(entered).not.toContain('>1u');
    term.close();
    expect(io.written.join('')).not.toContain('1049');
  });

  it('reports its size, hands input to a listener, and toggles the mouse without a restart', () => {
    const io = fakeTermIo({ tty: false, columns: 120, rows: 40 });
    const term = openTerminal(io, { alt: true, mouse: false, kitty: false });
    expect(term.size()).toEqual({ cols: 120, rows: 40 });
    expect(openTerminal(fakeTermIo({ tty: false }), { alt: false, mouse: false, kitty: false }).size()).toEqual({ cols: 80, rows: 24 });
    const seen: string[] = [];
    const off = term.onInput((bytes) => seen.push(bytes));
    io.send('ab');
    io.send(Buffer.from('c'));
    expect(seen).toEqual(['ab', 'c']);
    off();
    io.send('d');
    expect(seen).toEqual(['ab', 'c']);
    io.written.length = 0;
    term.setMouse(true);
    term.setMouse(true);
    term.setMouse(false);
    expect(io.written).toEqual([MOUSE_ON, MOUSE_OFF]);
    // A tty that is not one never has raw mode switched.
    expect(io.raw).toEqual([]);
    term.close();
  });

  it('tells a listener the new size on SIGWINCH', () => {
    const io = fakeTermIo({ tty: false, columns: 100, rows: 30 });
    const term = openTerminal(io, { alt: true, mouse: false, kitty: false });
    const sizes: { cols: number; rows: number }[] = [];
    term.onResize((s) => sizes.push(s));
    process.emit('SIGWINCH');
    expect(sizes).toEqual([{ cols: 100, rows: 30 }]);
    term.close();
    process.emit('SIGWINCH');
    expect(sizes).toHaveLength(1);
  });

  it('hands a program a wiped page of its own screen and takes it back, with its exit code', async () => {
    const { io, term } = everything();
    io.written.length = 0;
    const code = await term.handOver({ command: 'true', args: [] });
    expect(code).toEqual({ ok: true, value: 0 });
    const bytes = io.written.join('');
    // The program gets Briefy's own alternate screen, wiped, its wrap back on, and never your terminal's own screen: what
    // a sign-in prints is gone with the next frame, not left under your prompt once Briefy quits (the first-time walk,
    // 2026-11-28). Every mode comes back after.
    const wipedAt = bytes.indexOf('\u001b[?7h\u001b[H\u001b[2J');
    expect(wipedAt).toBeGreaterThanOrEqual(0);
    expect(bytes).not.toContain('?1049l');
    expect(bytes.lastIndexOf('?1049h')).toBeGreaterThan(wipedAt);
    expect(io.raw).toEqual([true, false, true]);
    const missing = await term.handOver({ command: '/nonexistent/program', args: [] });
    expect(missing.ok).toBe(false);
    term.close();
  });

  it('keeps background frames and mode changes out of the handed program, then draws again after it returns', async () => {
    const { io, term } = everything();
    try {
      const ran = term.handOver({ command: 'true', args: [] });
      const writes = io.written.length;
      term.write('background reconnect frame');
      term.setMouse(false);
      process.listeners('SIGCONT').at(-1)?.('SIGCONT');
      expect(io.written).toHaveLength(writes);
      expect(io.raw).toEqual([true, false]);
      expect(await ran).toEqual({ ok: true, value: 0 });
      expect(io.raw).toEqual([true, false, true]);
      expect(io.written.slice(writes).join('')).not.toContain(MOUSE_ON);
      term.write('current Briefy frame');
      expect(io.written.at(-1)).toBe('current Briefy frame');
    } finally { term.close(); }
    const closedWrites = io.written.length;
    term.write('late frame after close');
    term.setMouse(true);
    expect(io.written).toHaveLength(closedWrites);
  });

  it('keeps Briefy alive when Ctrl+C cancels the handed program, then restores input and its own interrupt', async () => {
    const { io, term } = everything();
    const seen: string[] = [];
    term.onInput((text) => { seen.push(text); });
    const exit = spyExit();
    const interrupt = process.listeners('SIGINT').at(-1);
    try {
      const ran = term.handOver({ command: 'sh', args: ['-c', 'kill -INT "$$"'] });
      expect(() => interrupt?.('SIGINT')).not.toThrow();
      expect(exit).not.toHaveBeenCalled();
      io.send('owned by the child');
      expect(seen).toEqual([]);
      expect(await ran).toEqual({ ok: true, value: 130 });
      expect(io.raw).toEqual([true, false, true]);
      io.send('back in Briefy');
      expect(seen).toEqual(['back in Briefy']);
      expect(() => interrupt?.('SIGINT')).toThrow(Exited);
      expect(exit).toHaveBeenCalledTimes(1);
    } finally {
      term.close();
      exit.mockRestore();
    }
  });
});
