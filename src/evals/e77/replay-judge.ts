// What a replayed trace is judged on (T21 step 3, 2026-09-17). The owner's first trace replayed green under the
// old judge — every chunk moved exactly the rows the rule said — and the owner still saw it fluctuate, because
// the rule was right and the *cadence* was wrong: a chunk of eight reports moved eight rows in the frame it
// came, the next chunk of one moved one, and the frames came five to sixty milliseconds apart. So the judge
// now reads **frames**, not chunks: every write the stand's terminal takes is a frame, and the rows a region
// moved between two frames is what the eye saw.
//
// A **stream** is the reports on one region in one direction with less than `STREAM_MS` between them — one
// movement of the finger; the feed numbers them as it goes, because it is the feed that waits a stream's
// tail out before the next begins. Per stream:
//  · **paid by halves** — no frame moves more than `stepOf` allows of what was owed and unpaid at that
//    moment: a notch or less whole, more by halves. The old client paid a chunk whole and fails this;
//  · **the total** — once the tail is paid, the region moved exactly what the reports owed (a range where a
//    report's reading depends on a millisecond), held inside its room. A stream the finger reversed inside
//    `STREAM_MS` is cut: its tail is forgiven by design, so its total is nobody's to assert;
//  · **no reversal** — no frame moved the region against the wheel.
import { clampBack, type Room } from '../../ui/screens/scroll.js';
import { stepOf } from '../../engine/wheel.js';

/** The gesture rule reads the stand's own millisecond clock: a report this close to a boundary could fall
 *  either side of it, and either reading is right. */
export const SLACK_MS = 2;

/** One wheel report as the mirror read it at feed time: the region it was over, which way, when (the stand's
 *  clock, ms), what it owed, and the region's place before it. */
export type Report = { readonly id: string; readonly room: Room | null; readonly up: boolean; readonly at: number; /** What it owed along its wheel, on the reading of the rule the client's own credit agreed with (`replay-mirror.ts`). */ readonly rows: number; readonly back: number; /** The stream the feed put it in, by the number of the stream's first report. */ readonly stream: number };
/** A region's place at one write of the terminal. */
export type Sample = { readonly id: string; readonly at: number; readonly back: number };

/** Which way `back` moves along the wheel: the diff opens at its top and counts down, every other pane opens
 *  at its live end and counts back (`cockpit-tree.ts upIs`); a sidebar half counts entries from its top. */
export const dirOf = (r: { readonly id: string; readonly room: Room | null; readonly up: boolean }, diff: string): number => (r.room === null ? (r.up ? -1 : 1) : (r.id === diff ? -1 : 1) * (r.up ? 1 : -1));

type Stream = { readonly n: number; readonly id: string; readonly dir: number; readonly reports: readonly Report[]; /** The next stream on this region turned the wheel around inside `STREAM_MS`: the tail was forgiven. */ readonly cut: boolean; readonly until: number };
/** One frame of a stream: when, how many rows along the wheel, and the most the rule allowed then. */
type Frame = { readonly at: number; readonly rows: number; readonly allowed: number };
export type Judged = { readonly streams: number; readonly frames: number; readonly overpaid: readonly Frame[]; readonly wrong: readonly (Stream & { readonly moved: number; readonly want: number })[]; readonly reversed: number; readonly cut: number; readonly gapMs: readonly number[] };

/** The streams as the feed numbered them, each with its region, its way, and where the next on its region begins. */
const streamsOf = (reports: readonly Report[], o: { readonly cuts: ReadonlySet<number>; readonly diff: string }): readonly Stream[] => {
  const runs = new Map<number, Report[]>();
  for (const r of reports) runs.set(r.stream, [...(runs.get(r.stream) ?? []), r]);
  const out = [...runs.entries()].map(([n, rs]) => ({ n, id: rs[0]?.id ?? '', dir: dirOf(rs[0] ?? { id: '', room: null, up: true }, o.diff), reports: rs }));
  return out.map((s, i) => {
    const next = out.slice(i + 1).find((x) => x.id === s.id);
    return { ...s, cut: o.cuts.has(s.n), until: next?.reports[0]?.at ?? Infinity };
  });
};

/** How far a stream's region should have moved once its tail is paid: the rows owed in the wheel's direction,
 *  held inside the room as `release` holds them. */
const wanted = (s: Stream, start: number): number => {
  const room = s.reports[0]?.room ?? null;
  const held = (back: number): number => (room === null ? Math.max(0, back) : clampBack(back, room));
  return Math.abs(held(start + s.dir * s.reports.reduce((n, r) => n + r.rows, 0)) - start);
};

/** The frames of one stream: the writes on its region from its first report until the next stream's, as rows
 *  along the wheel, each with the most the rule allowed — a notch, or half of what was owed and unpaid. */
const framesOf = (s: Stream, samples: readonly Sample[]): readonly Frame[] => {
  const from = s.reports[0]?.at ?? 0;
  const own = samples.filter((x) => x.id === s.id && x.at >= from && x.at < s.until);
  let back = s.reports[0]?.back ?? 0;
  let paid = 0;
  return own.flatMap((x): Frame[] => {
    const rows = (x.back - back) * s.dir;
    back = x.back;
    if (rows === 0) return [];
    const owed = s.reports.filter((r) => r.at <= x.at).reduce((n, r) => n + r.rows, 0) - paid;
    paid += rows;
    return [{ at: x.at, rows, allowed: Math.abs(stepOf(owed)) }];
  });
};

/** Every stream of the trace judged: what it paid a frame, where it ended, and whether it ever turned. `ends`
 *  is the region's place after each stream's tail was waited out, by the stream's number. */
export const judge = (reports: readonly Report[], samples: readonly Sample[], o: { readonly ends: ReadonlyMap<number, number>; readonly cuts: ReadonlySet<number>; readonly diff: string }): Judged => {
  const streams = streamsOf(reports, o);
  const frames = streams.map((s) => framesOf(s, samples));
  const overpaid = frames.flat().filter((f) => f.rows > f.allowed);
  const reversed = frames.flat().filter((f) => f.rows < 0).length;
  const wrong = streams.flatMap((s) => {
    const start = s.reports[0]?.back ?? 0;
    const end = o.ends.get(s.n);
    if (s.cut || end === undefined) return [];
    const want = wanted(s, start);
    const moved = Math.abs(end - start);
    return want === moved ? [] : [{ ...s, moved, want }];
  });
  const gapMs = frames.flatMap((fs) => fs.slice(1).map((f, i) => f.at - (fs[i]?.at ?? f.at)));
  return { streams: streams.length, frames: frames.flat().length, overpaid, wrong, reversed, cut: streams.filter((s) => s.cut).length, gapMs };
};
