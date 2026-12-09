// The per-tool rows of a headless worker's pane (T18 row 2). The other CLIs draw one renderer per kind of tool —
// opencode's `InlineTool` and `BlockTool`, the Rust CLI's `exec_cell` with its five-line cap — and the pane drew
// one flat line for everything. Here a read is one line with its duration at the right, a command is a block
// with the lines it printed, a sub-agent's calls nest under its own row, and the call a card is waiting on
// says so in the warn ink. The conversation keeps its own flat `⏺` grammar (`chat.ts callRows`): this is
// reached only where a call carries a `tool`, which only a worker's live timeline sets.
//
// **A worker on your key reads like the agent CLI in a room** (the owner, 2026-10-13: "it should look like agent
// workers"). A room's pane is the CLI's own screen; a headless worker has none (the CLI's `--help`: `--json-schema`,
// `--input-format`, `--permission-prompt-tool` only work with `--print`), so this draws its grammar, read from the
// reference CLI's installed code (2026-10-13): `⏺ Bash(npm test)`, the dot saying how the call ended, then `⎿` with
// the first three lines and, for the rest, `+N ▸` — the CLI's `… +N lines (ctrl+o to expand)` with no words.
//
// Nothing here knows what a worker is: it takes a call and its state and lays out rows. The state itself —
// running, done, waiting, failed — is `live-worker.ts`'s reading of the stream (R7).
import { UI } from '../../core/budgets.js';
import { failureLines } from '../../core/check-words.js';
import type { TestRun } from '../../core/events.js';
import { cellsWide, clipLine, clipMiddle, clipWords } from '../paint/lay.js';
import { expandTabs, wrapPlain } from '../markdown.js';
import { bold, c, owned, p, row, type Cell, type Ink, type Row, type RowHit } from '../paint/model.js';
import type { Call } from './chat.js';
import { GLYPH } from '../../core/glyphs.js';
import { cutCells, GLYPHS, result, resultRows, RIGHT, tool } from './parts.js';
import type { Phrase } from '../doing-words.js';
import { boxOf, fallbackLine, type Picture } from '../images.js';
import type { ImageProtocol } from '../paint/image.js';
import { duration, shortClock, shortClockRunning } from '../paint/units.js';
import { movingClock, type Moment } from '../paint/moving.js';
import { wrapRuns } from './wrap.js';

export type ToolKind = 'inline' | 'block' | 'agent' | 'question';
export type ToolState = 'running' | 'done' | 'waiting' | 'failed';

/** What the pane knows of a call beyond the conversation's line: its kind, where it stands, how long it took,
 *  the last lines it gave back, how deep it nests, and whether a press has opened its lines. */
export type ToolRow = {
  /** The call in words, a phrase per part in the call's tense (`doing-words.ts workerCallPhrases`): each verb bold. */
  readonly said?: readonly Phrase[];
  readonly command?: string;
  readonly commandOpen?: boolean;
  readonly kind: ToolKind;
  readonly state: ToolState;
  readonly took?: string;
  readonly lines: readonly string[];
  readonly depth: number;
  readonly expanded: boolean;
  /** A picture the call gave back (row 9): drawn under the row where the terminal can, said where it cannot. */
  readonly picture?: Picture;
  /** How this terminal draws pictures, for the rows the picture takes. */
  readonly images?: ImageProtocol;
  /** The test run its whole output was (design 286 slice 9): drawn as counts and the tests that failed. */
  readonly tests?: TestRun;
  /** When a running call started, so the pane can tick its clock (design 286 slice 10). */
  readonly since?: number;
  /** It was started in the background (slice 10): the row opens on `⇣` while it runs. */
  readonly background?: boolean;
};

/** The row's ink by its state: the text step while it runs and once it is done — the CLI keeps a call's row in its
 *  text and dims what came back under it — the warn ink while a card waits on it, red when it failed (row 2). */
const STATE_INK: Readonly<Record<ToolState, Ink>> = { running: 't2', done: 't2', waiting: 'warn', failed: 'fail' };
/** **The dot is the outcome** (the design, 2026-10-22; the reference CLI's `yo`): it blinks in the working hue while the
 *  call runs (`stream-pane.ts lit`), and settles green done or red failed; warn while a card waits on it. */
