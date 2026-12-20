// A worker's terminal as what changed (rooms P1a, task row 1): the client that puts every frame on its copy holds
// exactly the screen a whole fetch would give it — after every chunk a program writes, at every revision.
import { describe, expect, it } from 'vitest';
import { WORKER } from '../core/budgets.js';
import type { Size } from '../core/cell.js';
import { frameResult, screenResult, type FrameSince, type ScreenView } from '../core/rpc.js';
import { createTerminal } from '../core/vt.js';
import { mergeFrame } from '../engine/screen-fetch.js';
import { encodePng } from '../ui/paint/png.js';
import { frameOf, screenView, type ScreenSource } from './frame.js';

const SIZE: Size = { cols: 30, rows: 6 };
const ESC = '\u001b';
/** One echoed key is well under this, whatever the screen holds (the row's own budget: ≤ 2 KB a keystroke). */
const KEY_BYTES = 2048;

/** A worker's terminal with Briefy's own interpreter under it, and nothing else. */
const vtScreen = (size: Size): { readonly screen: ReturnType<typeof createTerminal>; readonly write: (bytes: string) => void } => {
  const screen = createTerminal(size);
  return { screen, write: (bytes) => { screen.write(bytes); } };
};

/** What a whole fetch answers, parsed as the client parses it, without the revision a frame adds. */
const wholeOf = (s: ScreenSource): Omit<ScreenView, 'at'> => screenResult.parse(screenView(s));

/** A client: its copy, and the frames it put on it. */
const client = (s: ScreenSource): { readonly fetch: () => { readonly view: ScreenView; readonly bytes: number; readonly whole: boolean; readonly scrolled: number; readonly behind: boolean } } => {
  let view: ScreenView | undefined;
  return {
    fetch: () => {
      const since: FrameSince | null = view?.at === undefined ? null : { screen: view.at.screen, rev: view.at.rev, retired: view.retired, clip: view.clip?.seq ?? 0 };
      const wire = frameOf(s, since);
      const frame = frameResult.parse(JSON.parse(JSON.stringify(wire)));
      const merged = mergeFrame(view, frame, since);
      if (merged === null) throw new Error('a frame did not fit the copy it was asked from');
      view = merged;
      return { view, bytes: JSON.stringify(wire).length, whole: frame.whole, scrolled: frame.history.length, behind: frame.behind };
    },
  };
};

/** A copy as a whole fetch would give it: the revision a frame adds is the copy's own bookkeeping. */
const without = (view: ScreenView): ScreenView => ({ ...view, at: undefined });

/** A deterministic program: lines that scroll, colour, cursor jumps, erasing, the other screen, a title, a copy. */
const chunks = (n: number): readonly string[] => {
  let seed = 7;
  const next = (k: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % k;
  };
  const words = ['edit', 'src/core', 'vt.ts', 'npm', 'test', '⏺', '中文', 'ok'];
  const moves = [
    () => `${words[next(words.length)] ?? ''} ${words[next(words.length)] ?? ''}\r\n`,
    () => `${ESC}[38;5;${String(next(256))}m${words[next(words.length)] ?? ''}${ESC}[0m`,
    () => `${ESC}[${String(1 + next(SIZE.rows))};${String(1 + next(SIZE.cols))}H${words[next(words.length)] ?? ''}`,
    () => `${ESC}[K`,
    () => `${ESC}[1;4;7m${words[next(words.length)] ?? ''}${ESC}[m\r\n`,
    () => (next(4) === 0 ? `${ESC}[2J` : '\r\n\r\n\r\n'),
    () => (next(3) === 0 ? `${ESC}[?1049h${ESC}[Halt screen` : `${ESC}[?1049l`),
    () => `${ESC}]0;title ${String(next(100))}\u0007`,
    () => `${ESC}]52;c;${Buffer.from(`copy ${String(next(9))}`).toString('base64')}\u0007`,
    // How the program wants its keys (rooms task row 2): the kitty flags, a bracketed paste, focus reports.
    () => [`${ESC}[>1u`, `${ESC}[<u`, `${ESC}[?2004h`, `${ESC}[?2004l`, `${ESC}[?1004h`][next(5)] ?? '',
  ];
  return Array.from({ length: n }, () => moves[next(moves.length)]?.() ?? '');
};

