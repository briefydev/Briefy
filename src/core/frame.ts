// A worker's terminal as the wire carries it: whole (`task.screen`) or as what changed (rooms P1a, task row 1: the
// zero-wait pane). `task.screen` sent every row of the scrollback and the grid on every tick — 165 KB for one
// echoed key at the 400-row cap, and 754 KB at 2000 — where the key changed one row. A frame is the rows that
// changed since the revision the client names, the rows that newly scrolled off, and the cursor, the title and
// the rest, which are small: about half a kilobyte for a keystroke. herdr's row patches and mosh's state diffs are
// the same idea.
//
// Nothing is kept per client: each terminal keeps one revision and, per grid row, the revision it last changed
// at, found by comparing the row with what the last frame of any client saw. A client at revision r is sent the
// rows stamped after r — every row that differs from its copy, whichever client's fetch first saw it change.
//
// Worked out where the terminal lives: on its own thread (`workers/vt-thread.ts`, rooms task row 3), so nothing
// here may reach past the terminal — this file is what that thread loads.
import { randomUUID } from 'node:crypto';
import { lastLine, runsOf, runsOfRow, type Run } from './cell.js';
import type { FrameSince, FrameWire, ScreenView } from '../core/rpc.js';
import type { Terminal } from '../core/vt.js';
import type { Said } from '../core/vt-talk.js';

/** What a screen is read from: a terminal, or anything that answers as one. */
export type ScreenSource = Pick<Terminal, 'size' | 'grid' | 'scrollback' | 'retired' | 'cursor' | 'said'> & Partial<Pick<Terminal, 'pictures'>>;

type WireRun = FrameWire['history'][number][number];

/** Where one terminal's frames stand: its revision, the revision its size last changed at (a client behind that
 *  holds rows of another width and is sent the whole screen), and each grid row as last seen with its stamp. */
type Tracker = { readonly screen: string; rev: number; from: number; cols: number; rows: number; seen: string[]; stamps: number[]; /** How many rows had retired at the last frame, to any client. */ retiredAt: number; /** The revision each picture was first framed at. */ readonly born: Map<number, number> };

const trackers = new WeakMap<ScreenSource, Tracker>();

const trackerOf = (s: ScreenSource): Tracker => {
  const had = trackers.get(s);
  if (had !== undefined) return had;
  // A random name, not a count: a daemon that restarts counts from one again, and a client holding the old
  // terminal's rows at a revision the new one has passed would take the new one's changes onto the old picture.
  const made: Tracker = { screen: randomUUID(), rev: 0, from: 0, cols: 0, rows: 0, seen: [], stamps: [], retiredAt: 0, born: new Map() };
  trackers.set(s, made);
  return made;
};

/** The rows that scrolled off the top — all of them, or the `last` few — as runs, each at most `cols` wide.
 *
 *  A row written before a resize is a different width — and every one of them used to be **dropped**. That is
 *  not an edge case: the pool warms a worker at one size and `resize()` sets the pane's size afterwards, so
 *  everything the worker had written before that went, and a worker that is `done` is never resized at all.
 *  With no scrollback there is nothing to window, no bar and nowhere for the wheel to go — which is exactly the
 *  pane that "does not scroll" (§2). A wider row is cut to the grid and a narrower one kept as it is: what a row
 *  said is kept, and only where it wrapped is lost. Each row is read as it is kept — not laid into one grid to be
 *  cut into rows again, which was most of what a whole frame cost after a resize (task row 15). */
const history = (s: ScreenSource, cols: number, last: number = s.scrollback().length): readonly (readonly Run[])[] => {
  const rows = s.scrollback();
  return rows.slice(rows.length - last).map((row) => runsOfRow(row.length > cols ? row.slice(0, cols) : row));
};

/** What the program told its terminal that the pane needs, as the wire carries it — the whole screen and a frame
 *  alike: its title, the mouse it asked for, how it wants its keys. */
const toldOf = (said: Said): Pick<ScreenView, 'title' | 'mouse' | 'keys'> => ({ title: said.title, mouse: { tracking: said.mouse, sgr: said.sgr }, keys: { flags: said.keys, paste: said.paste, focus: said.focus } });

/** Rows as the wire carries them: runs of text with the vendor's paint. */
const wired = (rows: readonly (readonly Run[])[]): ScreenView['rows'] => rows.map((row) => row.map((r) => ({ t: r.text, fg: r.fg, bg: r.bg, bold: r.bold, dim: r.dim, italic: r.italic, underline: r.underline, inverse: r.inverse, blink: r.blink })));

/** The whole screen. `rows` is the scrollback and then the screen, so it is longer than `size.rows` — that is what
 *  gives the floor's live pane something to window (31.5). `size` stays the tty's, which is what the program was
 *  told. */
export const screenView = (s: ScreenSource): ScreenView => {
  const grid = s.grid();
  const said = s.said();
  return { rows: wired([...history(s, grid.cols), ...runsOf(grid)]), size: s.size, cursor: s.cursor(), last: lastLine(grid), retired: s.retired(), ...toldOf(said), clip: said.clip, pictures: [...(s.pictures?.() ?? [])] };
};

