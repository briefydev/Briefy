// E77 — the two regions the gate never actually exercised (§2, §3): a **vendor** pane, whose rows are the
// daemon's answer rather than the transcript's, and the diff pane, which is a document and not a terminal.
//
// The transcript pane passed every wheel check while the owner's own pane did not move at all. The parts the
// transcript does not have are what was broken: a worker's scrollback was dropped wholesale by `history()`
// whenever a row's width was not the grid's, nothing anchored a pane while the worker printed, and every
// report moved a whole notch, so a trackpad flick jumped in multiples of three.
import { attached, boot, chatOpened, ESCAPE, IN_PANE, SCROLLBACK, IN_PANE_COLUMN, LEFT_DOWN, plusChip, PREFIX, ROWS, screenOf, SETTLE_MS, sgr, timing, TOP_CONTENT_ROW, TOP_DOCK_ROW, topOf, unfolded, WHEEL_DOWN, WHEEL_UP, withCrew, WORK_PANE, type Booted, type Check } from './stand.js';
import { sleep } from '../../core/time.js';
import { asStamped } from '../../core/events.js';
import { UI, WORKER } from '../../core/budgets.js';


/** §2: the wheel path the gate never exercised — a **vendor** pane, whose rows are the daemon's answer rather
 *  than the transcript's. Three things: one notch moves the top row, a burst of five inside a frame moves five
 *  rows and not five notches, and a wheel spun past the top stops at the oldest row it has.
 *
 *  **The anchoring is not asserted here**, and saying so is better than a check that cannot fail: through the
 *  frame it needs rows to arrive *while* the pane is scrolled back, and this stand could not be made to deliver
 *  them — the check passed with `anchorPanes` deleted, which makes it no gate at all (R20 review). The rule is
 *  gated where it can be made to fail: `ui/cockpit-scroll.test.ts` on `anchoredBack` and `anchorPanes`. */
const BURST = 5;
const BURST_MOVES = 5;

/** A flick: five reports with nothing between them, which is what a trackpad sends. Two checks spin one (R7). */
const flick = (term: { readonly feed: (bytes: string) => void }, app: { readonly flush: () => void }): void => {
  for (let i = 0; i < BURST; i += 1) term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_PANE));
  app.flush();
};
/** A booted client with a crew and a worker screen behind the pane: what the checks that need a **vendor** pane
 *  all start from (R7) — `attached` opens the worker's terminal (`stand.ts attached`), without which the pane is
 *  Briefy's own rendering and there is no vendor scrollback to scroll. */
const onWorker = async (o: { readonly grew?: number; readonly attached?: boolean; readonly cols?: number } = {}): Promise<Booted> => {
  const stand = await withCrew({ screen: () => screenOf(o.grew ?? 0), ...(o.cols === undefined ? {} : { cols: o.cols }) });
  return o.attached === true ? attached(stand) : stand;
};

export const vendorWheelChecks = async (): Promise<readonly Check[]> => {
  const { app, term } = await onWorker({ attached: true });
  const top = (): string => topOf(app, WORK_PANE, TOP_CONTENT_ROW);
  const before = top();
  term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_PANE));
  app.flush();
  const oneNotch = top();
  flick(term, app);
  const flicked = top();
  // The wheel stops where the scrollback stops, rather than walking off the top of it.
  for (let i = 0; i < SCROLLBACK; i += 1) term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_PANE));
  app.flush();
  const oldest = top();
  app.quit();
  const rowOf = (line: string): number => Number(/line (\d+)/u.exec(line)?.[1] ?? '-1');
  return [
    { id: 'e77-vendor-wheel', what: 'the wheel over a worker’s own pane scrolls its scrollback', ok: oneNotch !== before && rowOf(oneNotch) >= 0, detail: `${before} → ${oneNotch}` },
    { id: 'e77-vendor-flick', what: 'a burst of five reports inside one frame moves five rows, not five notches', ok: rowOf(oneNotch) - rowOf(flicked) === BURST_MOVES, detail: `${oneNotch} → ${flicked}, wanted ${String(BURST_MOVES)} rows` },
    { id: 'e77-vendor-top', what: 'a wheel spun past the top stops at the oldest row it has, and draws it', ok: rowOf(oldest) === 0, detail: `${flicked} → ${oldest}` },
  ];
};

