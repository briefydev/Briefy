// How many workers may run at once (pain 9), and **whose** turn it is when a slot frees. The limit is the
// developer's review bandwidth, not a per-repo quota: one daemon serving three repos ran three times the limit,
// because each attachment counted its own (§13). One semaphore lives on the shared boot and every repo takes
// from it.
//
// It is also the only place that decides which waiting task goes next, so two pressures meet here and pull in
// opposite directions (M17 E6, P14):
//
//   - **a cache run.** A provider's prompt cache is content-keyed on the bytes in front of the ask, and a
//     brief's stable head is one repo's — so a waiter of the repo that just freed the slot is worth more than
//     the queue's head, whose prefix is cold.
//   - **fairness.** Strict FIFO after the run is not fair either: with six of repo A queued ahead of repo B,
//     the head is repo A's again, and B waits out the whole of A (§25.26 row 11).
//
// The answer is a **bounded run, then a switch**: one repo may keep the slot `CACHE.runLength` times inside the
// window, and when its run is spent the slot goes to the repo that has waited longest, not to the queue's head.
// Round-robin between repos with work, cache-warm inside each turn — the two pressures each get the half of the
// problem they are right about.
//
// Both pressures act **inside a rank** (S58, the owner's decision 2026-10-17). The load fix every other task waited on
// sat `2nd for a slot` while two new builds took the slots it was waiting for, because nothing here knew one task
// unblocks the rest. So a freed slot goes to the best rank with room first, in a fixed order: a task the owner put
// first (`/first`), a fix for a red main, a review or a review's fix (it unblocks a merge), then new build work.
// Inside that rank the bounded run and the switch decide as they always have. It is still the one queue.
//
// A rank is a priority, not a starvation (D33): a waiter that better-ranked work keeps passing climbs a rank for every
// `AGING_PASSES` grants that went past it, as far up as a heal, so a stream of heals and reviews holds a build back for
// a bounded count of grants and never for ever. The owner's `/first` stays above everything.
//
// **Memory is held in bytes, not in workers** (goal brief 4). Every start books what its worker weighs
// (`core/limits.ts startBytes`) against one budget for the whole machine, whichever repo asks — the daemon's one
// semaphore is the only place that grants, and it grants synchronously, so two starts can never book the same bytes.
// Under memory pressure the budget shrinks (`core/pressure.ts memoryBudget`) and the next start waits; nothing booked
// is ever taken back, so running work and the UI go on. One start always runs on an idle machine, as `machineHolds`
// never answers zero — and a start that weighs more than the machine's whole budget is refused, never queued for ever.
//
// Bytes are a priority's twin (front-door E4): a heavy start the budget cannot cover yet lets lighter ones go past it,
// and a stream of them held it back for ever. Passed `RESERVE_PASSES` times by starts that fitted while only its bytes
// held it, it reserves them: a start goes past it then only where both fit beside what runs (backfill), and the bytes
// that free go to it.
//
// **The queue is bounded; what unblocks work is not.** Past `SlotCaps.queued` waiting, every repo's together, a new
// build start is refused out loud the way a start too heavy for the machine is, rather than queued for ever behind a
// filer in a loop. Only new build work meets it: the owner's `/first`, a heal and a review (each unblocks work already
// done) and a start that already had its place (`rejoin`: a resume from a checkpoint, a wait carried over a restart, a
// goal's own answer, a slot taken back) always queue, and nothing waiting is ever turned out by it. Stop, steer and
// status take no slot. A carried short review that names no task carries no mark of its place and waits as new build
// work, so the bound can refuse it (`harness/tasks.ts` reads the marks).
import { CACHE } from './budgets.js';
import type { Start } from './pressure.js';
import { plural } from './words.js';

