// E77 — the wheel, **measured** (row 18 of 2026-09-16: "sometimes smooth, sometimes lagging, sometimes nothing").
// Nobody had counted notches in against rows out. Every other wheel check here spins one notch and calls
// `app.flush()`, which settles and paints by hand — so none of them saw the timer that paints a real notch, none
// saw the second notch, none saw rows arriving under a scrolled-back pane between two notches, and none put the
// pointer on a row that stands for something. Each of those was where a defect lived:
//
//  · **"nothing"**: the wheel was answered only over a bare `pane` target, so a report over a call row with a
//    result under it, over a hunk's head or over the line you type on was consumed and moved nothing — and a
//    call with a result is most rows of a real worker's timeline (`cockpit-hit.ts regionOf`).
//  · **"lagging"**: rows that landed outside a settle — a worker's screen, `say` — painted before the anchor
//    ran, so the view drifted by what arrived and snapped back on the next settle; under load a notch read as
//    five rows or one (`engine/anchor.ts`). And a headless pane at its cap drifted two rows a call, because its
//    anchor counted rows and the count stops moving there (`live-worker.ts retired`).
//
// So: for every kind of pane — the dock, a worker pane drawing Briefy's own rows, a worker pane showing a
// worker's terminal, the diff — six notches a frame apart at idle and with rows arriving every 16 ms, each read
// **through the painter's own timer**, never a flush: notches in → rows moved → frames painted → ms to paint.
// Then a scrolled-back pane with rows arriving and no notch at all, a notch on a row that stands for something,
// and the way home. The gate fails when a notch is lost, moves the wrong number of rows, or the median notch
// paints later than `UI.keyEchoMs`.
import { asStamped, type Stamped } from '../../core/events.js';
import { UI, WORKER } from '../../core/budgets.js';
import { FRAME_MS } from '../../ui/coalesce.js';
import { sleep } from '../../core/time.js';
import { attached, boot, DECIMALS, ESCAPE, IN_DOCK, IN_PANE, IN_PANE_COLUMN, NS_PER_MS, screenOf, SETTLE_MS, sgr, timing, unfolded, WHEEL_DOWN, WHEEL_UP, withCrew, type Booted, type Check } from './stand.js';

type Stand = Booted;
/** A booted client of one kind, and one more thing arriving on it: a row of the conversation, a call and its
 *  result, a row of the worker's terminal, a beat of the worker's activity. */
type Loaded = { readonly s: Stand; readonly load: (i: number) => void };
type Field = { readonly from: number; readonly to: number };

type Kind = {
  readonly id: string;
  readonly stand: () => Promise<Loaded>;
  /** Where the pointer rests: a cell of the region with nothing under it but rows. */
  readonly col: number;
  readonly row: number;
  /** The region's rows as the frame draws them, short of its bar: what a shift is read from. */
  readonly field: Field;
  readonly at: number;
  readonly rows: number;
  /** The wheel that reads away from the edge the region opened at: up for a terminal, down for a document. */
  readonly away: number;
  /** A word on a row that stands for something — a call with a result, a hunk's head, the line you type on. */
  readonly onRow: string;
  /** How the region comes home: `^End` with the keys on it, or the wheel the other way where the keys are the
   *  worker's (an attached pane sends every key to the worker). */
  readonly home: 'ctrlEnd' | 'wheel';
};

/** The stand's own repo, so an event is this folder's and not a foreign one the tree drops. */
const REPO = '/tmp/r0';
const TASK = '1';
const WORKER_ID = 'w0';
const TAB = '\t';
const CTRL_END = `${String.fromCharCode(ESCAPE)}[1;5F`;
/** Six notches: enough to read a per-notch pattern (3, 1, 1 … is the gesture rule misfiring) in one line. */
const NOTCHES = 6;
/** A frame and a little: two reports this far apart are two notches, never one gesture (`pointing.ts`). The
 *  little is for the clock — a sleep that returned a millisecond early would turn a notch into a flick. */
const NOTCH_SLACK_MS = 7;
const NOTCH_GAP_MS = FRAME_MS + NOTCH_SLACK_MS;
/** Rows arriving under the pane at the rate a busy worker prints. */
const LOAD_MS = 16;
/** A notch not painted by then was not painted for it: ten frames past the budget, so a stalled runner is a
 *  slow paint (which fails the median) and never a lost one. */
