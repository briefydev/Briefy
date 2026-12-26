// The action bar (§1): one row of words under the composer, at the foot of the work area.
//
// **It was a key table.** `^A ? keys  ^A a attach #60` — three chords, a caret notation nobody says out loud,
// and not one fact about the work. The owner read it and asked for the reference's own shape instead: the
// state and the cost, in words. So this row is now a **status line** of facts (UI slice 6a, design 286) — the dial,
// the selected worker's state and its clock, and, right-aligned, a context gauge with the model and the spend. The
// keys are the `?` overlay's (`screens/keys.ts keysModal`); no key strip stands on this row.
//
// This file only *draws*. Every word and every number on the row comes from `ui/status.ts`, which is their one
// owner (R7); what is left here is the arithmetic of a row that must fit — which part goes first when the work
// area narrows, and where each clickable word landed so the hit test finds it in the columns the frame drew it
// in (E35's rule).
//
// No ground. It is a row of words, not a strip: a block of another colour under a bordered pane is a box inside
// a box, and that is the one thing §12's seven frames forbid outright.
//
// **A two-space indent, a dim step, and three facts in colour.** The reference's status line was
// `  ⏸ manual mode on · ? for shortcuts` under the composer's second rule (the owner, 2026-09-16) — the fact kept,
// the hint not (slice 6a). The row was one
// dim ink end to end until the owner read it again (2026-09-24: "looks bad UI and outdated"): the dial and the model
// now wear the theme's one warm hue, the branch is green, and the gauge is a line in two inks — the three things
// you glance down for. Every other word keeps the dim step, so the row still reads as one quiet line.
import { between, cellsWide, clipWhole } from '../paint/lay.js';
import { inkOf } from '../theme.js';
import { gaugeLine } from '../paint/meters.js';
import { bold, c, widthOf, type Cell, type Ink, type Surface } from '../paint/model.js';
import { pillWords, type UpdateShown } from '../../core/update-check.js';
import type { HintItem, StatusLine } from '../status.js';
import { contextPercent, levelOf, type Level } from '../usage.js';
import { WHOLE } from '../../core/meter.js';
import { GLYPH } from '../../core/glyphs.js';
import { forWord } from '../../core/schema.js';

/** Which word of the bar the pointer is on: the dial, the hint (only one of the two is ever on the row at a time —
 *  `status.ts` allows one standing hint), and the gauge with the plan's word before it, which opens the card of what the
 *  agent has left (task row 115). */
export type BarItem = 'dial' | 'usage' | 'update' | HintItem;

/** The row, and where each of its words landed in the bar's own columns. The hit test reads the spans rather
 *  than measuring the row again, so a click cannot land on a word the frame drew somewhere else (E35's rule). */
export type ActionBar = { readonly cells: readonly Cell[]; readonly spans: readonly { readonly item: BarItem; readonly from: number; readonly to: number }[] };

/** **What the row gives up as it narrows, first to go first.** The four the brief names come first, in its own
 *  order: the hint, the model, the state's duration. After them the row keeps shedding — the fact
 *  after the state, the spend, the crew's counts, the gauge, a plan limit near its end, the state
 *  itself — and **the dial
 *  word is last**, because "what may this worker do without asking" is the one thing you must never guess.
 *  Past that only the dial's mark is left, and then the field itself is the limit. */
/** `calm`: a plan window with room left goes before the gauge; one near its end outlasts it. */
/** The dial's key (`shift+tab`, the design of 2026-10-22) is prose about a key, and goes first of all; the crew's counts
 *  go before the gauge, which opens the usage card and which the sidebar does not say. */
type Shed = 'keys' | 'hint' | 'day' | 'calm' | 'billed' | 'model' | 'duration' | 'next' | 'spend' | 'update' | 'gauge' | 'crew' | 'limit' | 'state' | 'word';
const LADDER: readonly Shed[] = ['keys', 'hint', 'billed', 'model', 'duration', 'next', 'day', 'spend', 'update', 'calm', 'crew', 'gauge', 'limit', 'state', 'word'];
/** News that waits for you — the cards behind a terminal whose keys you hold (`ui/breakpoint.ts`) — and the way out of
 *  that terminal are not standing hints: they go after everything but the dial's word, the state included, so the
 *  one key that matters there is the last a short bar gives up (2026-10-01). */