/** The ranks, best first: whatever waits in an earlier one goes before anything in a later one. */
const RANKS = ['first', 'heal', 'review', 'build'] as const;
export type Rank = (typeof RANKS)[number];
const rankAt = (rank: Rank): number => RANKS.indexOf(rank);
/** **Aging** (D33): a waiter climbs one rank for every this many slots that went past it to a better rank while it
 *  could have taken them, as far up as a heal — so a stream of heals and reviews holds a build back for a bounded
 *  count of grants, never for ever. Counted in grants passed, not on the clock, so a clock jump ages nobody (D42);
 *  a held waiter and one whose repo is at its own cap are not passed over by rank, so they do not age. The owner's
 *  `/first` is the owner's: nothing ages into it. */
const AGING_PASSES = 4;
const AGED_TOP = rankAt('heal');
/** **Reservation** (front-door E4): a waiter only its bytes hold back reserves them once this many starts went past it. */
const RESERVE_PASSES = AGING_PASSES;

/** What bounds a start, asked at every decision rather than fixed at boot: a limit the owner changes is live
 *  from the next spawn, which is the whole of P14 (`harness/limits.ts` answers both). */
export type SlotCaps = {
  /** Tasks this daemon may run at once, the machine's own ceiling already applied — and, for a start placed as `start`
   *  says, under the pressure that start meets (a plan's pace only for one placed on that plan, S213). Without one, the
   *  cap a start of unknown placement meets. */
  readonly all: (start?: Start) => number;
  /** Tasks this repo may run at once. Equal to `all()` unless the repo, or a rule, asked for its own. */
  readonly here: (group: string) => number;
  /** Sessions one login may run at once, for a start placed as `start` (`core/pressure.ts loginCap`): counted over the
   *  starts placed on its adapter, whatever their repo. Without it, a login holds as many as `all`. */
  readonly login?: (start?: Start) => number;
  /** Starts that may wait at once, every repo's together (`harness/limits.ts`): at it, a new build start that would
   *  wait is refused (`QUEUE_FULL`). Without it the queue has no bound, as a check lane's has none. */
  readonly queued?: () => number;
  /** The machine's memory, in bytes (`harness/limits.ts`): what every start may book between them now — null where no
   *  memory is read, and bytes then hold nothing back — the whole machine's share, and what a start placed as `start`
   *  books for its worker. Running checks reserve bytes in this same semaphore without taking worker slots. */
  readonly memory?: { readonly budget: () => number | null; readonly ceiling: () => number; readonly cost: (start?: Start) => number };
  /** Measured worker CPU shares the load-adjusted core budget. Unknown kinds keep their existing count rule. */
  readonly cpu?: { readonly budget: () => number | null; readonly cost: (start?: Start) => number | undefined };
};

/** What a take that can never fit says (`harness/gate.ts` hands it on as the task's outcome). */
export const TOO_BIG = 'too big for this machine';
/** What a new build start refused by the queue's bound says, handed on the same way. */
export const QUEUE_FULL = 'the slot queue is full';
const MB = 1_048_576;
const mb = (bytes: number): string => `${String(Math.round(bytes / MB))} MB`;