const LOST_MS = 100;
/** How long a scrolled-back pane is watched while rows arrive under it with no notch at all. */
const DRIFT_MS = 300;
/** The poll the paint is watched at, and how long after a paint the frame is read. */
const POLL_MS = 1;
/** Fewer overlapping rows than this and a shift is a guess. */
const OVERLAP = 3;
/** Calls on the headless pane's timeline, each two rows with its result: twice `WORKER.scrollbackRows`, so the
 *  timeline is **at its cap** — the case a row count cannot see, because a call arriving at the bottom drops one
 *  off the top and the count stands still while the rows move (`live-worker.ts retired`). */
const CALLS = WORKER.scrollbackRows;
/** Each conversation turn is one `turn.started` and one `turn.delta`, which is what the stand's tail is made of. */
const EVERY_OTHER = 2;
/** How many Tabs each region is from the dock the keys open in, with a diff pane open: the diff is next, and
 *  the work pane is one round further. */
const TO_DIFF = 1;
const TO_WORK_PANE = 2;
/** A beat of the diff's own poll, so each arriving call is a refetch and a rebuilt frame under the pointer. */
const BEAT = UI.diffPollMs;
/** The first line the load adds to the conversation, past the stand's own hundred and twenty. */
const LOAD_LINE = 120;

/** Past every sequence number the stand's own tail uses, so a load's events never collide with a replay's. */
const FIRST_SEQ = 10_000;
let seq = FIRST_SEQ;
const next = (): number => {
  seq += 1;
  return seq;
};
const tool = (i: number, o: { readonly at?: number } = {}): Stamped => asStamped({ type: 'worker.tool', taskId: TASK, workerId: WORKER_ID, name: 'Read', input: { path: `src/row-${String(i)}.ts` }, parent: null, id: `c${String(i)}` }, { seq: next(), at: o.at ?? seq, repo: REPO });
const result = (i: number): Stamped => asStamped({ type: 'worker.result', taskId: TASK, workerId: WORKER_ID, id: `c${String(i)}`, tail: `${String(i)} lines`, ok: true }, { seq: next(), repo: REPO });

/** The crew's first worker given a timeline: `CALLS` calls, each with a result under it — which is what gives
 *  every one of its rows a hit, and the pane something to scroll. Shared with T21's replay stand (R7). */
export const withTimeline = async (s: Stand): Promise<Stand> => {
  for (let i = 0; i < CALLS; i += 1) {
    s.emit(tool(i));
    s.emit(result(i));
  }
  await sleep(SETTLE_MS + SETTLE_MS);
  s.app.flush();
  return s;
};

/** The keys moved out of the dock they open in (T62 row 1), one region a Tab, so `^End` is the region's own:
 *  the order is the work panes, then the dock, then the diff a selected worker opens (P6). */
const tabbedOn = async (s: Stand, steps: number): Promise<Stand> => {
  for (let i = 0; i < steps; i += 1) s.term.feed(TAB);
  await sleep(SETTLE_MS);
  return s;
};

/** A worker pane drawing Briefy's own rows: the crew's first worker, headless, with its timeline. */
const ownStand = async (): Promise<Loaded> => {
  const s = await tabbedOn(await withTimeline(await withCrew()), TO_WORK_PANE);
  return { s, load: (i) => { s.emit(i % EVERY_OTHER === 0 ? tool(CALLS + i / EVERY_OTHER) : result(CALLS + (i - 1) / EVERY_OTHER)); } };
};

/** The dock: the conversation the stand replays, with the keys where they open — its own (T62 row 1), so `^End`
 *  is too. Under load a turn opens and answers, one event a beat. */
const dockStand = async (): Promise<Loaded> => {
  const s = await boot({ crew: false });
  await sleep(SETTLE_MS);
  return { s, load: (i) => {
    const n = next();
    const line = LOAD_LINE + i;
    s.emit(i % EVERY_OTHER === 0
      ? { type: 'turn.started', turnId: `L${String(n)}`, kind: 'chat', input: `line ${String(line)}`, seq: n, at: n }
      : { type: 'turn.delta', turnId: `L${String(n - 1)}`, text: `answer ${String(line)}\n`, seq: n, at: n });
  } };
};

/** A worker pane on the worker's own terminal: attached (`^A a`), so the daemon's screen is what the pane
 *  shows. Under load the screen grows a row and the client is told. */
