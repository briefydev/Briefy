// E77, the drag handles (T20): a three-cell grip at the centre of every edge a size lives on — the rail, the
// dock's border, the diff's edge, a split — in the quiet step; the text ink the frame after the pointer reaches
// it; press, drag, release moves the edge by exactly the pointer's delta and the press itself moves nothing;
// a second press puts the edge back; what the drag left is what a client booted after a restart is handed
// back; `^A →` moves the nearest edge a cell without the mouse; and a terminal that does not take OSC 22 is
// sent not a byte of it. Everything is read off the frame the client drew, as the rest of E77 is.
import { GRIP_GLYPHS } from '../../ui/screens/grips.js';
import { GRIP_CELLS, layout, DEFAULT_WIDTH } from '../../ui/screens/layout.js';
import { DOCK_DEFAULT } from '../../ui/screens/cockpit-dock.js';
import { paintOf } from '../../ui/paint/paint.js';
import { inkOf } from '../../ui/theme.js';
import { vertical, type Edge } from '../../ui/edges.js';
import { chatOpened, colourAt, DECIMALS, ESCAPE, LEFT_DOWN, PREFIX, ROWS, sgr, timing, withCrew, type Booted } from './stand.js';
import { UI } from '../../core/budgets.js';
import { cockpitSizes } from '../../core/rpc.js';

const COLS = 120;
/** SGR: a bare move is the motion flag on "no button"; a drag is the motion flag on the left button. */
const HOVER = 35;
const DRAG = 32;
const LOOK = { depth: 'truecolor', theme: 'clay' } as const;
const hex = (ink: Parameters<typeof inkOf>[0]): string => paintOf(LOOK, inkOf(ink)).color;
const RIGHT_ARROW = `${String.fromCharCode(ESCAPE)}[C`;
/** How far each edge is dragged: a different count per edge, so a wrong axis or a wrong sign cannot pass. */
const BY: Readonly<Record<Edge['kind'], number>> = { rail: 4, dock: -3, diff: -5, split: 6 };
const OSC_22 = '\u001b]22;';
const IDLE_MOVES = 20;
/** Far enough from a grip to be off it, and still inside the pane beside it. */
const AWAY = 20;
/** Well past the rail's grip, into the pane: the moves start here and walk right along the grip's own row. */
const IDLE_FROM = 21;

type Cell = { readonly x: number; readonly y: number };
/** A grip as the frame shows it: three heavy cells in a line, and which edge that line is. */
type Grip = { readonly edge: Edge; readonly cells: readonly Cell[] };


/** Every run of three heavy cells on the frame, read off the glyphs alone — never off the client's state. A
 *  vertical run is a vertical edge; left to right they are the rail, the split where there is one, and the
 *  diff's edge. A horizontal run is the dock's border. */
const gripsOn = (stand: Booted): readonly Grip[] => {
  const frame = stand.app.frame();
  const verticals: Cell[][] = [];
  const horizontals: Cell[][] = [];
  for (let x = 0; x < COLS; x += 1) {
    for (let y = 0; y + GRIP_CELLS <= ROWS; y += 1) {
      if (Array.from({ length: GRIP_CELLS }, (_, i) => frame[y + i]?.[x]).every((ch) => ch === GRIP_GLYPHS.vertical)) verticals.push(Array.from({ length: GRIP_CELLS }, (_, i) => ({ x, y: y + i })));
    }
  }
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x + GRIP_CELLS <= COLS; x += 1) {
      if (Array.from({ length: GRIP_CELLS }, (_, i) => frame[y]?.[x + i]).every((ch) => ch === GRIP_GLYPHS.horizontal)) horizontals.push(Array.from({ length: GRIP_CELLS }, (_, i) => ({ x: x + i, y })));
    }
  }
  const up = verticals.sort((a, b) => (a[0]?.x ?? 0) - (b[0]?.x ?? 0));
  const kinds: readonly Edge[] = up.length === WITH_SPLIT ? [{ kind: 'rail' }, { kind: 'split', path: [], dir: 'beside' }, { kind: 'diff' }] : [{ kind: 'rail' }, { kind: 'diff' }];
  return [...up.map((cells, i) => ({ edge: kinds[i] ?? { kind: 'rail' as const }, cells })), ...horizontals.map((cells) => ({ edge: { kind: 'dock' as const }, cells }))];
};
/** Three vertical edges on screen: the rail, one `beside` split, the diff. */
const WITH_SPLIT = 3;
const gripOf = (stand: Booted, kind: Edge['kind']): Grip | null => gripsOn(stand).find((g) => g.edge.kind === kind) ?? null;

