// A saved picture arrives before the daemon handshake; it accepts no input until live state replaces it.
import { readFileSync, realpathSync } from 'node:fs';
import { homeUnusable, paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { lastScreen } from '../core/screen-cache.js';
import { themeOf, type Theme } from '../core/theme.js';
import { capsOf, themeAsked } from '../ui/caps.js';
import { surfaceBackground } from '../ui/paint/paint.js';
import { emit } from './emit.js';
import { composeRow } from './grid.js';
import { openTerminal, type Term } from './terminal.js';
import { mouseEnabled } from '../ui/mouse.js';
import { z } from 'zod';

const themeShape = z.object({ theme: z.string().optional() });

const savedTheme = (fallback: Theme): Theme => {
  const config = attempt(() => themeShape.parse(JSON.parse(readFileSync(paths.config, 'utf8'))));
  return themeAsked(process.env) ?? (config.ok ? themeOf(config.value.theme ?? '') : fallback);
};

export const previewScreen = (): Term | null => {
  if (!(process.stdin.isTTY && process.stdout.isTTY) || homeUnusable(paths.home) !== '') return null;
  const caps = capsOf(process.env, { tty: process.stdout.isTTY });
  if (caps.reader) return null;
  const theme = savedTheme(caps.theme);
  const folder = attempt(() => realpathSync(process.cwd()));
  const grid = lastScreen({ folder: folder.ok ? folder.value : process.cwd(), theme, depth: caps.depth, cols: process.stdout.columns, rows: process.stdout.rows });
  if (grid === null) return null;
  const ground = surfaceBackground('base', { ...caps, theme });
  const term = openTerminal({ stdin: process.stdin, stdout: process.stdout }, { alt: true, mouse: caps.mouse && mouseEnabled(process.env), kitty: true, ...(ground === null ? {} : { ground }) });
  const next = { ...grid, cells: [...grid.cells.slice(0, (grid.rows - 1) * grid.cols), ...composeRow([{ text: 'connecting…' }], grid.cols, ground ?? '')] };
  term.write(emit({ prev: null, next, cursor: null, was: null, sync: false, depth: caps.depth, links: false }));
  return term;
};
