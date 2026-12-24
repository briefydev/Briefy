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
// first (`/first`), a review or a review's fix (it unblocks a merge), then new build work.
// Inside that rank the bounded run and the switch decide as they always have. It is still the one queue.
//
// A rank is a priority, not a starvation (D33): a waiter that better-ranked work keeps passing climbs a rank for every
// `AGING_PASSES` grants that went past it, as far up as a review, so a stream of reviews holds a build back for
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
// build start is refused out loud, where the person set that bound: Briefy's own is past any queue worth meeting. Only new build work meets it: the owner's `/first` and a review (each unblocks work already
// done) and a start that already had its place (`rejoin`: a resume from a checkpoint, a wait carried over a restart, a
// goal's own answer, a slot taken back) always queue, and nothing waiting is ever turned out by it. Stop, steer and
// status take no slot. A carried short review that names no task carries no mark of its place and waits as new build
// work, so the bound can refuse it (`harness/tasks.ts` reads the marks).
//
// **Reviews have places of their own** (`Lane`). A review that waited for a worker's place held the merge it reads back
// while new builds ran, and a build waited behind reviews in turn. So a review counts only against the review places,
// as many as the daemon's count of workers, and never against a repo's own count, which is its workers' alone. The
// machine is still one: its bytes, its cores and a login's sessions are shared by both, so neither lane can overrun it.
// Cores are held to two limits: builds between them to the cores less one, and builds and reviews together to all of
// them. So builds that fill their share leave a review a core, and a freed core is one either lane could take: a build
// that reviews pass for it still ages.
// It is still one queue: where both lanes wait on the machine, the better rank goes first and the one passed over ages.
// A start leaves the bytes and cores of every better-standing waiter that has its own places, so a lighter build never
// takes what a waiting review needs: it goes past one only where both fit beside what runs (backfill). The waiter that
// reserved its bytes leaves room for nobody, as every other start leaves room for it: who leaves room for whom then has
// no cycle, so on an idle machine the waiter first in that order always starts.
import { CACHE } from './budgets.js';
import type { Start } from './pressure.js';
import { plural } from './words.js';

/** The ranks, best first: whatever waits in an earlier one goes before anything in a later one. */
const RANKS = ['first', 'review', 'build'] as const;
export type Rank = (typeof RANKS)[number];
const rankAt = (rank: Rank): number => RANKS.indexOf(rank);
/** **Aging** (D33): a waiter climbs one rank for every this many slots that went past it to a better rank while it
 *  could have taken them, as far up as a review — so a stream of reviews holds a build back for a bounded
 *  count of grants, never for ever. Counted in grants passed, not on the clock, so a clock jump ages nobody (D42);
 *  a held waiter and one whose repo is at its own cap are not passed over by rank, so they do not age. The owner's
 *  `/first` is the owner's: nothing ages into it. */
const AGING_PASSES = 4;
const AGED_TOP = rankAt('review');
/** **Reservation** (front-door E4): a waiter only its bytes hold back reserves them once this many starts went past it. */
const RESERVE_PASSES = AGING_PASSES;

/** Whose places a start takes: a worker's, or a review's. Each is counted against its own copy of the daemon's count. */
export type Lane = 'work' | 'review';
/** A task's lane, by its mode (a stored row's too): a review reads work done, and takes a review's place for it. */
export const laneFor = (mode: string): Lane => (mode === 'review' ? 'review' : 'work');

/** What bounds a start, asked at every decision rather than fixed at boot: a limit the owner changes is live
 *  from the next spawn, which is the whole of P14 (`harness/limits.ts` answers both). */
