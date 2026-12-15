// E77's one stand: a fake daemon, a booted client on a fake terminal, and the few readings every check makes
// of the frame it drew. Split out of `run.ts` at the 300-line cap (R6), and shared rather than repeated (R7) —
// two files of checks read the same boot, the same SGR reports and the same "what is at the top of this region".
import { runClient, type Client as App } from '../../engine/loop.js';
import { fakeTerm, type FakeTerm } from '../../engine/fake.js';
import type { Stamped } from '../../core/events.js';
import type { BoardRow, ScreenView } from '../../core/rpc.js';
import type { ReviewHunk } from '../../ui/review.js';
import type { Span } from '../../ui/markdown.js';
import { boardRow } from '../board-fixture.js';
import { fakeClient, type FakeClient } from '../frame-fixture.js';
import { sleep } from '../../core/time.js';
import { attachParams, screenResult, type CockpitSizes } from '../../core/rpc.js';
import { WORKER } from '../../core/budgets.js';
import { GLYPHS } from '../../ui/screens/parts.js';
import { sampleOf, write, type Sample } from '../kit.js';

/** Every case in the set, and room for one more before anyone has to remember to raise it. */
export const CASE_LIMIT = 89;
/** The widest case id, so the reasons line up in a column. */
export const ID_WIDTH = 24;

const COLS = 120;
export const ROWS = 40;
export const NS_PER_MS = 1_000_000;
export const DECIMALS = 2;
export const HALF = 2;
/** Enough conversation that the pane has something to scroll back through. */
const LINES = 120;
const EVERY_OTHER = 2;
/** Enough of each to overflow a half of the sidebar, so a wheel there has somewhere to go. */
const REPOS = 12;
const WORKERS = 12;
export const PRESSES = 40;

/** Which repo a call is about, read out of its params without asserting a shape onto them (R9) — through the
 *  daemon's own schema, so a fixture cannot drift into a shape the wire never carries. */
const repoIn = (params: unknown): string => {
  const shaped = attachParams.safeParse(params);
  return shaped.success ? (shaped.data.repo === '' ? shaped.data.cwd : shaped.data.repo) : '';
};

const repos = Array.from({ length: REPOS }, (_, i) => ({ repo: `/tmp/r${String(i)}`, name: `repo-${String(i)}`, attached: i === 0, tasks: 0, counts: {}, branch: 'main' }));

/** A worker's own terminal, as the daemon answers it: `SCROLLBACK` rows above the screen, each one saying which
 *  row it is, so a check can read *which* row is at the top of the pane and not merely that something moved.
 *
 *  §2 is the reason it exists: the wheel path was only ever exercised on the transcript pane, and a **vendor**
 *  pane has parts the transcript does not — its rows are the daemon's answer, its scrollback used to be dropped
 *  wholesale by `history()`, and nothing anchored it while the worker printed. */
/** A change with more hunks than any pane shows, so the diff has somewhere to scroll and its `n/m` moves. */
const HUNK_COUNT = 12;
const HUNK_LINES = 3;
const HUNKS: readonly ReviewHunk[] = Array.from({ length: HUNK_COUNT }, (_, i) => ({ index: i, file: `src/f${String(i)}.ts`, added: HUNK_LINES, removed: 0, at: i, lines: Array.from({ length: HUNK_LINES }, (_, n) => `+ line ${String(n)}`) }));

export const SCROLLBACK = WORKER.scrollbackRows;
const SCREEN_ROWS = 6;

/** A worker's screen as the daemon answers it. `grew` is how many rows have arrived since the first answer —
 *  each one both a row and one more retired off the top, which is what a worker printing looks like. `redrew`
 *  changes what the **grid** says without a single row leaving it, which is what a live region redrawing looks
 *  like: the same rows, painted again. §8 needs both, because the anchor must move for one and not the other. */
/** **The pane is at its cap**, which is the case the row count cannot see: past `WORKER.scrollbackRows` a worker
 *  still printing appends at the bottom and drops at the top, so `rows.length` does not move at all while
 *  `retired` does. A fixture under the cap would let either number anchor the view, and the check would gate
 *  nothing (R20 review). */
const rowsOf = (grew: number): number => Math.min(SCROLLBACK + grew, WORKER.scrollbackRows) + SCREEN_ROWS;

