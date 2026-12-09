// E77, the diff pane's fold (T15): the sidebar's own `«` and `»`, turned round on the diff, which folds to the
// right. `»` sits on the pane's last row one column in from its right edge, in the sidebar's ink; a click folds the
// pane to a one-column rail at the surface's edge with `«` on its last row, the live pane widened to it and the
// attached worker told the new width; a click on `«` brings the diff back on the same task, following the selection again; and the glyph
// and `^A d` leave the same surface, because the click runs the chord's own commands (`loop.ts foldDiff`).
//
// Everything is read off the frame the client drew, as the rest of E77 is — and off the daemon's own `asked`
// list for the width, because the one geometry number with a consequence outside Briefy is the `stty` the
// daemon runs from `task.resize` (R27).
import { sleep } from '../../core/time.js';
import { foldGlyphAt } from '../../ui/screens/cockpit.js';
import { layout } from '../../ui/screens/layout.js';
import { attached, colourAt, ESCAPE, IN_WORKERS, LEFT_DOWN, PREFIX, ROWS, screenOf, sgr, SIDEBAR, withCrew, type Booted, type Check } from './stand.js';

const COLS = 120;
/** The pane's top border, where its title and the `pinned` note are. Row 0 is the tab strip. */
const TITLE_ROW = 1;
/** A column inside a sidebar entry's own text, clear of its mark and of the edge. */
const IN_SIDEBAR_COLUMN = 5;
/** The worker is told a size at once, or a frame after the last it was told (`resize-effect.ts`): this, and room
 *  for a loaded machine. */
const RESIZE_WAIT_MS = 300;
const ESC = String.fromCharCode(ESCAPE);
/** A lone escape is the Esc key only once the decoder has given up on a sequence (`loop.ts ESCAPE_MS`), and a
 *  little: fed a chord straight after, the two would read as one ⌥ chord. */
const ESCAPE_SETTLE_MS = 90;

/** Where the two glyphs are at the stand's size, off the arithmetic that draws them (R7). The diff keeps its full
 *  height beside the dock, so its rectangle does not depend on the dock's rows. */
const OPEN = foldGlyphAt(layout(COLS, ROWS, { diff: true }).diff, { folded: false });
const RAIL = foldGlyphAt(layout(COLS, ROWS, { diff: false, rail: true }).diff, { folded: true });

const cell = (app: Booted['app'], at: { readonly x: number; readonly y: number }): string => app.frame()[at.y]?.[at.x] ?? '';
const title = (app: Booted['app']): string => app.frame()[TITLE_ROW]?.slice(SIDEBAR.to) ?? '';
/** The surface's edges past the sidebar: the title row and the last row, which carry the pane widths, the diff's
 *  presence and its note, and both glyphs. The dock's conversation is left out — it keeps every sentence said. */
const edges = (app: Booted['app']): string => [TITLE_ROW, ROWS - 1].map((y) => app.frame()[y]?.slice(SIDEBAR.to) ?? '').join('\n');
/** The last `task.resize` the daemon was asked for, as `cols x rows`. */
const resized = (stand: Booted): string => {
  const params = stand.asked.findLast((call) => call.method === 'task.resize')?.params;
  const size = params !== null && typeof params === 'object' && 'cols' in params && 'rows' in params ? params : null;
  return size === null ? 'never asked' : `${String(size.cols)}x${String(size.rows)}`;
};

const click = (stand: Booted, at: { readonly x: number; readonly y: number }): void => {
  stand.term.feed(sgr(LEFT_DOWN, at.x, at.y));
  stand.term.feed(sgr(LEFT_DOWN, at.x, at.y, 'm'));
  stand.app.flush();
};

/** The width the worker is told, once the resize has settled. */
const told = async (stand: Booted): Promise<string> => {
  await sleep(RESIZE_WAIT_MS);
  stand.app.flush();
  return resized(stand);
};

const DIFF_TITLE = /diff · #\d+/u;
/** A vendor pane's field is its rectangle less the two borders (`cockpit.ts workPaneSize`). */
const BORDERS = 2;

