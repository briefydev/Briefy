// The work pane, alone, on your own terminal (M17 17.9): a program on a real pseudo-terminal, read by
// `core/vt.ts`, put on the wire in `core/rpc.ts`'s own shape, and drawn back by the very functions the cockpit
// draws its pane with — `vendorCells` → `paintRow` → `compose` → `emit`. Nothing here is a stand-in for any of
// those; the only thing this script owns is the pseudo-terminal and the clock.
//
//   bun scripts/pane-mirror.mts <program> [args...]
//
// Run it beside the same program in a window of the same size and the two pictures are the claim: the pane is
// the program's screen, not our impression of it. `BRIEFY_MIRROR_COLS`/`ROWS` set the size (default: the
// window's, less the pane's own chrome).
import { spawn } from 'node:child_process';
import { createTerminal } from '../src/core/vt.js';
import { runsOf } from '../src/core/cell.js';
import { screenResult } from '../src/core/rpc.js';
import { vendorCells } from '../src/ui/screens/vendor-ink.js';
import { paintRow } from '../src/ui/paint/paint.js';
import { compose } from '../src/engine/grid.js';
import { emit } from '../src/engine/emit.js';
import { surfaceBackground } from '../src/ui/paint/paint.js';

const [file, ...args] = process.argv.slice(2);
if (file === undefined) throw new Error('usage: pane-mirror.mts <program> [args...]');

const cols = Number(process.env['BRIEFY_MIRROR_COLS'] ?? process.stdout.columns ?? 80);
const rows = Number(process.env['BRIEFY_MIRROR_ROWS'] ?? process.stdout.rows ?? 24);
const look = { depth: 'truecolor', theme: 'clay' } as const;
const ground = surfaceBackground('base', look) ?? '';

const term = createTerminal({ cols, rows });
// `script` gives the program a real tty of the size we want; `stty` sets it before the program is exec'd, which
// is what the daemon does through the jail for a worker.
const child = spawn('/usr/bin/script', ['-q', '/dev/null', '/bin/sh', '-c', `stty cols ${String(cols)} rows ${String(rows)}; exec "$0" "$@"`, file, ...args], { stdio: ['inherit', 'pipe', 'inherit'] });
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk: string) => term.write(chunk));

let prev: ReturnType<typeof compose> | null = null;
/** Where the last frame left the program's cursor: a frame that changes nothing writes nothing, cursor included. */
let was: { readonly row: number; readonly col: number } | null = null;
const paint = (): void => {
  // The wire, in its own schema: what the daemon sends and what a client parses, not a shortcut past it.
  const view = screenResult.parse({
    rows: runsOf(term.grid()).map((row) => row.map((r) => ({ t: r.text, fg: r.fg, bg: r.bg, bold: r.bold, dim: r.dim, italic: r.italic, underline: r.underline, inverse: r.inverse }))),
    size: term.size,
    cursor: term.cursor(),
    last: '',
  });
  const plan = view.rows.map((row) => ({ line: paintRow({ surface: 'base' as const, cells: vendorCells(row) }, look), hit: null, bleed: true as const, bg: ground }));
  const next = compose(plan, { cols, rows, ground });
  const caret = view.cursor.visible ? { row: view.cursor.row, col: view.cursor.col } : null;
  process.stdout.write(emit({ prev, next, cursor: caret, was, sync: false, depth: look.depth }));
  prev = next;
  was = caret;
};

// `script` owns the keyboard: it puts this terminal in raw mode and hands every byte to the program's own tty,
// which is what the daemon's `task.keys` does for a worker. Nothing is re-encoded on the way.
const FRAME_MS = 50;
const clock = setInterval(paint, FRAME_MS);
child.on('exit', (code) => {
  clearInterval(clock);
  paint();
  process.exit(code ?? 0);
});