/** §3: the diff pane, which is a document — the wheel moves its top row, PageDown with the keys on it moves a
 *  page, its `n/m` follows the window, and picking another worker opens the new change at its summary. */
const DIFF_COLUMN = 100;
/** The diff pane's own field: inside its border and its column of air, and short of the bar it draws. */
const DIFF_PANE_FIELD = { from: 85, to: 118 };
/** The pane's top border, where its `n/m` is right-aligned. Row 0 is the tab strip. */
const DIFF_TITLE_ROW = 1;
const PAGE_DOWN = `${String.fromCharCode(ESCAPE)}[6~`;
const TAB = '\t';
export const diffChecks = async (): Promise<readonly Check[]> => {
  const { app, term } = unfolded(await withCrew());
  const counter = (): string => /\d+\/\d+/u.exec(app.frame()[DIFF_TITLE_ROW]?.slice(DIFF_PANE_FIELD.from) ?? '')?.[0] ?? '';
  /** The hunk heads actually drawn in the pane's window: what the counter has to say, wherever it is scrolled. */
  const heads = (): number => app.frame().filter((line) => /f\d+\.ts:\d+/u.test(line.slice(DIFF_PANE_FIELD.from, DIFF_PANE_FIELD.to))).length;
  const head = (): string => topOf(app, DIFF_PANE_FIELD, TOP_CONTENT_ROW);
  const read = (): string => `${counter()} for ${String(heads())} heads drawn`;
  const before = head();
  const readings = [read()];
  term.feed(sgr(WHEEL_DOWN, DIFF_COLUMN, IN_PANE));
  app.flush();
  const wheeled = head();
  readings.push(read());
  // One Tab reaches the diff — the order is the work panes, then the dock the keys open in, then the diff, then
  // round (P6, T62 row 1) — and PageDown then moves a page of that pane rather than the flat ten rows it used to.
  term.feed(TAB);
  term.feed(PAGE_DOWN);
  app.flush();
  const paged = head();
  readings.push(read());
  app.quit();
  const counted = readings.every((r) => /^(\d+)\/12 for \1 heads drawn$/u.test(r));
  return [
    { id: 'e77-diff-wheel', what: 'the wheel over the diff pane moves its top row', ok: wheeled !== before, detail: `${before} → ${wheeled}` },
    { id: 'e77-diff-page', what: 'PageDown with the diff focused moves a page, not ten rows', ok: paged !== wheeled, detail: `${wheeled} → ${paged}` },
    { id: 'e77-diff-counter', what: 'the n/m counter is the hunk heads in the window, at the top, wheeled and paged', ok: counted && readings.some((r) => !r.startsWith('0/')), detail: readings.join(' → ') },
  ];
};

/** §1, §2, P2, P6: the action bar is a **status line**, and its words still act. The row is the **dock's** last
 *  inner row — under the one composer, inside the dock's own box, and outside every pane — so it is one row up
 *  from the bottom of the screen now. The column a click lands on comes off the row the frame drew, which is the
 *  same reading `cockpit-hit.ts` makes, so a check that passes here is a click on the word a person can see. */
const BAR_BACK = 2;
/** The dial word the boot's own profile draws. `boot` opens on `auto-edits`, and asserting the word rather
 *  than a fixed one is what makes this a check of the bar and not of the fixture. */
const DIAL_WORD = 'auto-edits';
/** A work area wide enough to carry the standing hint. At the stand's own 120 columns with the diff pane open
 *  the field is 55, and the hint is the **first** thing the row sheds (P2) — so a check that clicked it there
 *  would be asserting that the shedding is broken. Both facts are worth a check, and these are the two. */
const HINT_COLS = 220;
const barRow = (app: { readonly frame: () => readonly string[] }): string => app.frame().at(-BAR_BACK) ?? '';

/** One click on a word of the bar, in the column the row actually drew it in. */
const clickWord = (stand: Awaited<ReturnType<typeof boot>>, word: string): void => {
  const col = barRow(stand.app).indexOf(word);
  stand.term.feed(sgr(LEFT_DOWN, col, ROWS - BAR_BACK));
  stand.term.feed(sgr(LEFT_DOWN, col, ROWS - BAR_BACK, 'm'));
  stand.app.flush();
};