const vendorStand = async (): Promise<Loaded> => {
  const screen = { grew: 0 };
  const s = await attached(await withCrew({ screen: () => screenOf(screen.grew) }));
  return { s, load: () => {
    screen.grew += 1;
    s.emit(asStamped({ type: 'worker.screen', workerId: WORKER_ID, seq: next() }, { seq, repo: REPO }));
  } };
};

/** The diff pane with the keys on it (two Tabs). Under load the worker's activity advances a beat at a time, so
 *  the change is asked for again and the pane rebuilt under the pointer. */
const diffStand = async (): Promise<Loaded> => {
  const s = await tabbedOn(unfolded(await withCrew()), TO_DIFF);
  return { s, load: (i) => { s.emit(tool(CALLS + i, { at: (i + 1) * BEAT })); } };
};

/** Where each region's rows are on the stand's 120x40 frame, inside its border and short of its bar — the same
 *  readings the other check files make (`WORK_PANE`, `DIFF_PANE_FIELD`), narrowed so a bar that moves with the
 *  scroll is not read as a row that did. */
const DIFF_COLUMN = 100;
/** Six rows of conversation: the fourteen-row dock less its box, its air and the composer's five — the two rules
 *  the reference CLI's composer sits between, the two lines, the bar (2026-09-16). */
const DOCK = { field: { from: 28, to: 114 }, at: 28, rows: 6 };
const OWN = { field: { from: 28, to: 80 }, at: 3, rows: 21 };
const VENDOR = { field: { from: 28, to: 81 }, at: 2, rows: 23 };
const DIFF = { field: { from: 86, to: 116 }, at: 3, rows: 36 };

const KINDS: readonly Kind[] = [
  { id: 'dock', stand: dockStand, col: IN_PANE_COLUMN, row: IN_DOCK, ...DOCK, away: WHEEL_UP, onRow: 'Ask briefy', home: 'ctrlEnd' },
  { id: 'own', stand: ownStand, col: IN_PANE_COLUMN, row: IN_PANE, ...OWN, away: WHEEL_UP, onRow: 'src/row-', home: 'ctrlEnd' },
  { id: 'vendor', stand: vendorStand, col: IN_PANE_COLUMN, row: IN_PANE, ...VENDOR, away: WHEEL_UP, onRow: '', home: 'wheel' },
  { id: 'diff', stand: diffStand, col: DIFF_COLUMN, row: IN_PANE, ...DIFF, away: WHEEL_DOWN, onRow: 'f0.ts:0', home: 'ctrlEnd' },
];

const windowOf = (app: Stand['app'], k: Kind): readonly string[] => app.frame().slice(k.at, k.at + k.rows).map((line) => line.slice(k.field.from, k.field.to).trimEnd());

/** The first row of the window that says something, and where it is: what a drift is read against. The
 *  conversation opens a turn on a blank row, so the top row alone is `''` before and after any drift. */
const heldOf = (window: readonly string[]): string => {
  const at = window.findIndex((line) => /\d/u.test(line));
  return `${String(at)}:${window[at] ?? ''}`;
};

/** How many rows the window moved between two readings: the smallest shift under which the rows still agree,
 *  positive when what was at the top went down (read further back), negative the other way, null when no shift
 *  explains it. A row with a digit has to be in the overlap, or blank rows could agree on any shift. */
const shiftOf = (before: readonly string[], after: readonly string[]): number | null => {
  const n = Math.min(before.length, after.length);
  if (before.slice(0, n).join('\n') === after.slice(0, n).join('\n')) return 0;
  for (let k = 1; n - k >= OVERLAP; k += 1) {
    const overlap = n - k;
    const down = after.slice(k, k + overlap).join('\n');
    if (down === before.slice(0, overlap).join('\n') && /\d/u.test(down)) return k;
    const up = before.slice(k, k + overlap).join('\n');
    if (up === after.slice(0, overlap).join('\n') && /\d/u.test(up)) return -k;
  }
  return null;
};

/** Milliseconds from now until the terminal is written to — the painter's own timer firing — or -1 by `LOST_MS`.
 *  T21's replay times its notches with the same reading (R7). */
export const untilPainted = async (term: Stand['term'], wrote: number): Promise<number> => {
  const t0 = process.hrtime.bigint();
  while (term.written.length === wrote) {
    if (Number(process.hrtime.bigint() - t0) / NS_PER_MS > LOST_MS) return -1;
    await sleep(POLL_MS);
  }
  return Number(process.hrtime.bigint() - t0) / NS_PER_MS;
};

