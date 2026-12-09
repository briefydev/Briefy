// E77 — the owner's own gesture, replayed (T21, 2026-09-17: "we have been fixing it since a week"). Every other
// check here spins a wheel the stand invented: six notches a frame apart, a burst two milliseconds apart. The
// owner's hand does neither, and what it does is what fluctuates. So the client can be run with
// `BRIEFY_TRACE_INPUT=1` (`engine/trace.ts`), which keeps sixty seconds of exactly what the terminal sent with
// microsecond stamps — and this file feeds those bytes back into the stand at their recorded intervals, at the
// terminal's own size as it changed, reads every wheel report through the rule itself on every reading the
// clock allows (`replay-mirror.ts`), samples where every region stands at every frame the stand's terminal
// takes, and hands the frames to `replay-judge.ts`:
//
//  · **read as the rule reads it** — every chunk's rows are what the rule owed, on a reading the client's own
//    credit agrees with; a chunk no reading agrees with is misread;
//  · **paid by halves** — no frame moves a region more than the rule allows of what it was owed; a chunk of
//    eight reports paid whole in the frame it came (the first trace, the old client) fails here;
//  · **the total** — once a stream's tail is paid, the region moved what the reports owed, inside its room;
//  · **no reversal** — the region never moved against the wheel;
//  · **frames per notch** — a lone notch is painted through the painter's own timer inside `UI.keyEchoMs` at
//    the median; a stream's last chunk inside a frame of the clock; none lost;
//  · **the terminal's own writes** — the trace carries every frame's three numbers from the owner's machine,
//    and no write there took longer than a frame.
//
// A trace under `traces/` is a permanent case, the owner's gesture and not a synthetic one; the round trip
// below proves the harness on a gesture the stand records through the real writer. The stand is centred so
// the wheel has room either way, and the owner's presses are left out of the feed: they landed on the owner's
// screen, and the stand draws something else where they fell.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UI } from '../../core/budgets.js';
import { FRAME_MS } from '../../ui/coalesce.js';
import { sleep } from '../../core/time.js';
import { parseMouse } from '../../ui/mouse.js';
import { DIFF_PANE } from '../../ui/cockpit-tree.js';
import type { Room } from '../../ui/screens/scroll.js';
import { parseTrace, type Traced } from '../../engine/trace.js';
import type { Size } from '../../engine/grid.js';
import { NO_GESTURE, STREAM_MS } from '../../engine/wheel.js';
import { agreed, carried, fresh, noted as mirrored, type Branch } from './replay-mirror.js';
import { dirOf, judge, SLACK_MS, type Judged, type Report, type Sample } from './replay-judge.js';
import { untilPainted, withTimeline } from './wheel.js';
import { DECIMALS, IN_DOCK, IN_PANE_COLUMN, sgr, timing, unfolded, WHEEL_DOWN, WHEEL_UP, withCrew, type Booted, type BootOptions, type Check } from './stand.js';

/** Where the owner's traces live once captured: each file one case, named after the file. */
const TRACES_DIR = 'src/evals/e77/traces';
const TRACE_SUFFIX = '.trace';
/** An idle gap in the trace is replayed as at most this: what the wheel does in a second of nothing is nothing,
 *  and a sixty-second trace with a long pause in it should not cost the suite the pause. */
const IDLE_CAP_MS = 1000;
/** A tail not paid by then is not being paid: many frames past what the largest chunk of a trace needs. */
const TAIL_MS = 500;
const POLL_MS = 1;
const US_PER_MS = 1000;
const ESCAPE = 27;
const ESC = String.fromCharCode(ESCAPE);
/** Every SGR report in a chunk, with the escape — what the decoder cuts out of it. */
const REPORTS = new RegExp(`${ESC}\\[<\\d+;\\d+;\\d+[Mm]`, 'gu');
/** A report's own bytes, without the escape: the form `parseMouse` reads. */
const STRIP = 1;
/** A report's cell, one-based, as the terminal numbers it. */
const ONE = 1;

