// The painter (UITodo WP-B5): the plan composed into a grid and the difference written, at most once per
// FRAME_MS and at once when the terminal has been quiet. It keeps the terminal's picture of the screen (the
// last grid), forgets it on a resize or after a hand-over, and — in screen-reader mode — prints new lines
// after the old instead of drawing, so a reader hears words in order and nothing moves (WP-B6).
import type { Notifier } from '../ui/notify.js';
import { surfaceBackground } from '../ui/paint/paint.js';
import type { ImageProtocol } from '../ui/paint/image.js';
import { clearPictures, imagesReply, kittyFrame, kittyIdsOf, pictureBytes, type ImageCell, type KittySlot, type Placed } from '../ui/images.js';
import { PREVIEW_AT, previewColumns } from '../ui/screens/files.js';
import type { Painted } from '../ui/screens/frame.js';
import { planIcons, type IconSpot } from '../ui/paint/icons.js';
import { vertical } from '../ui/edges.js';
import { emit } from './emit.js';
import { compose, GUTTER, GUTTERS, renderGrid, type Cell, type Grid } from './grid.js';
import { movedCell } from '../ui/paint/moving.js';
import type { Session } from './session.js';
import type { Theme } from '../core/theme.js';
import { BEL, OSC, type Term } from './terminal.js';

/** The preview's first picture row (1-based: banner, header, preview head) and the rows the screen keeps around it. */
const PREVIEW_ROW = 3;
const PREVIEW_CHROME = 6;
/** How often the picture for the next start is sent, at most (scale step 1): each second it was megabytes the daemon
 *  checked cell by cell and wrote on its loop. It is a preview of the last screen, kept per folder (`core/screen-cache.ts`). */
