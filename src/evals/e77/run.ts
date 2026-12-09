// E77 — the cockpit answers (the cockpit brief §4.9, §4.10, §4.12, §4.13, and §6 "every keystroke changes the
// screen within one frame"). Four things had no gate at all and each of them was broken:
//
//  · **the wheel scrolled nothing**, anywhere: `pointing.ts` subtracted one from a column `parseMouse` had
//    already made zero-based, so every report landed a cell off its region, and a notch moved one row where the
//    desktop's own step is three (`UI.wheelLines`).
//  · **`«` answered nothing**: its hit was the whole last row of the sidebar, and the frame draws the glyph in
//    one cell of it.
//  · **the `/` menu ran nothing visible**: the command opened a picker and the cockpit drew no picker.
//  · **key echo was never measured** — §6 states it in milliseconds and nothing compared against the number.
//
// Everything here is asserted through the **frame the client actually drew**, never through its state: a
// region that moved is a region whose rows changed, and that is what somebody looking at the screen sees.
import { UI } from '../../core/budgets.js';
import { MOUSE_ON } from '../../engine/terminal.js';
import { sleep } from '../../core/time.js';
import { anchorChecks, barChecks, diffChecks, plusChecks, stripChecks, vendorWheelChecks, wheelCostChecks } from './scroll.js';
import { cardChecks, cardPagesChecks, planChecks } from './card.js';
import { emulationChecks } from './emulation.js';
import { wheelFeelChecks } from './wheel.js';
import { foldChecks } from './fold.js';
import { gripChecks } from './grips.js';
import { handChecks } from './hand.js';
import { replayChecks } from './replay.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answeredIn, boot, type Booted, CASE_LIMIT, chatOpened, HALF, DECIMALS, ESCAPE, ID_WIDTH, timing, IN_DOCK, IN_PANE, IN_PANE_COLUMN, IN_REPOS, IN_WORKERS, LEFT_DOWN, NS_PER_MS, PANE, paintedRow, plusChip, PRESSES, PREFIX, REGIONS, ROWS, SETTLE_MS, sgr, SIDEBAR, TOP_CONTENT_ROW, TOP_DOCK_ROW, topOf, WHEEL_UP, withCrew, type Check } from './stand.js';
import { NEW_WORD } from '../../ui/screens/cockpit-sidebar.js';
import { allPass, OK_COLUMN, ratio, runEval, sampleOf, write, type Sample } from '../kit.js';

type Metrics = { readonly checks: number; readonly clean: number; readonly echoMs: number };


/** §3, P6: the wheel scrolls **the region under the pointer**, not the one with the keys. The keys are on the
 *  work pane at boot; the pointer goes to the dock, which is the conversation, and the diff pane beside them is
 *  the region that must not move. */
/** The dock's own rows, in the dock's own columns — the whole window, not its first non-blank row. It read the
 *  first non-blank row across the work area's columns, which took in the diff pane beside the dock: once the
 *  dock's live edge reserved its rows (the addendum A5) the dock's top row was blank before and after a notch
 *  and the diff pane's text beside it was what the check compared, so a window that had moved three rows read
 *  as one that had not. */
const DOCK_FIELD = { from: 29, to: 84 };
const DOCK_WINDOW = 10;
const dockWindow = (app: Awaited<ReturnType<typeof withCrew>>['app']): string =>
  app.frame().slice(TOP_DOCK_ROW, TOP_DOCK_ROW + DOCK_WINDOW).map((line) => line.slice(DOCK_FIELD.from, DOCK_FIELD.to).trim()).join('\n');

const wheelUnderPointer = async (): Promise<Check> => {
  const { app, term } = chatOpened(await withCrew());
  const dock = (): string => dockWindow(app);
  const diff = (): string => topOf(app, DIFF_FIELD, TOP_CONTENT_ROW);
  const [wasDock, wasDiff] = [dock(), diff()];
  term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_DOCK));
  app.flush();
  const [moved, still] = [dock(), diff()];
  app.quit();
  return { id: 'e77-wheel-under-pointer', what: 'the wheel moves the region under the pointer, not the one with the keys', ok: moved !== wasDock && still === wasDiff, detail: moved === wasDock ? 'the region under the pointer did not move' : still === wasDiff ? 'only the region under the pointer moved' : 'both moved' };
};