describe('a worker’s terminal, sent as what changed', () => {
  it('builds exactly the whole screen on the client, after every chunk and across a resize', () => {
    const { screen, write } = vtScreen(SIZE);
    const one = client(screen);
    const other = client(screen);
    let wholes = 0;
    let scrolled = 0;
    chunks(600).forEach((chunk, i) => {
      write(chunk);
      if (i === 300) screen.resize({ cols: 24, rows: 8 });
      const got = one.fetch();
      if (got.whole) wholes += 1;
      else scrolled += got.scrolled;
      expect(without(got.view)).toEqual(wholeOf(screen));
      // A second client that asks only now and then is sent what it lacks, whichever fetch first saw it change.
      if (i % 7 === 0) expect(without(other.fetch().view)).toEqual(wholeOf(screen));
    });
    // The first fetch and the one after the resize are whole; every other one was a delta, scrollback and all.
    expect(wholes).toBe(2);
    expect(scrolled).toBeGreaterThan(SIZE.rows);
  });

  it('keeps the client’s scrollback to what the terminal keeps, past its cap', () => {
    const { screen, write } = vtScreen(SIZE);
    const c = client(screen);
    for (let i = 0; i < WORKER.scrollbackRows + 50; i += 1) {
      write(`row ${String(i)}\r\n`);
      if (i % 40 === 0) c.fetch();
    }
    // Forty rows a fetch is a flood to a six-row screen: the copy is held back, then caught up once it is calm.
    expect(c.fetch().behind).toBe(true);
    expect(without(c.fetch().view)).toEqual(wholeOf(screen));
    expect(screen.scrollback()).toHaveLength(WORKER.scrollbackRows);
  });

  it('sends one echoed key as the row it changed, not the screen and its scrollback', () => {
    const { screen, write } = vtScreen(SIZE);
    write(Array.from({ length: 60 }, (_, i) => `line ${String(i)} of the worker's own output\r\n`).join(''));
    const c = client(screen);
    const first = c.fetch();
    expect(first.view.rows.length).toBeGreaterThan(SIZE.rows);
    write('x');
    const wire = frameOf(screen, { screen: first.view.at?.screen ?? '', rev: first.view.at?.rev ?? 0, retired: first.view.retired, clip: 0 });
    expect(wire.rows.map(([i]) => i)).toEqual([screen.cursor().row]);
    expect(wire.history).toEqual([]);
    expect(c.fetch().bytes).toBeLessThan(KEY_BYTES);
  });

  it('holds the scrollback back while the terminal floods, and sends all of it once it calms', () => {
    const { screen, write } = vtScreen(SIZE);
    const c = client(screen);
    c.fetch();
    write(Array.from({ length: SIZE.rows * 3 }, (_, i) => `flood ${String(i)}\r\n`).join(''));
    const held = c.fetch();
    // The grid is always current; only the rows nobody could have read go unsent, and the copy says how far it reaches.
    expect(held.behind).toBe(true);
    expect(held.scrolled).toBe(0);
    expect(held.view.retired).toBeLessThan(screen.retired());
    expect(held.view.rows.slice(-SIZE.rows)).toEqual(wholeOf(screen).rows.slice(-SIZE.rows));
    const calmed = c.fetch();
    expect(calmed.scrolled).toBe(screen.scrollback().length);
    expect(without(calmed.view)).toEqual(wholeOf(screen));
  });

  it('answers a client holding another terminal’s rows with the whole of this one', () => {
    const a = vtScreen(SIZE);
    const b = vtScreen(SIZE);
    a.write('from a');
    b.write('from b');
    const seen = frameOf(a.screen, null);
    const wire = frameOf(b.screen, { screen: seen.screen, rev: seen.rev, retired: 0, clip: 0 });
    expect(wire.whole).toBe(true);
    expect(wire.screen).not.toBe(seen.screen);
  });

  it('sends a copy once, not on every frame after it', () => {
    const { screen, write } = vtScreen(SIZE);
    write(`${ESC}]52;c;${Buffer.from('the long answer').toString('base64')}\u0007`);
    const c = client(screen);
    expect(c.fetch().view.clip?.text).toBe('the long answer');
    write('y');
    const view = c.fetch().view;
    const wire = frameOf(screen, { screen: view.at?.screen ?? '', rev: view.at?.rev ?? 0, retired: view.retired, clip: view.clip?.seq ?? 0 });
    expect('clip' in wire).toBe(false);
    expect(view.clip?.text).toBe('the long answer');
  });

  it('refuses to put a frame on a copy at another revision', () => {
    const { screen, write } = vtScreen(SIZE);
    write('a');
    const first = frameResult.parse(frameOf(screen, null));
    const held = mergeFrame(undefined, first, null);
    write('b');
    const since: FrameSince = { screen: first.screen, rev: first.rev, retired: 0, clip: 0 };
    const delta = frameResult.parse(frameOf(screen, since));
    expect(mergeFrame(held ?? undefined, delta, { ...since, rev: since.rev - 1 })).toBeNull();
    expect(mergeFrame(undefined, delta, since)).toBeNull();
  });
});

describe('pictures in a frame (vt-pictures.ts)', () => {
  it("sends a picture's PNG once, then only places it, and the client's copy keeps drawing it", () => {
    const { screen, write } = vtScreen(SIZE);
    const side = 64;
    const png = encodePng({ width: side, height: side, rgba: Uint8Array.from({ length: side * side * 4 }, (_, i) => (i * 7919) % 251) });
    const c = client(screen);
    write(`a${ESC}]1337;File=inline=1:${png}\u0007`);
    expect(c.fetch().view.pictures.map((p) => p.png)).toEqual([png]);
    write('b');
    const later = c.fetch();
    expect(later.bytes).toBeLessThan(KEY_BYTES);
    expect(later.view.pictures.map((p) => p.png)).toEqual([png]);
    expect(without(later.view)).toEqual(wholeOf(screen));
  });
});