export const screenOf = (grew = 0, redrew = 0): ScreenView => {
  const held = rowsOf(grew);
  const from = SCROLLBACK + grew - Math.min(SCROLLBACK + grew, WORKER.scrollbackRows);
  return screenResult.parse({
    // The grid's rows are numbered by **content**, as the scrollback's are: a row that arrives pushes every row
    // above it one further from the live end, the grid's included, and a reading of "how far did the window
    // move" (`wheel.ts shiftOf`) has to see the grid rows move with the rest. Numbered by index they stood
    // still while the scrollback moved, and a window holding both agreed on no shift at all.
    rows: Array.from({ length: held }, (_, i) => [{ t: i < held - SCREEN_ROWS ? `line ${String(from + i)}` : `frame ${String(redrew)} row ${String(from + i)}`, fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, inverse: false, blink: false }]),
    size: { cols: COLS, rows: SCREEN_ROWS },
    cursor: { row: 0, col: 0, visible: false },
    last: '',
    // Every row that has **ever** left the top, cap or no cap: what the pane is anchored against (§8). A redraw
    // retires nothing, which is exactly why the row count could never have been the number to anchor against.
    retired: SCROLLBACK + grew,
  });
};

/** A daemon that answers the two calls the cockpit's first frame needs and counts every call it is asked. */
/** The daemon this eval drives against: the two calls the cockpit's first frame needs, a worker screen when the
 *  check asked for one, and a change for the diff pane. The socket itself is the shared fake (R7) — what is
 *  particular here is only what it answers. */
/** The answers that never change: the list, the board, a change for the diff pane — and a line filed as a task,
 *  answered the way the daemon answers it, the ack and the task it filed (row 41). */
const FIXED: Readonly<Record<string, unknown>> = {
  'repos.list': repos,
  'board.list': [],
  'turn.run': { text: '→ implement #57 · add a README', filed: ['57'] },
  'task.hunks': { checkout: '', hunks: HUNKS, findings: [] },
};
const daemonOf = (o: { readonly screen?: () => ScreenView | null } = {}): FakeClient => {
  let attached = repos[0]?.repo ?? '';
  return fakeClient((method, params) => {
    const wanted = repoIn(params);
    if (method === 'repo.attach' && wanted !== '') attached = wanted;
    // A switch has to land, or a click on a repo row changes nothing and the check would be measuring the
    // fixture rather than the pointer.
    if (method === 'repo.attach') return { repo: attached, candidate: 'f', adapters: ['raw-openai'], terminals: [] };
    if (method === 'task.screen') return o.screen?.() ?? null;
    return Object.hasOwn(FIXED, method) ? FIXED[method] : null;
  });
};

const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/** The conversation the client replays on connect — and a `turn.done` to close each turn, as a daemon's own replay
 *  has (`engine/attach.ts completed`): only its own end closes one. Without them the front is busy for ever and every
 *  command is *queued* rather than run, which is right and would have made this eval assert a queue while calling it
 *  a run. */
const tail = (): Stamped[] => [
  ...Array.from({ length: LINES }, (_, i): Stamped =>
    i % EVERY_OTHER === 0
      ? { type: 'turn.started', turnId: `t${String(i)}`, kind: 'chat', input: `line ${String(i)}`, seq: i, at: i }
      : { type: 'turn.delta', turnId: `t${String(i - 1)}`, text: `answer ${String(i)}\n`, seq: i, at: i },
  ),
  ...Array.from({ length: LINES / EVERY_OTHER }, (_, i): Stamped => ({ type: 'turn.done', turnId: `t${String(i * EVERY_OTHER)}`, usage: NO_USAGE, ttftMs: 1, totalMs: 1, seq: LINES + i, at: LINES + i })),
];

/** A crew, as the board the client boots with: enough workers to overflow the sidebar's second half. The first
 *  worker changed state last, so the crew's need order (newest first within a tier) keeps `w0` on the top row —
 *  the row `withCrew` opens and every check on a vendor pane names. */
const board = (): readonly BoardRow[] => Array.from({ length: WORKERS }, (_, i) => ({ ...boardRow(i, 'running'), at: WORKERS - i, updatedAt: WORKERS - i }));

/** The client, booted and settled: the repos the daemon answers with have landed, and Esc has let go of the
 *  worker a running board selects, so the pane is the supervisor's transcript — the region with something in it
 *  to scroll. */