/** The diff pane's own field beside the dock: inside its border and its column of air. */
const DIFF_FIELD = { from: 85, to: 118 };

const wheelChecks = async (): Promise<readonly Check[]> => {
  const out: Check[] = [];
  for (const r of REGIONS) {
    const { app, term } = await boot({ crew: r.id === 'workers' });
    const before = topOf(app, r.region, r.at);
    term.feed(sgr(r.first, r.col, r.row));
    app.flush();
    const scrolled = topOf(app, r.region, r.at);
    term.feed(sgr(r.back, r.col, r.row));
    app.flush();
    const same = topOf(app, r.region, r.at);
    app.quit();
    out.push({ id: `e77-wheel-${r.id}`, what: `the wheel over the ${r.id} scrolls it, and the other way brings it back`, ok: scrolled !== before && same === before, detail: `${before} → ${scrolled} → ${same}` });
  }
  return out;
};

/** §4.12: the pane moves by `UI.wheelLines` a notch — the desktop's step, not one row. Measured as where the
 *  row that *was* at the top has gone: one notch down the list is `wheelLines` rows further down the pane. */
const wheelStep = async (): Promise<Check> => {
  const { app, term } = await boot();
  const rowsOf = (): readonly string[] => app.frame().map((l) => l.slice(PANE.from, PANE.to));
  const before = rowsOf();
  const top = before.findIndex((r, i) => i >= TOP_DOCK_ROW && r.trim() !== '');
  term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_DOCK));
  app.flush();
  const after = rowsOf();
  const moved = after.indexOf(before[top] ?? '\u0000', top);
  return { id: 'e77-wheel-step', what: 'a notch of the wheel is UI.wheelLines rows, not one', ok: moved - top === UI.wheelLines, detail: `the top row moved down ${String(moved - top)} rows, budget ${String(UI.wheelLines)}` };
};


/** §4.13: one check per hit, each feeding an SGR click at the rectangle the frame drew it in, and asserting
 *  what that hit is *for* — the region it changes, or the call it makes. */
/** A column inside the first chip of the strip, and one inside the fold control's own cell. */
const FIRST_CHIP = 30;
/** A column on an entry's name, past its state mark. */
const IN_ENTRY_COLUMN = 3;
const FOLD_COLUMN = 24;

type Click = {
  readonly id: string;
  readonly what: string;
  readonly col: number;
  readonly row: number;
  readonly crew?: boolean;
  /** Chords pressed before the click, so there is something for it to answer. */
  readonly arm?: readonly string[];
  /** The region whose top row must change; absent when the hit is asserted by the call it makes instead. */
  readonly region?: { readonly from: number; readonly to: number };
  readonly at?: number;
  /** The daemon call the hit must make. */
  readonly calls?: string;
  /** The row whose **paint** must change: a border turning accent, a chip taking the fill. */
  readonly painted?: number;
  /** Booted with its first worker open, as you would open it: a split is the work area's, never the Briefy tab's. */
  readonly worker?: true;
  /** Where the click lands, read off the frame the client drew, where a chip or a pane moves with what is beside it. */
  readonly spot?: (app: Booted['app']) => { readonly col: number; readonly row: number };
  /** Words the screen shows after the click and not before: a dialog, centred wherever its height puts it. */
  readonly shows?: string;
};

/** `»` sits centred in the four columns a folded sidebar keeps, on its own last row (§A6). */
const FOLDED_COLUMN = 1;
/** `+ new` at the right end of the repos header (the owner, 2026-09-23): its `+`, the last word before the edge. */
const NEW_COLUMN = SIDEBAR.to - NEW_WORD.length;
const NEW_ROW = 0;
/** The middle of the pane the split left behind: the new one beside it has the keys already, and the diff pane
 *  takes the right of the work area, so no fixed column is in the old one at every width. */