type Wheel = { readonly up: boolean; readonly col: number; readonly row: number };
type Cell = { readonly col: number; readonly row: number };
type Region = NonNullable<ReturnType<Booted['app']['regionAt']>>;
/** What the feed keeps per region: a cell inside it to read it by, and the stream in progress there — numbered
 *  by its first report, which is how the judge groups the reports back (the feed decides where a stream ends,
 *  because it is the feed that waits a tail out there). */
type Seen = { readonly cell: Cell; stream: { readonly n: number; lastAt: number; readonly up: boolean } | null };

type Replayed = { readonly reports: readonly Report[]; readonly samples: readonly Sample[]; readonly ends: ReadonlyMap<number, number>; readonly cuts: ReadonlySet<number>; readonly misread: number; readonly notchPaints: readonly number[]; readonly streamPaints: readonly number[]; readonly inputs: number; readonly pressed: number; readonly inferred: Size | null };

/** The size the trace was captured at. A trace that predates the resize line and reports cells beyond its
 *  header's size was captured in a window that grew after the header was written (the owner's first): the
 *  largest cell it reports is the least the window was, and the stand is booted at that, and says so. */
const sizeOf = (t: Traced): { readonly size: Size; readonly inferred: Size | null } => {
  if (t.resizes.length > 0) return { size: t.header.size, inferred: null };
  const cells = t.inputs.flatMap((i) => [...i.bytes.matchAll(REPORTS)].flatMap((m) => {
    const at = parseMouse(m[0].slice(STRIP));
    return at === null ? [] : [{ cols: at.column + ONE, rows: at.row + ONE }];
  }));
  const size = cells.reduce((s, c) => ({ cols: Math.max(s.cols, c.cols), rows: Math.max(s.rows, c.rows) }), t.header.size);
  return size.cols === t.header.size.cols && size.rows === t.header.size.rows ? { size, inferred: null } : { size, inferred: size };
};

/** One cell inside every region the stand draws, found by walking the screen on a coarse grid. */
const regionsOf = (stand: Booted, size: Size): readonly { readonly id: string; readonly cell: Cell; readonly room: Room | null; readonly back: number }[] => {
  const out = new Map<string, { readonly id: string; readonly cell: Cell; readonly room: Room | null; readonly back: number }>();
  for (let row = 0; row < size.rows; row += GRID) {
    for (let col = 0; col < size.cols; col += GRID) {
      const r = stand.app.regionAt(col, row);
      if (r !== null && !out.has(r.id)) out.set(r.id, { id: r.id, cell: { col, row }, room: r.room, back: r.back });
    }
  }
  return [...out.values()];
};

/** Every region scrolled to the middle of what it holds, so the wheel has room either way: the owner's gesture
 *  goes wherever it went on their screen, and a stand whose dock opens at its live end would take a wheel down
 *  as nothing to do — and judge nothing. A sidebar half, with no room to read, is moved a few entries. */
const centred = async (stand: Booted, size: Size): Promise<Booted> => {
  for (const r of regionsOf(stand, size)) {
    const rows = r.room === null ? HALF_ENTRIES : Math.floor(Math.max(0, r.room.total - r.room.shown) / HALF) - r.back;
    // The first report is a notch of `UI.wheelLines`; every report after it inside the frame is one row.
    const button = r.room === null || dirOf({ ...r, up: true }, DIFF_PANE) < 0 ? WHEEL_DOWN : WHEEL_UP;
    for (let i = 0; i < Math.max(0, rows - (UI.wheelLines - 1)); i += 1) stand.term.feed(sgr(button, r.cell.col, r.cell.row));
    stand.app.flush();
  }
  // The centring was a stream; the trace's first report must not be read as its continuation.
  await sleep(STREAM_MS + FRAME_MS);
  return stand;
};
/** Every fifth cell: finer than any region the cockpit draws. */
const GRID = 5;
const HALF = 2;
const HALF_ENTRIES = 3;