/** Whether a frame was planned since `plan`: the painter plans a fresh one per paint, and a frame that changed
 *  nothing on screen writes no bytes — so bytes cannot count frames, and a drift check counting them would pass
 *  on a pane that was never painted at all. */
const painted = (app: Stand['app'], plan: unknown): boolean => app.plan() !== plan;

/** Rows arriving every `LOAD_MS` until told to stop. */
const loader = (load: (i: number) => void): { readonly stop: () => Promise<void> } => {
  const state = { on: true };
  const run = (async (): Promise<void> => {
    for (let i = 0; state.on; i += 1) {
      load(i);
      await sleep(LOAD_MS);
    }
  })();
  return { stop: async () => { state.on = false; await run; } };
};

type Spun = { readonly rows: number; readonly frames: number; readonly lost: number; readonly perNotch: readonly (number | null)[]; readonly ms: readonly number[] };

/** Six notches a frame apart, each read through the painter's timer: the rows the window moved, the frames
 *  painted, and how long the first paint took to reach the terminal. */
const spin = async (k: Kind, s: Stand): Promise<Spun> => {
  const perNotch: (number | null)[] = [];
  const ms: number[] = [];
  let frames = 0;
  let prev = windowOf(s.app, k);
  for (let i = 0; i < NOTCHES; i += 1) {
    const wrote = s.term.written.length;
    s.term.feed(sgr(k.away, k.col, k.row));
    ms.push(await untilPainted(s.term, wrote));
    await sleep(POLL_MS + POLL_MS);
    const now = windowOf(s.app, k);
    perNotch.push(shiftOf(prev, now));
    frames += s.term.written.length - wrote;
    prev = now;
    await sleep(NOTCH_GAP_MS);
  }
  return { rows: perNotch.reduce<number>((n, r) => n + Math.abs(r ?? 0), 0), frames, lost: ms.filter((t) => t < 0).length, perNotch, ms };
};

/** What one notch away from the opening edge reads as: the top row going down for a terminal read back, up for
 *  a document read on. */
const notchOf = (k: Kind): number => (k.away === WHEEL_UP ? UI.wheelLines : -UI.wheelLines);

const spunCheck = (k: Kind, spun: Spun, o: { readonly id: string; readonly what: string }): Check => {
  const want = NOTCHES * UI.wheelLines;
  const { median, worst } = timing(spun.ms.filter((t) => t >= 0));
  const ok = spun.rows === want && spun.lost === 0 && spun.perNotch.every((r) => r === notchOf(k)) && median <= UI.keyEchoMs;
  return { id: o.id, what: o.what, ok, detail: `${String(spun.rows)}/${String(want)} rows (${spun.perNotch.map((r) => (r === null ? '?' : String(Math.abs(r)))).join(' ')}) · ${String(spun.frames)} frames · ${String(spun.lost)} lost · paint median ${median.toFixed(DECIMALS)} ms, worst ${worst.toFixed(DECIMALS)} ms, budget ${String(UI.keyEchoMs)} ms` };
};

/** The way home, timed on its last paint: `^End` is one key; the wheel the other way is a notch a frame apart
 *  for each notch taken, because six reports inside one frame are one gesture and would come up short. */
const goHome = async (k: Kind, s: Stand): Promise<number> => {
  let ms = -1;
  for (let i = 0; i < (k.home === 'ctrlEnd' ? 1 : NOTCHES); i += 1) {
    const wrote = s.term.written.length;
    s.term.feed(k.home === 'ctrlEnd' ? CTRL_END : sgr(k.away === WHEEL_UP ? WHEEL_DOWN : WHEEL_UP, k.col, k.row));
    ms = await untilPainted(s.term, wrote);
    await sleep(NOTCH_GAP_MS);
  }
  return ms;
};

/** Idle: six notches, and the way home — the window back exactly where it opened. */
const idleChecks = async (k: Kind): Promise<readonly Check[]> => {
  const { s } = await k.stand();
  s.app.flush();
  const opened = windowOf(s.app, k);
  const spun = await spin(k, s);
  const homeMs = await goHome(k, s);
  const home = shiftOf(opened, windowOf(s.app, k));
  s.app.quit();
  return [
    spunCheck(k, spun, { id: `e77-wheel-rows-${k.id}`, what: `six notches a frame apart over the ${k.id} move UI.wheelLines rows each, and each one paints` }),
    { id: `e77-wheel-home-${k.id}`, what: `${k.home === 'ctrlEnd' ? '^End' : 'the wheel the other way'} brings the ${k.id} back to where it opened, in one frame`, ok: home === 0 && homeMs >= 0 && homeMs <= UI.keyEchoMs, detail: home === 0 ? `home in ${homeMs.toFixed(DECIMALS)} ms` : `${String(home)} rows from home` },
  ];
};