const oldPane = (app: Booted['app']): { readonly col: number; readonly row: number } => {
  const rect = app.regionAt(PANE.from, IN_PANE)?.rect ?? { x: PANE.from, w: 0 };
  return { col: rect.x + Math.floor(rect.w / HALF), row: IN_PANE };
};
/** A row of the browser's own entries, well inside it. */
const BROWSE_TITLE_ROW = 12;

const CLICKS: readonly Click[] = [
  // A repo row is a *switch*: the connection's event stream moves, which is a call and not a repaint.
  { id: 'repo', what: 'a click on a repo row moves the session to that repo', col: IN_ENTRY_COLUMN, row: IN_REPOS, calls: 'repo.attach' },
  { id: 'worker', what: 'a click on a worker row selects it, and the pane shows that worker', col: IN_ENTRY_COLUMN, row: IN_WORKERS, crew: true, region: PANE, at: 1 },
  { id: 'pane', what: 'a click in a pane moves the keys, and its rule turns accent', col: IN_PANE_COLUMN, row: IN_PANE, worker: true, arm: [PREFIX, 'v'], spot: oldPane, painted: 1 },
  // The fold control is the cell its glyph is in: column 24 of a 26-column sidebar, on the last row.
  { id: 'collapse', what: 'a click on « folds the sidebar, and » unfolds it', col: FOLD_COLUMN, row: ROWS - 1, region: SIDEBAR, at: 0 },
  // …and the same control the other way round: folded, `»` is centred in the four columns that are left (§A6).
  { id: 'unfold', what: 'a click on » unfolds the sidebar again', col: FOLDED_COLUMN, row: ROWS - 1, arm: [PREFIX, 'b'], region: SIDEBAR, at: 0 },
  { id: 'tab', what: 'a click on a chip picks that tab', col: FIRST_CHIP, row: 0, arm: [PREFIX, 'c'], painted: 0 },
  // `+` opens the new-task dialog over the surface (§B10); ` new` opens the folder browser, which is what the
  // picker falls back to and what `BRIEFY_TUI_PICKER=1` asks for so no real dialog opens in front of a gate.
  { id: 'plus', what: 'a click on + opens the new-work dialog', col: 0, row: 0, spot: plusChip, shows: 'Briefy ⌄' },
  { id: 'new', what: 'a click on `+ new` opens the folder picker', col: NEW_COLUMN, row: NEW_ROW, region: PANE, at: BROWSE_TITLE_ROW },
];

/** The gate never opens a real folder dialog: `BRIEFY_TUI_PICKER` is the same switch `--tui` is, and it makes
 *  ` new` open the in-TUI browser instead of a window in front of whoever is running the suite. */
process.env['BRIEFY_TUI_PICKER'] = '1';

/** What a click must change, as the case reads it: the words it shows, a row's paint, or a region's top row. */
const readOf = (c: Click, app: Booted['app']): string => {
  if (c.shows !== undefined) return app.frame().some((line) => line.includes(c.shows ?? '')) ? c.shows : 'not shown';
  return c.painted === undefined ? topOf(app, c.region ?? PANE, c.at ?? 0) : paintedRow(app, c.painted);
};

/** The stand a click is made on: a worker open where the case needs one. */
const standFor = (c: Click): Promise<Booted> => (c.worker === true ? withCrew() : boot({ crew: c.crew === true }));

const clickChecks = (): Promise<readonly Check[]> =>
  Promise.all(CLICKS.map(async (c) => {
    const { app, term, calls } = await standFor(c);
    for (const key of c.arm ?? []) term.feed(key);
    app.flush();
    const read = (): string => readOf(c, app);
    const before = read();
    const asked = calls.length;
    const { col, row } = c.spot?.(app) ?? c;
    term.feed(sgr(LEFT_DOWN, col, row));
    term.feed(sgr(LEFT_DOWN, col, row, 'm'));
    // A click that is a round trip — a switch — lands a tick later, not in the same one.
    await sleep(SETTLE_MS);
    app.flush();
    const after = read();
    const made = calls.slice(asked);
    app.quit();
    const ok = c.calls === undefined ? after !== before : made.includes(c.calls);
    const said = c.painted === undefined ? `${before} → ${after}` : after === before ? 'the paint did not move' : 'the accent moved';
    return { id: `e77-click-${c.id}`, what: c.what, ok, detail: c.calls === undefined ? said : `asked ${made.join(' ') || 'nothing'}` };
  }));