export const barChecks = async (): Promise<readonly Check[]> => {
  const stand = await onWorker();
  // What task #1's vendor said of its context and window (R23): the gauge draws nothing somebody did not say.
  stand.emit({ type: 'worker.usage', taskId: '1', workerId: 'w0', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 34_000, costUsd: 0, model: null, window: 200_000, seq: 1_000, at: 1_000 });
  stand.app.flush();
  const drawn = barRow(stand.app).slice(WORK_PANE.from, WORK_PANE.to);
  clickWord(stand, DIAL_WORD);
  const dialOpen = stand.app.frame().join('\n').includes('how much a worker may do');
  stand.app.quit();
  // Even with room for it, no standing hint offers the attach key (slice 6a, design #286: the keys are `?`'s
  // overlay) — and `ctrl+a a` attaches exactly as it did when the bar said so.
  const wide = await onWorker({ cols: HINT_COLS });
  const unsaid = !barRow(wide.app).includes('attach');
  const before = wide.calls.length;
  await attached(wide);
  // Attached, the client asks the daemon for the worker's terminal — and the bar names no way out of it either: that
  // chord is the overlay's too.
  const attachedBar = (): string => wide.app.frame().slice(-BAR_BACK).join('\n');
  const detached = wide.calls.slice(before).includes('task.attach') && !attachedBar().includes('ctrl+q');
  wide.app.quit();
  return [
    // The state and the gauge, not a key table — and **no chord written with a caret**, which is the one thing
    // the owner named outright.
    { id: 'e77-bar-drawn', what: 'the action bar is the strip’s last row and says the state, not the keys', ok: drawn.includes(DIAL_WORD) && drawn.includes('#1 working') && drawn.includes('ctx ━') && drawn.includes('17%') && !drawn.includes('^'), detail: drawn.trim() },
    { id: 'e77-bar-attach', what: 'no standing attach hint at any width, and ctrl+a a still attaches', ok: !drawn.includes('attach') && unsaid && detached, detail: detached ? 'unsaid at 55 and 220 columns · ctrl+a a attached' : attachedBar().trim() },
    { id: 'e77-bar-dial', what: 'a click on the dial word opens the dial', ok: dialOpen, detail: dialOpen ? 'the dial opened' : 'nothing opened' },
  ];
};

/** §8: **what one notch of the wheel costs.** Every report rebuilt the whole frame, `vendorCells` mapped over a
 *  worker's four hundred scrollback rows plus its grid, and nothing anywhere measured it — the owner's report
 *  was "scrolling gets stuck frequently", and cost per notch was one of the three suspects. The paint is
 *  memoised per screen now, so a scroll re-plans the window and never repaints the rows; this is the number.
 *
 *  Measured the way key echo is: from the byte arriving to the bytes going out for it, on a pane holding a full
 *  `WORKER.scrollbackRows` of scrollback plus a grid. */
const NOTCHES = 20;
const HALF = 2;
const NS_PER_MS = 1_000_000;
const DECIMALS = 2;
export const wheelCostChecks = async (): Promise<readonly Check[]> => {
  const { app, term } = await onWorker({ grew: WORKER.scrollbackRows + GRID - SCROLLBACK - SCREEN, attached: true });
  const samples: number[] = [];
  for (let i = 0; i < NOTCHES; i += 1) {
    const t0 = process.hrtime.bigint();
    term.feed(sgr(i % HALF === 0 ? WHEEL_UP : WHEEL_DOWN, IN_PANE_COLUMN, IN_PANE));
    app.flush();
    samples.push(Number(process.hrtime.bigint() - t0) / NS_PER_MS);
  }
  app.quit();
  const { median, worst } = timing(samples);
  return [
    { id: 'e77-wheel-cost', what: 'one notch on a pane holding a full scrollback plans and paints inside one frame', ok: median <= UI.diffPaneFrameMs, detail: `median ${median.toFixed(DECIMALS)} ms, worst ${worst.toFixed(DECIMALS)} ms, budget ${String(UI.diffPaneFrameMs)} ms · ${String(WORKER.scrollbackRows + GRID)} rows` },
  ];
};

