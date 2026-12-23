// The rows every screen shares (§4a). A turn is threaded by one spine, a tool call is one line, a hint bar names
// the chords that work here, and the composer is the only sunken row on the conversation.
//
// Nothing in here knows what a task is: parts take text and inks, and each screen module knows its own subject.
import type { Fill } from '../usage.js';
import { bandOf, build, cellsWide, clipStart, clipWords, padEnd, shortPaths, type Builder } from '../paint/lay.js';
import { wrapRuns } from './wrap.js';
import { burn, gauge, percent } from '../paint/meters.js';
import { bold, c, p, row, widthOf, type Cell, type Ink, type Row, type Surface } from '../paint/model.js';

/** The screens' right margin: where a timestamp, a cost or a count ends. */
export const RIGHT = 76;
/** Where wrapped prose ends — short of the margin, because a paragraph reads badly at full width. */
export const PROSE = 70;
/** Body copy starts here: under the glyph that opened the block, which is the reference CLI's own column — a
 *  reply is `⏺ text` and its wrapped rows sit under the text, not the glyph (the owner, 2026-09-16). It was four,
 *  a column clear of the spine, when the room's turn still opened with `╭`. */
export const BODY = 2;
/** A hairline bleeds one column past the number column: it is the edge of the room, not a value. */
export const RULE_TO = RIGHT + 1;
/** Three spaces between a chord and the next one, so the bar reads as pairs. */
const HINT_GAP = 3;
/** Two spaces between the last chord and the right-hand status. */
const STATUS_GAP = 2;
const VERB = 5;

export const GLYPHS = {
  turnOpen: '╭',
  turnMid: '│',
  turnTee: '├',
  turnClose: '╰',
  tool: '⏺',
  result: '⎿',
  bar: '▌',
  quote: '▏',
  tick: '▍',
  /** The reference CLI's own prompt glyph, on the composer and on every line you typed (the owner, 2026-09-16). */
  prompt: '❯',
  cursor: '▌',
  branch: '└',
  fold: '▸',
  open: '▾',
  /** The next move, under a reply (T19 row 2): the chips hang off it. */
  next: '↳',
  /** What is below the window you are reading back through (T62 row 2) — filled, so it is not read as the
   *  fold's own `▾`, which says "there is more under this row" and not "there is more under this view". */
  below: '▼',
  check: '✓',
  cross: '✕',
  /** An acceptance line that does not apply to this change (row 13): neither `check` nor `cross`. */
  moot: '–',
  /** A call started in the background (design 286 slice 10): only one whose input said so, never one that runs long. */
  background: '⇣',
} as const;

/** `+12 ▸` — what a block holds back, as a count and the fold's glyph, no words (design 286, slice 4): a call's lines
 *  (`tool-rows.ts`) and a failure's card (`fault-card.ts`) fold the same way. The board's cut list says which way
 *  its rows went instead of the fold's glyph — `+4 above`, `+9 below` — in the same count and inks. */
export const moreCells = (hidden: number, tail: string = GLYPHS.fold): readonly Cell[] => [c('t4', `+${String(hidden)} `), c('t3', tail)];

/** **Every cut says what it holds back and the key that shows it** (the design, 2026-10-22; a reference CLI's grammar):
 *  `… +15 lines · ctrl+o` under a command's lines, an edit's hunk, a failed test — the worker pane's one fold words. */
export const cutCells = (hidden: number): readonly Cell[] => [c('t3', `… +${String(hidden)} line${hidden === 1 ? '' : 's'} · ctrl+o`)];

/** ` ╭  you                    14:02` — a turn opens with who and when. */
export const turnOpen = (who: string, at: string, to: number = RIGHT): Row => build('base').put('plain', ' ').put('t4', GLYPHS.turnOpen).put('plain', '  ').put('you', who).endAt(to, 't4', at).row();

/** A row hanging off the spine: the mark, then cells at the body column. */
export const spine = (mark: string, cells: readonly Cell[], surface: Surface = 'base'): Row =>
  cells.length === 0 ? row(surface, [p(' '), c('t4', mark)]) : row(surface, [p(' '), c('t4', mark), p('  '), ...cells]);