type Glyph = { readonly text: string; readonly colour: string; readonly sidebar: string };
const glyphOk = (g: Glyph): boolean => g.text === '»' && g.colour === g.sidebar && g.colour !== '';
const foldedOk = (o: { readonly rail: string; readonly title: string; readonly openTitle: string }): boolean => o.rail === '«' && !DIFF_TITLE.test(o.title) && DIFF_TITLE.test(o.openTitle);
const backOk = (o: { readonly title: string; readonly glyph: string; readonly openTitle: string }): boolean => o.title === o.openTitle && !o.title.includes('pinned') && o.glyph === '»';
const pinnedOk = (o: { readonly title: string; readonly rail: string; readonly foldedTitle: string }): boolean => o.title.includes('pinned') && DIFF_TITLE.test(o.title) && o.rail === '«' && !DIFF_TITLE.test(o.foldedTitle);

/** The glyph against the chord, and the case the chord used to get wrong — on a stand whose keys are **yours**:
 *  attached, every key is the worker's, chords included, and `^A d` would reach its terminal instead. */
const keyChecks = async (): Promise<readonly Check[]> => {
  const stand = await withCrew();
  const { app, term } = stand;
  const chord = (): void => {
    term.feed(PREFIX);
    term.feed('d');
    app.flush();
  };
  click(stand, OPEN);
  const clicked = edges(app);
  click(stand, RAIL);
  chord();
  const keyed = edges(app);
  // Pinned open with a worker selected — the case the old `^A d` left open on its first press: let the selection
  // go, pin the empty pane open, pick a worker again, and the pane says `pinned`; one click on `»` folds it.
  click(stand, RAIL);
  term.feed(ESC);
  await sleep(ESCAPE_SETTLE_MS);
  app.flush();
  chord();
  click(stand, { x: IN_SIDEBAR_COLUMN, y: IN_WORKERS });
  const pinnedTitle = title(app);
  click(stand, OPEN);
  const pinnedFolded = { rail: cell(app, RAIL), foldedTitle: title(app) };
  app.quit();
  return [
    { id: 'e77-diff-fold-key', what: '`^A d` and the glyph leave the same surface', ok: keyed === clicked, detail: keyed === clicked ? 'same edges' : `key:\n${keyed}\nclick:\n${clicked}` },
    { id: 'e77-diff-fold-pinned', what: 'pinned open with a worker selected, one click on `»` folds it', ok: pinnedOk({ title: pinnedTitle, ...pinnedFolded }), detail: `${pinnedTitle.trim()} → rail ${pinnedFolded.rail || 'blank'}` },
  ];
};

export const foldChecks = async (): Promise<readonly Check[]> => {
  // A crew, the first worker selected and its diff open, and its terminal attached so the daemon is asked for
  // the worker's size on every change of the pane (`effects.ts resize`).
  const stand = await attached(await withCrew({ screen: () => screenOf() }));
  const { app } = stand;
  const glyph = { text: cell(app, OPEN), colour: colourAt(app, OPEN), sidebar: colourAt(app, { x: SIDEBAR.to - 1, y: ROWS - 1 }) };
  const openTitle = title(app);
  const wideBefore = await told(stand);
  click(stand, OPEN);
  const folded = { rail: cell(app, RAIL), title: title(app) };
  const wideAfter = await told(stand);
  click(stand, RAIL);
  const back = { title: title(app), glyph: cell(app, OPEN) };
  app.quit();
  const widened = `${String(layout(COLS, ROWS, { diff: false, rail: true }).work.w - BORDERS)}x${wideBefore.split('x')[1] ?? ''}`;
  return [
    { id: 'e77-diff-fold-glyph', what: '`»` on the diff pane’s last row, one column in from its edge, in the sidebar’s own ink', ok: glyphOk(glyph), detail: `${glyph.text} in ${glyph.colour || 'no colour'}, the sidebar’s in ${glyph.sidebar || 'no colour'}` },
    { id: 'e77-diff-fold', what: 'a click on `»` folds the diff to a one-column rail with `«` on its last row, the live pane widened to it', ok: foldedOk({ ...folded, openTitle }), detail: `rail ${folded.rail || 'blank'} · title row ${folded.title.trim()}` },
    { id: 'e77-diff-fold-width', what: 'the attached worker is told the widened columns once the fold settles', ok: wideBefore !== wideAfter && wideAfter === widened, detail: `${wideBefore} → ${wideAfter}, wanted ${widened}` },
    { id: 'e77-diff-unfold', what: 'a click on `«` brings the diff back on the same task, following the selection — no `pinned` note', ok: backOk({ ...back, openTitle }), detail: `title row ${back.title.trim()}` },
    ...(await keyChecks()),
  ];
};