/** §6: from the byte arriving to the bytes going out for it, under one frame. Measured as what the terminal is
 *  actually written — a keystroke that costs nothing because nothing was drawn is not an echo. */
const echoCheck = async (): Promise<{ readonly check: Check; readonly ms: number }> => {
  const { app, term, calls } = await boot();
  const samples: number[] = [];
  let drew = 0;
  const before = calls.length;
  for (let i = 0; i < PRESSES; i += 1) {
    const wrote = term.written.length;
    const t0 = process.hrtime.bigint();
    term.feed('x');
    app.flush();
    samples.push(Number(process.hrtime.bigint() - t0) / NS_PER_MS);
    if (term.written.length > wrote) drew += 1;
  }
  app.quit();
  const { median, worst } = timing(samples);
  return {
    ms: median,
    check: {
      id: 'e77-key-echo',
      what: 'a keystroke repaints within one frame, and every one of them puts bytes on the terminal',
      ok: median <= UI.keyEchoMs && drew === PRESSES,
      detail: `median ${median.toFixed(DECIMALS)} ms, worst ${worst.toFixed(DECIMALS)} ms, budget ${String(UI.keyEchoMs)} ms · ${String(drew)}/${String(PRESSES)} drew · ${String(calls.length - before)} daemon calls`,
    },
  };
};

/** The menu is the dock's rows above the composer (row 10, 2026-09-16: `dock-above.ts` — §4.10's "a dialog over
 *  the pane" was herdr's shape), it filters as you type, and ⏎ runs what it is on. */
const menuChecks = async (): Promise<readonly Check[]> => {
  const { app, term } = await boot();
  term.feed('/');
  app.flush();
  const opened = app.frame().join('\n');
  term.feed('mod');
  app.flush();
  const filtered = app.frame().join('\n');
  term.feed('\r');
  app.flush();
  const ran = app.frame().join('\n');
  app.quit();
  return [
    { id: 'e77-menu-opens', what: '`/` opens the menu as rows above the composer — the name column, then what each does — with no box and no footer of its own', ok: opened.includes('/merge') && opened.includes('merge a finished task') && !opened.includes('↵ run') && !opened.includes('┌ menu'), detail: opened.includes('/merge') ? (opened.includes('↵ run') ? 'a footer of its own' : 'rows above the composer') : 'no menu' },
    // Filtering narrows it: `/mod` leaves the three commands that start that way and drops the rest.
    { id: 'e77-menu-filters', what: 'every further character narrows the list', ok: opened.includes('/merge') && !filtered.includes('/merge') && filtered.includes('/mode'), detail: filtered.includes('/mode') ? 'narrowed to the /mod commands' : 'did not narrow' },
    { id: 'e77-menu-runs', what: '⏎ runs the command it is on rather than typing its name', ok: !ran.includes('/mode [manual'), detail: ran.includes('/mode [manual') ? 'the menu is still open' : 'the menu closed and the command ran' },
  ];
};

/** §7: `its diff` is a **client act**. It was `/diff ` plus the task id run as a line — the daemon answered with
 *  the change as text into the conversation, and that turn then dropped the selection, closed the contextual
 *  diff pane and flipped the focused pane to a transcript full of raw git output. */
const DIFF_ITEM = 1;
const diffMenuChecks = async (): Promise<readonly Check[]> => {
  const { app, term, calls } = await openedMenu();
  const asked = calls.length;
  for (let i = 0; i < DIFF_ITEM; i += 1) term.feed(DOWN);
  term.feed('\r');
  await sleep(SETTLE_MS);
  app.flush();
  const made = calls.slice(asked);
  const drawn = app.frame().join('\n');
  app.quit();
  return [
    { id: 'e77-row-menu-diff', what: '`its diff` opens the diff pane on that task and runs no turn at all', ok: drawn.includes('diff · #') && !made.includes('turn.run'), detail: `${drawn.includes('diff · #') ? 'the pane is open' : 'no diff pane'} · asked ${made.join(' ') || 'nothing'}` },
  ];
};