/** `⏺ read  src/limit.ts                             96 lines` — one call, one line. A gutter in front of it
 *  (a timestamp, a spine) turns the same line into a timeline without a second grammar for it.
 *
 *  The glyph is at the first column and the words one space after it, which is where the reference CLI puts
 *  every `⏺` and where our `❯` already was (the owner, 2026-09-16); the row used to open a column in and spend
 *  two after the glyph, so the three glyphs that open a block sat in three columns. The verb keeps its column:
 *  a pane is a column of calls, and `read ` over `write` is what lets the subjects be read down it. A verb of
 *  `''` is a block of words — the worker's own sentence — and spends no column at all. */
type Call = { readonly ink: Ink; readonly verb: string; readonly subject: readonly Cell[]; readonly fact: readonly Cell[]; readonly gutter?: readonly Cell[]; readonly to?: number; /** The verb's own ink where it is not the dim step: a pane's row wears one ink whole (T18 row 2). */ readonly verbInk?: Ink; /** The glyph that opens the row where it is not the call's dot: the needs-you mark on a question. */ readonly glyph?: string };

/** The gutter, the glyph and the verb's column: what a call's row opens on, cut to one row or wrapped. */
const leadOf = (o: Call): Builder => {
  const b = build('base');
  for (const cell of o.gutter ?? []) b.put(cell.ink, cell.text);
  b.put(o.ink, o.glyph ?? GLYPHS.tool).put('plain', ' ');
  if (o.verb !== '') b.put(o.verbInk ?? 't3', padEnd(o.verb, VERB)).put('plain', ' ');
  return b;
};

/** A fact wider than half its room takes a row of its own. */
const HALVES = 2;
const factRoom = (fact: readonly Cell[]): number => cellsWide(fact) + (fact.length === 0 ? 0 : 1);

/** A run's long paths cut in their middle, cell by cell, until the **run** fits `room`: a file keeps its name where a
 *  row is short, and a path that fits on its own but not beside its `Update(` names its file before the row is cut,
 *  as a live line beside its clock does before it wraps (design 286, slice 5). */
const pathsCut = (cells: readonly Cell[], room: number): readonly Cell[] =>
  cells.reduce<readonly Cell[]>((out, _cell, i) => {
    const over = cellsWide(out) - room;
    return over <= 0 ? out : out.map((x, at) => (at === i ? { ...x, text: shortPaths(x.text, widthOf(x.text) - over) } : x));
  }, cells);

/** One row, cut: a pane's living row and a folded turn — the one place a sentence stays on a row of its own. */
export const tool = (o: Call): Row => {
  const b = leadOf(o);
  const to = widthOr(o.to);
  const room = to - b.width() - factRoom(o.fact);
  b.putAll(fitted(pathsCut(o.subject, room), room));
  return rightAt(b, o.fact, 'base', to);
};

/** A pane short of `wide` names a path by its file (`…/limiter.ts`) before a line wraps for it (design 286, slice 5). */
const pathsFit = (cells: readonly Cell[], room: number, to: number): readonly Cell[] => (bandOf(to) === 'wide' ? cells : pathsCut(cells, room));

/** The same call **wrapped to the pane**, never cut at a count (design 286, slice 5): the subject runs on under
 *  itself, the fact keeps the first row's right margin — or a row of its own when it would take half the room, which
 *  is a narrow pane's one fact a row. */
export const toolRows = (o: Call): readonly Row[] => {
  const head = leadOf(o);
  const indent = head.width();
  const to = widthOr(o.to);
  const room = Math.max(1, to - indent);
  const own = factRoom(o.fact) * HALVES > room;
  const [first = [], ...rest] = wrapRuns(pathsFit(o.subject, room, to), Math.max(1, room - (own ? 0 : factRoom(o.fact))));
  const under = (cells: readonly Cell[]): Row => row('base', [p(' '.repeat(indent)), ...cells]);
  const facts = own ? wrapRuns(o.fact, room).map(under) : [];
  return [own ? head.putAll(first).row() : rightAt(head.putAll(first), o.fact, 'base', to), ...rest.map(under), ...facts];
};