export type Semaphore = {
  /** Resolves when a slot is free. Taken before the worker is acquired, never after: `active` only fills in once
   *  a lease exists, so a burst of starts would otherwise all pass the check at once (R20 review).
   *
   *  `group` is the repo (M17 E6): it decides both which cap applies and whose prefix is warm. `rank` is which
   *  of `RANKS` it waits in (S58) — new build work when nothing says otherwise. `start` is where the task would be
   *  placed, asked again at every decision because the ranking moves with the plans: it picks the cap the task meets.
   *  New build work that would wait past the queue's bound (`SlotCaps.queued`) is refused (`QUEUE_FULL`). */
  readonly take: (id?: string, group?: string, rank?: Rank, start?: () => Start | undefined) => Promise<void>;
  /** `take` for a start that already had its place — a resume from a checkpoint, a wait carried over a restart, a
   *  goal's own answer, a slot taken back after a vendor's window or a paused goal: the queue's bound never refuses it. */
  readonly rejoin: Semaphore['take'];
  /** A unit of the ceiling for a **sub-agent** (P15): taken now or not at all, because a worker mid-turn cannot
   *  queue. It never takes a slot a waiting task could have: a free slot is always granted to a waiter that has room
   *  the moment it frees, so whatever is still queued while one is free is held by its own repo's cap. Given back
   *  with `release`, which hands it to the queue like any slot. `parent` is the task whose worker asks: its unit meets
   *  the cap that task's own start met (S213), so a worker billed to a key fans out under a plan it does not use. */
  readonly borrow: (group?: string, parent?: string) => boolean;
  /** `group` is the repo the freed slot was working for, so the next pick can prefer its own. `id` is the task whose
   *  slot it was, so `state` stops reading the cap its start met. */
  readonly release: (group?: string, id?: string) => void;
  /** Ask the queue again with no slot freed: a cap that rose — the plan's pace or the machine's load easing
   *  (`core/pressure.ts`) — starts the waiters it now has room for, fairest first. A cap that fell stops nothing that
   *  holds a slot; it only holds the next start. */
  readonly admit: () => void;
  /** What the pane header and the bar say: how many are running, how many wait, out of how many — the most any
   *  running or waiting start meets, so work a plan's pace does not slow never reads as held by it, with or without a
   *  queue. With neither, the cap a start of unknown placement meets. */
  readonly state: () => { readonly taken: number; readonly waiting: number; readonly limit: number };
  /** The same two numbers for one repo — what its own row says when its own cap is what holds it (P14). */
  readonly here: (group: string) => { readonly running: number; readonly limit: number };
  /** Where a task stands in the queue, 1-based, or 0 when it is not waiting — the reason a row says "3rd". Every
   *  waiter of a better rank stands ahead of it, and of its own rank those queued before it. */
  readonly positionOf: (id: string) => number;
  /** The rank a waiting task waits in, or null when it is not waiting: what its row says beside its place. */
  readonly rankOf: (id: string) => Rank | null;
  /** The owner's override (`/first`): a waiting task moves to the first rank, behind only others put first before
   *  it. False when it is not waiting. It frees no slot, so it starts nothing by itself. */
  readonly first: (id: string) => boolean;
  /** Take a waiting task out of the queue: its `take` rejects, and it never counts as taken (M11.5, /kill). */
  readonly cancel: (id: string) => boolean;
  /** **A waiter held where it stands** (S197): it keeps its place but no slot goes to it, and waiters behind it go
   *  first. `why` is what its row says; '' lifts the hold and asks the queue again. A hold set before its `take` holds
   *  that take too, so a task of a paused goal never slips through on a free slot. */
  readonly hold: (id: string, why: string) => void;
  /** Why this task is held, or '' when it is not. */
  readonly heldBy: (id: string) => string;
  /** The actual admission hold for a waiter, read with its own placement and the live byte budget. */
  readonly blockedBy: (id: string) => 'memory' | 'cpu' | 'count' | 'here' | 'login' | '';
  /** Book a running check without taking a worker slot. Checks already have their own lane admission: they must
   *  progress even when workers fill the budget. The returned release is idempotent and admits waiting workers. */
  readonly reserve: (bytes: number) => () => void;
  /** The bytes every running worker and check has booked, and the budget they share now (null: memory read nowhere). The
   *  daemon's own only: what the scale eval reports beside the machine's real use. */
  readonly bytes?: () => { readonly reserved: number; readonly budget: number | null };
};

/** Where a start would be placed, asked at a decision (`harness/gate.ts`: `assign.rank`'s first choice). */
type Placing = () => Start | undefined;
/** `passed` is how many grants went past it to a better rank while it was ready to take one (`AGING_PASSES`); `skipped`,
 *  how many went past it while only its bytes held it back (`RESERVE_PASSES`). */
