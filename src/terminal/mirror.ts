// The terminal as a page (row 5): its screen served on loopback as HTML and pushed on every change — server-sent
// events, since a background tab's timers are throttled and its network is not — so a video films a terminal the
// way it films an app: a tab in the "Briefy" group, captured (`harness/pr-film.ts`). The colours are a dark
// terminal's; the 256-colour table is the emitter's own (`engine/emit.ts`), read the other way.
import { createServer, type ServerResponse } from 'node:http';
import { runsOf, type Cell, type Grid, type Run } from '../core/cell.js';
import { hexOf256 } from '../engine/emit.js';
import { listenLocal } from '../workers/env.js';
import { SIZE, type Cursor } from './hands.js';

const INK = '#d4d4d4';
const GROUND = '#1e1e1e';
/** The sixteen named colours, in SGR order, so `i0`–`i15` index them too. */
const SIXTEEN: readonly (readonly [string, string])[] = [
  ['black', '#000000'], ['red', '#cd3131'], ['green', '#0dbc79'], ['yellow', '#e5e510'], ['blue', '#2472c8'], ['magenta', '#bc3fbc'], ['cyan', '#11a8cd'], ['white', '#e5e5e5'],
  ['gray', '#666666'], ['redBright', '#f14c4c'], ['greenBright', '#23d18b'], ['yellowBright', '#f5f543'], ['blueBright', '#3b8eea'], ['magentaBright', '#d670d6'], ['cyanBright', '#29b8db'], ['whiteBright', '#ffffff'],
];
const NAMED = new Map(SIXTEEN);
const INDEXED = /^i(\d+)$/u;
const OK = 200;

/** A cell's colour as CSS: `#rrggbb` as it is, a name or `i<n>` from the table, '' the terminal's own. */
export const cssOf = (colour: string): string => {
  if (colour.startsWith('#')) return colour;
  const n = INDEXED.exec(colour)?.[1];
  if (n !== undefined) return SIXTEEN[Number(n)]?.[1] ?? hexOf256(Number(n));
  return NAMED.get(colour) ?? '';
};

const escaped = (text: string): string => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

const styleOf = (r: Run): string => {
  const fg = cssOf(r.fg) || INK;
  const bg = cssOf(r.bg);
  const [ink, ground] = r.inverse ? [bg || GROUND, fg] : [fg, bg];
  return [`color:${ink}`, ground === '' ? '' : `background:${ground}`, r.bold ? 'font-weight:bold' : '', r.italic ? 'font-style:italic' : '', r.underline ? 'text-decoration:underline' : '', r.dim ? 'opacity:.6' : ''].filter((s) => s !== '').join(';');
};

/** The cursor drawn the way a terminal draws it: its cell inverted. */
const withCursor = (grid: Grid, c: Cursor): Grid => {
  const at = c.row * grid.cols + c.col;
  if (!c.visible || at < 0 || at >= grid.cells.length) return grid;
  return { ...grid, cells: grid.cells.map((cell: Cell, i) => (i === at ? { ...cell, inverse: !cell.inverse } : cell)) };
};

/** The screen as HTML: one line a row, one span a run of one paint. */
export const htmlOf = (grid: Grid, cursor: Cursor): string =>
  runsOf(withCursor(grid, cursor)).map((row) => row.map((r) => `<span style="${styleOf(r)}">${escaped(r.text)}</span>`).join('')).join('\n');

/** A monospace glyph is this wide for its size, and a row this tall: what the page fits the whole terminal by. */
const GLYPH_EM = 0.61;
const ROW_EM = 1.2;
const PAD_PX = 12;
const BOTH_PX = 24;
/** The whole terminal in whatever tab it is filmed in: the font sized to the narrower fit, never cut off. */
const fit = `min(calc((100vw - ${String(BOTH_PX)}px) / ${String(SIZE.cols * GLYPH_EM)}), calc((100vh - ${String(BOTH_PX)}px) / ${String(SIZE.rows * ROW_EM)}))`;
const PAGE = `<!doctype html><meta charset="utf-8"><title>terminal</title><style>html,body{margin:0;background:${GROUND};overflow:hidden}pre{margin:0;padding:${String(PAD_PX)}px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:${fit};line-height:${String(ROW_EM)};color:${INK};white-space:pre}</style><pre id="s"></pre><script>const s=document.getElementById('s');new EventSource('/screen').onmessage=(e)=>{s.innerHTML=e.data};</script>`;

/** One event: every line of the HTML its own `data:` line, the way the event stream carries a newline. */
const eventOf = (html: string): string => `${html.split('\n').map((l) => `data: ${l}`).join('\n')}\n\n`;

export type Mirror = { readonly url: string; readonly show: (grid: Grid, cursor: Cursor) => void; readonly close: () => Promise<void> };

export const openMirror = async (): Promise<Mirror> => {
  let last = '';
  const watching = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    if (req.url !== '/screen') {
      res.writeHead(OK, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
      return;
    }
    res.writeHead(OK, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    watching.add(res);
    if (last !== '') res.write(last);
    req.on('close', () => watching.delete(res));
  });
  const port = await listenLocal(server);
  return {
    url: `http://127.0.0.1:${String(port)}/`,
    show: (grid, cursor) => {
      last = eventOf(htmlOf(grid, cursor));
      for (const res of watching) res.write(last);
    },
    close: () =>
      new Promise<void>((done) => {
        for (const res of watching) res.end();
        server.close(() => {
          done();
        });
      }),
  };
};