/** L3's own floor: two columns between a row's halves, and the air a result keeps before its duration. */
const GAP = 2;

/** Cells cut to a room at a word boundary, the last cell giving way first: a subject wider than the row used to
 *  push the fact past the terminal's edge (E60, a row wider than the terminal). `end` keeps the **last** cells
 *  instead, the first giving way — a failure's reason is at its end (task row 62). */
const fitted = (cells: readonly Cell[], room: number, o: { readonly end?: boolean } = {}): readonly Cell[] => {
  if (cellsWide(cells) <= room) return cells;
  const out: Cell[] = [];
  let left = Math.max(0, room);
  const cut = o.end === true ? clipStart : clipWords;
  for (const cell of o.end === true ? [...cells].reverse() : cells) {
    if (left <= 0) break;
    const text = widthOf(cell.text) <= left ? cell.text : cut(cell.text, left);
    // The cell whole — a bold count stays bold when its row is cut.
    out.push({ ...cell, text });
    left -= widthOf(text);
  }
  return o.end === true ? out.reverse() : out;
};

/** A result's cells cut to its room (task row 62, 2026-10-04). The dry run's sandbox refusal read
 *  `⎿ /bin/sh: /Users/you/.bsc/home/briefy-dry-run.txt:…` — the one word worth reading, `Operation not
 *  permitted`, was the part cut. So a row that fits is left alone; one that does not shortens its long paths in
 *  their middle first (`lay.ts shortPaths`); and what is still too long keeps its **end** when it is a failure —
 *  a row in the fail ink, which is how every result surface marks one — and its start otherwise. */
const resultFit = (cells: readonly Cell[], room: number): readonly Cell[] => {
  if (cellsWide(cells) <= room) return cells;
  const short = pathsCut(cells, room);
  return fitted(short, room, { end: short.some((cell) => cell.ink === 'fail') });
};

/** The `⎿` row's lead: two spaces, the glyph, two spaces. */
const resultLead = (): Builder => build('base').put('plain', '  ').put('t3', GLYPHS.result).put('plain', '  ');
const RESULT_LEAD = 5;

/** `  ⎿  18 passing, 0 failing  1.4s` — what the call returned, under it, and how long it took **beside it**.
 *  The duration used to be pushed to the terminal's right edge. Nothing in a transcript is right-aligned but a
 *  timestamp on a turn's first row (the design system T1): a column of times down the right of a transcript is
 *  a table's grammar, and it reads as a second thing to scan rather than as part of the line it belongs to.
 *  The `⎿` sits two columns in with two after it — the reference CLI's own result row (the owner, 2026-09-16). */
export const result = (cells: readonly Cell[], right: readonly Cell[] = [], to: number = RIGHT): Row => {
  const b = resultLead();
  const tail = right.length === 0 ? 0 : cellsWide(right) + GAP;
  b.putAll(resultFit(cells, to - b.width() - tail));
  if (right.length === 0) return b.row();
  return b.put('plain', ' '.repeat(GAP)).putAll(right).row();
};


/** The same result **wrapped to the pane** (design 286, slice 5): every word kept, the lines under the first at its
 *  words' column, and the duration beside the last. */
export const resultRows = (cells: readonly Cell[], right: readonly Cell[] = [], to: number = RIGHT): readonly Row[] => {
  const room = Math.max(1, to - RESULT_LEAD - (right.length === 0 ? 0 : cellsWide(right) + GAP));
  const lines = wrapRuns(pathsFit(cells, room, to), room);
  return lines.map((line, i) => {
    const b = i === 0 ? resultLead() : build('base').pad(RESULT_LEAD);
    b.putAll(line);
    return i === lines.length - 1 && right.length > 0 ? b.pad(GAP).putAll(right).row() : b.row();
  });
};

/** **A running call's latest output** (the owner, 2026-10-23; the reference CLI's running command shows its last five
 *  lines): dim, under the call in the result's own lead and column, each line cut to the pane — never wrapped, so the
 *  block keeps its height while the lines go by. */