export const SETTLE_MS = 30;
/** What the stand hands a check: the client, its terminal, every call the daemon was asked, and a way in for
 *  an event. */
export type Booted = { readonly app: App; readonly term: FakeTerm; readonly calls: string[]; readonly asked: { readonly method: string; readonly params: unknown }[]; readonly emit: (e: Stamped) => void };
/** What a boot can be given beside its crew: the worker screen the daemon answers with, and a wider terminal
 *  than the stand's own for a check about what the work area has room for. */
export type BootOptions = { readonly screen?: () => ScreenView | null; readonly cols?: number; /** The owner's own terminal height (T21's replay): the stand's forty otherwise. */ readonly rows?: number; /** The cockpit's edges as the daemon kept them for this folder (T20): what a client booted after a restart is handed. */ readonly sizes?: CockpitSizes; /** A terminal that takes OSC 22 pointer shapes (T20). */ readonly pointer?: boolean };
export const boot = async (o: BootOptions & { readonly crew: boolean } = { crew: false }): Promise<Booted> => {
  const term = fakeTerm({ cols: o.cols ?? COLS, rows: o.rows ?? ROWS });
  const { client, calls, asked, emit } = daemonOf(o.screen === undefined ? {} : { screen: o.screen });
  const app = runClient(
    { client, candidate: 'f', repo: '/tmp/r0', pending: [], fronts: null, board: o.crew ? board() : [], profile: 'auto-edits', adapters: ['raw-openai'], terminals: ['raw-openai'], tail: tail(), windowTokens: 1, ...(o.sizes === undefined ? {} : { sizes: o.sizes }), caps: { depth: 'truecolor', mouse: true, links: true, notify: false, reader: false, ascii: false, images: 'none', pointer: o.pointer === true, theme: 'clay' } },
    term,
  );
  // The repos the daemon answers with land on a microtask. The client opens on the Briefy tab and stays there
  // whatever its crew is doing (the owner, 2026-09-25) — the conversation, the region the wheel has something to
  // move; `withCrew` opens a worker the way you would.
  await sleep(SETTLE_MS);
  app.flush();
  return { app, term, calls, asked, emit };
};

/** An SGR mouse report, as a terminal sends it: one-based columns and rows. */
export const sgr = (button: number, col: number, row: number, end = 'M'): string => `[<${String(button)};${String(col + 1)};${String(row + 1)}${end}`;
export const WHEEL_UP = 64;
export const WHEEL_DOWN = 65;
export const LEFT_DOWN = 0;
/** `^A`, the cockpit's prefix, as the byte a terminal sends. */
export const PREFIX = String.fromCharCode(1);
/** The escape byte every other sequence opens with. */
export const ESCAPE = 27;

/** One row of the frame **with its colours**: what tells a focused pane from an unfocused one, and the chip
 *  with the keys from the chip beside it. Two panes showing the same transcript differ in exactly one thing —
 *  which border wears the accent — so a text-only comparison would call the click a no-op. */
export const paintedRow = (app: App, y: number): string =>
  (app.plan()[y]?.line ?? []).map((span) => `${span.text}/${span.color ?? ''}`).join('');

/** The colour a cell was painted, off the plan the frame was drawn from: what tells one ink from another where
 *  the glyph is the same (T15's `«`, T20's grips). */
export const colourAt = (app: App, at: Cell): string => spanAt(app, at)?.color ?? '';

/** The ground a cell was painted on: what tells the selected row from the rows beside it (E171). */
export const groundAt = (app: App, at: Cell): string => spanAt(app, at)?.bg ?? '';

type Cell = { readonly x: number; readonly y: number };
const spanAt = (app: App, at: Cell): Span | undefined => {
  let x = 0;
  for (const span of app.plan()[at.y]?.line ?? []) {
    if (at.x >= x && at.x < x + span.text.length) return span;
    x += span.text.length;
  }
  return undefined;
};

export const SIDEBAR = { from: 0, to: 25 };
/** ` + ` on the strip sits where the last chip ends — past the Briefy tab and the board's since 2026-09-24 — so it
 *  is found on the frame, never a fixed column. */