type Waiter = { readonly id: string; readonly group: string; readonly rank: Rank; readonly start: Placing | undefined; readonly go: () => void; readonly drop: (why: string) => void; passed: number; skipped: number };
/** The bytes one start holds: its task, or '' for a sub-agent's unit. */
type Booking = { readonly id: string | null; readonly group: string | null; readonly bytes: number; readonly start: Start | undefined };
type Read = { readonly start: Start | undefined; readonly cap: number; readonly bytes: number };

/** `now` is injectable so the window is a fact a test can state rather than a clock it has to outrun. */
export const createSemaphore = (caps: SlotCaps, now: () => number = Date.now): Semaphore => {
  const queue: Waiter[] = [];
  const running = new Map<string, number>();
  /** When each repo was last handed a slot, as a grant count rather than a clock: the switch goes to whoever
   *  has waited longest, and a machine's clock has nothing to do with that. */
  const served = new Map<string, number>();
  let taken = 0;
  let grants = 0;
  // The run of same-repo grants made back to back, and when the last one was: a repo may keep the slot inside
  // the cache window, but only `CACHE.runLength` times before it is somebody else's turn. A busy repo starving
  // every other one on the daemon is a worse bug than a cold prefix.
  let run = 0;
  let lastAt = 0;
  const held = new Map<string, string>();
  /** Where each running task was placed when it got its slot: a worker runs where it started, so this is what its cap
   *  is read off for the header and for its sub-agents. */
  const placed = new Map<string, Start | undefined>();
  const runningIn = (group: string): number => running.get(group) ?? 0;
  /** Each placement read in one call, and the cap it meets: a placement is `assign.rank`, which walks the ledger
   *  (`harness/assign.ts`), so a call asks each waiter once — never once per comparison. Null between calls. */
  let asked: Map<Placing | undefined, Read> | null = null;
  const placing = (start: Placing | undefined): Read => {
    const known = asked?.get(start);
    if (known !== undefined) return known;
    const at = start?.();
    const read = { start: at, cap: caps.all(at), bytes: caps.memory?.cost(at) ?? 0 };
    asked?.set(start, read);
    return read;
  };
  const booked: Booking[] = [];
  const reserved = (): number => booked.reduce((sum, b) => sum + b.bytes, 0);
  /** Re-read running placements so a first CPU measurement also charges workers that started before it. Checks
   *  remain in their own lane. One worker can always make progress, even if it alone exceeds the core budget. */
  const cpuFits = (start: Start | undefined): boolean => {
    const cores = caps.cpu?.cost(start);
    const b = caps.cpu?.budget() ?? null;
    if (cores === undefined || b === null || taken === 0) return true;
    const used = booked.filter((r) => r.group !== null).reduce((sum, r) => sum + (caps.cpu?.cost(r.start) ?? 1), 0);
    return used + cores <= b;
  };
  const budget = (): number | null => caps.memory?.budget() ?? null;
  /** Room on the login this start is placed on: fewer of its adapter's starts run than that login holds. */
  const loginFits = (start: Start | undefined): boolean =>
    start === undefined || caps.login === undefined || [...placed.values()].filter((s) => s?.adapter === start.adapter).length < caps.login(start);
  /** The waiter holding a reservation: the first only its bytes hold back that enough starts went past. */
  const reserving = (): Waiter | undefined => queue.find((q) => q.skipped >= RESERVE_PASSES && !held.has(q.id));
  /** These bytes fit beside every start booked — always, on a machine where nothing runs or no memory is read — and,
   *  for any start but `id`'s, beside a reserving waiter's too. */
  const fits = (bytes: number, id?: string): boolean => {
    const b = budget();
    const r = reserving();
    const ahead = r === undefined || r.id === id ? 0 : placing(r.start).bytes;
    return b === null || (reserved() === 0 && ahead === 0) || reserved() + bytes + ahead <= b;
  };
  /** More than the machine's whole share: it would wait for ever, so it is refused instead. */
  const tooBig = (bytes: number): boolean => budget() !== null && bytes > (caps.memory?.ceiling() ?? Number.POSITIVE_INFINITY);
  const tooBigWhy = (id: string, bytes: number): string =>
    `${TOO_BIG}: task #${id} needs ${mb(bytes)} for its worker, more than the ${mb(caps.memory?.ceiling() ?? 0)} every worker and check here shares`;
  /** As many wait as may, the bound read now: a new build start would join them, so it is refused instead. Never a
   *  better rank, never a start that had its place (`rejoin`), and never anyone already waiting. */
  const full = (rank: Rank): boolean => rank === 'build' && caps.queued !== undefined && queue.length >= caps.queued();
  const fullWhy = (id: string): string =>
    `${QUEUE_FULL}: task #${id} was not queued behind ${plural(queue.length, 'start')} already waiting, as many as limits let wait; /resume ${id} once some have started, or raise queued in limits`;
  /** Given back by the task it was booked for, else the group's last sub-agent unit, else the group's last booking. */
  const unbook = (group: string, id: string | undefined): void => {
    const own = id === undefined ? -1 : booked.findLastIndex((b) => b.id === id);
    const unit = own >= 0 ? own : booked.findLastIndex((b) => b.group === group && b.id === '');
    const at = unit >= 0 ? unit : booked.findLastIndex((b) => b.group === group);
    if (at >= 0) booked.splice(at, 1);
  };
  /** The cap a start meets, as its placement stands in this call. */
  const capFor = (start: Placing | undefined): number => placing(start).cap;
  /** `decide` as one call: every placement asked inside it, however often, is read once. */
  const once =
    <A extends unknown[], T>(decide: (...a: A) => T) =>
    (...a: A): T => {
      if (asked !== null) return decide(...a);
      asked = new Map();
      try {
        return decide(...a);
      } finally {
        asked = null;
      }
    };
  /** A repo at its own cap does not take a freed slot, however long it has waited. */
  const roomIn = (group: string): boolean => runningIn(group) < caps.here(group);
  /** Held back by its bytes alone: a slot and its repo have room, and it is no heavier than the machine's share. */
  const bytesOnly = (q: Waiter): boolean => {
    const { bytes } = placing(q.start);
    return !held.has(q.id) && taken < capFor(q.start) && roomIn(q.group) && loginFits(placing(q.start).start) && !tooBig(bytes) && !fits(bytes, q.id) && cpuFits(placing(q.start).start);
  };
  const grant = (group: string, id: string, start: Placing | undefined): void => {
    for (const q of queue) if (q.id !== id && bytesOnly(q)) q.skipped += 1;
    const read = placing(start);
    taken += 1;
    grants += 1;
    running.set(group, runningIn(group) + 1);
    served.set(group, grants);
    lastAt = now();
    booked.push({ id, group, bytes: read.bytes, start: read.start });
    if (id !== '') placed.set(id, read.start);
  };
  /** Room for this start now: the daemon's count, its repo's, its login's, and the machine's bytes. */
  const roomFor = (group: string, start: Placing | undefined, id: string): boolean =>
    taken < capFor(start) && roomIn(group) && loginFits(placing(start).start) && fits(placing(start).bytes, id) && cpuFits(placing(start).start);
  /** `take` for a new start, and for one that had its place (`rejoin`), which the queue's bound never refuses. */
  const enter = (bound: 'new' | 'kept') => (id = '', group = '', rank: Rank = 'build', start?: Placing): Promise<void> => {
    const { bytes } = placing(start);
    if (tooBig(bytes)) return Promise.reject(new Error(tooBigWhy(id, bytes)));
    if (!held.has(id) && roomFor(group, start, id)) {
      grant(group, id, start);
      return Promise.resolve();
    }
    // Only a start that would wait meets the bound: one with room now takes its slot whatever waits.
    if (bound === 'new' && full(rank)) return Promise.reject(new Error(fullWhy(id)));
    return new Promise((resolve, reject) => {
      queue.push({ id, group, rank, start, go: resolve, drop: (why) => { reject(new Error(why)); }, passed: 0, skipped: 0 });
    });
  };
  /** The best rank any waiter whose repo has room waits in: only that rank is in turn for a freed slot. A repo at its
   *  own cap holds its waiters out of the count, so its first-ranked task never holds another repo's build back — and
   *  so does a hold (S197), so a paused goal's heal never holds an unrelated build back either. And so does the cap its
   *  own start meets (S213): a plan-slowed task waiting first never holds back one placed on a key — nor do the bytes it
   *  books, so a heavy start the budget cannot cover yet never holds back a lighter one it can. */
  const ready = (q: Waiter): boolean => !held.has(q.id) && roomFor(q.group, q.start, q.id) && !tooBig(placing(q.start).bytes);

  /** Waiters that grew too big while they waited (a heavier worker weighed, P15) leave the queue, said why. */
  const refuseTooBig = (): void => {
    for (const q of queue.filter((w) => tooBig(placing(w.start).bytes))) {
      queue.splice(queue.indexOf(q), 1);
      q.drop(tooBigWhy(q.id, placing(q.start).bytes));
    }
  };
  /** The rank a waiter stands in now: its own, raised by aging. */
  const standing = (q: Waiter): number => (q.rank === 'first' ? rankAt('first') : Math.max(AGED_TOP, rankAt(q.rank) - Math.floor(q.passed / AGING_PASSES)));
  const inTurn = (): number | null => {
    const ranks = queue.filter(ready).map(standing);
    return ranks.length === 0 ? null : Math.min(...ranks);
  };
  const canGo = (q: Waiter, rank: number | null): boolean => standing(q) === rank && ready(q);
  /** A slot going to a waiter standing in `rank` passes over every ready waiter standing worse: each ages by one. */
  const passOver = (rank: number): void => {
    for (const q of queue) if (standing(q) > rank && ready(q)) q.passed += 1;
  };
  /** A waiting task and where it stands in the queue's own order; `mine` is undefined when it is not waiting. */
  const waiterOf = (id: string): { readonly at: number; readonly mine: Waiter | undefined } => {
    const at = queue.findIndex((q) => q.id === id);
    return { at, mine: queue[at] };
  };

  /** This repo may keep the slot: it named itself, its prefix is still in the provider's cache, and its run is
   *  not spent. `-1` when any of the three is false. */
  const warmAt = (group: string, rank: number | null): number =>
    group !== '' && now() - lastAt <= CACHE.windowMs && run < CACHE.runLength ? queue.findIndex((q) => q.group === group && canGo(q, rank)) : -1;

  /** The switch: of every waiter in turn whose repo has room, the one whose repo was served longest ago — and inside
   *  a repo, the queue's own order. Round-robin, so six of one repo never make another wait out all six. */
  const fairestAt = (rank: number | null = inTurn()): number => {
    let best = -1;
    let bestServed = 0;
    for (const [at, q] of queue.entries()) {
      const seen = served.get(q.group) ?? 0;
      if (!canGo(q, rank) || (best >= 0 && seen >= bestServed)) continue;
      best = at;
      bestServed = seen;
    }
    return best;
  };

  /** The waiter whose prefix is still warm, or — the run spent — the one whose repo has waited longest. */
  const nextAt = (group: string): number => {
    const rank = inTurn();
    const warm = warmAt(group, rank);
    return warm >= 0 ? warm : fairestAt(rank);
  };
  /** Starts every waiter in turn that has room now, whoever has waited longest first; how many it started. */
  const drain = (): number => {
    let started = 0;
    for (let at = fairestAt(); at >= 0; at = fairestAt()) {
      const next = queue[at];
      if (!next) break;
      passOver(standing(next));
      queue.splice(at, 1);
      grant(next.group, next.id, next.start);
      next.go();
      started += 1;
    }
    return started;
  };
  // No repo freed anything, so no prefix is warm: whoever has waited longest, and a fresh run for each.
  const admit = once((): void => {
    refuseTooBig();
    if (drain() > 0) run = 0;
  });
  /** The caps of every start running or waiting; empty when there is neither. */
  const capsHeld = (): readonly number[] => [...[...placed.values()].map((start) => caps.all(start)), ...queue.map((q) => capFor(q.start))];
  return {
    take: once(enter('new')),
    rejoin: once(enter('kept')),
    // Not `grant`: a sub-agent is not a repo being served, so it moves neither the cache run nor the fairness clock.
    borrow: (group = '', parent?: string) => {
      // A parent not known here — no id, or a slot not taken through `take` — meets the cap of unknown placement.
      const at = placed.get(parent ?? '');
      const bytes = caps.memory?.cost(at) ?? 0;
      if (taken >= caps.all(at) || !roomIn(group) || !fits(bytes) || !cpuFits(at)) return false;
      taken += 1;
      running.set(group, runningIn(group) + 1);
      booked.push({ id: '', group, bytes, start: at });
      return true;
    },
    release: once((group = '', id?: string) => {
      taken = Math.max(0, taken - 1);
      running.set(group, Math.max(0, runningIn(group) - 1));
      unbook(group, id);
      if (id !== undefined) placed.delete(id);
      refuseTooBig();
      // A cap that pressure lowered while this ran is not refilled: the freed slot is the drop it waited for.
      const at = nextAt(group);
      const next = queue[at];
      if (at < 0 || !next) return;
      passOver(standing(next));
      queue.splice(at, 1);
      run = next.group !== '' && next.group === group ? run + 1 : 0;
      grant(next.group, next.id, next.start);
      next.go();
      // The bytes of one heavy start can cover more than one lighter waiter: each that fits now goes too.
      drain();
    }),
    admit,
    state: once(() => {
      const met = capsHeld();
      return { taken, waiting: queue.length, limit: met.length === 0 ? caps.all() : Math.max(...met) };
    }),
    here: (group) => ({ running: runningIn(group), limit: caps.here(group) }),
    // A held waiter stands ahead of nobody: the slot it would have had goes past it (S197).
    positionOf: (id) => {
      const { at, mine } = waiterOf(id);
      return mine === undefined ? 0 : queue.filter((q, i) => !held.has(q.id) && (standing(q) < standing(mine) || (standing(q) === standing(mine) && i < at))).length + 1;
    },
    rankOf: (id) => waiterOf(id).mine?.rank ?? null,
    first: (id) => {
      const { at, mine } = waiterOf(id);
      if (mine === undefined) return false;
      if (mine.rank === 'first') return true;
      // Out and in at the back: among those put first, the earlier `/first` keeps its turn.
      queue.splice(at, 1);
      queue.push({ ...mine, rank: 'first' });
      return true;
    },
    cancel: (id) => {
      const { at, mine } = waiterOf(id);
      held.delete(id);
      if (mine === undefined) return false;
      queue.splice(at, 1);
      mine.drop(`task #${id} was stopped before it started`);
      return true;
    },
    hold: (id, why) => {
      if (why !== '') {
        held.set(id, why);
        return;
      }
      held.delete(id);
      admit();
    },
    heldBy: (id) => held.get(id) ?? '',
    blockedBy: once((id) => {
      const q = waiterOf(id).mine;
      if (q === undefined) return '';
      if (!roomIn(q.group)) return 'here';
      if (taken >= capFor(q.start)) return 'count';
      if (!loginFits(placing(q.start).start)) return 'login';
      if (!fits(placing(q.start).bytes, q.id)) return 'memory';
      return cpuFits(placing(q.start).start) ? '' : 'cpu';
    }),
    reserve: (bytes) => {
      const booking: Booking = { id: null, group: null, bytes, start: undefined };
      booked.push(booking);
      return () => {
        const at = booked.indexOf(booking);
        if (at < 0) return;
        booked.splice(at, 1);
        admit();
      };
    },
    bytes: () => ({ reserved: reserved(), budget: budget() }),
  };
};