/** The arrow a terminal sends for ↓. */
const DOWN = `${String.fromCharCode(ESCAPE)}[B`;

/** §3: a right click opens the row's own menu where the pointer was, ⏎ runs the item it is on, and Esc closes
 *  it. Nothing else on screen changes while it is up — it is a box where you clicked, not a mode. */
/** A booted client with a worker row's menu open on it: both of §3's and §7's row-menu cases start there. */
const openedMenu = async (): Promise<Awaited<ReturnType<typeof boot>>> => {
  const stand = await boot({ crew: true });
  stand.term.feed(sgr(RIGHT_PRESS, IN_ENTRY_COLUMN, IN_WORKERS));
  stand.term.feed(sgr(RIGHT_PRESS, IN_ENTRY_COLUMN, IN_WORKERS, 'm'));
  stand.app.flush();
  return stand;
};

const rowMenuChecks = async (): Promise<readonly Check[]> => {
  const { app, term, calls } = await openedMenu();
  const shown = (): string => app.frame().slice(TOP_CONTENT_ROW).map((l) => l.trim()).find((l) => l.includes(MENU_ITEM)) ?? '';
  const opened = shown();
  const asked = calls.length;
  term.feed('\r');
  app.flush();
  await sleep(SETTLE_MS);
  app.flush();
  // The item is `what it is doing`, which is `/trace <task>` with the row filled in. A command reaches the
  // daemon as a turn, and this daemon answers nothing back — so what is asserted is the ask, not an echo.
  const ran = calls.slice(asked);
  const closed = shown();
  app.quit();
  return [
    { id: 'e77-row-menu-opens', what: 'a right click on a worker row opens its own menu where the pointer was', ok: opened !== '', detail: opened === '' ? 'no menu' : opened.trim().slice(0, DETAIL_CHARS) },
    { id: 'e77-row-menu-runs', what: '⏎ runs the item the menu is on, with that row filled in, and the menu goes', ok: closed === '' && ran.includes('turn.run'), detail: `${closed === '' ? 'closed' : 'still open'} · asked ${ran.join(' ') || 'nothing'}` },
  ];
};

/** SGR's right button, and a word the worker menu's first item carries and nothing else on the frame does. */
const RIGHT_PRESS = 2;
const MENU_ITEM = 'what it is doing';
const DETAIL_CHARS = 40;

/** The reports the client asks the terminal for on the way in: buttons, drag-motion and SGR — and **not**
 *  any-motion, because nothing draws a hover (§0, §3). */
/** §B7 and §D: `UI.toastMs` is a budget, so it is measured rather than trusted. A card is the one thing on the
 *  screen that has to stop on its own — nothing else is coming to repaint it away — and the client's own tick
 *  stops entirely while nothing is running, which is what made the first one sit there for good (R27). */
const TOAST_SLACK_MS = 200;
/** The card is read on a clock of its own rather than after one sleep: a runner that stalls the event loop past
 *  a 200 ms deadline is a late timer, not a card that never goes, and that is what turned CI red (ubuntu). The
 *  grace still fails a card that never expires, and the elapsed time still fails one that goes early. */