/** The stand a trace is fed into: the owner's terminal size and the cockpit's kept edges from the trace's own
 *  header, with something to scroll in every region — a crew, a worker with a timeline, the dock's conversation,
 *  every file of the diff pressed open — and every region halfway through it. */
const replayStand = async (t: Traced, size: Size): Promise<Booted> => {
  const o: BootOptions = { cols: size.cols, rows: size.rows, sizes: t.header.sizes };
  return centred(unfolded(await withTimeline(await withCrew(o))), size);
};

/** The wheel reports in a chunk, each with the cell it was over. A report cut across two chunks — the terminal
 *  owes nobody whole sequences — is carried to the next chunk, for the reading only: the bytes are fed as they came. */
const reportsIn = (chunk: string, carried: string): { readonly wheels: readonly Wheel[]; readonly carry: string } => {
  const text = carried + chunk;
  const wheels = [...text.matchAll(REPORTS)].flatMap((m) => {
    const at = parseMouse(m[0].slice(STRIP));
    return at?.kind === 'wheel' && !at.shift && !at.sideways ? [{ up: at.wheelUp, col: at.column, row: at.row }] : [];
  });
  const tail = text.lastIndexOf(ESC);
  const carry = tail >= 0 && !/[Mm]$/u.test(text.slice(tail)) ? text.slice(tail) : '';
  return { wheels, carry };
};

type Feeding = { readonly stand: Booted; readonly origin: number; /** Every reading of the rule the clock allows so far (`replay-mirror.ts`). */ branches: readonly Branch[]; carry: string; readonly seen: Map<string, Seen>; readonly reports: Report[]; /** The chunk's reports before their rows are known. */ readonly pending: Report[]; /** Chunks no reading of the rule agreed with the client's credit on. */ misread: number; readonly samples: Sample[]; /** Where each stream's region stood once its tail was paid, by the stream's number. */ readonly ends: Map<number, number>; /** The streams a reversal cut short. */ readonly cuts: Set<number>; /** Presses, drags and releases left out of the feed. */ pressed: number };

/** The chunk with its presses, drags and releases taken out. The owner's presses landed on the owner's screen
 *  — a row of their crew, their dock's edge — and the stand draws something else there: a press on the repo the
 *  stand draws at that cell switched the whole cockpit away from the dock the gesture was over, and the
 *  first replay judged a wheel over nothing. The wheel and the pointer's moves are the gesture; they are fed. */
const unpressed = (bytes: string, f: Feeding): string =>
  bytes.replaceAll(REPORTS, (report) => {
    const at = parseMouse(report.slice(STRIP));
    if (at === null || at.kind === 'wheel' || at.kind === 'move') return report;
    f.pressed += 1;
    return '';
  });

/** The stand's clock as the pointer reads it, from the replay's start. */
const clock = (f: Feeding): number => Date.now() - f.origin;

/** A region's place now: what the pointer's own reading says (R7). */
const placeOf = (f: Feeding, cell: Cell): { readonly back: number; readonly owed: number } | null => {
  const r = f.stand.app.regionAt(cell.col, cell.row);
  return r === null ? null : { back: r.back, owed: r.owed };
};

/** Every region seen so far, sampled at this write of the terminal. */
const sampled = (f: Feeding): void => {
  const at = clock(f);
  for (const [id, seen] of f.seen) {
    const place = placeOf(f, seen.cell);
    if (place !== null) f.samples.push({ id, at, back: place.back });
  }
};

/** The tail waited out: the region's place once nothing is owed on it, or where it stands by `TAIL_MS`. */
const paidOut = async (f: Feeding, cell: Cell): Promise<number> => {
  const t0 = Date.now();
  while (Date.now() - t0 < TAIL_MS && (placeOf(f, cell)?.owed ?? 0) !== 0) await sleep(POLL_MS);
  return placeOf(f, cell)?.back ?? 0;
};