export const tailRows = (lines: readonly string[], to: number = RIGHT): readonly Row[] =>
  lines.map((line, i) => (i === 0 ? resultLead() : build('base').pad(RESULT_LEAD)).putAll(resultFit([c('t4', line)], Math.max(1, to - RESULT_LEAD))).row());

/** A quantity inside a sentence: digits, a decimal inside them at most, not glued to a name — `#12`, `v1.2`,
 *  `a.ts:22` and `src/2026` are names and keep their ink. The second reads a part the first split off. */
const DIGITS = /(?<![#\w.:/])(\d+(?:[.,]\d+)?)/u;
const NUMBER = /^\d+(?:[.,]\d+)?$/u;

/** Words in one ink with **the count bold** — `Listed 1 directory`, `12 lines`, `4 hits · 3 files` — which is how
 *  the reference CLI sets a tool's summary: the row is dim, the number is what you read (the owner, 2026-09-16).
 *  A task's `#12`, a version and a path keep their ink: those are names, and this is about quantities. */
export const counted = (text: string, ink: Ink): readonly Cell[] =>
  text.split(DIGITS).filter((part) => part !== '').map((part) => (NUMBER.test(part) ? bold(c(ink, part)) : c(ink, part)));

/** Blocks laid end to end with **one blank row between every two** and none inside one: the reference CLI's
 *  vertical rhythm, and the one owner of it (R7) — the conversation and a worker's pane both join their blocks
 *  here, so neither can come to breathe differently from the other. */
export const joined = (blocks: readonly (readonly Row[])[]): readonly Row[] => blocks.flatMap((block, i) => (i === 0 ? block : [row('base', []), ...block]));

/** The composer: the only sunken row on a conversation, and it reaches the full width. */
export const composer = (cells: readonly Cell[], surface: Surface = 'sink', to: number = RIGHT): Row => {
  const b = build(surface).put('accent', GLYPHS.prompt).put('plain', ' ');
  const drawn = [p(' '), ...b.row().cells, ...cells];
  const used = drawn.reduce((n, cell) => n + widthOf(cell.text), 0);
  return row(surface, [...drawn, p(' '.repeat(Math.max(0, to - used)))]);
};

/** A chord and what it does. `strong` is the one action a screen is really offering — approve, open, run. */
export type Hint = { readonly key: string; readonly label: string; readonly strong?: boolean };

/** Push cells to the right margin of a row already built: the one column every numeral on a screen shares. */
export const rightAt = (b: Builder, cells: readonly Cell[], surface: Surface = 'base', to: number = RIGHT): Row => {
  const width = cells.reduce((n, cell) => n + widthOf(cell.text), 0);
  return row(surface, cells.length === 0 ? b.row().cells : [...b.pad(Math.max(1, to - b.width() - width)).row().cells, ...cells]);
};

export type Instruments = {
  readonly surface: Surface;
  readonly indent: number;
  readonly gap: number;
  /** How full the window is: the gauge and the percent are drawn from this one reading. */
  readonly context: Fill;
  readonly burn: readonly number[];
  readonly tokens: string;
  readonly spend: string;
  /** The percent reads as a label beside a task and as a fact on the worker's own screen. */
  readonly pct: Ink;
};

/** `context ▰▱▱▱▱▱▱▱ 18%   burn ⣀⣄⣤⣦⣶⣷⣿   12.4k   $0.02` — what a running worker is spending, in one row.
 *  One function, because a task's row and the worker's own screen are the same instruments at two sizes. */
export const instruments = (o: Instruments): Row =>
  build(o.surface)
    .pad(o.indent)
    .put('t3', 'context')
    .pad(o.gap - 1)
    .putAll(contextCells(o.context, o.pct))
    .pad(o.gap)
    .put('t3', 'burn')
    .put('plain', ' ')
    .put('meter', burn(o.burn))
    .pad(o.gap)
    .put('t2', o.tokens)
    .pad(o.gap)
    .put('t2', o.spend)
    .row();

/** Eight cells of gauge: enough to read a window at a glance, narrow enough to sit on a task's own row. */
const GAUGE_CELLS = 8;

/** The gauge, split into what is lit and what is not — the one owner of that split (R7): a task's sub-row, the
 *  worker's own instruments and a pane's foot all draw their window from it, never from a copy of it. */
export const contextBar = (fraction: number): readonly Cell[] => {
  const drawn = gauge(fraction, GAUGE_CELLS);
  const lit = drawn.replaceAll('▱', '');
  return [c('accent', lit), c('t4', drawn.slice(lit.length))];
};

/** The gauge and its percent; the count alone where the window is not known, and `?` where nothing is: an empty gauge
 *  there read as a context with nothing in it. */
export const contextCells = ({ share, used }: Fill, ink: Ink): readonly Cell[] =>
  share === null ? [c(ink, used === '' ? '?' : used)] : [...contextBar(share), p(' '), c(ink, percent(share))];

/** A blank row and the chords this screen answers to — how every screen with actions ends. */
export const keysFooter = (keys: readonly Hint[]): readonly Row[] => [row('base', [p(' ')]), hints(keys, [], 'accent')];

/** The width a screen is drawn at: the spec's margin unless a terminal gives more. */
export const widthOr = (width: number | undefined): number => (width === undefined || width <= 0 ? RIGHT : width);

/** ` ⌥T tasks   ^K deck                     2/4 slots` — chords on the left, state on the right. */
/** Chords from the left, the status from the right — and the row is never wider than the terminal. At 80
 *  columns the page's own C3 bar shows fewer chords, not a wrapped one: chords shed from the tail until what
 *  remains fits beside the right-hand status (E60 caught this bar overflowing when the mode chip joined it). */
/** Where each chord of a hint row actually landed, and how many of them the row had room for. **One owner**
 *  (R7): `hints` draws from this and the pointer resolves against it, so a click can never land on a chord the
 *  row did not draw — the mistake E35 exists for, in the one place a key is also a target (M1). */
type HintSpan = { readonly key: string; readonly from: number; readonly to: number };

const hintSpans = (items: readonly Hint[], right: readonly Cell[] = [], to: number = RIGHT): readonly HintSpan[] => {
  const rightWidth = right.reduce((n, cell) => n + cell.text.length, 0);
  const width = (h: Hint): number => h.key.length + 1 + h.label.length;
  const fits = (upTo: number): number => {
    let w = 1;
    for (const [i, h] of items.slice(0, upTo).entries()) w += (i === 0 ? 0 : HINT_GAP) + width(h);
    return w;
  };
  let shown = items.length;
  while (shown > 1 && fits(shown) + (rightWidth === 0 ? 0 : rightWidth + STATUS_GAP) > to) shown -= 1;
  let at = 1;
  return items.slice(0, shown).map((h, i) => {
    const from = at + (i === 0 ? 0 : HINT_GAP);
    at = from + width(h);
    return { key: h.key, from, to: at };
  });
};

export const hints = (items: readonly Hint[], right: readonly Cell[] = [], keyInk: Ink = 't4', to: number = RIGHT): Row => {
  const spans = hintSpans(items, right, to);
  const b = build('base').put('plain', ' ');
  items.slice(0, spans.length).forEach((h, i) => {
    b.pad(i === 0 ? 0 : HINT_GAP).put(keyInk, h.key).put('plain', ' ').put(h.strong === true ? 't2' : 't3', h.label);
  });
  return rightAt(b, right, 'base', to);
};

/** A label riding on a hairline: the eye finds a section without a box being drawn round it. */
export const groupRule = (label: string, ink: Ink, to: number = RULE_TO): Row => {
  const b = build('base').put('plain', ' ').put(ink, label).put('plain', ' ');
  return b.put('t4', '─'.repeat(Math.max(1, to - b.width()))).row();
};

/** The room, repainted one value darker: an overlay is open and everything behind it steps back. It is a
 *  compositor move, and it is the cheapest thing that makes a terminal feel like an application. */
export const dimmed = (rows: readonly Row[]): readonly Row[] => rows.map((r) => row('dim', r.cells.map((cell) => p(cell.text))));