const WAITING_LADDER: readonly Shed[] = ['keys', 'billed', 'model', 'duration', 'next', 'day', 'spend', 'update', 'calm', 'crew', 'gauge', 'limit', 'state', 'hint', 'word'];
/** **Prose goes before facts; a mode does not** (the owner, 2026-10-16). A hint that says what Enter does right now is a
 *  mode, like the dial's word — the shell's `! shell` (Enter runs a command on this machine) and a rule's (Enter saves a
 *  rule), marked `last` in `status.ts` — so it is kept after the facts, with news that waits for you and the way out of
 *  a terminal you hold. Every other hint is prose and is the first thing the bar gives up, before any fact. */
const ladderOf = (s: StatusLine): readonly Shed[] => (s.hint.waits === true || s.hint.last === true ? WAITING_LADDER : LADDER);

/** Two columns between two groups of words: enough that they read as two things and not as one long one. */
const GAP = '  ';
/** Inside a group, the reference's own separator. */
const DOT = ' · ';
/** Six cells of line: a sixth of the window each. This row is a line of prose with a gauge in it, not an
 *  instrument panel — the live block above the composer is where eight cells of context belong (`cockpit-strip.ts`). */
const GAUGE_CELLS = 6;

/** The reference's dim step, which every plain word wears. */
const quiet = (text: string): Cell => c(inkOf('overlay1'), text);
/** The theme's one warm hue: the dial, the model, and what the window has used. */
const warm = (text: string): Cell => c(inkOf('accent'), text);
/** The branch (the owner, 2026-09-24: "branch name should be green"). */
const green = (text: string): Cell => c(inkOf('green'), text);
/** What the window has left: a step under the words, so the used part is what reads. */
const faint = (text: string): Cell => c(inkOf('overlay0'), text);
/** Shell mode's own ink (row 85): the hint wears what the composer's rules wear while a `!` line is typed. */
const shell = (text: string): Cell => c(inkOf('shell'), text);

/** The standing hint's ink: shell mode's, the warm hue for news that waits for you, else the quiet step. */
const hintInk = (h: StatusLine['hint']): ((text: string) => Cell) => (h.shell === true ? shell : h.waits === true ? warm : quiet);

/** One thing on the row: the cells it draws, what precedes it when something is already left of it, and the
 *  clickable word it is, where it is one. */
type Part = { readonly item: BarItem | null; readonly cells: readonly Cell[]; readonly sep: string };

const word = (text: string, sep: string, item: BarItem | null = null, ink: (text: string) => Cell = quiet): Part => ({ item, cells: [ink(text)], sep });

/** Words laid behind the reference's separator, each in its own ink; an empty one is not on the row. */
const dotted = (words: readonly Cell[]): readonly Cell[] => words.filter((w) => w.text !== '').flatMap((w, i) => (i === 0 ? [w] : [quiet(DOT), w]));

/** What the selected worker is doing — or, with nothing selected, the repo and its branch. */
const stateOf = (s: StatusLine, gone: ReadonlySet<Shed>): readonly Cell[] => {
  const head = gone.has('state') ? '' : s.subject.head;
  const duration = gone.has('duration') ? '' : s.subject.duration;
  const rest = dotted([green(gone.has('state') ? '' : s.subject.branch), quiet(gone.has('next') ? '' : s.subject.next)]);
  // The duration runs between frames where the worker runs (`status.ts clock`), in the bar's own ink.
  const said = duration !== '' && s.subject.clock !== undefined ? [...(head === '' ? [] : [quiet(`${head} `)]), { ...s.subject.clock, ink: quiet('').ink }] : [quiet([head, duration].filter((t) => t !== '').join(' '))];
  return said.every((cell) => cell.text === '') ? rest : rest.length === 0 ? said : [...said, quiet(DOT), ...rest];
};