const FLAGS = ['bold', 'dim', 'italic', 'underline', 'inverse', 'blink'] as const;

/** A run with only the paint that is not the terminal's own: the schema fills the rest back in, so a plain row
 *  crosses the wire as its words and not nine fields a run. */
const slim = (r: Run): WireRun => {
  const run: WireRun = { t: r.text, ...(r.fg === '' ? {} : { fg: r.fg }), ...(r.bg === '' ? {} : { bg: r.bg }) };
  for (const flag of FLAGS) if (r[flag]) run[flag] = true;
  return run;
};

/** The grid's rows as they cross the wire, each stamped with the revision it last changed at. */
const stamped = (t: Tracker, rows: readonly (readonly WireRun[])[], cols: number): void => {
  const seen = rows.map((row) => JSON.stringify(row));
  if (cols !== t.cols || rows.length !== t.rows) {
    t.rev += 1;
    t.from = t.rev;
    t.cols = cols;
    t.rows = rows.length;
    t.seen = seen;
    t.stamps = seen.map(() => t.rev);
    return;
  }
  const changed = seen.flatMap((row, i) => (row === t.seen[i] ? [] : [i]));
  if (changed.length === 0) return;
  t.rev += 1;
  for (const i of changed) {
    t.seen[i] = seen[i] ?? '';
    t.stamps[i] = t.rev;
  }
};

/** How much of the scrollback a frame carries: how many of its last rows, how far the client's copy then reaches,
 *  and whether it was held back.
 *
 *  Scrollback only grows at its end and is only cut at its start, so what the client lacks is its tail — sent
 *  while it is at most a screen. Further behind, the client is sent all of it once the terminal is calm (at most
 *  a screen scrolled since the last frame), and **nothing while it floods**: at 15,000 rows a second no row that
 *  scrolls by between two frames is read live, and resending them put a 60 KB answer ahead of every key on the
 *  socket, a quarter of a second each (E155). The client asks again when it calms (`behind`). */
const pastOf = (t: Tracker, s: ScreenSource, base: FrameSince | null, screenRows: number): { readonly rows: number; readonly retired: number; readonly held: boolean } => {
  const kept = s.scrollback().length;
  const through = s.retired();
  const calm = through - t.retiredAt <= screenRows;
  t.retiredAt = through;
  if (base === null) return { rows: kept, retired: through, held: false };
  const lag = Math.max(0, through - base.retired);
  if (lag <= Math.min(kept, screenRows)) return { rows: lag, retired: through, held: false };
  return calm ? { rows: kept, retired: through, held: false } : { rows: 0, retired: base.retired, held: true };
};

/** The pictures shown, each PNG only where the client's revision predates it: a picture is sent once, then placed. A
 *  new one moves the revision, so a client that has it asks from past it. */
const picturesOf = (t: Tracker, s: ScreenSource, base: FrameSince | null): FrameWire['pictures'] => {
  const shown = s.pictures?.() ?? [];
  if (shown.some((p) => !t.born.has(p.id))) t.rev += 1;
  for (const id of t.born.keys()) if (!shown.some((p) => p.id === id)) t.born.delete(id);
  return shown.map((p) => {
    const born = t.born.get(p.id) ?? t.rev;
    t.born.set(p.id, born);
    const { png, ...rest } = p;
    return png === undefined || (base !== null && born <= base.rev) ? rest : { ...rest, png };
  });
};

/** What changed on `s` since `since`, or all of it when there is nothing to build on. `retired` is how far the
 *  client's scrollback reaches once this frame is on it — the terminal's own count, unless the scrollback was held
 *  back — so the next `since` says what it still lacks. */
export const frameOf = (s: ScreenSource, since: FrameSince | null): FrameWire => {
  const t = trackerOf(s);
  const grid = s.grid();
  const rows = runsOf(grid).map((row) => row.map(slim));
  stamped(t, rows, grid.cols);
  // The client's rows are of this terminal, at this size, at a revision it has had: else it is sent everything.
  const base = since !== null && since.screen === t.screen && since.rev >= t.from && since.rev <= t.rev ? since : null;
  const kept = s.scrollback().length;
  const past = pastOf(t, s, base, grid.rows);
  const pictures = picturesOf(t, s, base);
  const said = s.said();
  const { clip } = said;
  return {
    screen: t.screen,
    rev: t.rev,
    whole: base === null,
    size: s.size,
    cursor: s.cursor(),
    last: lastLine(grid),
    retired: past.retired,
    behind: past.held,
    ...toldOf(said),
    kept,
    history: history(s, grid.cols, past.rows).map((row) => row.map(slim)),
    rows: rows.flatMap((row, i): [number, WireRun[]][] => (base === null || (t.stamps[i] ?? 0) > base.rev ? [[i, row]] : [])),
    pictures,
    // A copy is sent once per new copy: it can be a long answer, and it rode on every tick before.
    ...((clip?.seq ?? 0) === base?.clip ? {} : { clip }),
  };
};
