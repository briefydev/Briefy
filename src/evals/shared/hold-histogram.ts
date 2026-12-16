// The loop-hold histogram (scale step 0): every hold a daemon's log says, by day and by cause, and whether the daemon
// was working or waiting through it — the measure each scale step is gated on, before and after (design §4.1,
// `notes/research-scale-architecture-2026-10.md`). E171 names one run's worst holds (`measure.ts holdsOf`);
// this reads the live log across every daemon that wrote it. `scripts/holds.mts` prints it.
import { percentile } from '../../core/stats.js';
import { holdsIn, stampOf, UNMARKED, type LoggedHold } from '../../harness/serve.js';

/** A hold whose process spent at least this share of its span on CPU was our own code working — work only moving it off
 *  the loop removes. */
const CPU_BOUND_SHARE = 0.8;
/** Under this share the process was waiting: starved by a Mac short of memory, or blocked in a synchronous call. */
const WAITING_SHARE = 0.3;
const P50 = 0.5;
const P90 = 0.9;
const P99 = 0.99;

export type Kind = 'cpu-bound' | 'mixed' | 'waiting';

type Part = { readonly holds: number; readonly ms: number };
/** Holds counted and summed, split by kind, with the nearest-rank spread of their lengths (NaN of none). */
export type Tally = Part & { readonly kinds: Readonly<Record<Kind, Part>>; readonly p50: number; readonly p90: number; readonly p99: number; readonly max: number };
/** One cause's holds: every hold it ran in, and those where it was the only marked work. */
type Cause = { readonly cause: string; readonly all: Tally; readonly alone: Tally };
export type Histogram = {
  /** The log's first and last stamped line: the window the holds were said in. */
  readonly from: number | null;
  readonly to: number | null;
  /** The daemons' holds; a repo host's loop is its own (`hosts`). */
  readonly all: Tally;
  /** Every day the log wrote a line on, a day with no hold among them; `unstamped` for holds on lines without a stamp. */
  readonly days: readonly (Tally & { readonly day: string })[];
  /** A hold is charged to each piece of work running in it, so causes overlap; the most held first. */
  readonly causes: readonly Cause[];
  readonly hosts: Part;
};

const UNSTAMPED = 'unstamped';

const kindOf = (h: LoggedHold): Kind => {
  const share = h.spanMs > 0 ? h.cpuMs / h.spanMs : 0;
  if (share >= CPU_BOUND_SHARE) return 'cpu-bound';
  return share < WAITING_SHARE ? 'waiting' : 'mixed';
};

const partOf = (holds: readonly LoggedHold[]): Part => ({ holds: holds.length, ms: holds.reduce((sum, h) => sum + h.ms, 0) });
const kindPart = (holds: readonly LoggedHold[], kind: Kind): Part => partOf(holds.filter((h) => kindOf(h) === kind));

const tallyOf = (holds: readonly LoggedHold[]): Tally => {
  const sorted = holds.map((h) => h.ms).sort((a, b) => a - b);
  return {
    ...partOf(holds),
    kinds: { 'cpu-bound': kindPart(holds, 'cpu-bound'), mixed: kindPart(holds, 'mixed'), waiting: kindPart(holds, 'waiting') },
    p50: percentile(sorted, P50),
    p90: percentile(sorted, P90),
    p99: percentile(sorted, P99),
    max: sorted.at(-1) ?? Number.NaN,
  };
};

const grouped = (holds: readonly LoggedHold[], keysOf: (h: LoggedHold) => readonly string[]): Map<string, LoggedHold[]> => {
  const groups = new Map<string, LoggedHold[]>();
  for (const h of holds) {
    for (const key of keysOf(h)) {
      const group = groups.get(key);
      if (group === undefined) groups.set(key, [h]);
      else group.push(h);
    }
  }
  return groups;
};

const workOf = (h: LoggedHold): readonly string[] => (h.running.length === 0 ? [UNMARKED] : h.running);

/** The histogram of every hold `log` says. `dayOf` names a moment's day: the viewer's own date for a person, UTC in a
 *  test. */
export const histogramOf = (log: string, dayOf: (at: number) => string): Histogram => {
  const stamps = log.split('\n').flatMap((line) => {
    const at = stampOf(line);
    return at === null ? [] : [at];
  });
  const held = holdsIn(log);
  const daemon = held.filter((h) => h.process === 'the daemon');
  const byDay = grouped(daemon, (h) => [h.at === null ? UNSTAMPED : dayOf(h.at)]);
  const days = [...new Set([...stamps.map(dayOf), ...byDay.keys()])].sort();
  const alone = grouped(daemon.filter((h) => workOf(h).length === 1), workOf);
  return {
    from: stamps.length === 0 ? null : stamps.reduce((a, b) => Math.min(a, b)),
    to: stamps.length === 0 ? null : stamps.reduce((a, b) => Math.max(a, b)),
    all: tallyOf(daemon),
    days: days.map((day) => ({ day, ...tallyOf(byDay.get(day) ?? []) })),
    causes: [...grouped(daemon, workOf)].map(([cause, holds]) => ({ cause, all: tallyOf(holds), alone: tallyOf(alone.get(cause) ?? []) })).sort((a, b) => b.all.ms - a.all.ms),
    hosts: partOf(held.filter((h) => h.process === 'a repo host')),
  };
};