/** The stand one notch away from the edge, settled: where a loaded spin and a drift watch begin. At the live
 *  end a region **follows** — its window moves with every row, which is right — so a notch taken there is read
 *  against a window that was itself moving, and what it moved by depends on when the batch landed. One notch
 *  back the anchor holds the window, and every notch after it is exactly what it moved. */
const offTheEdge = async (k: Kind): Promise<Loaded> => {
  const stand = await k.stand();
  stand.s.app.flush();
  stand.s.term.feed(sgr(k.away, k.col, k.row));
  await sleep(NOTCH_GAP_MS);
  stand.s.app.flush();
  return stand;
};

/** Under load: the same six notches with rows arriving every 16 ms — the anchor has to hold between them. */
const loadedCheck = async (k: Kind): Promise<Check> => {
  const { s, load } = await offTheEdge(k);
  const rows = loader(load);
  await sleep(FRAME_MS + FRAME_MS);
  const spun = await spin(k, s);
  await rows.stop();
  s.app.quit();
  return spunCheck(k, spun, { id: `e77-wheel-loaded-${k.id}`, what: `six notches over the ${k.id} while rows arrive every ${String(LOAD_MS)} ms still move UI.wheelLines rows each` });
};

/** Scrolled back, rows arriving, no notch: every frame that reaches the terminal keeps the top row. This is the
 *  drift the anchor-at-settle left in every frame painted from a screen that landed on a promise. */
const driftCheck = async (k: Kind): Promise<Check> => {
  const { s, load } = await offTheEdge(k);
  const held = heldOf(windowOf(s.app, k));
  const rows = loader(load);
  const seen: string[] = [];
  let plan = s.app.plan();
  const from = Date.now();
  while (Date.now() - from < DRIFT_MS) {
    await sleep(POLL_MS);
    if (!painted(s.app, plan)) continue;
    plan = s.app.plan();
    seen.push(heldOf(windowOf(s.app, k)));
  }
  await rows.stop();
  s.app.quit();
  const moved = seen.filter((top) => top !== held).length;
  return { id: `e77-wheel-drift-${k.id}`, what: `a scrolled-back ${k.id} holds its top row in every frame painted while rows arrive under it`, ok: !held.startsWith('-1') && seen.length > 0 && moved === 0, detail: `${String(seen.length)} frames painted, ${String(moved)} moved off "${held}"` };
};

/** One notch with the pointer on a row that stands for something: it is the region's, so it scrolls. */
const onRowCheck = async (k: Kind): Promise<Check> => {
  const { s } = await k.stand();
  s.app.flush();
  const line = s.app.frame().findIndex((row) => row.slice(k.field.from, k.field.to).includes(k.onRow));
  const col = line < 0 ? -1 : k.field.from + (s.app.frame()[line] ?? '').slice(k.field.from).indexOf(k.onRow) + 1;
  const before = windowOf(s.app, k);
  const wrote = s.term.written.length;
  s.term.feed(sgr(k.away, col, line));
  const ms = await untilPainted(s.term, wrote);
  await sleep(POLL_MS + POLL_MS);
  const moved = shiftOf(before, windowOf(s.app, k));
  s.app.quit();
  return { id: `e77-wheel-on-row-${k.id}`, what: `a notch with the pointer on \`${k.onRow}\` — a row that stands for something — still scrolls the ${k.id}`, ok: line >= 0 && moved === notchOf(k) && ms >= 0, detail: line < 0 ? `no row says ${k.onRow}` : `${String(moved === null ? '?' : Math.abs(moved))} rows, painted in ${ms.toFixed(DECIMALS)} ms` };
};

export const wheelFeelChecks = async (): Promise<readonly Check[]> => {
  const out: Check[] = [];
  for (const k of KINDS) {
    out.push(...(await idleChecks(k)), await loadedCheck(k));
    // The diff is a document anchored at its top: rows arriving below it move nothing, so there is no drift to
    // read; and an attached pane's rows all belong to the worker, so none of them stands for anything.
    if (k.id !== 'diff') out.push(await driftCheck(k));
    if (k.onRow !== '') out.push(await onRowCheck(k));
  }
  return out;
};