const DOT_INK: Readonly<Record<ToolState, Ink>> = { running: 'busy', done: 'ok', waiting: 'warn', failed: 'fail' };
/** The name a call goes by: the CLI's own (its `userFacingName`s — an edit is `Update`, a grep or a glob `Search`). */
const NAMES: Readonly<Record<string, string>> = { read: 'Read', write: 'Write', edit: 'Update', bash: 'Bash', grep: 'Search', list: 'Search', fetch: 'Fetch', find: 'Web Search', agent: 'Task', mcp: 'MCP' };
const nameOf = (verb: string): string => NAMES[verb] ?? `${verb.slice(0, 1).toUpperCase()}${verb.slice(1)}`;
/** A nested call steps in by this much per level. */
const INDENT = 2;
/** The columns a result's continuation rows start at: under the first line's text, past `  ⎿  `. */
const UNDER = 5;
/** Two spaces between a fact and the duration after it. */
const GAP = 2;
/** The columns a running clock takes: `59m59s`. */
const RUNNING_CLOCK = 6;
/** A pane narrower than this draws a test run's counts without its duration, and wraps a failed test's name. */
const NARROW = 60;
/** A failed test's `✕ ` before its name, and the columns its why steps in under it. */
const MARK = 2;

/** A running call's clock, `   15s` to `59m59s`: one width, so the column of times down the right edge stays put as
 *  it ticks (design 286 slice 10). It runs, so it asks for the frame its next second is drawn in (task 496). */
export const runningClock = (ms: number, now: number): string => {
  shortClockRunning(ms, now);
  return shortClock(ms).padStart(RUNNING_CLOCK);
};
/** The same clock on a row's cell, drawn again between frames where motion is on (`paint/moving.ts`): the cell's ink and
 *  ground kept, its column kept as it ticks. */
export const runningClockCell = (cell: Cell, since: number, at: Moment): Cell => ({ ...cell, ...movingClock(cell.ink, { from: since, short: true, pad: RUNNING_CLOCK }, at) });

const inkOf = (t: ToolRow): Ink => STATE_INK[t.state];

/** The subject in the row's own ink: the count stays bold, the words take the state's step. */
const reinked = (cells: readonly Cell[], ink: Ink): readonly Cell[] => cells.map((cell) => ({ ...cell, ink }));

/** The fact column, then the duration after a gap — one right-aligned run, so a pane reads as one column of
 *  times down its right edge (opencode's inline tool, the reference's `Read(…) 0.4s`). */
const factWith = (fact: readonly Cell[], took: string | undefined): readonly Cell[] => {
  if (took === undefined) return fact;
  return fact.length === 0 ? [c('t4', took)] : [...fact, p(' '.repeat(GAP)), c('t4', took)];
};

const gutterOf = (t: ToolRow): readonly Cell[] => (t.depth === 0 ? [] : [p(' '.repeat(INDENT * t.depth))]);

/** The head row: the worker's plain description and command disclosure, or the tool's own name, with its
 *  duration at the right. A running sub-agent's row carries `spin`, so the pane can turn its glyph frame by frame
 *  without laying the timeline out again (`stream-pane.ts lit`); a running call carries `since`, and its clock ticks
 *  the same way. A call sent to the background opens on `⇣` while it runs (design 286 slice 10). */
const head = (call: Call, t: ToolRow, fact: readonly Cell[]): Row => {
  const ink = inkOf(t);
  const on = reinked(call.subject, ink).filter((cell) => cell.text !== '');
  const subject = t.said === undefined ? [bold(c(ink, nameOf(call.verb))), ...(on.length === 0 ? [] : [c(ink, '('), ...on, c(ink, ')')])] : [...phrased(t.said), ...(t.command === undefined ? [] : [c('t4', t.commandOpen === true ? ' ▾' : ' ▸')])];
  const glyph = t.background === true && t.state === 'running' ? { glyph: GLYPHS.background } : {};
  // An edit says itself in its counts and its hunk; how long the write took is no news (the design's `+18 −2`). A call a
  // card holds says so where its clock was.
  const took = t.state === 'waiting' ? HELD : call.edit === undefined ? t.took : undefined;
  return tool({ ink: DOT_INK[t.state], verb: '', subject, fact: factWith(fact, took), gutter: gutterOf(t), to: call.to ?? RIGHT, ...glyph });
};