export const plusChip = (app: App): { readonly col: number; readonly row: number } => ({ col: (app.frame()[0] ?? '').indexOf('+', SIDEBAR.to + 1), row: 0 });
/** Inside the work pane's border and its column of air: the content, and nothing of the rule around it. */
/** The bar down a pane's inside edge, and the border and air around the content. */
const BAR_AND_EDGE = 5;
export const PANE = { from: 29, to: COLS - BAR_AND_EDGE };
/** A column inside a sidebar entry's own text, clear of its mark and of the edge. */
const IN_SIDEBAR_COLUMN = 5;
/** Where the sidebar's two halves are at forty rows, and a row inside each. */
export const IN_REPOS = 5;
/** A column well inside the work pane, clear of the sidebar and of either border. */
export const IN_PANE_COLUMN = 60;
export const IN_WORKERS = 30;
export const IN_PANE = 20;
/** A row inside the **dock's** conversation at forty rows: the dock is `DOCK_DEFAULT` tall at the foot of the
 *  work area, so its own top border is at 26 and its replies run from 28 to the composer's first row (P6). */
export const IN_DOCK = 30;
/** The first row that can hold content: the strip, the pane's top border, its blank. */
export const TOP_CONTENT_ROW = 2;
/** The dock's first content row: its top border, then the blank under it. */
export const TOP_DOCK_ROW = 28;
/** The first row of the workers half: its header, its blank, then the entry. */
const TOP_WORKER_ROW = 23;

export type Check = { readonly id: string; readonly what: string; readonly ok: boolean; readonly detail: string };

/** The middle and the worst of a set of timings. Two checks measure milliseconds — key echo and the wheel's own
 *  cost (§8) — and one reading of "how slow was it" is what R7 asks for. */
export const timing = (samples: readonly number[]): { readonly median: number; readonly worst: number } => {
  const sorted = [...samples].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / HALF)] ?? 0, worst: sorted.at(-1) ?? 0 };
};

/** A region only scrolls the way it has somewhere to go: a pane opens at its live end and reads *back*, a half
 *  of the sidebar opens at its top and reads *down*. Each is spun the way that moves, then the other way. */
export const REGIONS = [
  // **The dock, not a pane** (P6): the conversation is the docked supervisor's now, and a worker pane with no
  // worker on it has one line and nothing to scroll.
  { id: 'dock', col: IN_PANE_COLUMN, row: IN_DOCK, at: TOP_DOCK_ROW, region: PANE, first: WHEEL_UP, back: WHEEL_DOWN },
  { id: 'repos', col: IN_SIDEBAR_COLUMN, row: IN_REPOS, at: TOP_CONTENT_ROW, region: SIDEBAR, first: WHEEL_DOWN, back: WHEEL_UP },
  { id: 'workers', col: IN_SIDEBAR_COLUMN, row: IN_WORKERS, at: TOP_WORKER_ROW, region: SIDEBAR, first: WHEEL_DOWN, back: WHEEL_UP },
] as const;

/** What is at the top of a region: the first row of it with anything on it. A whole-region comparison would
 *  measure the spinner on a running board as well as the scroll. */
export const topOf = (app: App, o: { readonly from: number; readonly to: number }, at: number): string =>
  app.frame().slice(at).map((line) => line.slice(o.from, o.to).trim()).find((line) => line !== '') ?? '';

/** §3: the wheel scrolls **the region under the pointer**. Split the pane, leave the keys on the new one, and
 *  spin the wheel over the old one: the pane that moves is the one the pointer is on. */
/** A client booted with a chord already pressed: the prefix and its suffixes, in order. */
/** The work pane's own field with a diff pane open: a **vendor** pane has no column of air, so its content
 *  starts at the column after its border. Briefy's own rows — the composer, the action bar — keep the air, so
 *  they start one further in; a search inside this window finds both. */
export const WORK_PANE = { from: 27, to: 82 };

/** A booted client with a crew, settled: every check that needs the sidebar's crew, the diff pane or a card
 *  starts from exactly this, in four files (R7) — with a worker screen behind it where the check is about a
 *  **vendor** pane. */
/** The chat opened under a worker, as `^A -` opens it: a worker tab keeps it folded to its strip (2026-09-24), and a
 *  case about the dock — its rows, its grip, its kept height — reads the dock open. */
export const chatOpened = (stand: Booted): Booted => {
  stand.term.feed(PREFIX);
  stand.term.feed('-');
  stand.app.flush();
  return stand;
};