export type SlotCaps = {
  /** Tasks this daemon may run at once in each lane, the machine's own ceiling already applied — and, for a start placed as `start`
   *  says, under the pressure that start meets (a plan's pace only for one placed on that plan, S213). Without one, the
   *  cap a start of unknown placement meets. */
  readonly all: (start?: Start) => number;
  /** Workers this repo may run at once; its reviews never count here. Equal to `all()` unless the repo, or a rule, asked for its own. */
  readonly here: (group: string) => number;
  /** Sessions one login may run at once, for a start placed as `start` (`core/pressure.ts loginCap`): counted over the
   *  starts placed on its adapter, whatever their repo. Without it, a login holds as many as `all`. */
  readonly login?: (start?: Start) => number;
  /** Starts that may wait at once, every repo's together (`harness/limits.ts`): at it, a new build start that would
   *  wait is refused (`QUEUE_FULL`). Without it the queue has no bound, as a check lane's has none. */
  readonly queued?: () => number;
  /** The machine's memory, in bytes (`harness/limits.ts`): what every start may book between them now — null where no
   *  memory is read, and bytes then hold nothing back — and what a start placed as `start`
   *  books for its worker. Running checks reserve bytes in this same semaphore without taking worker slots. */
  readonly memory?: { readonly budget: () => number | null; readonly cost: (start?: Start) => number };
  /** The machine's cores. `budget` is how many a start placed as `start` may bring the booked ones to: those of the
   *  builds alone for `work`, and of both lanes together for `review` — null where cores do not hold it back. `cost` is
   *  what a start books: its kind's measured CPU, else a default. */
  readonly cpu?: { readonly budget: (start: Start | undefined, lane: Lane) => number | null; readonly cost: (start?: Start) => number };
};

/** What a new build start refused by the queue's bound says, handed on the same way. */
export const QUEUE_FULL = 'the slot queue is full';