/** `Ran tests · a.test.ts` — each verb bold and bright, what it is done to in the text step, parts apart by a dim dot. */
const phrased = (said: readonly Phrase[]): readonly Cell[] =>
  said.flatMap((ph, i) => [...(i === 0 ? [] : [c('t3', ' · ')]), bold(c('t1', ph.doing)), c('t2', ` ${ph.on}`)]);

/** Which lines a block shows until a press opens the rest: the first three, as the CLI does — or, for a failure, the
 *  lines that say what failed wherever in it they are (`check-words.ts failureLines`), and its last three where none
 *  does (task row 62) — and four rather than fold one away. A crash's last three were stack frames, and the
 *  `Error [ERR_MODULE_NOT_FOUND]: Cannot find module …` above them stayed behind the fold (2026-11-27). `said`: the
 *  lines were picked out of the middle, so the fold row follows them. */
const shown = (t: ToolRow): { readonly lines: readonly string[]; readonly hidden: number; readonly said?: true } => {
  if (t.expanded || t.lines.length <= UI.toolLines + 1) return { lines: t.lines, hidden: 0 };
  if (t.state !== 'failed') return { lines: t.lines.slice(0, UI.toolLines), hidden: t.lines.length - UI.toolLines };
  const red = new Set(failureLines(t.lines.join('\n')));
  const why = t.lines.filter((line) => red.has(line.trim())).slice(0, UI.toolLines);
  return why.length === 0 ? { lines: t.lines.slice(-UI.toolLines), hidden: t.lines.length - UI.toolLines } : { lines: why, hidden: t.lines.length - why.length, said: true };
};

/** A line of output under the call: the first on the `⎿`, the rest aligned under it, each cut to the row the
 *  way a result row is (`lay.ts clipLine`): a long path in its middle first, and a failed call's lines keep their
 *  end, where an error says why — they wear the muted step, so the cut is told it is a failure (task row 62). */
const lineRow = (raw: string, i: number, o: { readonly ink: Ink; readonly gutter: readonly Cell[]; readonly to: number; readonly failed: boolean }): Row => {
  const room = Math.max(0, o.to - cellsWide(o.gutter) - UNDER);
  // A tab is no cell: drawn raw it vanished, and `cat -n` read `11}` (2026-09-24 drive).
  const text = clipLine(expandTabs(raw), room, { failed: o.failed });
  if (i === 0) return row('base', [...o.gutter, ...result([c(o.ink, text)], [], o.to - cellsWide(o.gutter)).cells]);
  return row('base', [...o.gutter, p(' '.repeat(UNDER)), c(o.ink, text)]);
};

/** `… +12 lines · ctrl+o` — the cut names what it holds back and the key that shows it (`parts.ts cutCells`): under the
 *  lines it holds back after them, and over a failure's, which are its last. A press on it opens them too. */
const moreRow = (hidden: number, o: { readonly gutter: readonly Cell[]; readonly to: number; readonly first: boolean }): Row =>
  row('base', [...o.gutter, ...(o.first ? result(cutCells(hidden), [], o.to - cellsWide(o.gutter)).cells : [p(' '.repeat(UNDER)), ...cutCells(hidden)])]);

/** Whether a call draws lines rather than the conversation's one result line: a block always, a failed call
 *  where its error ran to more than one line. */
const drawsLines = (t: ToolRow): boolean => t.kind === 'block' || (t.state === 'failed' && t.lines.length > 1);

/** `✓ 12 passed · 0.9s`, or `✕ 2 failed · 25 passed · 5.6s` — a test run's counts on the `⎿` (the design, 2026-10-22):
 *  what failed first and in red, and no duration where the runner said none or the pane is narrow. */