const feed = (stand: Booted, bytes: string): void => {
  stand.term.feed(bytes);
  stand.app.flush();
};
/** A press and its release at one cell. */
const click = (stand: Booted, at: Cell): void => {
  feed(stand, sgr(LEFT_DOWN, at.x, at.y));
  feed(stand, sgr(LEFT_DOWN, at.x, at.y, 'm'));
};

/** The line an edge is on, read off its grip: the column of a vertical grip, the row of a horizontal one. */
const lineOf = (g: Grip): number => (vertical(g.edge) ? (g.cells[0]?.x ?? -1) : (g.cells[0]?.y ?? -1));
/** The middle of an edge's centre, which is where a drag or a hover lands; and its first cell. */
const middle = (g: Grip): Cell => g.cells[1] ?? { x: -1, y: -1 };
const first = (g: Grip): Cell => g.cells[0] ?? { x: -1, y: -1 };

/** Every grip is three heavy cells at the centre of its edge, in the quiet step — at the centres `layout()`
 *  gives the stand's own boot geometry, with the one `^A v` split at its half. */
const drawnCheck = (stand: Booted): { readonly ok: boolean; readonly detail: string } => {
  const grips = gripsOn(stand);
  const kinds = grips.map((g) => g.edge.kind);
  const wanted: readonly Edge['kind'][] = ['rail', 'dock', 'diff', 'split'];
  const missing = wanted.filter((k) => !kinds.includes(k));
  const dim = grips.flatMap((g) => g.cells.filter((c) => colourAt(stand.app, c) !== hex('overlay0')).map((c) => `${g.edge.kind}@${String(c.x)},${String(c.y)}=${colourAt(stand.app, c)}`));
  const r = layout(COLS, ROWS, { diff: true, dock: DOCK_DEFAULT });
  const centre = (from: number, length: number): number => from + Math.floor((length - GRIP_CELLS) / HALVES);
  const expected: Readonly<Record<Edge['kind'], Cell>> = {
    rail: { x: r.sidebar.w - 1, y: centre(r.sidebar.y, r.sidebar.h) },
    dock: { x: centre(r.dock.x, r.dock.w), y: r.dock.y },
    diff: { x: r.diff.x, y: centre(r.diff.y, r.diff.h) },
    split: { x: r.work.x + Math.round(r.work.w * HALF), y: centre(r.work.y, r.work.h) },
  };
  const off = grips.filter((g) => first(g).x !== expected[g.edge.kind].x || first(g).y !== expected[g.edge.kind].y).map((g) => `${g.edge.kind} at ${String(first(g).x)},${String(first(g).y)} not ${String(expected[g.edge.kind].x)},${String(expected[g.edge.kind].y)}`);
  const ok = missing.length === 0 && dim.length === 0 && off.length === 0 && grips.length === wanted.length;
  return { ok, detail: missing.length > 0 ? `missing ${missing.join(' ')}` : dim.length > 0 ? `not overlay0: ${dim.join(' ')}` : off.length > 0 ? off.join(' · ') : `${String(grips.length)} grips, each three cells at its edge's centre in ${hex('overlay0')}` };
};
const HALF = 0.5;
const HALVES = 2;

/** Press on the grip, drag by `by` along the edge's axis, release: the edge's line moved by exactly `by`, the
 *  press itself moved nothing, and the grip wears the accent while held. */
