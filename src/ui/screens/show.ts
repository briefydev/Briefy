// `briefy screens` (§4a, R27): the spec's screens, drawn by the client that ships them — same renderers, same
// palette, same terminal capabilities as the TUI, through the same grid the engine paints. What the recorded screens prove on
// rows is what this prints on a terminal, one screen after another in the normal buffer.
import { composeRow, GUTTERS } from '../../engine/grid.js';
import { sgrOf } from '../../engine/emit.js';
import { capsOf, type Env, type Look } from '../caps.js';
import { asTheme, THEMES } from '../../core/theme.js';
import { paintRow, surfaceBackground } from '../paint/paint.js';
import type { Screen } from '../paint/model.js';
import { screenIds, screenOf } from './index.js';
import { isCockpit } from './cockpit.js';
import { widthOf } from '../paint/model.js';

/** The spec's margin, plus the column a surface reaches into. A floor screen is measured by its own widest row
 *  instead — it is drawn at its own width, and the narrowed floor (31.10) is drawn at eighty — plus the gutter
 *  the grid keeps on each side, so its last column is printed and not cut (17.3). */
const SCREEN_WIDTH = 78;
const widestRow = (screen: Screen): number => screen.rows.reduce((n, r) => Math.max(n, r.cells.reduce((w, cell) => w + widthOf(cell.text), 0)), 0);
const widthFor = (screen: Screen): number => (isCockpit(screen.id) ? widestRow(screen) + GUTTERS : SCREEN_WIDTH);
const RESET = '\u001b[0m';
const DIM = '\u001b[2m';

/** One row as bytes: every cell with its paint, the pen set only where it changes, reset at the end. */
const rowBytes = (screen: Screen, row: number, look: Look): string => {
  const r = screen.rows[row];
  if (r === undefined) return '';
  const cells = composeRow(paintRow(r, look), widthFor(screen), surfaceBackground(r.surface, look) ?? '');
  let pen = '';
  let out = '';
  for (const cell of cells) {
    if (cell.ch === '') continue;
    const sgr = sgrOf(cell, look.depth);
    if (sgr !== pen) {
      out += sgr;
      pen = sgr;
    }
    out += cell.ch;
  }
  return `${out}${RESET}`;
};

/** A screen: its id and name, dimmed, then its rows. */
const screenBytes = (screen: Screen, look: Look): string => [`${DIM}${screen.id} · ${screen.name}${RESET}`, ...screen.rows.map((_, i) => rowBytes(screen, i, look)), ''].join('\n');

/** `briefy screens --theme paper` (or `--theme=paper`): the other theme, drawn by the same renderers. */
const themeFlag = (argv: readonly string[]): string | null => {
  const joined = argv.find((a) => a.startsWith('--theme='));
  if (joined !== undefined) return joined.slice('--theme='.length);
  const at = argv.indexOf('--theme');
  return at < 0 ? null : (argv[at + 1] ?? '');
};

export const showScreens = (argv: readonly string[], env: Env): boolean => {
  const at = argv.indexOf('screens');
  if (at < 0) return false;
  const caps = capsOf(env, { tty: process.stdout.isTTY });
  const theme = themeFlag(argv);
  const flagged = asTheme(theme ?? '');
  if (theme !== null && flagged === null) {
    process.stderr.write(`no such theme: ${theme === '' ? '(none given)' : theme} — ${THEMES.join(' or ')}\n`);
    process.exitCode = 1;
    return true;
  }
  const look: Look = { depth: caps.depth, theme: flagged ?? caps.theme };
  const asked = argv.slice(at + 1).filter((a) => !a.startsWith('-') && a !== theme);
  const ids = asked.length === 0 ? screenIds() : asked.map((a) => a.toUpperCase());
  const drawn = ids.flatMap((id) => {
    const screen = screenOf(id);
    return screen === null ? [] : [screen];
  });
  if (drawn.length === 0) {
    process.stderr.write(`no such screen: ${ids.join(' ')} — try ${screenIds().join(' ')}\n`);
    process.exitCode = 1;
    return true;
  }
  process.stdout.write(drawn.map((s) => screenBytes(s, look)).join('\n'));
  return true;
};