/** The left group: the dial, then what the selected worker is doing, then the hint where there is one. */
const leftOf = (s: StatusLine, gone: ReadonlySet<Shed>): readonly Part[] => {
  const state = stateOf(s, gone);
  return [
    ...dialOf(s, gone),
    ...(state.length === 0 ? [] : [{ item: null, cells: state, sep: s.dial === undefined ? '' : GAP }]),
    ...(gone.has('hint') || s.hint.text === '' ? [] : [word(s.hint.text, GAP, s.hint.item, hintInk(s.hint))]),
  ];
};

/** The dial — none while you hold a terminal's keys, whose CLI has modes of its own — and the key that turns it, `▸▸
 *  full-auto · shift+tab` (the design, 2026-10-22; the reference CLIs' own footer): a press on either opens the dial. */
const dialOf = (s: StatusLine, gone: ReadonlySet<Shed>): readonly Part[] =>
  s.dial === undefined ? [] : [{ item: 'dial', cells: [warm(gone.has('word') ? s.dial.mark : `${s.dial.mark} ${s.dial.word}`)], sep: '' }, ...(gone.has('keys') || s.dial.key === undefined ? [] : [word(s.dial.key, DOT, 'dial')])];

/** `●2 working  ◉1 needs you` — the crew in the marks and inks its sidebar rows wear, each only where it is not nought. */
const crewOf = (s: StatusLine, gone: ReadonlySet<Shed>): readonly Part[] => {
  const crew = s.crew;
  if (crew === undefined || gone.has('crew')) return [];
  const said = [
    ...(crew.working === 0 ? [] : [[c(inkOf('yellow'), `${GLYPH.working}${String(crew.working)}`), quiet(' working')]]),
    ...(crew.asking === 0 ? [] : [[c(inkOf('red'), `${GLYPH.needsYou}${String(crew.asking)}`), quiet(' needs you')]]),
  ];
  return said.length === 0 ? [] : [{ item: null, cells: said.flatMap((cells, i) => (i === 0 ? cells : [quiet(GAP), ...cells])), sep: '' }];
};

/** `ctx ━━━━━━ 34%`: the tree's own share, lit off the meter every other gauge counts its cells with (R7), in the warm
 *  hue — yellow from three quarters and red from nine tenths, the card's own steps (`usage.ts levelOf`, task row 115). A
 *  window the vendor never named has no share, and the count stands alone: `ctx 24k`. With no count yet, as after a
 *  switch, the word alone stands, so the card always has something to open it by. The word stays short: spelled out,
 *  its four columns took the hint off a 120-column window, and the card it opens says `Context` in full. */
const gaugeOf = (s: StatusLine): readonly Cell[] => {
  if (s.ctx.share === null) return [quiet(['ctx', s.ctx.used].filter((t) => t !== '').join(' '))];
  const { lit, rest } = gaugeLine(s.ctx.share, GAUGE_CELLS);
  return [quiet('ctx '), LEVEL_INK[levelOf(s.ctx.share * WHOLE)](lit), faint(rest), quiet(` ${contextPercent(s.ctx.share)}`)].filter((cell) => cell.text !== '');
};

/** A share's ink by how full it is: the warm hue while there is room, then the warn and fail inks. */
const LEVEL_INK: Readonly<Record<Level, (text: string) => Cell>> = { ok: warm, warn: (text) => c('warn', text), fail: (text) => c('fail', text) };

/** The model — and, on your API key, the word that says so (task row 109), given up before the model itself. */
const modelWord = (s: StatusLine, gone: ReadonlySet<Shed>): string => {
  const billed = gone.has('billed') ? '' : (s.billed ?? '');
  return billed === '' ? s.model : `${s.model} · ${billed}`;
};

/** The right group: `opus-5.5 · ctx ━━━━━━ 46% · 24h $2.52/$20 · 5-hour 62%` — each only where it is known. All but the
 *  task's money open the card. */