/** The fixture's own screen rows, and the grid a real worker is given: together with `WORKER.scrollbackRows`
 *  they are the pane §8 names — four hundred rows of scrollback and a forty-row screen. */
const SCREEN = 6;
const GRID = 40;

/** §2, §8: **a pane scrolled back stays on the row it is on while the worker keeps printing.** Two cases, and
 *  the anchor has to tell them apart: a redraw, where the grid changes and nothing leaves the top; and rows
 *  arriving, where the pane's own history grows. The row *count* could not tell them apart at all — at the
 *  scrollback cap it stops moving in both — which is why the anchor reads what the emulator retired.
 *
 *  **The fixture sits at the cap** (`stand.ts screenOf`), which is what makes this a gate at all: under it the
 *  row count and the retired count differ by a constant and either would anchor the view. At the cap only the
 *  retired count moves, so `e77-anchor-rows` fails the moment `paneRowsOf` goes back to counting rows.
 *  `e77-anchor-redraw` is the complement and does **not** fail on that revert: a redraw moves neither number,
 *  and what it gates is that the anchor does not fire when nothing arrived. */
const ARRIVED = 8;
const ROUNDS = 3;
/** Two `worker.screen` ticks: the redraw, then the rows. */
const REDRAW_SEQ = 1;
const ROWS_SEQ = 2;
export const anchorChecks = async (): Promise<readonly Check[]> => {
  const screen = { grew: 0, redrew: 0 };
  // The vendor's terminal is opened by hand now (P1): a headless worker has no picture for a pane to anchor.
  const { app, term, emit } = await attached(await withCrew({ screen: () => screenOf(screen.grew, screen.redrew) }));
  const top = (): string => topOf(app, WORK_PANE, TOP_CONTENT_ROW);
  // Scroll back so there is something to hold on to, then let the worker redraw and then print.
  flick(term, app);
  const held = top();
  const settle = async (seq: number): Promise<string> => {
    emit(asStamped({ type: 'worker.screen', workerId: 'w0' }, { seq }));
    // Twice: the first flush lets the refetch go out, the second lets the answer reach the frame — and the
    // anchor runs at the head of a settle, so it sees the new rows on the settle after the one that asked.
    for (let i = 0; i < ROUNDS; i += 1) {
      await sleep(SETTLE_MS);
      app.flush();
    }
    return top();
  };
  screen.redrew = REDRAW_SEQ;
  const afterRedraw = await settle(REDRAW_SEQ);
  screen.grew = ARRIVED;
  const afterRows = await settle(ROWS_SEQ);
  app.quit();
  return [
    { id: 'e77-anchor-redraw', what: 'a redraw that grows no history leaves a scrolled-back pane exactly where it was', ok: held !== '' && afterRedraw === held, detail: `${held} → ${afterRedraw}` },
    { id: 'e77-anchor-rows', what: 'rows arriving under a scrolled-back pane leave it on the same row', ok: afterRows === held, detail: `${held} → ${afterRows}` },
  ];
};

/** §2, P6: **one composer, inside the docked supervisor, and no worker pane with an input affordance at all.**
 *  A worker pane used to draw the vendor's own `›` box and its status line *and* Briefy's composer and action
 *  bar under them — two composers, and Enter in Briefy's went to the front rather than to the worker. Split the
 *  work area in two and count what is on screen: two pictures, one line to type into, one bar. */
/** The reference CLI's prompt glyph, the composer's since 2026-09-16. */
const PROMPT = '\u276f ';
/** What the draft gets at its shortest: one row, between the two dim rules the reference CLI's composer sits between —
 *  it grows as the draft wraps (the owner, 2026-10-01: two kept an empty row under every one-line draft). */
const DRAFT_ROWS = 1;
const RULE = 1;
/** The dock's own bottom border, under the bar and the row of air the dock closes on (`cockpit-strip.ts footOf`,
 *  2026-10-01). */
const DOCK_FOOT = 2;
/** The dock's top border and the blank row under it: every row above them is a pane's, and no pane may draw a
 *  line to type into. */