const dragged = (stand: Booted, g: Grip): { readonly was: number; readonly held: { readonly ink: string; readonly jumped: number } } => {
  const at = middle(g);
  const was = lineOf(g);
  feed(stand, sgr(LEFT_DOWN, at.x, at.y));
  // The press lights the grip (and a split's panes say their size in the counter slot); the edge stays put.
  const pressed = gripOf(stand, g.edge.kind);
  const held = { ink: colourAt(stand.app, at), jumped: pressed === null ? NaN : lineOf(pressed) - was };
  const by = BY[g.edge.kind];
  const to = vertical(g.edge) ? { x: at.x + by, y: at.y } : { x: at.x, y: at.y + by };
  feed(stand, sgr(DRAG, to.x, to.y));
  feed(stand, sgr(LEFT_DOWN, to.x, to.y, 'm'));
  return { was, held };
};

/** …and after: the edge's line moved by exactly `by`. */
const dragCheck = (stand: Booted, kind: Edge['kind']): { readonly ok: boolean; readonly detail: string } => {
  const g = gripOf(stand, kind);
  if (g === null) return { ok: false, detail: `no ${kind} grip` };
  const { was, held } = dragged(stand, g);
  const by = BY[kind];
  const now = gripOf(stand, kind);
  const moved = now === null ? NaN : lineOf(now) - was;
  const ok = held.jumped === 0 && held.ink === hex('accent') && moved === by;
  return { ok, detail: `${kind}: the press moved the edge ${String(held.jumped)}, held in ${held.ink}, edge moved ${String(moved)} for a pointer delta of ${String(by)}` };
};

const dragChecks = async (): Promise<readonly { readonly id: string; readonly what: string; readonly ok: boolean; readonly detail: string }[]> => {
  const stand = chatOpened(await withCrew());
  feed(stand, PREFIX);
  feed(stand, 'v');
  const drawn = drawnCheck(stand);
  const hovered = hoverCheck(stand);
  const drags = (['rail', 'dock', 'diff', 'split'] as const).map((kind) => dragCheck(stand, kind));
  // What the four drags left, before the resets: three sizes, none at its default, and the split's line.
  const dragged = { kept: stand.asked.filter((c) => c.method === 'cockpit.sizes').map((c) => c.params).at(-1), split: lineOf(gripOf(stand, 'split') ?? NO_GRIP) };
  const twice = resetCheck(stand);
  const kept = stand.asked.filter((c) => c.method === 'cockpit.sizes').map((c) => c.params);
  const quiet = !stand.term.written.join('').includes(OSC_22);
  stand.app.quit();
  return [
    { id: 'e77-grip-drawn', what: 'a three-cell grip at the centre of the rail, the dock’s border, the diff’s edge and the split, in overlay0', ok: drawn.ok, detail: drawn.detail },
    { id: 'e77-grip-hover', what: 'the grip under the pointer turns to the text ink within one frame, and back when the pointer leaves', ok: hovered.ok, detail: hovered.detail },
    ...drags.map((d, i) => ({ id: `e77-grip-drag-${['rail', 'dock', 'diff', 'split'][i] ?? ''}`, what: 'press, drag, release moves the edge by exactly the pointer’s delta; the press moves nothing', ok: d.ok, detail: d.detail })),
    { id: 'e77-grip-reset', what: 'a second press on a grip within a gesture puts its edge back where it opens', ok: twice.ok, detail: twice.detail },
    { id: 'e77-grip-kept', what: 'every settled drag reaches the daemon as `cockpit.sizes` with the three sizes', ok: kept.length >= 1 && kept.every((p) => typeof p === 'object' && p !== null && 'sidebar' in p && 'dock' in p), detail: `${String(kept.length)} calls, last ${JSON.stringify(kept.at(-1))}` },
    { id: 'e77-grip-no-osc22', what: 'on a terminal without OSC 22 not a byte of it is written through hover and drag', ok: quiet, detail: quiet ? 'no OSC 22 in the terminal’s bytes' : 'OSC 22 was written' },
    await restartCheck(dragged),
    await keyCheck(),
    ...(await pointerChecks()),
  ];
};