const rightOf = (s: StatusLine, gone: ReadonlySet<Shed>): readonly Part[] => [
  ...crewOf(s, gone),
  ...(gone.has('model') || s.model === '' ? [] : [word(modelWord(s, gone), DOT, usageItem(s), warm)]),
  ...usageParts(s, gone),
  ...(gone.has('update') || s.update === undefined ? [] : [{ item: 'update' as const, cells: [pillOf(s.update)], sep: GAP }]),
];

/** **The update pill** (the owner, 2026-12-11: Ghostty's, "in the bottom right of the terminal nice looking"): a capsule
 *  at the row's very end — the accent's own ground where there is news for you, a quiet chip while it downloads and
 *  waits for its restart, the warning's where it failed. A press runs `/update`, or
 *  `/update agents` where it counts agent updates. */
const PILL: Readonly<Record<UpdateShown['kind'], { readonly mark: string; readonly ink: Ink; readonly surface: Surface; readonly loud?: true }>> = {
  out: { mark: GLYPH.take, ink: 'onaccent', surface: 'spot', loud: true },
  getting: { mark: '↓', ink: 't2', surface: 'chip' },
  restart: { mark: '↻', ink: 't2', surface: 'chip' },
  updated: { mark: GLYPH.ready, ink: 'onaccent', surface: 'spot', loud: true },
  failed: { mark: GLYPH.failed, ink: 'warn', surface: 'warn' },
  agents: { mark: GLYPH.take, ink: 't2', surface: 'chip' },
};
const pillOf = (u: UpdateShown): Cell => {
  const look = forWord(PILL, u.kind, PILL.agents);
  const cell: Cell = { ...c(look.ink, ` ${look.mark} ${pillWords(u)} `), surface: look.surface };
  return look.loud === true ? bold(cell) : cell;
};

/** **The bar on the screen's last row** keeps no ground: a terminal that paints its margin with the edge row's ground
 *  (the owner's Ghostty, `window-padding-color = extend`) drew the filled pill there stretched down into it, 2026-12-11.
 *  A capsule's words take its ground's colour instead. */
const BARE: Partial<Readonly<Record<Surface, Ink>>> = { spot: 'accent' };
const bare = (cell: Cell): Cell => {
  if (cell.surface === undefined) return cell;
  const { surface, ...rest } = cell;
  return { ...rest, ink: BARE[surface] ?? cell.ink };
};
export const edgeBar = (bar: ActionBar): ActionBar => ({ ...bar, cells: bar.cells.map(bare) });

/** A reading's ink: quiet while there is room, then the warn and fail inks. */
const readingInk = (level: Level): ((text: string) => Cell) => (level === 'ok' ? quiet : LEVEL_INK[level]);

/** The gauge, the money and the plan's fullest window: each opens the usage card but a task's own money. */
const usageParts = (s: StatusLine, gone: ReadonlySet<Shed>): readonly Part[] => {
  const item = usageItem(s);
  const reading = (r: StatusLine['limit']): readonly Part[] => (r === undefined ? [] : [word(r.text, DOT, item, readingInk(r.level))]);
  return [
    ...(gone.has('gauge') || (s.ctx.used === '' && item === null) ? [] : [{ item, cells: gaugeOf(s), sep: DOT }]),
    ...(gone.has('spend') || s.spend === '' ? [] : [word(s.spend, DOT)]),
    ...reading(gone.has('day') ? undefined : s.day),
    ...reading(gone.has(s.limit?.level === 'ok' ? 'calm' : 'limit') ? undefined : s.limit),
  ];
};

/** The gauge's words open the card where it has something on it. */
const usageItem = (s: StatusLine): BarItem | null => (s.usage === true ? 'usage' : null);

type Run = { readonly cells: readonly Cell[]; readonly spans: ActionBar['spans']; readonly width: number };

/** A group laid end to end, each part after the first behind its own separator. */
const runOf = (parts: readonly Part[]): Run => {
  const cells: Cell[] = [];
  const spans: ActionBar['spans'][number][] = [];
  let at = 0;
  for (const [i, part] of parts.entries()) {
    const sep = i === 0 ? '' : part.sep;
    if (sep !== '') {
      cells.push(quiet(sep));
      at += sep.length;
    }
    const w = cellsWide(part.cells);
    cells.push(...part.cells);
    if (part.item !== null) spans.push({ item: part.item, from: at, to: at + w });
    at += w;
  }
  return { cells, spans, width: at };
};