/** A stream in progress on a region closed where this report says so: a `STREAM_MS` or more after the stream's
 *  last report its tail is waited out and its end read, so its total can be judged; the other way inside the
 *  window cuts it — the tail is the client's to forgive, and the total nobody's to assert. */
const closed = async (f: Feeding, seen: Seen, w: Wheel): Promise<boolean> => {
  const s = seen.stream;
  if (s === null) return false;
  const over = clock(f) - s.lastAt >= STREAM_MS + SLACK_MS;
  const turned = s.up !== w.up;
  if (over) f.ends.set(s.n, await paidOut(f, seen.cell));
  else if (turned) f.cuts.add(s.n);
  if (over || turned) seen.stream = null;
  return turned;
};

/** How far a region can still go the wheel's way: a sidebar half only stops at its top. */
const ahead = (r: { readonly id: string; readonly room: Room | null; readonly back: number }, w: Wheel): number => {
  if (r.room === null) return w.up ? r.back : Infinity;
  return dirOf({ ...r, up: w.up }, DIFF_PANE) > 0 ? Math.max(0, r.room.total - r.room.shown) - r.back : r.back;
};

/** The region a report is over, remembered by a cell inside it. */
const regionOf = (f: Feeding, w: Wheel): { readonly region: Region; readonly seen: Seen } | null => {
  const region = f.stand.app.regionAt(w.col, w.row);
  if (region === null) return null;
  const seen = f.seen.get(region.id) ?? { cell: { col: w.col, row: w.row }, stream: null };
  f.seen.set(region.id, seen);
  return { region, seen };
};

/** A region's debt and place as one number, signed up, as the client credits a report: what it owes plus
 *  what it has already moved (`back` counts the diff down and every other pane up; a half counts down). */
const creditOf = (r: Pick<Region, 'id' | 'room'>, place: { readonly back: number; readonly owed: number }): number => place.owed + place.back * dirOf({ ...r, up: true }, DIFF_PANE);

/** One report's region and place, read before the chunk is fed: which region, a cell to read it by, where it
 *  stood and what it was credited (`creditOf`), and whether it had anywhere to go — a report at a region's end
 *  moves nothing, and paints nothing. */
type Noted = { readonly r: Region; readonly seen: Seen; readonly w: Wheel; readonly back: number; readonly credit: number; readonly room: boolean };
const noted = (f: Feeding, w: Wheel): Noted | null => {
  const found = regionOf(f, w);
  if (found === null) return null;
  const { region: r, seen } = found;
  const place = placeOf(f, seen.cell) ?? { back: r.back, owed: r.owed };
  return { r, seen, w, back: place.back, credit: creditOf(r, place), room: ahead({ ...r, back: place.back }, w) > 0 };
};

/** A report put in its stream and on the mirror, at the clock reading the chunk was fed on — the pointer read
 *  its own clock inside the same tick, so a boundary reading (a frame, `STREAM_MS`) is the same on both sides. */
const entered = (f: Feeding, n: Noted, at: number): void => {
  const { r, seen, w } = n;
  if (seen.stream === null) seen.stream = { n: f.reports.length + f.pending.length, lastAt: at, up: w.up };
  else seen.stream.lastAt = at;
  f.pending.push({ id: r.id, room: r.room, up: w.up, at, rows: 0, back: n.back, stream: seen.stream.n });
  f.branches = mirrored(f.branches, r, w, at);
};

type Step = { readonly at: number } & ({ readonly input: Traced['inputs'][number] } | { readonly resize: Size });
/** The trace's inputs and resizes as one timeline. */
const stepsOf = (t: Traced): readonly Step[] => [...t.inputs.map((i): Step => ({ at: i.at, input: i })), ...t.resizes.map((r): Step => ({ at: r.at, resize: r.size }))].sort((a, b) => a.at - b.at);

/** The client's credit over the chunk on every region it touched, signed up — or nothing where a region
 *  reached its end or turned around, because there the client forgives rows and the rule's count is moot. */