export const withCrew = async (o: BootOptions = {}): Promise<Booted> => {
  const stand = await boot({ crew: true, ...o });
  // A running crew no longer takes you off the Briefy tab by itself (2026-09-25): its first worker is opened as
  // you would open it, with a click on its row in the sidebar.
  stand.term.feed(sgr(LEFT_DOWN, IN_SIDEBAR_COLUMN, TOP_WORKER_ROW));
  stand.term.feed(sgr(LEFT_DOWN, IN_SIDEBAR_COLUMN, TOP_WORKER_ROW, 'm'));
  await sleep(SETTLE_MS);
  stand.app.flush();
  return stand;
};

/** The diff pane's field — inside its border and its column of air — and a column on a file row's own name,
 *  read off the rectangle the client itself drew the pane in (`regionAt`), so a stand of any size finds it. */
const diffFieldOf = (stand: Booted): { readonly from: number; readonly to: number; readonly on: number } => {
  const { cols } = stand.term.size();
  const rect = stand.app.regionAt(cols - DIFF_INSET, TOP_CONTENT_ROW)?.rect ?? { x: cols - DIFF_DEFAULT_WIDTH, w: DIFF_DEFAULT_WIDTH };
  return { from: rect.x + DIFF_INSET, to: rect.x + rect.w - DIFF_INSET, on: rect.x + Math.floor(rect.w / HALF) };
};
/** The border and its air: what the field starts past; and the pane's width at 120x40, for a frame with none. */
const DIFF_INSET = 2;
const DIFF_DEFAULT_WIDTH = 35;

/** Every file of the diff pane pressed open, **last first** so the rows above never move under the pointer:
 *  the pane is an accordion (the owner, 2026-09-16), and folded it holds no hunk to scroll to or to count. */
export const unfolded = (stand: Booted): Booted => {
  const field = diffFieldOf(stand);
  const rows = stand.app.frame().flatMap((line, y) => (line.slice(field.from, field.to).trimStart().startsWith(GLYPHS.fold) ? [y] : []));
  for (const y of rows.reverse()) {
    stand.term.feed(sgr(LEFT_DOWN, field.on, y));
    stand.term.feed(sgr(LEFT_DOWN, field.on, y, 'm'));
  }
  stand.app.flush();
  return stand;
};

/** `^A a` on a settled stand: the worker's terminal opened by hand, because a worker runs headless now (P1) —
 *  with no terminal open there is no vendor picture at all, the pane is Briefy's own rendering, and the client
 *  asks for a screen only for the worker you attached to. Every check on a vendor pane starts here, in three
 *  files (R7): one that did not attach would be scrolling Briefy's rows and calling them the vendor's. */
export const attached = async (stand: Booted): Promise<Booted> => {
  stand.term.feed(PREFIX);
  stand.term.feed('a');
  await sleep(SETTLE_MS);
  stand.app.flush();
  return stand;
};

/** A clock of events past the stand's own tail, so no event of a check's is one the client has already seen:
 *  each call stamps the next `seq`. E93 and E94 feed the stand this way (R7). */
export const stamper = (from: number): (() => { readonly seq: number; readonly at: number; readonly repo: string }) => {
  let seq = from;
  return () => {
    seq += 1;
    return { seq, at: Date.now(), repo: repos[0]?.repo ?? '' };
  };
};

/** Events into the stand, and a frame after them. */
export const feed = (stand: Booted, ...events: readonly Stamped[]): void => {
  for (const e of events) stand.emit(e);
  stand.app.flush();
};

/** A whole turn of the conversation, settled: the line you typed, the answer it drew, and the end that closes
 *  it. One owner (R7) — E94 reads a chip and a fold off one, E134 a long answer, and T62's trace test the rows
 *  it scrolls back through; three copies of the same three events is three grammars of the same turn. */
const turnSaid = (stamp: () => { readonly seq: number; readonly at: number; readonly repo: string }, turnId: string, o: { readonly input?: string; readonly text: string; readonly kind?: 'chat' | 'command' }): readonly Stamped[] => [
  { type: 'turn.started', turnId, kind: o.kind ?? 'chat', input: o.input ?? 'ask', ...stamp() },
  { type: 'turn.delta', turnId, text: o.text, ...stamp() },
  { type: 'turn.done', turnId, usage: NO_USAGE, ttftMs: 1, totalMs: 1, ...stamp() },
];