/** The row as it would be with these parts gone, and how wide it wants to be. The right group is flush right,
 *  with never less than a gap between the two — words from two groups touching read as one word. */
const laid = (s: StatusLine, gone: ReadonlySet<Shed>, room: number): { readonly bar: ActionBar; readonly wants: number } => {
  const l = runOf(leftOf(s, gone));
  const r = runOf(rightOf(s, gone));
  const wants = l.width + (r.width === 0 ? 0 : GAP.length + r.width);
  const pad = r.width === 0 ? [] : [quiet(' '.repeat(Math.max(GAP.length, room - l.width - r.width)))];
  // Cut to the work area's field and never wrapped: a bar that wraps is two bars. A span past the cut goes with
  // the cells it named, or the pointer would find a word that is not on screen.
  // The right group's words are clickable too (task row 115), in the columns the pad pushed them to.
  const from = l.width + cellsWide(pad);
  const spans = [...l.spans, ...r.spans.map((sp) => ({ ...sp, from: sp.from + from, to: sp.to + from }))];
  return { bar: { cells: between([...l.cells, ...pad, ...r.cells], 0, room), spans: spans.filter((sp) => sp.to <= room) }, wants };
};

/** The row cut to the room. It starts in the column `❯` does (the owner, 2026-10-01: "it should start from left"):
 *  the reference's two-column indent read as the line drifting right under a prompt flush with the edge. */
const cut = (bar: ActionBar, room: number): ActionBar => ({ cells: between(bar.cells, 0, room), spans: bar.spans.filter((span) => span.to <= room) });

/** The bar, and where each of its words landed. */
export const actionBar = (s: StatusLine, room: number): ActionBar => {
  const width = Math.max(0, room);
  const gone = new Set<Shed>();
  // The way out of a terminal you hold is given up after the state, so a short bar never loses the key that matters
  // there (it lost `ctrl+q to detach` first: the owner's 2026-10-01 screenshot; `ctrl+q briefy` since task row 64). Out of it, a standing offer is still
  // the first thing given up (P2): moved later, it cost the spend on every recorded screen.
  for (const step of ladderOf(s)) {
    const tried = laid(s, gone, width);
    if (tried.wants <= width) return cut(tried.bar, room);
    const [text, ...fewer] = step === 'hint' ? s.hint.fewer ?? [] : [];
    if (text !== undefined) return actionBar({ ...s, hint: { ...s.hint, text, fewer } }, room);
    if (step === 'hint' && kept(s)) return cut(narrowed(s, gone, width), room);
    gone.add(step);
  }
  return cut(laid(s, gone, width).bar, room);
};

/** A hint the bar never gives up whole: news that waits for you, or the way out of a terminal you hold. A hint wider
 *  than the bar was dropped with everything else, and the one line that said a room's CLI is not signed in — and the
 *  key that signs it in — never showed in an 80-column window with the sidebar open (2026-10-05). */
const kept = (s: StatusLine): boolean => s.hint.waits === true || s.hint.last === true;

/** The columns that hint wants, whole and then in its own fewer words; none where the bar would give it up. */
export const keptCols = (s: StatusLine): readonly number[] => (kept(s) ? [widthOf(s.hint.fewer?.at(-1) ?? s.hint.text), widthOf(s.hint.short ?? s.hint.text)] : []);

/** The bar with nothing left but that hint: in its own fewer words where it has them and they fit, else cut at a word
 *  with an ellipsis — the key it names comes first in every hint's short form, so it is the last thing left, and
 *  nothing is said where not even that fits. */
const narrowed = (s: StatusLine, gone: ReadonlySet<Shed>, room: number): ActionBar => {
  return laid({ ...s, hint: { ...s.hint, text: clipWhole(s.hint.short ?? s.hint.text, room) } }, gone, room).bar;
};