const KEEP_FRAME_MS = 5000;
/** OSC 9;4's states: the indeterminate bar, and none. */
const PROGRESS_ON = '3';
const PROGRESS_OFF = '0';
/** The terminal's answer to `CSI ?2026 $p`: 1 or 2 means it knows the mode, 0 means it does not. */
const SYNC_REPLY = /\[\?2026;[12]\$y/u;
/** The pointer protocol's answer to `terminal.ts`'s probe: `OSC 22 ; <the default shape's name> ST`. */
const POINTER_REPLY = '\u001b]22;';

export type Painter = {
  /** The frame is dirty: paint it at the next opportunity. */
  readonly schedule: () => void;
  readonly paintNow: () => void;
  /** The terminal's picture is gone (a resize): the next paint draws everything. */
  readonly resized: () => void;
  /** Back from a hand-over: the picture is gone, and the program's exit code is passed through. */
  readonly repaint: <T>(code: T) => T;
  /** A terminal's reply to a query, from the input stream. */
  readonly reply: (text: string) => void;
  readonly lastPlan: () => readonly Painted[];
  readonly frame: () => readonly string[];
  /** Where the pointer's shape comes from when no grip is held (task row 71, `hand.ts`): what is under it. */
  readonly shapeFrom: (read: () => Shape) => void;
  /** The pointer moved: its shape is said now, between frames, if it changed. */
  readonly repoint: () => void;
  /** Something on the screen moves by the clock alone (`ui/paint/moving.ts`): the loop ticks at the living pace for it. */
  readonly moving: () => boolean;
  /** Anything is in progress, or nothing is: the tab's own progress bar says so, on a terminal that draws it. */
  readonly progress: (o: { readonly working: boolean }) => void;
  readonly stop: () => void;
};

/** What the thing under the pointer asks it to look like (`hand.ts`): the hand, the text beam, or the arrow. */
export type Shape = 'hand' | 'text' | 'arrow';

/** What a row with no surface of its own is composed on: nothing. The terminal's background is what shows, and
 *  it is the one the OSC 11 above set. */
const NO_GROUND = '';

/** What the painter is given beside the session and the terminal: `before` runs ahead of every frame it plans,
 *  which is where the anchor lives (`anchor.ts`) — a frame painted from rows that landed outside a settle was
 *  one the anchor had not seen, and it drifted (row 18, 2026-09-16). `painted` hears how every frame's time went
 *  (`stalls.ts`): the plan, the compose and diff, and the write to the terminal — three numbers a stall line
 *  carries so a slow frame can be told from a slow terminal. */
export type PainterOptions = {
  readonly before?: () => void;
  readonly painted?: (frame: { readonly plan: number; readonly paint: number; readonly write: number }) => void;
  /** A paint ran and had **no frame to write**: the terminal already shows what every input before it asked for
   *  (a mouse move over nothing, a key that changed nothing), or the reader's lines were printed instead. Those
   *  inputs are answered now. Not a frame, so not `painted`: the trace's `f` lines stay frames that went out. */
  readonly answered?: () => void;
};

/** Where a composed frame's moving cells are (`ui/paint/moving.ts`): found once per plan. */
/** What the pictures of a frame were drawn with and where: `sameShown` frames write no picture bytes (`pictures`). */
type Shown = { readonly protocol: ImageProtocol; readonly cell: ImageCell | null; readonly size: { readonly cols: number; readonly rows: number }; readonly spots: readonly (Placed & { readonly y: number; readonly column: number; readonly backdrop?: string })[] };
const sameSpot = (a: Shown['spots'][number], b: Shown['spots'][number] | undefined, protocol: ImageProtocol): boolean => b?.png === a.png && a.y === b.y && a.column === b.column && a.cols === b.cols && a.rows === b.rows && (protocol === 'kitty' || a.backdrop === b.backdrop);
const sameShown = (a: Shown, b: Shown | null): boolean =>
  b !== null && a.protocol === b.protocol && a.cell === b.cell && a.size.cols === b.size.cols && a.size.rows === b.size.rows && a.spots.length === b.spots.length && a.spots.every((spot, i) => sameSpot(spot, b.spots[i], a.protocol));

const movingIn = (g: Grid): readonly number[] => g.cells.flatMap((cell, i) => (cell.live === undefined ? [] : [i]));

/** The frame with its moving cells as they draw at `now`: the same grid where none moved. */
const moved = (g: Grid, at: readonly number[], now: number): Grid => {
  let cells: Cell[] | null = null;
  for (const i of at) {
    const was = g.cells[i];
    if (was === undefined) continue;
    const cell = movedCell(was, now);
    if (cell === was) continue;
    cells ??= g.cells.slice();
    cells[i] = cell;
  }
  return cells === null ? g : { ...g, cells };
};

export const createPainter = (s: Session, term: Term, bell: Notifier, o: PainterOptions = {}): Painter => {
  const { depth, reader } = s.props.caps;
  // Seeded from the caps: the terminal was told this ground when it opened, so the first frame writes nothing twice.
  let themed: Theme = s.props.caps.theme;
  let ground = surfaceBackground('base', { depth, theme: themed }) ?? '';
  let prev: Grid | null = null;
  /** Where the last frame left the cursor, so a frame that moves it or takes it away says so — and a frame that
   *  changes nothing says nothing at all. */
  let shownCursor: { readonly row: number; readonly col: number } | null = null;
  /** The room's ground follows the theme: a `/theme` repaints everything and tells the terminal its new background. */
  const reground = (): void => {
    const { theme } = s.state();
    if (theme === themed) return;
    themed = theme;
    ground = surfaceBackground('base', { depth, theme }) ?? '';
    if (ground !== '') term.write(`${OSC}11;${ground}${BEL}`);
    prev = null;
  };
  let plan: readonly Painted[] = [];
  let iconSpots: readonly IconSpot[] = [];
  /** The plan composed, before anything on it moved, and where its moving cells are: a tick that moved only the clock
   *  draws those again from it (`moved`), with no frame planned or composed. */
  let planned: Grid | null = null;
  let movingAt: readonly number[] = [];
  /** What the tab's progress bar was last told (`Caps.progress`): null before it was told anything, and after a hand-over. */
  let told: boolean | null = null;
  const progress = ({ working }: { readonly working: boolean }): void => {
    if (s.props.caps.progress !== true || working === told) return;
    // ConEmu's OSC 9;4 as the reference CLI writes it: state 3 is the indeterminate bar, 0 takes it away.
    term.write(`${OSC}9;4;${working ? PROGRESS_ON : PROGRESS_OFF};${BEL}`);
    told = working;
  };
  /** The shape the terminal is currently told to wear. */
  let worn: keyof typeof NAMES = 'arrow';
  /** What is under the pointer, as the hand reads it; the arrow until a pointer says. */
  let under: () => Shape = () => 'arrow';
  let printed: readonly string[] = [];
  let sync = false;
  let timer: ReturnType<typeof setImmediate> | null = null;
  let stopped = false;
  let keptAt = -KEEP_FRAME_MS;
  let keepTimer: ReturnType<typeof setTimeout> | null = null;
  const keepFrame = (): void => {
    if (keepTimer !== null) clearTimeout(keepTimer);
    keepTimer = null;
    if (prev === null || reader || s.props.there !== undefined || s.state().screen.questions.some((q) => q.secret === true)) return;
    const folder = s.state().attached.folder;
    // One string, not a cell per object: the daemon's loop parses one value and the jobs thread reads the cells.
    void s.props.client.call('client.frame', { folder, theme: themed, depth, frame: JSON.stringify(prev) });
    keptAt = Date.now();
  };

  const rememberFrame = (): void => {
    if (Date.now() - keptAt >= KEEP_FRAME_MS) keepFrame();
    else keepTimer ??= setTimeout(keepFrame, KEEP_FRAME_MS - (Date.now() - keptAt));
  };

  /** Screen-reader mode: the lines that are new since the last print, appended — never a redraw (E62). */
  const printReader = (): void => {
    const lines = plan.map((r) => r.line.map((sp) => sp.text).join(''));
    let same = 0;
    while (same < lines.length && same < printed.length && lines[same] === printed[same]) same += 1;
    const fresh = lines.slice(same);
    if (fresh.length > 0) term.write(`${fresh.join('\n')}\n`);
    printed = lines;
  };

  /** How this terminal draws a picture: the environment's word at start, the terminal's own once it answered
   *  the probe (`ui/images.ts`, T18 row 9) — kept on the session, so the pane lays its rows out to the same
   *  answer the painter draws by (R7). */
  const images = (): ImageProtocol => s.state().images;

  let imageCell: ImageCell | null = null;
  let wantsSixel = images() === 'sixel';
  /** The files preview joins the pane pictures, so clearing and clipping cannot differ between them. */
  const picture = (): (Placed & { readonly y: number; readonly column: number }) | null => {
    const st = s.state();
    const d = s.derived();
    const image = d.focus === 'files' && st.extra.preview !== null && st.extra.preview.path === d.under ? st.extra.preview.image : null;
    return image === null ? null : { png: image.base64, y: PREVIEW_ROW - 1, column: PREVIEW_AT + GUTTER, cols: previewColumns(st.size.cols - GUTTERS), rows: Math.max(0, st.size.rows - PREVIEW_CHROME) };
  };

  /** The pictures the panes placed on their rows (T18 row 9), drawn after the text at the cell each row says —
   *  every kitty placement of the last frame gone first, so a pane that scrolled leaves nothing behind.
   *
   *  **Placed once while nothing about them moves** (the owner, 2026-10-27 22:37: two pictures in a working worker's
   *  pane flickered "like hail"): every frame cleared every placement and sent each PNG again, and a working pane's
   *  moving parts paint every 125 ms — 156 KB of base64 a frame, ~1.2 MB/s on a synchronous stdout. The same pictures at
   *  the same cells, on the same protocol, cell size and screen, write nothing; a grid drawn whole again (`whole`: a
   *  resize, a hand-back) places them again. */
  let shownPictures: Shown | null = null;
  // …and on kitty, each picture sent once and then only placed by its id (`images.ts kittyFrame`).
  let kittyShown: readonly KittySlot[] = [];
  const kittyIds = kittyIdsOf();
  /** A frame's picture bytes: kitty's placed by id, the other two drawn into their cells again. */
  const pictureFrame = (protocol: ImageProtocol, spots: Parameters<typeof kittyFrame>[0]['spots'], o: { readonly whole: boolean }): string => {
    if (protocol !== 'kitty') return `${clearPictures(protocol)}${spots.map((p) => pictureBytes(protocol, p, p.at)).join('')}`;
    const frame = kittyFrame({ spots, before: kittyShown, ids: kittyIds, whole: o.whole });
    kittyShown = frame.shown;
    return frame.bytes;
  };
  const pictures = ({ whole }: { readonly whole: boolean }): void => {
    const protocol = images();
    const preview = picture();
    const placed = [...iconSpots, ...plan.flatMap((r, y) => (r.picture === undefined ? [] : [{ y, ...r.picture }])), ...(preview === null ? [] : [preview])];
    if (protocol === 'none' || reader) return;
    const now: Shown = { protocol, cell: imageCell, size: s.state().size, spots: placed };
    if ((!whole && sameShown(now, shownPictures)) || (placed.length === 0 && (shownPictures?.spots.length ?? 0) === 0)) return;
    shownPictures = now;
    term.write(pictureFrame(protocol, placed.map((p) => ({ ...p, at: { row: p.y + 1, column: p.column + 1, screen: s.state().size, cell: imageCell } })), { whole }));
  };

  /** The pointer's shape (OSC 22): a hand over anything a click would land on (the owner, 2026-09-05; task row 71),
   *  the text beam over the line you type into, the resize arrows over a drag handle (T20), the default everywhere
   *  else — and only on a terminal that speaks the sequence: one that **answered the probe** `terminal.ts` sends
   *  on the way in, or one the environment names as taking it without answering (`caps.pointer` — Ghostty,
   *  measured 2026-09-17: it answers the DEC 2026 query and none of OSC 22's). Anywhere else not a byte is
   *  written for it. Two dialects, one per kind of terminal: a terminal that answered speaks kitty's protocol,
   *  where a name list is fallbacks and the first it knows wins — `col-resize` where it has it, `ew-resize` where
   *  it has not; a seeded one takes one CSS name at a time, and `col-resize` / `row-resize` are the spec's own
   *  words for a column and a row. Written only when it changes, and put back before the terminal is handed over
   *  or closed. */
  const NAMES = { hand: ['pointer'], text: ['text'], arrow: ['default'], ew: ['col-resize', 'ew-resize'], ns: ['row-resize', 'ns-resize'] } as const;
  let answered = false;
  const shapes = (of: keyof typeof NAMES): string => {
    if (answered) return `${OSC}22;${NAMES[of].join(',')}${BEL}`;
    return s.props.caps.pointer ? `${OSC}22;${NAMES[of][0]}${BEL}` : '';
  };
  const wanted = (): keyof typeof NAMES => {
    const { ui } = s.state();
    const held = ui.dragging !== null && typeof ui.dragging !== 'string' ? ui.dragging.edge : ui.grip;
    if (held !== null) return vertical(held) ? 'ew' : 'ns';
    return under();
  };
  /** `worn` is the shape the terminal **shows**: recorded only when a shape was actually written, so a change
   *  the terminal could not yet be told of is said the moment it can be (the probe's answer). */
  const repoint = (): void => {
    // A reader's terminal holds printed lines, not the cockpit the hand reads: the pointer is left as it is (WP-B6).
    if (reader) return;
    const want = wanted();
    if (want === worn) return;
    const bytes = shapes(want);
    if (bytes === '') return;
    worn = want;
    term.write(bytes);
  };

  /** The plan the terminal already shows (T20): nothing drawn has moved since the last paint — an idle mouse move
   *  scheduled this one, or a state that draws the same (S167: a grip taken, a wall second) — so there is nothing
   *  to compose, diff or write. The pointer's shape is still asked: a grip changes it without changing a cell. */
  const shown = (rows: readonly Painted[]): boolean => {
    if (rows === plan && prev !== null && planned !== null) {
      repoint();
      return true;
    }
    plan = rows;
    return false;
  };

  /** Screen-reader mode prints instead of painting: the new lines are appended, and nothing is diffed. */
  const readOut = (): boolean => {
    if (reader) printReader();
    return reader;
  };

  /** Where a row asked for the terminal's own cursor (an attached worker's), it is placed and shown; every other
   *  frame hides it, because a cursor parked at the end of a redraw is a cursor in a meaningless place. */
  const caretOf = (rows: readonly Painted[]): { readonly row: number; readonly col: number } | null => {
    const at = rows.findIndex((r) => r.caret !== undefined);
    return at < 0 ? null : { row: at, col: rows[at]?.caret ?? 0 };
  };

  /** The grid this paint writes: the plan composed — once per plan, after the ground and the pointer it may change —
   *  and its moving cells as they draw now. **No ground of our own** (§0): a row that names no surface is the
   *  terminal's own background, which OSC 11 has already set to the theme's. Composing on `base` wrote that hex into
   *  all 4,800 cells of every frame — the same colour, said once per cell, and a hard rectangle of it over a terminal
   *  set to anything else. `''` is what the capture shows and what the emitter then leaves alone. */
  const drawn = ({ same }: { readonly same: boolean }): Grid => {
    const { size, now } = s.state();
    if (!same || planned === null) {
      reground();
      repoint();
      const icons = planIcons(plan, { ...size, protocol: s.props.caps.ascii || reader ? 'none' : images(), cell: imageCell, mode: s.state().theme === 'paper' ? 'light' : 'dark', gutter: GUTTER });
      iconSpots = icons.spots;
      planned = compose(icons.rows, { cols: size.cols, rows: size.rows, ground: NO_GROUND });
      movingAt = movingIn(planned);
    }
    return s.alive ? moved(planned, movingAt, now) : planned;
  };

  /** Nothing to write: a plan already shown with nothing on it moving, or the reader's lines printed instead. */
  const nothingNew = ({ same }: { readonly same: boolean }): boolean => (same ? movingAt.length === 0 || !s.alive : readOut());

  const paintNow = (): void => {
    // **The armed timer is spent first, whatever happens next.** `schedule()` refuses to arm while one is
    // outstanding, so a paint that returned with `timer` still set could never be scheduled again (R20 review).
    if (timer !== null) clearImmediate(timer);
    timer = null;
    if (stopped) return;
    const began = performance.now();
    o.before?.();
    // **Nothing to write is still an answer** (task row 62, 2026-10-04). Returning here without a word kept every
    // input before it open in the stall watch until the next unrelated frame — the living tick, 125 ms on — so
    // the owner's client.log held 6,564 `input→paint` stalls after a mouse report, p50 125 ms, each over a
    // frame that took 3 ms to plan and 2 to paint. A stall nobody waited on is a log nobody can read. A plan already
    // shown with parts that move is drawn again for them alone (`moved`).
    // The tab's progress bar follows whether anything is in progress (`live-fact.ts activitiesOf`), as the clock does.
    progress({ working: !s.derived().idle });
    const same = shown(s.plan());
    if (nothingNew({ same })) {
      o.answered?.();
      return;
    }
    const composed = performance.now();
    const next = drawn({ same });
    const caret = caretOf(plan);
    const bytes = emit({ prev, next, cursor: caret, was: shownCursor, sync, depth, links: s.props.caps.links });
    const written = performance.now();
    // A terminal's stdout is written **synchronously** on every POSIX runtime, so a window slow to take a frame
    // holds the whole client for as long as it takes; that time is the third number, apart from the other two.
    term.write(bytes);
    shownCursor = caret;
    const whole = prev === null;
    prev = next;
    // A frame that wrote nothing is the one already kept: sending the whole grid again each second was most of an idle
    // client's `stringify` (S167).
    if (s.props.rememberFrame === true && bytes !== '') rememberFrame();
    pictures({ whole });
    o.painted?.({ plan: composed - began, paint: written - composed, write: performance.now() - written });
  };

  /** Every change in one tick is one paint, on the next tick: a keystroke echoes at once, and the event
   *  batches — already one per FRAME_MS (coalesce.ts) — are what cap the rate under load. **The next tick is
   *  `setImmediate`'s** (2026-10-23): a zero timer waits 1.26 ms in Bun (p50, measured), and that wait was the whole
   *  of the gap between a keystroke's echo here and the leading agent CLIs'. */
  const schedule = (): void => {
    if (stopped || timer !== null) return;
    timer = setImmediate(paintNow);
  };

  const measuredSixel = (): ImageProtocol | null => wantsSixel && imageCell !== null && images() !== 'kitty' ? 'sixel' : null;
  /** Cell metrics can arrive after a sixel box was planned. Invalidate the composed plan so the existing
   *  paint reaches pictures even when no text changed; emit still writes no bytes for an unchanged grid. */
  const imageReply = (text: string): void => {
    const drawn = imagesReply(text);
    if (drawn === null) return;
    if (typeof drawn === 'object') imageCell = drawn;
    // Inside tmux the answer is tmux's own, and it prints a placeholder over the screen where the terminal cannot draw.
    if (drawn === 'sixel' && s.props.caps.multiplexed !== true) wantsSixel = true;
    const protocol = typeof drawn === 'string' && drawn !== 'sixel' ? drawn : measuredSixel();
    if (protocol === null) return;
    if (protocol !== images()) s.set({ images: protocol });
    else if (typeof drawn === 'object') planned = null;
    else return;
    schedule();
  };

  return {
    schedule,
    paintNow,
    resized: () => {
      prev = null;
      // The terminal's picture is gone, so where it was leaving its cursor is gone with it.
      shownCursor = null;
      schedule();
    },
    repaint: (code) => {
      prev = null;
      // The program it was handed to may have said its own progress: the next state is told again.
      told = null;
      // The hand-over ran a whole program; whatever pointer it or we left, the terminal is told the default
      // now and the next frame re-says the hand if the mouse is still on something.
      term.write(shapes('arrow'));
      worn = 'arrow';
      bell.turn('prompt');
      schedule();
      return code;
    },
    reply: (text) => {
      if (SYNC_REPLY.test(text)) sync = true;
      // The terminal said how it draws pictures (T18 row 9): the panes lay their boxes out to it from here on.
      imageReply(text);
      // The terminal speaks the pointer protocol: the next change of shape is said, whatever the environment
      // knew — and the shape it should already wear is said now, so an answer that arrives after the first
      // frame is not a frame late.
      if (text.startsWith(POINTER_REPLY)) {
        answered = true;
        repoint();
      }
    },
    lastPlan: () => plan,
    frame: () => (reader ? printed : prev === null ? [] : renderGrid(prev)),
    shapeFrom: (read) => {
      under = read;
    },
    repoint,
    moving: () => movingAt.length > 0,
    progress,
    stop: () => {
      if (worn !== 'arrow') term.write(shapes('arrow'));
      if (told === true) progress({ working: false });
      stopped = true;
      if (timer !== null) clearImmediate(timer);
      if (keepTimer !== null) clearTimeout(keepTimer);
    },
  };
};