/** One turn said into a booted stand, with a frame after it. Its own sequence numbers start past every other
 *  stand's, so a shared turn never collides with a check's own events. */
const TURN_SEQ_FROM = 30_000;
const turnStamp = stamper(TURN_SEQ_FROM);
export const saidTo = async (stand: Booted, turnId: string, o: { readonly input?: string; readonly text: string }): Promise<void> => {
  feed(stand, ...turnSaid(turnStamp, turnId, o));
  await sleep(SETTLE_MS);
  stand.app.flush();
};

/** A command typed and the daemon's answer to it, with a frame after it and no wait: an outcome command (`/pause 3`)
 *  is answered in the corner alone (pass 4 §2), so its toast is the one place it is said — what a check on the
 *  toast's own clock needs, now that a line the conversation shows above the composer is never toasted twice
 *  (task row 62). */
export const answeredIn = (stand: Booted, o: { readonly input: string; readonly text: string }): void => {
  stand.term.feed(`${o.input}\r`);
  feed(stand, ...turnSaid(turnStamp, `answer-${o.input}`, { ...o, kind: 'command' }));
};

/** How long the answer a reader cannot see is: longer than the dock shows at the size it opens at, and longer
 *  than one page of it. */
export const LONG_ANSWER_LINES = 30;

/** A booted client whose last answer is `LONG_ANSWER_LINES` long, with the keys wherever the cockpit opens
 *  them: what the developer drive of 2026-09-21 had on screen when it pressed PgUp and nothing moved (T62).
 *  Shared by the eval that gates it and the test that replays the keys through the trace (R7). */
export const askedLong = async (): Promise<Booted> => {
  const stand = await boot({ crew: false });
  await saidTo(stand, 'models', { input: '/models', text: Array.from({ length: LONG_ANSWER_LINES }, (_, i) => `model-${String(i)}  ready`).join('\n') });
  return stand;
};

/** Keys into the stand at the pace a settle takes, with a frame after each: what a hand does, not a paste. */
export const typedKeys = async (stand: Booted, ...keys: readonly string[]): Promise<void> => {
  for (const key of keys) {
    stand.term.feed(key);
    await sleep(SETTLE_MS);
    stand.app.flush();
  }
};

/** The dock's own rows of the frame — the conversation, the composer and the bar under it — as **what it says**:
 *  the scrollbar's two glyphs step down when the region loses the keys (`barMark`), which is a fact about the
 *  focus and not about where the reader is (T62). */
const THUMB = /[▐▕]/gu;
export const dockLines = (stand: Booted): readonly string[] => stand.app.frame().slice(TOP_DOCK_ROW - 1).map((r) => r.trimEnd().replaceAll(THUMB, ''));


/** A press and its release at a cell, and a frame after them. */
export const click = (stand: Booted, x: number, y: number): void => {
  stand.term.feed(sgr(LEFT_DOWN, x, y));
  stand.term.feed(sgr(LEFT_DOWN, x, y, 'm'));
  stand.app.flush();
};

/** Every check on its own line, and how many were clean. */
export const reported = (checks: readonly Check[]): number => {
  for (const c of checks) write(`  ${c.ok ? 'ok ' : 'BAD'} ${c.id.padEnd(ID_WIDTH)} ${c.detail}`);
  return checks.filter((c) => c.ok).length;
};

/** The checks as one candidate's samples, for `allPass`: one sample per check, the metrics on each. */
export const samplesOf = <M extends Record<string, number>>(evalId: string, candidate: string, checks: readonly Check[], metrics: M): Sample<M>[] =>
  checks.map((c) => sampleOf({ evalId, candidate, caseId: c.id, ok: c.ok, metrics }));

/** `times` inputs into the stand, each timed from the byte in to the frame out: the median and the worst, as
 *  `timing` reads them. E93's hover and E94's echo measure this way (R7). */
export const timedInputs = (stand: Booted, times: number, input: (i: number) => string): { readonly median: number; readonly worst: number } => {
  const samples: number[] = [];
  for (let i = 0; i < times; i += 1) {
    const t0 = process.hrtime.bigint();
    stand.term.feed(input(i));
    stand.app.flush();
    samples.push(Number(process.hrtime.bigint() - t0) / NS_PER_MS);
  }
  return timing(samples);
};