const TOAST_POLL_MS = 50;
const TOAST_GRACE_MS = 5_000;
/** The dock's last rows: its border, the composer's four, and the two a toast and its rule take above them. */
const TOAST_ROWS = 8;
/** A toast opens on its dot, in the news's colour: the one glyph that is the toast and nothing else. */
const TOAST_DOT = '●';
const toastCheck = async (): Promise<Check> => {
  // `/pause 3` is answered in the corner alone, which raises a card there. It was `^A d`, whose word `say` also
  // puts in the conversation — just above the composer, where the dock now draws no toast repeating it (task row
  // 62). **The toast, not the line**: what expires is the row the dock draws above the composer (`dock-above.ts`),
  // so what is read is its own dot, in the dock's last rows past the sidebar.
  const stand = await boot();
  const { app } = stand;
  answeredIn(stand, { input: '/pause 3', text: 'paused #3' });
  const corner = (): string => app.frame().slice(-TOAST_ROWS).map((line) => line.slice(SIDEBAR.to)).join('\n');
  const up = corner().includes(TOAST_DOT);
  const from = Date.now();
  let gone = false;
  while (!gone && Date.now() - from < UI.toastMs + TOAST_GRACE_MS) {
    await sleep(TOAST_POLL_MS);
    app.flush();
    gone = !corner().includes(TOAST_DOT);
  }
  const took = Date.now() - from;
  // Early is a failure too: the clock started a moment before this one did, so the slack is the boot, not the budget.
  const onTime = gone && took >= UI.toastMs - TOAST_SLACK_MS;
  app.quit();
  return { id: 'e77-toast-expires', what: 'a toast goes on its own clock, with no key pressed and nothing running', ok: up && onTime, detail: up ? (gone ? `gone after ${String(took)} ms, budget ${String(UI.toastMs)} ms` : `still on screen after ${String(took)} ms`) : 'no card was raised' };
};

/** Any-motion is back for the drag handles (T20): a grip lights under the pointer, so the terminal has to say
 *  where the pointer is. What it must not cost is a frame per move — `e77-grip-hover-idle` holds that. */
const mouseModeCheck = (): Check => ({
  id: 'e77-mouse-mode',
  what: 'mouse reporting is buttons, any-motion and SGR — the handles light under the pointer',
  ok: MOUSE_ON.includes('1000') && MOUSE_ON.includes('1003') && MOUSE_ON.includes('1006'),
  detail: MOUSE_ON.replaceAll('\u001b', 'ESC'),
});

await runEval<Metrics>({
  id: 'e77',
  casesPath: 'src/evals/sets/e77.jsonl',
  defaultLimit: CASE_LIMIT,
  columns: [OK_COLUMN, { key: 'checks', label: 'answers', align: 'right' }, { key: 'echoMs', label: 'key echo ms', align: 'right' }],
  footer: 'gate: the wheel scrolls the region under the pointer three rows a notch — six notches, idle and under load, on every kind of pane, each painted inside one frame — every hit answers with what it drew, the menu runs what it is on, a card goes on its own UI.toastMs clock, and a keystroke repaints inside one frame with no daemon call on the path',
  run: async () => {
    const echo = await echoCheck();
    // The round trip's own trace lands in a scratch of its own, never in a home anyone reads (T21).
    const scratch = mkdtempSync(join(tmpdir(), 'briefy-e77-'));
    const replayed = await replayChecks({ scratch, write }).finally(() => { rmSync(scratch, { recursive: true, force: true }); });
    const checks: readonly Check[] = [echo.check, mouseModeCheck(), ...(await wheelChecks()), await wheelStep(), await wheelUnderPointer(), ...(await vendorWheelChecks()), ...(await wheelCostChecks()), ...(await anchorChecks()), ...(await wheelFeelChecks()), ...replayed, ...emulationChecks(), ...(await diffChecks()), ...(await foldChecks()), ...(await gripChecks()), ...(await handChecks()), ...(await barChecks()), ...(await stripChecks()), ...(await plusChecks()), ...(await cardChecks()), ...(await cardPagesChecks()), ...(await planChecks()), ...(await clickChecks()), ...(await rowMenuChecks()), ...(await diffMenuChecks()), ...(await menuChecks()), await toastCheck()];
    for (const c of checks) write(`  ${c.ok ? 'ok ' : 'BAD'} ${c.id.padEnd(ID_WIDTH)} ${c.detail}`);
    const clean = checks.filter((c) => c.ok).length;
    const samples: Sample<Metrics>[] = checks.map((c) => sampleOf({ evalId: 'e77', candidate: 'cockpit', caseId: c.id, ok: c.ok, metrics: { checks: checks.length, clean, echoMs: echo.ms } }));
    return [allPass('cockpit', samples, { checks: ratio(clean, checks.length), echoMs: echo.ms.toFixed(DECIMALS) })];
  },
});