const credited = (f: Feeding, notes: readonly Noted[], o: { readonly turned: boolean }): Readonly<Record<string, number>> | null => {
  const out: Record<string, number> = {};
  for (const n of notes) {
    const place = placeOf(f, n.seen.cell);
    if (place === null) return null;
    const room = n.r.room;
    const atEnd = room === null ? place.back === 0 : place.back === 0 || place.back === Math.max(0, room.total - room.shown);
    if (atEnd || o.turned) return null;
    // The first note of a region carries what it was credited before the chunk; the others the same.
    out[n.r.id] = creditOf(n.r, place) - (notes.find((m) => m.r.id === n.r.id)?.credit ?? n.credit);
  }
  return out;
};

/** One chunk fed, its wheel reports read ahead through the mirror and settled against the client's credit
 *  after: whether it is the last chunk before a pause — a lone notch, or the last of a stream — and, if so,
 *  how long its paint took. Inside a gesture the next report is due before the frame would be, and waiting
 *  there would be the stand slowing the hand down. */
/** The chunk settled against the client once it is in: the branches its credit agrees with keep, the reports
 *  take their rows from the first of them, and a chunk no branch agrees with is counted as misread. */
const settled = (f: Feeding, notes: readonly Noted[], o: { readonly turned: boolean }): void => {
  const credit = credited(f, notes, o);
  const { kept, agrees } = credit === null ? { kept: f.branches, agrees: true } : agreed(f.branches, credit);
  if (!agrees) f.misread += 1;
  const rows = kept[0]?.rows ?? [];
  f.reports.push(...f.pending.splice(0).map((r, i) => ({ ...r, rows: rows[i] ?? 0 })));
  f.branches = carried(kept);
};

const streaming = (f: Feeding): boolean => f.branches.some((b) => b.gesture.streaming);

const fed = async (f: Feeding, bytes: string, o: { readonly pause: boolean }): Promise<{ readonly kind: 'notch' | 'stream'; readonly ms: number } | null> => {
  const { wheels, carry } = reportsIn(bytes, f.carry);
  f.carry = carry;
  const was = streaming(f);
  // The waits first, then every report on one reading of the clock, then the feed: nothing yields between.
  let turned = false;
  for (const w of wheels) {
    const found = regionOf(f, w);
    if (found !== null) turned = (await closed(f, found.seen, w)) || turned;
  }
  const notes = wheels.map((w) => noted(f, w)).filter((n) => n !== null);
  const fedAs = unpressed(bytes, f);
  const wrote = f.stand.term.written.length;
  // The clock read last, the feed at once: the frame was rebuilt above if it had to be, not between the two.
  const at = clock(f);
  f.stand.term.feed(fedAs);
  for (const n of notes) entered(f, n, at);
  settled(f, notes, { turned });
  if (!notes.some((n) => n.room) || !o.pause) return null;
  return { kind: wheels.length === 1 && !was && !streaming(f) ? 'notch' : 'stream', ms: await untilPainted(f.stand.term, wrote) };
};

/** The trace fed into a fresh stand at its own pace, resizing the stand where the terminal was resized. Every
 *  input — keys, clicks, moves, the terminal's replies — is fed exactly as it came; the wheel reports are read
 *  ahead of the feed, and every region seen is sampled at every write of the terminal. */