export type Semaphore = {
  /** Resolves when a slot is free. Taken before the worker is acquired, never after: `active` only fills in once
   *  a lease exists, so a burst of starts would otherwise all pass the check at once (R20 review).
   *
   *  `group` is the repo (M17 E6): it decides both which cap applies and whose prefix is warm. `rank` is which
   *  of `RANKS` it waits in (S58) — new build work when nothing says otherwise. `start` is where the task would be
   *  placed, asked again at every decision because the ranking moves with the plans: it picks the cap the task meets.
   *  New build work that would wait past the queue's bound (`SlotCaps.queued`) is refused (`QUEUE_FULL`). It takes a
   *  worker's place; `lane` takes another lane's. */
  readonly take: (id?: string, group?: string, rank?: Rank, start?: () => Start | undefined) => Promise<void>;
  /** `take` for a start that already had its place — a resume from a checkpoint, a wait carried over a restart, a
   *  goal's own answer, a slot taken back after a vendor's window or a paused goal: the queue's bound never refuses it. */
  readonly rejoin: Semaphore['take'];
  /** `take` and `rejoin` for the places of `lane` (`Lane`): a review's take waits only for a review place. */
  readonly lane: (lane: Lane) => Pick<Semaphore, 'take' | 'rejoin'>;
  /** A unit of the ceiling for a **sub-agent** (P15): taken now or not at all, because a worker mid-turn cannot
   *  queue. It never takes a slot a waiting task could have: a free slot is always granted to a waiter that has room
   *  the moment it frees, so whatever is still queued while one is free is held by its own repo's cap. Given back
   *  with `release`, which hands it to the queue like any slot. `parent` is the task whose worker asks: its unit meets
   *  the cap that task's own start met (S213), so a worker billed to a key fans out under a plan it does not use, and in
   *  that task's lane. What it returns gives that one unit back, once; null when none was lent. */
  readonly borrow: (group?: string, parent?: string) => (() => void) | null;
  /** `group` is the repo the freed slot was working for, so the next pick can prefer its own. `id` is the task whose
   *  slot it was, so `state` stops reading the cap its start met. */
  readonly release: (group?: string, id?: string) => void;
  /** Ask the queue again with no slot freed: a cap that rose — the plan's pace or the machine's memory easing
   *  (`core/pressure.ts`) — starts the waiters it now has room for, fairest first. A cap that fell stops nothing that
   *  holds a slot; it only holds the next start. */
  readonly admit: () => void;
  /** Hear every `admit`: what holds a waiter may have changed though no slot moved, and its row says what holds it.
   *  Answers the stop. */
  readonly onAdmit: (heard: () => void) => () => void;
  /** What the pane header and the bar say of the workers' places: how many are running, how many wait, out of how many —
   *  the most any running or waiting start meets, so work a plan's pace does not slow never reads as held by it, with
   *  or without a queue. With neither, the cap a start of unknown placement meets. */
  readonly state: () => Places;
  /** The same three numbers for the review places (`Lane`). */
  readonly reviews: () => Places;
  /** The same two numbers for one repo — what its own row says when its own cap is what holds it (P14). */
  readonly here: (group: string) => { readonly running: number; readonly limit: number };
  /** Where a task stands in the queue, 1-based, or 0 when it is not waiting — the reason a row says "3rd". Every
   *  waiter of its lane of a better rank stands ahead of it, and of its own rank those queued before it. */
  readonly positionOf: (id: string) => number;
  /** The rank a waiting task waits in, or null when it is not waiting: what its row says beside its place. */
  readonly rankOf: (id: string) => Rank | null;
  /** The lane a waiting task waits in, or null when it is not waiting: whose places its row counts. */
  readonly laneOf: (id: string) => Lane | null;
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

/** How many of one lane's places are taken, how many starts wait for one, and out of how many. */
export type Places = { readonly taken: number; readonly waiting: number; readonly limit: number };
/** What `wip.changed` says: the workers' places, and the reviews' beside them. */
export const placesNow = (s: Pick<Semaphore, 'state' | 'reviews'>): Places & { readonly reviews: Places } => ({ ...s.state(), reviews: s.reviews() });

/** Where a start would be placed, asked at a decision (`harness/gate.ts`: `assign.rank`'s first choice). */
type Placing = () => Start | undefined;
/** `passed` is how many grants went past it to a better rank while it was ready to take one (`AGING_PASSES`); `skipped`,
 *  how many went past it while only its bytes held it back (`RESERVE_PASSES`). */
type Waiter = { readonly id: string; readonly group: string; readonly rank: Rank; readonly lane: Lane; readonly start: Placing | undefined; readonly go: () => void; readonly drop: (why: string) => void; passed: number; skipped: number };
/** A start asking for a place: whose, for which repo, placed where, in which lane. */
type Asking = Pick<Waiter, 'id' | 'group' | 'start' | 'lane'>;
/** The bytes one start holds: its task's, or a sub-agent's `unit`, which its own give-back returns; a running check's
 *  hold no place, so no lane. */
type Booking = { readonly id: string | null; readonly group: string | null; readonly lane: Lane | null; readonly bytes: number; readonly start: Start | undefined; readonly unit?: true };
/** Where a running task was placed, and whose places it holds. */
type Placed = { readonly start: Start | undefined; readonly lane: Lane };
type Read = { readonly start: Start | undefined; readonly cap: number; readonly bytes: number };

/** `now` is injectable so the window is a fact a test can state rather than a clock it has to outrun. */
export const createSemaphore = (caps: SlotCaps, now: () => number = Date.now): Semaphore => {
  const queue: Waiter[] = [];
  /** Each repo's running workers: what its own cap is held to. Its reviews are not counted here. */
  const running = new Map<string, number>();
  /** When each repo was last handed a slot, as a grant count rather than a clock: the switch goes to whoever
   *  has waited longest, and a machine's clock has nothing to do with that. */
  const served = new Map<string, number>();
  const taken: Record<Lane, number> = { work: 0, review: 0 };
  const takenAll = (): number => taken.work + taken.review;
  let grants = 0;
  // The run of same-repo grants made back to back, and when the last one was: a repo may keep the slot inside
  // the cache window, but only `CACHE.runLength` times before it is somebody else's turn. A busy repo starving
  // every other one on the daemon is a worse bug than a cold prefix.
  let run = 0;
  let lastAt = 0;
  const held = new Map<string, string>();
  /** Where each running task was placed when it got its slot: a worker runs where it started, so this is what its cap
   *  is read off for the header and for its sub-agents. */
  const placed = new Map<string, Placed>();
  const runningIn = (group: string): number => running.get(group) ?? 0;
  /** The rank a waiter stands in now: its own, raised by aging. */
  const standing = (q: Waiter): number => (q.rank === 'first' ? rankAt('first') : Math.max(AGED_TOP, rankAt(q.rank) - Math.floor(q.passed / AGING_PASSES)));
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
  /** Room on the login this start is placed on: fewer of its adapter's starts run than that login holds. */
  const loginFits = (start: Start | undefined): boolean =>
    start === undefined || caps.login === undefined || [...placed.values()].filter((p) => p.start?.adapter === start.adapter).length < caps.login(start);
  /** The cap a start meets, as its placement stands in this call. */
  const capFor = (start: Placing | undefined): number => placing(start).cap;
  /** A repo at its own cap does not take a freed worker's place, however long it has waited; a review is not held by it. */
  const roomIn = (group: string, lane: Lane = 'work'): boolean => lane === 'review' || runningIn(group) < caps.here(group);
  /** A place free in this lane under the cap this start meets. */
  const placeIn = (lane: Lane, start: Placing | undefined): boolean => taken[lane] < capFor(start);
  /** Every place this waiter meets has room: only the machine's bytes or cores can hold it back. */
  const hasPlace = (q: Waiter): boolean => !held.has(q.id) && placeIn(q.lane, q.start) && roomIn(q.group, q.lane) && loginFits(placing(q.start).start);
  /** The waiter holding a reservation: the first only its bytes hold back that enough starts went past. */
  const reserving = (): Waiter | undefined => queue.find((q) => q.skipped >= RESERVE_PASSES && !held.has(q.id));
  /** The waiters a start standing at `rank` leaves the machine to: each other one standing better that has its places.
   *  None for a start of no rank, which a sub-agent's unit and a waiter's own bytes-only count are, and none for the
   *  reserving waiter: every other start leaves its bytes, so it leaving theirs too would hold both for ever. */
  const ahead = (id: string | undefined, rank: number | undefined): readonly Waiter[] =>
    rank === undefined || (id !== undefined && reserving()?.id === id) ? [] : queue.filter((q) => q.id !== id && standing(q) < rank && hasPlace(q));
  /** Re-read running placements so a first CPU measurement also charges workers that started before it. Checks
   *  remain in their own lane. One worker can always make progress, even if it alone exceeds the core budget. */
  const cpuFits = (start: Start | undefined, lane: Lane, id?: string, rank?: number): boolean => {
    const { cpu } = caps;
    if (cpu === undefined) return true;
    const both = [...booked.filter((r) => r.lane !== null), ...ahead(id, rank).map((q) => ({ start: placing(q.start).start, lane: q.lane }))];
    const used = (bound: Lane): number => both.filter((r) => bound === 'review' || r.lane === 'work').reduce((sum, r) => sum + cpu.cost(r.start), 0);
    if (takenAll() === 0 && used('review') === 0) return true;
    const within = (bound: Lane): boolean => used(bound) + cpu.cost(start) <= (cpu.budget(start, bound) ?? Number.POSITIVE_INFINITY);
    return within('review') && (lane === 'review' || within('work'));
  };
  const budget = (): number | null => caps.memory?.budget() ?? null;
  /** These bytes fit beside every start booked — always, on a machine where nothing runs or no memory is read — and,
   *  for any start but `id`'s, beside a reserving waiter's and those of every waiter `ahead` of `rank`. */
  const fits = (bytes: number, id?: string, rank?: number): boolean => {
    const b = budget();
    if (b === null) return true;
    const r = reserving();
    const kept = new Set([...(r === undefined || r.id === id ? [] : [r]), ...ahead(id, rank)]);
    const left = [...kept].reduce((sum, q) => sum + placing(q.start).bytes, 0);
    return (reserved() === 0 && left === 0) || reserved() + bytes + left <= b;
  };
  /** As many wait as may, the bound read now: a new build start would join them, so it is refused instead. Never a
   *  better rank, never a start that had its place (`rejoin`), and never anyone already waiting. */
  const full = (rank: Rank): boolean => rank === 'build' && caps.queued !== undefined && queue.length >= caps.queued();
  const fullWhy = (id: string): string =>
    `${QUEUE_FULL}: task #${id} was not queued behind ${plural(queue.length, 'start')} already waiting, as many as limits let wait; /resume ${id} once some have started, or raise queued in limits`;
  /** Given back by the task it was booked for, else the group's last start; the lane whose place it held. */
  const unbook = (group: string, id: string | undefined): Lane => {
    const own = id === undefined ? -1 : booked.findLastIndex((b) => b.id === id && b.unit !== true);
    const at = own >= 0 ? own : booked.findLastIndex((b) => b.group === group && b.lane !== null && b.unit !== true);
    const gone = at >= 0 ? booked.splice(at, 1)[0] : undefined;
    return gone?.lane ?? 'work';
  };
  /** One lane's place freed: the count, and the repo's own when it was a worker's. */
  const free = (group: string, lane: Lane): void => {
    taken[lane] = Math.max(0, taken[lane] - 1);
    if (lane === 'work') running.set(group, Math.max(0, runningIn(group) - 1));
  };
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
  /** Held back by its bytes alone: a slot and its repo have room. One heavier than the machine's share starts alone. */
  const bytesOnly = (q: Waiter): boolean => {
    const { bytes } = placing(q.start);
    return !held.has(q.id) && placeIn(q.lane, q.start) && roomIn(q.group, q.lane) && loginFits(placing(q.start).start) && !fits(bytes, q.id) && cpuFits(placing(q.start).start, q.lane);
  };
  const grant = (group: string, id: string, start: Placing | undefined, lane: Lane): void => {
    for (const q of queue) if (q.id !== id && bytesOnly(q)) q.skipped += 1;
    const read = placing(start);
    taken[lane] += 1;
    grants += 1;
    if (lane === 'work') running.set(group, runningIn(group) + 1);
    served.set(group, grants);
    lastAt = now();
    booked.push({ id, group, lane, bytes: read.bytes, start: read.start });
    if (id !== '') placed.set(id, { start: read.start, lane });
  };
  /** Room for this start now: its lane's count, its repo's, its login's, and the machine's bytes and cores — those left to
   *  the waiters standing better than `rank` too, where it is given. */
  const roomFor = (q: Asking, rank?: number): boolean =>
    placeIn(q.lane, q.start) && roomIn(q.group, q.lane) && loginFits(placing(q.start).start) && fits(placing(q.start).bytes, q.id, rank) && cpuFits(placing(q.start).start, q.lane, q.id, rank);
  /** `take` for a new start, and for one that had its place (`rejoin`), which the queue's bound never refuses. */
  const enter = (bound: 'new' | 'kept', lane: Lane) => (id = '', group = '', rank: Rank = 'build', start?: Placing): Promise<void> => {
    if (!held.has(id) && roomFor({ id, group, start, lane }, rankAt(rank))) {
      grant(group, id, start, lane);
      return Promise.resolve();
    }
    // Only a start that would wait meets the bound: one with room now takes its slot whatever waits.
    if (bound === 'new' && full(rank)) return Promise.reject(new Error(fullWhy(id)));
    return new Promise((resolve, reject) => {
      queue.push({ id, group, rank, lane, start, go: resolve, drop: (why) => { reject(new Error(why)); }, passed: 0, skipped: 0 });
    });
  };
  /** The best rank any waiter whose repo has room waits in: only that rank is in turn for a freed slot. A repo at its
   *  own cap holds its waiters out of the count, so its first-ranked task never holds another repo's build back — and
   *  so does a hold (S197), so a paused goal's work never holds an unrelated build back either. And so does the cap its
   *  own start meets (S213): a plan-slowed task waiting first never holds back one placed on a key — nor do the bytes it
   *  books, so a heavy start the budget cannot cover yet never holds back a lighter one of its rank it can. Ready is room
   *  for it alone, so a grant to a better rank that it could otherwise have taken ages it (`passOver`). */
  const ready = (q: Waiter): boolean => !held.has(q.id) && roomFor(q);
  /** Ready, and leaving the machine to every waiter standing better: only such a waiter is in turn. */
  const admissible = (q: Waiter): boolean => !held.has(q.id) && roomFor(q, standing(q));

  /** The best rank an admissible waiter stands in, whichever lane it waits in. Its own lane has a place, so a review
   *  never holds a build back from a worker's place: ranks meet only where both draw on the machine. */
  const inTurn = (): number | null => {
    const ranks = queue.filter(admissible).map(standing);
    return ranks.length === 0 ? null : Math.min(...ranks);
  };
  const canGo = (q: Waiter, rank: number | null): boolean => standing(q) === rank && admissible(q);
  /** A place going to a waiter standing in `rank` passes over every ready waiter standing worse, in either lane, as both
   *  draw on the machine's bytes and cores: each ages by one, so a stream of reviews never holds a build back for ever. */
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
  /** The waiter at `at` out of the queue and into its place. */
  const startAt = (at: number): Waiter | undefined => {
    const next = queue[at];
    if (next === undefined) return undefined;
    passOver(standing(next));
    queue.splice(at, 1);
    grant(next.group, next.id, next.start, next.lane);
    next.go();
    return next;
  };
  /** Starts every waiter in turn that has room now, whoever has waited longest first; how many it started. */
  const drain = (): number => {
    let started = 0;
    for (let at = fairestAt(); at >= 0 && startAt(at) !== undefined; at = fairestAt()) started += 1;
    return started;
  };
  // No repo freed anything, so no prefix is warm: whoever has waited longest, and a fresh run for each.
  const admit = once((): void => {
    if (drain() > 0) run = 0;
  });
  const admitHeard = new Set<() => void>();
  /** The caps of every start of this lane running or waiting; empty when there is neither. */
  const capsHeld = (lane: Lane): readonly number[] => [...[...placed.values()].filter((p) => p.lane === lane).map((p) => caps.all(p.start)), ...queue.filter((q) => q.lane === lane).map((q) => capFor(q.start))];
  const placesOf = (lane: Lane): Places => {
    const met = capsHeld(lane);
    return { taken: taken[lane], waiting: queue.filter((q) => q.lane === lane).length, limit: met.length === 0 ? caps.all() : Math.max(...met) };
  };
  /** A place freed by `group`: the best-standing ready waiter of either lane takes it, as the freed bytes may be all a
   *  waiter of the other lane was short of; then any the freed bytes now cover. */
  const freed = (group: string): void => {
    // A cap that pressure lowered while this ran is not refilled: the freed slot is the drop it waited for.
    const at = nextAt(group);
    const next = queue[at];
    if (next !== undefined) {
      run = next.group !== '' && next.group === group ? run + 1 : 0;
      startAt(at);
    }
    // The bytes of one heavy start can cover more than one lighter waiter, or the other lane's: each that fits now goes too.
    drain();
  };
  /** A sub-agent's unit booked, and what gives it back once: its own place, then the queue's turn. */
  const lend = (unit: Booking & { readonly group: string; readonly lane: Lane }): (() => void) => {
    taken[unit.lane] += 1;
    if (unit.lane === 'work') running.set(unit.group, runningIn(unit.group) + 1);
    booked.push(unit);
    return once(() => {
      const kept = booked.indexOf(unit);
      if (kept < 0) return;
      booked.splice(kept, 1);
      free(unit.group, unit.lane);
      freed(unit.group);
    });
  };
  const lanes = { work: { take: once(enter('new', 'work')), rejoin: once(enter('kept', 'work')) }, review: { take: once(enter('new', 'review')), rejoin: once(enter('kept', 'review')) } };
  return {
    ...lanes.work,
    lane: (lane) => lanes[lane],
    // Not `grant`: a sub-agent is not a repo being served, so it moves neither the cache run nor the fairness clock.
    borrow: (group = '', parent?: string) => {
      // A parent not known here — no id, or a slot not taken through `take` — meets the cap of unknown placement.
      const { start: at, lane } = placed.get(parent ?? '') ?? { start: undefined, lane: 'work' };
      const bytes = caps.memory?.cost(at) ?? 0;
      if (taken[lane] >= caps.all(at) || !roomIn(group, lane) || !fits(bytes) || !cpuFits(at, lane)) return null;
      return lend({ id: '', group, lane, bytes, start: at, unit: true });
    },
    release: once((group = '', id?: string) => {
      const lane = unbook(group, id);
      free(group, lane);
      if (id !== undefined) placed.delete(id);
      freed(group);
    }),
    admit: () => {
      admit();
      for (const heard of [...admitHeard]) heard();
    },
    onAdmit: (heard) => {
      admitHeard.add(heard);
      return () => { admitHeard.delete(heard); };
    },
    state: once(() => placesOf('work')),
    reviews: once(() => placesOf('review')),
    here: (group) => ({ running: runningIn(group), limit: caps.here(group) }),
    // A held waiter stands ahead of nobody: the slot it would have had goes past it (S197).
    positionOf: (id) => {
      const { at, mine } = waiterOf(id);
      return mine === undefined ? 0 : queue.filter((q, i) => q.lane === mine.lane && !held.has(q.id) && (standing(q) < standing(mine) || (standing(q) === standing(mine) && i < at))).length + 1;
    },
    rankOf: (id) => waiterOf(id).mine?.rank ?? null,
    laneOf: (id) => waiterOf(id).mine?.lane ?? null,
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
      if (!roomIn(q.group, q.lane)) return 'here';
      if (!placeIn(q.lane, q.start)) return 'count';
      if (!loginFits(placing(q.start).start)) return 'login';
      if (!fits(placing(q.start).bytes, q.id, standing(q))) return 'memory';
      return cpuFits(placing(q.start).start, q.lane, q.id, standing(q)) ? '' : 'cpu';
    }),
    reserve: (bytes) => {
      const booking: Booking = { id: null, group: null, lane: null, bytes, start: undefined };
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