const countCells = (run: TestRun, o: { readonly narrow: boolean }): readonly Cell[] => [
  ...(run.failed === 0 ? [c('ok', `${GLYPHS.check} ${String(run.passed)} passed`)] : [c('fail', `${GLYPHS.cross} ${String(run.failed)} failed`), c('t3', ` · ${String(run.passed)} passed`)]),
  ...(run.ms === undefined || o.narrow ? [] : [c('t3', ` · ${duration(run.ms)}`)]),
];

/** A failed test, open: `✕ file > suite > name` under the counts — cut in its middle, or wrapped where the pane is
 *  narrow — and its first assertion line under the name, dim. */
const failureRows = (f: TestRun['failures'][number], o: { readonly gutter: readonly Cell[]; readonly to: number; readonly narrow: boolean }): readonly Row[] => {
  const lead = [...o.gutter, p(' '.repeat(UNDER))];
  const room = Math.max(1, o.to - cellsWide(lead) - MARK);
  const names = o.narrow ? wrapRuns([c('t3', f.name)], room) : [[c('t3', clipMiddle(f.name, room))]];
  const named = names.map((cells, i) => row('base', [...lead, i === 0 ? c('fail', `${GLYPHS.cross} `) : p(' '.repeat(MARK)), ...cells.map((cell) => ({ ...cell, ink: 'fail' as const }))]));
  return f.why === '' ? named : [...named, row('base', [...lead, p(' '.repeat(MARK)), c('t2', clipWords(f.why, room))])];
};

/** **A test run reads as counts and the tests that failed** (design 286 slice 9): the count row, each failed test
 *  open with why, the failed ones it could not name as `✕ +4` — past the eight it is handed, or a file that failed
 *  to load (review 377) — and what the run printed behind `+20 ▸`, a press's count of the kept lines it opens, as
 *  everywhere else in the pane: the count row already says how many passed. `✕ +4` wears no `▸` and stays open: the
 *  press opens the call's kept lines, which need not name them (review of task 371). */
const runRows = (run: TestRun, t: ToolRow, o: { readonly to: number; readonly hit: RowHit | null }): readonly Row[] => {
  const gutter = gutterOf(t);
  const narrow = o.to < NARROW;
  const unnamed = run.failed - run.failures.length;
  const top = [
    row('base', [...gutter, ...result(countCells(run, { narrow }), [], o.to - cellsWide(gutter)).cells]),
    ...run.failures.flatMap((f) => failureRows(f, { gutter, to: o.to, narrow })),
    ...(unnamed <= 0 ? [] : [row('base', [...gutter, p(' '.repeat(UNDER)), c('fail', `${GLYPHS.cross} `), c('t4', `+${String(unnamed)}`)])]),
  ];
  const failed = t.state === 'failed';
  if (t.expanded) return [...top, ...t.lines.map((text, i) => lineRow(text, i + 1, { ink: failed ? 't3' : 't4', gutter, to: o.to, failed }))];
  const more = t.lines.length === 0 ? [] : [moreRow(t.lines.length, { gutter, to: o.to, first: false })];
  return [...top, ...more.map((r) => (o.hit === null ? r : owned(r, o.hit)))];
};

/** The one line the conversation would draw under a call — none for an edit that landed, which says itself in its
 *  counts and its hunk: the tool's own `The file /Users/…/slot-… has been updated` said a path nobody reads (the
 *  owner's screen, 2026-10-22). A failed edit keeps its error. */
const resultRow = (call: Call, t: ToolRow, gutter: readonly Cell[], to: number): readonly Row[] => {
  if (call.result === undefined || (call.edit !== undefined && t.state !== 'failed')) return [];
  // **A failure's reason is said whole**, wrapped to the pane: cut to one row, a refusal read `…hook error: forbidden by
  // rule: discount.js is disallowe…` and never said why (seen live 2026-11-27).
  if (t.state === 'failed') return resultRows(call.result, call.resultRight ?? [], to - cellsWide(gutter)).map((r) => row('base', [...gutter, ...r.cells]));
  return [row('base', [...gutter, ...result(call.result, call.resultRight ?? [], to - cellsWide(gutter)).cells])];
};