const replay = async (t: Traced, stand: Booted, inferred: Size | null): Promise<Replayed> => {
  const f: Feeding = { stand, origin: Date.now(), branches: [fresh(NO_GESTURE)], carry: '', seen: new Map(), reports: [], pending: [], misread: 0, samples: [], ends: new Map(), cuts: new Set(), pressed: 0 };
  const off = stand.term.onWrite(() => { sampled(f); });
  const paints: { readonly kind: 'notch' | 'stream'; readonly ms: number }[] = [];
  const steps = stepsOf(t);
  let last = 0;
  let due = Date.now();
  for (const [i, step] of steps.entries()) {
    const gap = Math.min(IDLE_CAP_MS, (step.at - last) / US_PER_MS);
    last = step.at;
    // The wait is from the previous step's own moment, so a paint watched for shifts nothing after it.
    due = Math.max(due, Date.now()) + gap;
    if (due - Date.now() >= 1) await sleep(due - Date.now());
    if ('resize' in step) {
      stand.term.resize(step.resize);
      continue;
    }
    const next = steps[i + 1];
    const paint = await fed(f, step.input.bytes, { pause: next === undefined || (next.at - step.at) / US_PER_MS >= FRAME_MS });
    if (paint !== null) paints.push(paint);
  }
  for (const seen of f.seen.values()) {
    if (seen.stream !== null) f.ends.set(seen.stream.n, await paidOut(f, seen.cell));
  }
  off();
  const of = (kind: 'notch' | 'stream'): readonly number[] => paints.filter((p) => p.kind === kind).map((p) => p.ms);
  return { reports: f.reports, samples: f.samples, ends: f.ends, cuts: f.cuts, misread: f.misread, notchPaints: of('notch'), streamPaints: of('stream'), inputs: t.inputs.length, pressed: f.pressed, inferred };
};

/** What went wrong first, in words — or nothing. */
const saidOf = (j: Judged, inferred: Size | null): string => {
  const over = j.overpaid[0];
  const first = j.wrong[0];
  return [
    over === undefined ? '' : ` · first overpaid at ${String(Math.round(over.at))} ms: ${String(over.rows)} rows in one frame, the rule allowed ${String(over.allowed)}`,
    first === undefined ? '' : ` · first wrong total at ${String(Math.round(first.reports[0]?.at ?? 0))} ms over ${first.id}: moved ${String(first.moved)}, the reports owed ${String(first.want)}`,
    inferred === null ? '' : ' · size inferred from the largest cell reported (the trace predates the resize line)',
  ].join('');
};

/** The assertions over one replay, as one check named after the trace. */
const judged = (name: string, t: Traced, r: Replayed): Check => {
  const j: Judged = judge(r.reports, r.samples, { ends: r.ends, cuts: r.cuts, diff: DIFF_PANE });
  const lost = [...r.notchPaints, ...r.streamPaints].filter((ms) => ms < 0).length;
  const notch = timing(r.notchPaints.filter((ms) => ms >= 0));
  const stream = timing(r.streamPaints.filter((ms) => ms >= 0));
  const slowWrites = t.frames.filter((f) => f.write > FRAME_MS).length;
  const slowFrames = t.frames.filter((f) => f.plan + f.paint + f.write > FRAME_MS).length;
  const notched = r.notchPaints.length === 0 || notch.median <= UI.keyEchoMs;
  const ok = r.reports.length > 0 && r.misread === 0 && j.overpaid.length === 0 && j.wrong.length === 0 && j.reversed === 0 && lost === 0 && notched && slowWrites === 0;
  const cadence = timing(j.gapMs);
  return {
    id: `e77-replay-${name}`,
    what: `the trace ${name} (${t.header.program || 'unnamed'} ${String(t.header.size.cols)}x${String(t.header.size.rows)}) replays on the stand as the wheel's own rule says: every chunk read as the rule reads it, every frame paid by halves, every stream its total, never a reversal, every notch painted, no write over a frame`,
    ok,
    detail: `${String(r.inputs)} inputs (${String(r.pressed)} presses left out) · ${String(r.reports.length)} wheel reports in ${String(j.streams)} streams (${String(j.cut)} cut by a reversal), ${String(r.misread)} chunks misread · ${String(j.frames)} frames, ${String(j.overpaid.length)} overpaid, gap median ${cadence.median.toFixed(DECIMALS)} ms · ${String(j.wrong.length)} wrong totals · ${String(j.reversed)} reversed · ${String(r.notchPaints.length)} notches paint median ${notch.median.toFixed(DECIMALS)} ms, ${String(r.streamPaints.length)} stream ends median ${stream.median.toFixed(DECIMALS)} ms worst ${stream.worst.toFixed(DECIMALS)} ms, ${String(lost)} lost · the terminal's frames: ${String(slowWrites)} writes and ${String(slowFrames)} frames over ${String(FRAME_MS)} ms of ${String(t.frames.length)}${saidOf(j, r.inferred)}`,
  };
};