const DOCK_CHROME = DOCK_FOOT + RULE;
const DOCK_TOP = TOP_DOCK_ROW - DOCK_CHROME;
export const stripChecks = async (): Promise<readonly Check[]> => {
  const { app, term } = chatOpened(await onWorker());
  term.feed(PREFIX);
  term.feed('v');
  app.flush();
  const rows = app.frame();
  // **The row the frame itself marks as the composer**, not every row with a `›` on it: the conversation draws
  // your own past turns with the same mark, and it is in the dock above the line you type on now (P6). What the
  // panes must not have is any prompt at all, which is the second reading.
  const composers = app.plan().filter((r) => r.composer === true).length + rows.slice(0, DOCK_TOP).filter((line) => line.slice(WORK_PANE.from).trimStart().startsWith(PROMPT)).length;
  const bars = rows.filter((line) => line.includes(DIAL_WORD)).length;
  // Bottom up from the bar: a rule, the row you type into, a rule, then Briefy's last reply — and under
  // the bar a row of air, then the dock's own bottom border, which is the last row of the screen.
  const bar = rows.findIndex((line) => line.includes(DIAL_WORD));
  const at = (back: number): string => (rows[bar - back] ?? '').slice(WORK_PANE.from, WORK_PANE.to);
  const ruled = (back: number): boolean => /^\u2500+$/u.test(at(back).trim());
  const rules = ruled(RULE) && ruled(RULE + DRAFT_ROWS + RULE);
  const foot = (rows[bar + DOCK_FOOT] ?? '').slice(WORK_PANE.from, WORK_PANE.to);
  app.quit();
  return [
    { id: 'e77-one-composer', what: 'a split shows two pictures and exactly one composer and one bar', ok: composers === 1 && bars === 1, detail: `${String(composers)} composer(s), ${String(bars)} bar(s)` },
    { id: 'e77-composer-air', what: 'the dock is the replies, a rule, the row to type into, a rule, the bar, air, then its own border', ok: bar > 0 && rules && foot.includes('\u2500'), detail: rules ? (foot.includes('\u2500') ? 'rule, one row, rule, bar, air, border' : 'no border under the bar') : 'no rules around the rows you type into' },
  ];
};

/** §5: `+` files a **task**. The dialog used to be the reference's name-a-tab prompt wearing a task's title —
 *  it called `newTab` and nothing was filed anywhere. What is asserted is the wire and the strip: the turn goes
 *  out as `kind: 'task'`, the tab is on the strip before the daemon has answered, and the line's own answer binds it (row 41). */
const STRIP_ROW = 0;
export const plusChecks = async (): Promise<readonly Check[]> => {
  const { app, term, asked } = await boot({ crew: false });
  const plus = plusChip(app);
  term.feed(sgr(LEFT_DOWN, plus.col, plus.row));
  term.feed(sgr(LEFT_DOWN, plus.col, plus.row, 'm'));
  app.flush();
  const opened = app.frame().join('\n');
  term.feed('add a README');
  term.feed('\r');
  app.flush();
  const pending = app.frame()[STRIP_ROW] ?? '';
  const sent = asked.find((call) => call.method === 'turn.run')?.params;
  // The tab binds on its own line's answer, never on an event (row 41, `file-task.ts`): the answer is a tick away.
  await sleep(0);
  app.flush();
  const strip = app.frame()[STRIP_ROW] ?? '';
  app.quit();
  return [
    { id: 'e77-plus-asks', what: '`+` opens an empty task line that says who does it and how the work comes back', ok: opened.includes('one line — what should be done') && opened.includes('◆ Briefy ⌄  ') && opened.includes('▸ you merge'), detail: opened.includes('◆ Briefy ⌄') ? 'empty, Briefy on its chip' : 'not the task box' },
    { id: 'e77-plus-files', what: 'Enter files the line as a task rather than letting the router guess', ok: JSON.stringify(sent) === JSON.stringify({ input: 'add a README', kind: 'task' }), detail: JSON.stringify(sent ?? 'nothing sent') },
    { id: 'e77-plus-tab', what: 'the tab is on the strip at once, and its own line’s answer binds it to the id', ok: pending.includes('#…') && strip.includes('#57') && !strip.includes('#…'), detail: `${pending.trim().slice(0, DETAIL)} → ${strip.trim().slice(0, DETAIL)}` },
  ];
};

/** Enough of the strip to read in a table cell. */
const DETAIL = 40;