/** The lines a call shows under its row: a block's first lines, a failed call's error, or the one line the
 *  conversation would draw — nothing when a press shut it. Lines keep the muted step: the row above them is
 *  what wears the state. The `+N ▸` foot is the block's own target, because it stands for the lines a press opens. */
const linesUnder = (call: Call, t: ToolRow, o: { readonly to: number; readonly hit: RowHit | null }): readonly Row[] => {
  const gutter = gutterOf(t);
  const lines = drawsLines(t) ? shown(t) : { lines: [], hidden: 0 };
  if (t.state === 'waiting' && lines.lines.length === 0) return [row('base', [...gutter, ...result([c('t3', 'waiting for your answer')], [], o.to - cellsWide(gutter)).cells])];
  if (lines.lines.length === 0) return resultRow(call, t, gutter, o.to);
  const ink: Ink = 't3';
  const hit = o.hit;
  const failed = t.state === 'failed';
  // A failure's last lines: the fold row goes over them, on the `⎿`, where the lines it holds back were. The lines
  // that say what failed lead instead, and the fold follows them.
  const over = failed && lines.hidden > 0 && lines.said !== true;
  const more = (lines.hidden === 0 ? [] : [moreRow(lines.hidden, { gutter, to: o.to, first: over })]).map((r) => (hit === null ? r : owned(r, hit)));
  const drawn = lines.lines.map((text, i) => lineRow(text, over ? i + 1 : i, { ink, gutter, to: o.to, failed }));
  return over ? [...more, ...drawn] : [...drawn, ...more];
};

/** …or, where its output was a test run, that run (slice 9); what else it printed draws as it always did. */
const under = (call: Call, t: ToolRow, o: { readonly to: number; readonly hit: RowHit | null }): readonly Row[] => {
  const gutter = [...gutterOf(t), p(' '.repeat(UNDER))];
  const command = t.command === undefined || t.commandOpen !== true ? [] : wrapPlain(t.command, Math.max(1, o.to - cellsWide(gutter))).map((line) => row('base', [...gutter, c('t3', line)]));
  const output = call.folded === true ? (t.command === undefined ? [] : [moreRow(Math.max(1, t.lines.length), { gutter: gutterOf(t), to: o.to, first: true })]) : t.tests !== undefined && drawsLines(t) ? runRows(t.tests, t, o) : linesUnder(call, t, o);
  // The header opens the command; the output keeps its own three-state fold, even when all its lines are shut.
  return [...command, ...output.map((r) => (t.command === undefined || o.hit === null ? r : owned(r, o.hit)))];
};

/** What a press on the call does (slice #2, grown by row 2). Three states where a block holds lines back —
 *  its first three, all of them, none — and two everywhere else — shown, shut. `open` is what was drawn; `next`
 *  is what the press sets, `null` being the default again (the three lines). A shut edit reopens as open, not
 *  as the default: the default for an edit that is no longer the latest is folded, and a press that changed
 *  nothing is a press that lied. A call with nothing under it has no fold. */
/** Whether anything is drawn under the row right now: lines, the one result line, or the edit's hunk. */
const showing = (call: Call, t: ToolRow): boolean => call.folded !== true && ((drawsLines(t) && t.lines.length > 0) || call.result !== undefined || call.edit?.open === true);

/** Whether the call has a fold at all: something under it, or something a press could put there. */
const foldable = (call: Call, t: ToolRow): boolean => showing(call, t) || call.folded === true || call.edit !== undefined;

const foldOf = (call: Call, t: ToolRow): { readonly open: boolean; readonly next: boolean | null } | null => {
  if (!foldable(call, t)) return null;
  // A test run always holds its lines back: its counts stand where they were (slice 9).
  const more = drawsLines(t) && t.lines.length > (t.tests === undefined ? UI.toolLines + 1 : 0);
  if (t.expanded) return { open: true, next: false };
  if (!showing(call, t)) return { open: false, next: more ? null : true };
  return { open: true, next: more };
};