/** A bare move onto the rail's grip: the text ink the next frame; off it: the quiet step again. And a move
 *  across a pane, twenty times, costs no write at all. */
const hoverCheck = (stand: Booted): { readonly ok: boolean; readonly detail: string } => {
  const g = gripOf(stand, 'rail');
  if (g === null) return { ok: false, detail: 'no rail grip' };
  const at = middle(g);
  feed(stand, sgr(HOVER, at.x, at.y));
  const lit = colourAt(stand.app, at);
  feed(stand, sgr(HOVER, at.x + AWAY, at.y));
  const dark = colourAt(stand.app, at);
  // Twenty moves along one row of the worker pane — past no grip — and not a byte is written for them, and
  // each costs less than `UI.idleMoveMs` from the report arriving to the paint it scheduled returning.
  const wrote = stand.term.written.length;
  const cost = timing(Array.from({ length: IDLE_MOVES }, (_, i) => {
    const from = performance.now();
    feed(stand, sgr(HOVER, at.x + IDLE_FROM + i, at.y));
    return performance.now() - from;
  }));
  const idle = stand.term.written.length - wrote;
  const ok = lit === hex('text') && dark === hex('overlay0') && idle === 0 && cost.median < UI.idleMoveMs;
  return { ok, detail: `over: ${lit}, off: ${dark}, ${String(idle)} writes for twenty idle moves at ${cost.median.toFixed(DECIMALS)} ms each (median; budget ${String(UI.idleMoveMs)})` };
};

/** Two presses on the rail's grip: the sidebar goes back to its default width, and the dock's to its rows. */
const resetCheck = (stand: Booted): { readonly ok: boolean; readonly detail: string } => {
  // Each grip is read right before its presses: the rail's reset moves the dock's grip with the dock's width.
  for (const kind of ['rail', 'dock'] as const) {
    const g = gripOf(stand, kind);
    if (g === null) return { ok: false, detail: `no ${kind} grip` };
    click(stand, middle(g));
    click(stand, middle(g));
  }
  const rail = gripOf(stand, 'rail');
  const dock = gripOf(stand, 'dock');
  const width = rail === null ? NaN : lineOf(rail) + 1;
  const rows = dock === null ? NaN : ROWS - lineOf(dock);
  return { ok: width === DEFAULT_WIDTH && rows === DOCK_DEFAULT, detail: `sidebar ${String(width)} (default ${String(DEFAULT_WIDTH)}), dock ${String(rows)} rows (default ${String(DOCK_DEFAULT)})` };
};

/** A client booted with what the daemon kept opens at those sizes: the rail, the dock and the diff where the
 *  drags left them. */
const restartCheck = async (o: { readonly kept: unknown; readonly split: number }): Promise<{ readonly id: string; readonly what: string; readonly ok: boolean; readonly detail: string }> => {
  const parsed = cockpitSizes.safeParse(o.kept);
  const sizes = parsed.success ? parsed.data : null;
  if (sizes === null) return { id: 'e77-grip-restart', what: 'sizes survive a daemon restart', ok: false, detail: `nothing kept: ${JSON.stringify(o.kept)}` };
  const stand = chatOpened(await withCrew({ sizes }));
  const at = bootedAt(stand);
  stand.app.quit();
  const ok = at.sidebar === sizes.sidebar && at.dock === sizes.dock && at.diff === sizes.diff && at.split === o.split;
  return { id: 'e77-grip-restart', what: 'a client booted from what the daemon kept opens with the dragged rail, dock, diff and split', ok, detail: `booted at ${JSON.stringify(at)}, kept ${JSON.stringify({ ...sizes, tree: sizes.tree === undefined ? 'none' : 'a split tree' })}, the split was dragged to ${String(o.split)}` };
};
/** The four sizes as a booted client shows them, read off its grips. */
const bootedAt = (stand: Booted): { readonly sidebar: number; readonly dock: number; readonly diff: number; readonly split: number } => ({
  sidebar: lineOf(gripOf(stand, 'rail') ?? NO_GRIP) + 1,
  dock: ROWS - lineOf(gripOf(stand, 'dock') ?? NO_GRIP),
  diff: COLS - lineOf(gripOf(stand, 'diff') ?? NO_GRIP),
  split: lineOf(gripOf(stand, 'split') ?? NO_GRIP),
});
/** A grip that is not on screen: its line is nowhere, so any size read off it is wrong. */
const NO_GRIP: Grip = { edge: { kind: 'rail' }, cells: [] };