/** The traces on disk, the owner's own: none yet is said, never passed over in silence. */
const tracesOnDisk = (): readonly { readonly name: string; readonly text: string }[] => {
  const files = ((): string[] => {
    try {
      return readdirSync(TRACES_DIR).filter((f) => f.endsWith(TRACE_SUFFIX)).sort();
    } catch {
      return [];
    }
  })();
  return files.map((f) => ({ name: f.slice(0, -TRACE_SUFFIX.length), text: readFileSync(join(TRACES_DIR, f), 'utf8') }));
};

/** A gesture the stand records through the real writer: notches a frame and a half apart over the dock, a
 *  trackpad's chunks — one report, then eight in one read, as Terminal.app lands them (the owner's trace) —
 *  the way back, a key — then read back and replayed on a fresh stand. Proves the round trip end to end: the
 *  bytes, the stamps, the rule, the paint — and that a chunk paid whole is caught. */
const NOTCHES = 6;
const NOTCH_GAP_MS = FRAME_MS + FRAME_MS / HALF;
const CHUNKS = 3;
const CHUNK = 8;
const CHUNK_GAP_MS = 30;
const recorded = async (file: string): Promise<Traced> => {
  process.env['BRIEFY_TRACE_INPUT'] = file;
  const stand = await withCrew();
  delete process.env['BRIEFY_TRACE_INPUT'];
  const spin = async (button: number, n: number, gapMs: number): Promise<void> => {
    for (let i = 0; i < n; i += 1) {
      stand.term.feed(sgr(button, IN_PANE_COLUMN, IN_DOCK));
      await sleep(gapMs);
    }
  };
  await spin(WHEEL_UP, NOTCHES, NOTCH_GAP_MS);
  for (let i = 0; i < CHUNKS; i += 1) {
    stand.term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_DOCK));
    stand.term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_DOCK).repeat(CHUNK));
    await sleep(CHUNK_GAP_MS);
  }
  await sleep(NOTCH_GAP_MS);
  await spin(WHEEL_DOWN, NOTCHES, NOTCH_GAP_MS);
  stand.term.feed('x');
  await sleep(NOTCH_GAP_MS);
  stand.app.quit();
  await stand.app.done;
  const read = parseTrace(readFileSync(file, 'utf8'));
  if (read === null) throw new Error(`${file} is not a trace`);
  return read;
};

export const replayChecks = async (o: { readonly scratch: string; readonly write: (line: string) => void }): Promise<readonly Check[]> => {
  const own = await recorded(join(o.scratch, 'roundtrip.trace'));
  const cases = [{ name: 'roundtrip', traced: own }, ...tracesOnDisk().map((t) => ({ name: t.name, traced: parseTrace(t.text) }))];
  if (cases.length === 1) o.write(`  --  no owner trace under ${TRACES_DIR} yet: run the client with BRIEFY_TRACE_INPUT=1, scroll for a minute, and copy <home>/input.trace there`);
  const out: Check[] = [];
  for (const c of cases) {
    if (c.traced === null) {
      out.push({ id: `e77-replay-${c.name}`, what: 'a trace on disk reads as one', ok: false, detail: 'not a trace this writer wrote' });
      continue;
    }
    const { size, inferred } = sizeOf(c.traced);
    const stand = await replayStand(c.traced, size);
    const r = await replay(c.traced, stand, inferred);
    stand.app.quit();
    out.push(judged(c.name, c.traced, r));
  }
  return out;
};