/** The head row's hit: every call with an id is a row the pointer can rest on (row 4: the lift, the why) — the
 *  fold where there is one, `next: null` where there is nothing to fold so a press sets nothing — and the
 *  sub-agent's spinner while it runs. A call with no id, or a note, has no hit. */
const hitOf = (call: Call, t: ToolRow): RowHit | null => {
  if (call.id === undefined) return null;
  const fold = foldOf(call, t);
  return { kind: 'call', id: call.id, open: fold?.open ?? false, next: fold?.next ?? null, ...motionOf(call, t) };
};

/** What moves on a running call's row: a sub-agent's glyph turns, any other's dot blinks; its clock ticks — never an
 *  edit's, whose row ends on its counts. */
const motionOf = (call: Call, t: ToolRow): Pick<Extract<RowHit, { kind: 'call' }>, 'spin' | 'blink' | 'since'> => {
  if (t.state !== 'running') return {};
  const turning = t.kind === 'agent' ? { spin: true as const } : { blink: true as const };
  return t.since === undefined || call.edit !== undefined ? turning : { ...turning, since: t.since };
};

/** **The question a worker is holding on**, as the last row of its pane (the design, 2026-10-22): the needs-you glyph,
 *  `Waiting on you` bold, the question, and the key that answers it at the right — the card has the choices, and the
 *  pane never draws a modal. */
export const questionRows = (o: { readonly text: string; readonly to: number }): readonly Row[] => [
  tool({ ink: 'fail', verb: '', subject: [bold(c('t1', 'Waiting on you')), c('t2', ` · ${o.text}`)], fact: [c('accent', ANSWER)], to: o.to, glyph: GLYPH.needsYou }),
];
const ANSWER = '⏎ answer';
/** Where a held call's clock was. */
const HELD = 'held';

/** The rows a picture takes under its call (row 9): where the terminal draws pictures, a box of blank rows with
 *  the placement on the first — the painter draws the PNG over them once the text is on screen — and where it
 *  does not, one line that says the picture's size. Folded away with the call's lines. Every row of the box wears
 *  the picture's hit over the picture's own columns, so a press on it opens the PNG and one beside it is a press
 *  on a blank row, as before (the owner, 2026-10-28: "click the image and see it in preview"). */
const pictureRows = (t: ToolRow, o: { readonly to: number; readonly folded: boolean }): readonly Row[] => {
  const p = t.picture;
  if (p === undefined || o.folded) return [];
  const gutter = gutterOf(t);
  const column = cellsWide(gutter) + UNDER;
  if (t.images === undefined || t.images === 'none') return [row('base', [...gutter, ...result([c('t4', fallbackLine(p))], [], o.to - cellsWide(gutter)).cells])];
  const box = boxOf(p, Math.max(1, o.to - column));
  const hit: RowHit = { kind: 'picture', png: p.png, span: { from: column, to: column + box.cols } };
  const first: Row = { ...owned(row('base', [...gutter, p_(UNDER)]), hit), picture: { png: p.png, cols: box.cols, rows: box.rows, column } };
  return [first, ...Array.from({ length: box.rows - 1 }, () => owned(row('base', [p_(1)]), hit))];
};
const p_ = (n: number): Cell => p(' '.repeat(n));

/** A call with its tool rows: the head, then what it gave back, then its picture, as the pane draws them. The
 *  edit's hunk is the caller's to add after these (`chat.ts callRows`), so one owner draws every hunk on every
 *  surface (R7). */
export const toolRows = (call: Call, t: ToolRow, fact: readonly Cell[]): readonly Row[] => {
  const hit = hitOf(call, t);
  const headerHit = hit === null || t.command === undefined ? hit : { ...hit, disclosure: true as const, open: t.commandOpen === true, next: t.commandOpen !== true };
  const top = head(call, t, fact);
  return [headerHit === null ? top : owned(top, headerHit), ...under(call, t, { to: call.to ?? RIGHT, hit }), ...pictureRows(t, { to: call.to ?? RIGHT, folded: call.folded === true })];
};