/** `^A →` from the lone worker pane: the diff's edge — the nearest edge that way — moves one column right. */
const keyCheck = async (): Promise<{ readonly id: string; readonly what: string; readonly ok: boolean; readonly detail: string }> => {
  const stand = await withCrew();
  const was = gripOf(stand, 'diff');
  feed(stand, PREFIX);
  feed(stand, RIGHT_ARROW);
  const now = gripOf(stand, 'diff');
  stand.app.quit();
  const moved = was === null || now === null ? NaN : lineOf(now) - lineOf(was);
  return { id: 'e77-grip-key', what: '`^A →` moves the nearest edge one cell to the right', ok: moved === 1, detail: `the diff’s edge moved ${String(moved)}` };
};

/** A seeded terminal (Ghostty) is told one CSS name at a time — the spec's `col-resize` over the rail's grip,
 *  `default` off it — and nothing until the pointer reaches a grip. A terminal that answers the probe
 *  `terminal.ts` sends on the way in (asserted where the terminal is opened, `terminal.test.ts`; the stand's
 *  fake terminal is never opened) earns the shapes with no seed, in kitty's fallback-list dialect. */
const pointerChecks = async (): Promise<readonly { readonly id: string; readonly what: string; readonly ok: boolean; readonly detail: string }[]> => {
  const seeded = await withCrew({ pointer: true });
  const g = gripOf(seeded, 'rail');
  if (g === null) return [{ id: 'e77-grip-pointer', what: 'pointer shape', ok: false, detail: 'no rail grip' }];
  const at = middle(g);
  // The stand's own click on a worker's row is a hand, and rightly (task row 71): what must not come before a grip is
  // a resize shape.
  const before = /\u001b\]22;(col|row)-resize/u.test(seeded.term.written.join(''));
  feed(seeded, sgr(HOVER, at.x, at.y));
  const over = seeded.term.written.join('').includes(`${OSC_22}col-resize\u0007`);
  const wrote = seeded.term.written.length;
  feed(seeded, sgr(HOVER, at.x + AWAY, at.y));
  const off = seeded.term.written.slice(wrote).join('').includes(`${OSC_22}default\u0007`);
  seeded.app.quit();
  const asked = await withCrew();
  feed(asked, `${OSC_22}default${ST}`);
  feed(asked, sgr(HOVER, at.x, at.y));
  const listed = asked.term.written.join('').includes(`${OSC_22}col-resize,ew-resize\u0007`);
  asked.app.quit();
  return [
    { id: 'e77-grip-pointer', what: 'a seeded terminal is told `col-resize` over a grip and `default` off it, and no resize shape before', ok: !before && over && off, detail: `before: ${before ? 'a resize shape' : 'none'} · over: ${over ? 'col-resize' : 'nothing'} · off: ${off ? 'default' : 'nothing'}` },
    { id: 'e77-grip-answered', what: 'a terminal that answers the probe earns the shapes without a seed, in kitty’s list dialect', ok: listed, detail: listed ? 'col-resize,ew-resize after the answer' : 'nothing after the answer' },
  ];
};
/** How the terminal's answer to the probe ends. */
const ST = '\u001b\\';

export const gripChecks = dragChecks;
