// The WIP limit, and who goes next when a slot frees. The limit is the developer's review bandwidth (pain 9);
// the order answers two pressures at once (M17 E6, P14) — a provider's prompt cache is keyed on the bytes in
// front of the ask and those bytes are one repo's, so a waiting task of the repo that just freed the slot is
// worth more than the queue's head; and a repo with six tasks queued must not make every other repo wait out
// all six. A bounded run, then a switch to whoever has waited longest. And a bounded queue: past it a new build start
// is refused, never what unblocks work or had its place.
import { describe, expect, it } from 'vitest';
import { CACHE } from './budgets.js';
import type { Start } from './pressure.js';
import { createSemaphore, type Rank, type Semaphore, type SlotCaps } from './semaphore.js';

/** A clock the test states rather than one it has to outrun. */
const clockOf = (): { now: () => number; tick: (ms: number) => void } => {
  let at = 1000;
  return { now: () => at, tick: (ms) => { at += ms; } };
};

const capsOf = (all: number, here: Readonly<Record<string, number>> = {}): SlotCaps => ({ all: () => all, here: (group) => here[group] ?? all });

type Recorded = { readonly s: Semaphore; readonly order: string[]; readonly wait: (p: Promise<void>, id: string) => void };
/** A semaphore on `caps`, and the order starts were granted in. */
const recorded = (caps: SlotCaps): Recorded => {
  const order: string[] = [];
  return { s: createSemaphore(caps), order, wait: (p, id) => void p.then(() => { order.push(id); }) };
};
/** `all` places in each lane on a machine whose budget holds `fit` starts of 1000 MB each. */
const weighed = (all: number, fit: number): Recorded => {
  const MB = 1_048_576;
  return recorded({ ...capsOf(all), memory: { budget: () => fit * 1000 * MB, cost: () => 1000 * MB } });
};
/** Two workers of repo-a running, and review r1 waiting behind them, placed as `start` says. */
const reviewBehindTwo = async (m: Recorded, start?: () => Start): Promise<void> => {
  await m.s.take('w1', 'repo-a');
  await m.s.take('w2', 'repo-a');
  m.wait(m.s.lane('review').take('r1', 'repo-a', 'review', start), 'r1');
};
/** w1 freed: who has started, how many reviews run, and the workers' places. */
const w1Freed = async (m: Recorded): Promise<readonly unknown[]> => {
  m.s.release('repo-a', 'w1');
  await Promise.resolve();
  return [m.order, m.s.reviews().taken, m.s.state()];
};

type World = { readonly s: Semaphore; readonly order: readonly string[]; readonly tick: (ms: number) => void };

/** One slot, held by `repo-a`, with `waiting` queued behind it — the shape the first four cases start from — each in
 *  the rank it names, or new build work. */
const queued = async (waiting: readonly (readonly [string, string, Rank?])[]): Promise<World> => {
  const clock = clockOf();
  const s = createSemaphore(capsOf(1), clock.now);
  const order: string[] = [];
  await s.take('held', 'repo-a');
  for (const [id, group, rank] of waiting) void s.take(id, group, rank).then(() => order.push(id));
  await Promise.resolve();
  return { s, order, tick: clock.tick };
};

const REPO_A: readonly (readonly [string, string])[] = [['b1', 'repo-b'], ['a2', 'repo-a']];

describe('who takes the slot next', () => {
  it('prefers a waiting task of the repo that just freed it, inside the cache window', async () => {
    const w = await queued(REPO_A);
    w.s.release('repo-a');
    await Promise.resolve();
    // FIFO would have taken repo-b's, and thrown away a prefix repo-a had already paid for.
    expect(w.order).toEqual(['a2']);
  });

  it('falls back to the queue’s head once the window has closed', async () => {
    const w = await queued(REPO_A);
    w.tick(CACHE.windowMs + 1);
    w.s.release('repo-a');
    await Promise.resolve();
    expect(w.order).toEqual(['b1']);
  });

  it('lets one repo jump the queue at most CACHE.runLength times in a row', async () => {
    const mine = Array.from({ length: CACHE.runLength + 1 }, (_, i) => [`a${String(i)}`, 'repo-a'] as const);
    const w = await queued([['b1', 'repo-b'], ...mine]);
    // One release per task of mine that is waiting: the run is bounded, not the queue.
    for (const [, group] of mine) {
      w.s.release(group);
      await Promise.resolve();
    }
    expect(w.order.slice(0, CACHE.runLength)).toEqual(mine.slice(0, CACHE.runLength).map(([id]) => id));
    expect(w.order[CACHE.runLength]).toBe('b1');
  });

  it('is plain FIFO when nothing names a repo, and still counts, queues and cancels', async () => {
    const w = await queued([['x', ''], ['y', '']]);
    const stopped = w.s.take('q1').catch((e: unknown) => (e instanceof Error ? e.message : ''));
    await Promise.resolve();
    expect(w.s.state()).toEqual({ taken: 1, waiting: 3, limit: 1 });
    expect(w.s.positionOf('q1')).toBe(3);
    expect(w.s.cancel('q1')).toBe(true);
    expect(w.s.cancel('q1')).toBe(false);
    expect(await stopped).toContain('stopped before it started');
    w.s.release();
    await Promise.resolve();
    expect(w.order).toEqual(['x']);
  });
});

const SIX = 6;
const TWO = 2;

/** Six tasks in each of two repos, filed one repo after the other — the brief's own case (P14). With two slots
 *  and strict FIFO the second repo would not start until the first had drained: every one of `a1…a6` first, and
 *  `b1` seventh. */
const twoRepos = async (limit: number, here: Readonly<Record<string, number>> = {}): Promise<World> => {
  const clock = clockOf();
  const s = createSemaphore(capsOf(limit, here), clock.now);
  const order: string[] = [];
  const file = (id: string, group: string): void => {
    void s.take(id, group).then(() => order.push(id));
  };
  for (let i = 1; i <= SIX; i += 1) file(`a${String(i)}`, 'repo-a');
  for (let i = 1; i <= SIX; i += 1) file(`b${String(i)}`, 'repo-b');
  await Promise.resolve();
  return { s, order, tick: clock.tick };
};

describe('two repos with queued work', () => {
  it('alternates between them rather than draining one queue first', async () => {
    const w = await twoRepos(TWO);
    // Twelve tasks, two at a time: one release per finished task, each naming the repo whose slot came free.
    const finished: string[] = [];
    for (let i = 0; i < SIX * TWO; i += 1) {
      const running = w.order[i];
      if (running === undefined) break;
      finished.push(running);
      w.s.release(running.startsWith('a') ? 'repo-a' : 'repo-b');
      await Promise.resolve();
    }

    // A bounded run of repo-a, then the turn passes to repo-b — and back again, because the slot repo-a's
    // fifth task freed is still repo-a's warm slot. Strict FIFO would have put `b1` last of the first six.
    expect(w.order).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'a6', 'b2', 'b3', 'b4', 'b5', 'b6']);
    expect(w.order.indexOf('b1')).toBeLessThan(w.order.indexOf('a6'));
    expect(finished).toHaveLength(SIX * TWO);
  });

  it('holds a repo at its own cap even when the daemon has slots free', async () => {
    const w = await twoRepos(SIX, { 'repo-a': TWO });
    // Two of repo-a, and the rest of the six slots go to repo-b: `here` binds before `all` does.
    expect(w.order).toEqual(['a1', 'a2', 'b1', 'b2', 'b3', 'b4']);
    expect(w.s.here('repo-a')).toEqual({ running: TWO, limit: TWO });
    expect(w.s.state()).toEqual({ taken: SIX, waiting: SIX, limit: SIX });
    // A repo-a task finishing hands the slot back to repo-a, not to the daemon at large.
    w.s.release('repo-a');
    await Promise.resolve();
    expect(w.order.at(-1)).toBe('a3');
  });
});

/** A cap that moves under the queue, the way the plan's pace and the machine's load move it (`core/pressure.ts`). */
const movingCap = (at: number, here: Readonly<Record<string, number>> = {}): { caps: SlotCaps; set: (n: number) => void } => {
  let cap = at;
  return { caps: { all: () => cap, here: (group) => here[group] ?? cap }, set: (n) => { cap = n; } };
};

/** A cap of one, already held, and the order its waiters start in. */
const heldAtOne = async (): Promise<{ cap: ReturnType<typeof movingCap>; s: Semaphore; order: string[] }> => {
  const cap = movingCap(1);
  const s = createSemaphore(cap.caps);
  await s.take('held');
  return { cap, s, order: [] };
};

describe('a cap that pressure moves', () => {
  it('holds new starts when it falls, and stops none of the ones running', async () => {
    // The repo's own cap is the owner's number, as `harness/limits.ts` gives it: only the daemon's is pressed.
    const cap = movingCap(SIX, { '': SIX });
    const s = createSemaphore(cap.caps);
    for (const id of ['r1', 'r2', 'r3']) await s.take(id);
    cap.set(1);
    const order: string[] = [];
    void s.take('w1').then(() => order.push('w1'));
    s.admit();
    await Promise.resolve();
    // Three still hold their slots, and nothing new starts until they are under the lowered cap.
    expect(s.state()).toEqual({ taken: 3, waiting: 1, limit: 1 });
    expect(order).toEqual([]);
    s.release();
    s.release();
    await Promise.resolve();
    expect(order).toEqual([]);
    expect(s.state().taken).toBe(1);
  });

  it('starts its waiters the moment it rises, but only as many as it now has room for', async () => {
    const { cap, s, order } = await heldAtOne();
    for (const id of ['w1', 'w2', 'w3']) void s.take(id).then(() => order.push(id));
    await Promise.resolve();
    // Nothing freed a slot, so without `admit` a cap that rose would start nobody until a release.
    cap.set(3);
    s.admit();
    await Promise.resolve();
    expect(order).toEqual(['w1', 'w2']);
    expect(s.state()).toEqual({ taken: 3, waiting: 1, limit: 3 });
    // Asked again with nothing moved, it starts nothing more.
    s.admit();
    await Promise.resolve();
    expect(order).toEqual(['w1', 'w2']);
  });

  it('keeps a waiter whose repo is at its own cap, however far the pressure eases', async () => {
    const cap = movingCap(1, { 'repo-a': 1 });
    const s = createSemaphore(cap.caps);
    await s.take('a1', 'repo-a');
    const order: string[] = [];
    void s.take('a2', 'repo-a').then(() => order.push('a2'));
    void s.take('b1', 'repo-b').then(() => order.push('b1'));
    await Promise.resolve();
    cap.set(SIX);
    s.admit();
    await Promise.resolve();
    expect(order).toEqual(['b1']);
    expect(s.positionOf('a2')).toBe(1);
  });

  it('never starts a waiter that was stopped before the cap rose', async () => {
    const { cap, s, order } = await heldAtOne();
    const stopped = s.take('gone').then(() => order.push('gone'), () => 'stopped');
    void s.take('kept').then(() => order.push('kept'));
    await Promise.resolve();
    expect(s.cancel('gone')).toBe(true);
    cap.set(SIX);
    s.admit();
    await Promise.resolve();
    expect(await stopped).toBe('stopped');
    expect(order).toEqual(['kept']);
    expect(s.state()).toEqual({ taken: 2, waiting: 0, limit: SIX });
  });
});

/** Every waiter started, one release at a time, each naming the repo of the task that just finished. */
const drain = async (w: World, from: string): Promise<void> => {
  let group = from;
  for (let i = 0; w.s.state().waiting > 0; i += 1) {
    w.s.release(group);
    await Promise.resolve();
    group = (w.order[i] ?? '').startsWith('a') ? 'repo-a' : 'repo-b';
  }
};

// S58: the load fix every other task waited on read `2nd for a slot` while two new builds took the slots it wanted.
describe('ranks, best first', () => {
  it('gives a freed slot to the owner’s pick, then a review, then new build work', async () => {
    // Filed worst first, and every one in the repo that holds the slot, so the cache run alone would take them in this order.
    const w = await queued([['a-build', 'repo-a', 'build'], ['a-review', 'repo-a', 'review'], ['a-mine', 'repo-a', 'build']]);
    expect(w.s.first('a-mine')).toBe(true);
    await drain(w, 'repo-a');
    expect(w.order).toEqual(['a-mine', 'a-review', 'a-build']);
  });

  it('puts a review of another repo ahead of a warm build of the repo that freed the slot', async () => {
    const w = await queued([['a2', 'repo-a', 'build'], ['b-review', 'repo-b', 'review']]);
    w.s.release('repo-a');
    await Promise.resolve();
    expect(w.order).toEqual(['b-review']);
  });

  it('keeps the cache run and the switch inside one rank', async () => {
    // Two reviews and a build: inside the review rank the warm repo still goes first, and the build waits for both.
    const w = await queued([['b-review', 'repo-b', 'review'], ['a-build', 'repo-a', 'build'], ['a-review', 'repo-a', 'review']]);
    await drain(w, 'repo-a');
    expect(w.order).toEqual(['a-review', 'b-review', 'a-build']);
  });

  it('never lets a repo at its own cap hold another repo’s lower rank back', async () => {
    const s = createSemaphore(capsOf(TWO, { 'repo-a': 1 }));
    await s.take('a1', 'repo-a');
    await s.take('b1', 'repo-b');
    const order: string[] = [];
    void s.take('a-review', 'repo-a', 'review').then(() => order.push('a-review'));
    void s.take('b-build', 'repo-b', 'build').then(() => order.push('b-build'));
    await Promise.resolve();
    s.release('repo-b');
    await Promise.resolve();
    expect(order).toEqual(['b-build']);
    expect(s.positionOf('a-review')).toBe(1);
  });

  /** One slot, held, a build waiting behind it, and `reviews` reviews filed after it — D33's stream of better-ranked work. */
  const behindReviews = async (reviews: number): Promise<{ readonly s: Semaphore; readonly order: string[]; readonly file: (id: string, rank: Rank) => void }> => {
    const s = createSemaphore(capsOf(1));
    const order: string[] = [];
    const file = (id: string, rank: Rank): void => {
      void s.take(id, '', rank).then(() => order.push(id));
    };
    await s.take('held');
    file('build', 'build');
    for (let i = 0; i < reviews; i += 1) file(`review${String(i)}`, 'review');
    await Promise.resolve();
    return { s, order, file };
  };
  const ROUNDS = 40;

  it('lets a stream of reviews hold a build back for a bounded count of grants, never for ever, its place said truly', async () => {
    // D33: strict ranks gave every one of the forty slots to a review, and the build waited for ever.
    const w = await behindReviews(ROUNDS);
    const waiting = ['build', ...Array.from({ length: ROUNDS }, (_, i) => `review${String(i)}`)];
    for (let round = 0; round < ROUNDS && !w.order.includes('build'); round += 1) {
      const next = waiting.find((id) => w.s.positionOf(id) === 1);
      w.s.release();
      await Promise.resolve();
      // The place a row says is the order a freed slot goes in, aged or not.
      expect(w.order.at(-1)).toBe(next);
    }
    expect(w.order[0]).toBe('review0');
    expect(w.order).toContain('build');
    expect(w.order.length).toBeLessThan(ROUNDS);
    expect(w.s.rankOf('review39')).toBe('review');
  });

  it('never ages a build past the owner’s /first', async () => {
    const w = await behindReviews(ROUNDS);
    for (let round = 0; round < ROUNDS && w.s.positionOf('build') !== 1; round += 1) {
      w.s.release();
      await Promise.resolve();
    }
    expect(w.s.positionOf('build')).toBe(1);
    // It climbed while reviews still wait behind it.
    expect(w.s.positionOf('review39')).toBeGreaterThan(1);
    w.file('mine', 'build');
    await Promise.resolve();
    expect(w.s.first('mine')).toBe(true);
    expect(w.s.positionOf('mine')).toBe(1);
    w.s.release();
    await Promise.resolve();
    w.s.release();
    await Promise.resolve();
    expect(w.order.slice(-TWO)).toEqual(['mine', 'build']);
  });

  it('says each waiter’s place and rank as the order a freed slot goes in, and refuses /first for a task not waiting', async () => {
    const w = await queued([['x', '', 'build'], ['y', '', 'build'], ['r', '', 'review']]);
    expect([w.s.positionOf('x'), w.s.positionOf('y'), w.s.positionOf('r')]).toEqual([2, 3, 1]);
    expect(w.s.rankOf('r')).toBe('review');
    expect(w.s.first('y')).toBe(true);
    expect(w.s.first('x')).toBe(true);
    // The earlier `/first` keeps its turn, and asking it again moves nobody.
    expect(w.s.first('y')).toBe(true);
    expect([w.s.positionOf('y'), w.s.positionOf('x'), w.s.positionOf('r')]).toEqual([1, 2, 3]);
    expect(w.s.rankOf('x')).toBe('first');
    expect(w.s.first('held')).toBe(false);
    expect(w.s.rankOf('held')).toBeNull();
    // Promoting started nobody: it frees no slot.
    expect(w.order).toEqual([]);
  });
});

// S197: pausing a goal's running tasks freed their slots for its own queued ones (#616-#618 paused, #619-#621 started).
describe('a waiter held where it stands (S197)', () => {
  /** `id` held for its goal's pause, then repo-a's slot freed. */
  const heldThenFreed = async (w: World, id: string): Promise<void> => {
    w.s.hold(id, 'goal g1 paused');
    w.s.release('repo-a');
    await Promise.resolve();
  };

  it('lets the freed slot go past a held waiter to an unrelated one, which stands first', async () => {
    const w = await queued([['g1-task', 'repo-a'], ['other', 'repo-b']]);
    w.s.hold('g1-task', 'goal g1 paused');
    expect(w.s.heldBy('g1-task')).toBe('goal g1 paused');
    expect(w.s.positionOf('other')).toBe(1);
    w.s.release('repo-a');
    await Promise.resolve();
    expect(w.order).toEqual(['other']);
    expect(w.s.state()).toEqual({ taken: 1, waiting: 1, limit: 1 });
  });

  it('keeps a held review from holding an unrelated build back', async () => {
    const w = await queued([['g1-review', 'repo-a', 'review'], ['b-build', 'repo-b']]);
    await heldThenFreed(w, 'g1-review');
    expect(w.order).toEqual(['b-build']);
  });

  it('starts a held waiter once the hold is lifted and a slot is free', async () => {
    const w = await queued([['g1-task', 'repo-a']]);
    await heldThenFreed(w, 'g1-task');
    expect(w.order).toEqual([]);
    w.s.hold('g1-task', '');
    await Promise.resolve();
    expect(w.order).toEqual(['g1-task']);
    expect(w.s.heldBy('g1-task')).toBe('');
  });

  it('queues a take held before it was asked for, with a slot free', async () => {
    const s = createSemaphore(capsOf(2));
    const order: string[] = [];
    s.hold('late', 'goal g1 paused');
    void s.take('late', 'repo-a').then(() => order.push('late'));
    await Promise.resolve();
    expect(order).toEqual([]);
    expect(s.state()).toEqual({ taken: 0, waiting: 1, limit: 2 });
  });

  it('forgets the hold of a waiter taken out of the queue, so its next take is not held', async () => {
    const s = createSemaphore(capsOf(1));
    s.hold('g1-task', 'goal g1 paused');
    const stopped = s.take('g1-task').catch(() => 'stopped');
    expect(s.cancel('g1-task')).toBe(true);
    expect(await stopped).toBe('stopped');
    expect(s.heldBy('g1-task')).toBe('');
    await s.take('g1-task');
    expect(s.state()).toEqual({ taken: 1, waiting: 0, limit: 1 });
  });
});

describe('the cap a start meets by where it is placed (S213)', () => {
  const SLOWED = { adapter: 'plan' } as const;
  const BILLED = { adapter: 'key', billed: true } as const;
  /** One slot out of three where a start placed on the plan meets a cap of one, and one billed to a key meets three. */
  const slowedPlan: SlotCaps = { all: (start) => (start?.adapter === 'plan' ? 1 : 3), here: () => 3 };

  /** One slot taken, and `wait` asking for another as a start placed `start` says — what each ask has been granted so far. */
  const placed = async (): Promise<{ readonly s: Semaphore; readonly order: string[]; readonly wait: (id: string, rank: Rank, start: () => Start) => void }> => {
    const s = createSemaphore(slowedPlan);
    await s.take('r1');
    const order: string[] = [];
    return { s, order, wait: (id, rank, start) => { void s.take(id, '', rank, start).then(() => order.push(id)); } };
  };

  it('grants a start the cap it meets, and holds one capped lower — each by its own placement', async () => {
    const { s, order, wait } = await placed();
    wait('plan', 'build', () => SLOWED);
    wait('key', 'build', () => BILLED);
    await Promise.resolve();
    expect(order).toEqual(['key']);
    expect(s.state()).toEqual({ taken: 2, waiting: 1, limit: 3 });
  });

  it('lets a waiter whose start has room go ahead of an earlier, better-ranked one whose start is capped', async () => {
    const { s, order, wait } = await placed();
    wait('review', 'review', () => SLOWED);
    wait('build', 'build', () => BILLED);
    await Promise.resolve();
    expect(order).toEqual(['build']);
    // The slowed one waits on, and `limit` reads the most any waiter meets only while one meets more.
    expect(s.state()).toEqual({ taken: 2, waiting: 1, limit: 3 });
    s.release('');
    await Promise.resolve();
    expect(order).toEqual(['build']);
    s.release('');
    await Promise.resolve();
    expect(order).toEqual(['build', 'review']);
  });

  it('reads the cap of a start whose placement changes, at every decision', async () => {
    const { s, order, wait } = await placed();
    let at: Start = SLOWED;
    wait('t1', 'build', () => at);
    await Promise.resolve();
    expect(order).toEqual([]);
    at = BILLED;
    s.admit();
    await Promise.resolve();
    expect(order).toEqual(['t1']);
  });

  it('reads the limit off the starts it runs and holds, so key work reads its own cap with nothing waiting', async () => {
    const s = createSemaphore(slowedPlan);
    await s.take('plan1', '', 'build', () => SLOWED);
    void s.take('plan2', '', 'build', () => SLOWED);
    expect(s.state()).toEqual({ taken: 1, waiting: 1, limit: 1 });
    s.release('', 'plan1');
    await s.take('key', '', 'build', () => BILLED);
    expect(s.state()).toEqual({ taken: 2, waiting: 0, limit: 3 });
    // Its slot back, the key's cap is no longer what the header reads.
    s.release('', 'key');
    expect(s.state()).toMatchObject({ taken: 1, limit: 1 });
  });

  it('lends a sub-agent unit by the cap its parent task met where it was placed', async () => {
    const s = createSemaphore(slowedPlan);
    await s.take('plan', '', 'build', () => SLOWED);
    expect(s.borrow('', 'plan')).toBeNull();
    await s.take('key', '', 'build', () => BILLED);
    expect(s.borrow('', 'key')).not.toBeNull();
    expect(s.state()).toEqual({ taken: 3, waiting: 0, limit: 3 });
    // A parent it never placed meets the cap a start of unknown placement does.
    expect(createSemaphore(slowedPlan).borrow('', 'gone')).not.toBeNull();
  });

  it('asks each waiter where it is placed once a call, however many decisions the call makes', async () => {
    const s = createSemaphore({ ...slowedPlan, here: () => 9 });
    await s.take('r1');
    let asked = 0;
    let at: Start = SLOWED;
    /** Each waiter its own placement, as the gate gives each task its own `assign.rank`. */
    const placedAt = (): (() => Start) => () => {
      asked += 1;
      return at;
    };
    for (const id of ['a', 'b', 'c', 'd']) void s.take(id, '', 'build', placedAt());
    asked = 0;
    at = BILLED;
    // One pass grants two of the four, re-deciding after each grant: still one read per waiter, never one per comparison.
    s.admit();
    expect(asked).toBe(4);
    expect(s.state()).toMatchObject({ taken: 3, waiting: 2 });
    asked = 0;
    s.admit();
    expect(asked).toBe(2);
  });
});

// Every repo books its workers in bytes, and running checks reserve bytes against the same budget.
describe('one memory budget', () => {
  const MB = 1_048_576;
  const HEAVY = { adapter: 'heavy' } as const;
  /** Six slots, so only bytes hold anything back: a start weighs 1000 MB, one placed `heavy` 5000 MB, against a budget
   *  the test moves and a machine share of 4096 MB. */
  const budgeted = (at: number): { readonly s: Semaphore; readonly set: (mb: number) => void; readonly order: string[]; readonly wait: (id: string, group: string, start?: () => Start) => Promise<void> } => {
    let budget = at * MB;
    const s = createSemaphore({ ...capsOf(6), memory: { budget: () => budget, cost: (start) => (start?.adapter === 'heavy' ? 5000 : start?.adapter === 'big' ? 3000 : 1000) * MB } });
    const order: string[] = [];
    const wait = (id: string, group: string, start?: () => Start): Promise<void> => s.take(id, group, 'build', start).then(() => { order.push(id); });
    return { s, order, wait, set: (mb) => { budget = mb * MB; } };
  };
  const reservedMb = (s: Semaphore): number => (s.bytes?.().reserved ?? -1) / MB;

  it('books every repo’s starts against the one budget, and starts every waiter of any repo the bytes back now cover', async () => {
    const { s, order, set, wait } = budgeted(2500);
    for (const [id, group] of [['a1', 'repo-a'], ['b1', 'repo-b'], ['c1', 'repo-c'], ['c2', 'repo-c'], ['d1', 'repo-d']] as const) void wait(id, group);
    await Promise.resolve();
    expect(order).toEqual(['a1', 'b1']);
    expect(reservedMb(s)).toBe(2000);
    s.release('repo-a', 'a1');
    await Promise.resolve();
    expect(order).toEqual(['a1', 'b1', 'c1']);
    expect(reservedMb(s)).toBe(2000);
    // Memory eased between two of the pressure watch's asks: the release alone starts all that now fits, not only one.
    set(4500);
    s.release('repo-b', 'b1');
    await Promise.resolve();
    expect(order).toEqual(['a1', 'b1', 'c1', 'd1', 'c2']);
    expect([reservedMb(s), s.state().waiting]).toEqual([3000, 0]);
  });

  it('holds the next start while the budget is short, stops nothing running, and starts it once the budget rises', async () => {
    const { s, order, set, wait } = budgeted(4000);
    void wait('a1', 'repo-a');
    void wait('b1', 'repo-b');
    set(1500);
    void wait('c1', 'repo-c');
    await Promise.resolve();
    expect(order).toEqual(['a1', 'b1']);
    expect(s.state()).toEqual({ taken: 2, waiting: 1, limit: 6 });
    expect(reservedMb(s)).toBe(2000);
    set(4000);
    s.admit();
    await Promise.resolve();
    expect(order).toEqual(['a1', 'b1', 'c1']);
  });

  it('starts one heavier than the machine’s share alone, once nothing else runs, and refuses none', async () => {
    const { s, order, wait } = budgeted(1000);
    void wait('a1', 'repo-a');
    void wait('huge', 'repo-b', () => HEAVY);
    await Promise.resolve();
    expect(order).toEqual(['a1']);
    s.release('repo-a', 'a1');
    await Promise.resolve();
    expect([order, s.state().waiting]).toEqual([['a1', 'huge'], 0]);
  });


  // Front-door E4: a start the budget could not cover yet let each lighter one past it, and a stream of them held it back
  // for ever. Passed four times while only its bytes held it, it reserves them; a lighter start goes past it then only
  // where both fit, and the bytes that free go to it.
  it('reserves the bytes of a heavier start that lighter ones kept passing, and starts it before the next of them', async () => {
    const { s, order, wait } = budgeted(4000);
    for (const [id, group] of [['a1', 'repo-a'], ['a2', 'repo-b'], ['a3', 'repo-c']] as const) void wait(id, group);
    void wait('big', 'repo-d', () => ({ adapter: 'big' }));
    await Promise.resolve();
    expect([order, s.blockedBy('big')]).toEqual([['a1', 'a2', 'a3'], 'memory']);
    const lights: readonly (readonly [string, string, string])[] = [['a1', 'repo-a', 'l1'], ['a2', 'repo-b', 'l2'], ['a3', 'repo-c', 'l3'], ['l1', 'repo-a', 'l4']];
    for (const [gone, group, light] of lights) {
      s.release(group, gone);
      void wait(light, group);
      await Promise.resolve();
    }
    expect(order).toEqual(['a1', 'a2', 'a3', 'l1', 'l2', 'l3', 'l4']);
    // 2000 MB booked: a light start fitted beside them, but not beside the 3000 MB the heavier one reserved.
    s.release('repo-b', 'l2');
    void wait('l5', 'repo-b');
    await Promise.resolve();
    expect([order.at(-1), s.blockedBy('l5'), reservedMb(s)]).toEqual(['l4', 'memory', 2000]);
    s.release('repo-c', 'l3');
    await Promise.resolve();
    expect([order.at(-1), s.blockedBy('l5'), reservedMb(s)]).toEqual(['big', 'memory', 4000]);
  });

  it('gives back exactly the bytes of the task released, and books a sub-agent at its parent’s weight only where it fits', async () => {
    const { s, wait } = budgeted(3000);
    await wait('a1', 'repo-a');
    await wait('b1', 'repo-b', () => ({ adapter: 'light' }));
    const unit = s.borrow('repo-a', 'a1');
    expect(reservedMb(s)).toBe(3000);
    expect(s.borrow('repo-b', 'b1')).toBeNull();
    // The unit goes back by its own give-back, once, and the task's own booking stays.
    unit?.();
    unit?.();
    expect(reservedMb(s)).toBe(2000);
    expect(s.state().taken).toBe(2);
    s.release('repo-b', 'b1');
    expect(reservedMb(s)).toBe(1000);
    expect(s.state().taken).toBe(1);
  });

  it('runs one start on an idle machine even when free memory leaves no budget at all', async () => {
    const { s, order, wait } = budgeted(0);
    void wait('a1', 'repo-a');
    void wait('a2', 'repo-a');
    await Promise.resolve();
    expect(order).toEqual(['a1']);
    expect(s.bytes?.()).toEqual({ reserved: 1000 * MB, budget: 0 });
  });

  it('counts running checks without taking worker slots and returns each reservation only once', async () => {
    const { s, order, wait } = budgeted(2500);
    const check = s.reserve(2000 * MB);
    void wait('a1', 'repo-a');
    await Promise.resolve();
    expect([order, s.state().taken, s.blockedBy('a1'), reservedMb(s)]).toEqual([[], 0, 'memory', 2000]);
    // A worker's release cannot accidentally return the check's booking.
    s.release('repo-a', 'absent');
    expect(reservedMb(s)).toBe(2000);
    check();
    await Promise.resolve();
    expect([order, s.state().taken, reservedMb(s)]).toEqual([['a1'], 1, 1000]);
    check();
    expect(reservedMb(s)).toBe(1000);
    s.release('repo-a', 'a1');
    expect(reservedMb(s)).toBe(0);
  });
});

/** A daemon of `all` slots whose queue holds at most `bound.n` waiting, read at each decision as the fleet's is; `wait`
 *  takes in the rank it names — through `rejoin`, as a start that had its place, where `how` says so — and records it. */
type Bounded = { readonly s: Semaphore; readonly order: readonly string[]; readonly wait: (id: string, group?: string, rank?: Rank, how?: 'take' | 'rejoin') => Promise<void> };
const boundedBy = (bound: { n: number }, all = 1, here: Readonly<Record<string, number>> = {}): Bounded => {
  const s = createSemaphore({ ...capsOf(all, here), queued: () => bound.n });
  const order: string[] = [];
  const wait = (id: string, group = 'repo-a', rank?: Rank, how: 'take' | 'rejoin' = 'take'): Promise<void> => s[how](id, group, rank).then(() => { order.push(id); });
  return { s, order, wait };
};
const fullFor = (id: string, waiting: string): string =>
  `the slot queue is full: task #${id} was not queued behind ${waiting} already waiting, as many as limits let wait; /resume ${id} once some have started, or raise queued in limits`;

describe('a slot taken back once a person has answered', () => {
  it('meets no count: not the daemon’s, its repo’s or its login’s, and nothing waiting goes before it', async () => {
    const { s, order, wait } = recorded({ ...capsOf(1), login: () => 1 });
    const codex = (): Start => ({ adapter: 'codex' });
    wait(s.take('running', 'repo-a', 'build', codex), 'running');
    wait(s.take('first', 'repo-a', 'first', codex), 'first');
    wait(s.back('answered', 'repo-a', codex), 'answered');
    await Promise.resolve();
    expect([order, s.state()]).toEqual([['running', 'answered'], { taken: 2, waiting: 1, limit: 1 }]);
    s.release('repo-a', 'answered');
    expect(s.state()).toEqual({ taken: 1, waiting: 1, limit: 1 });
  });

  it('waits only for bytes the machine does not have, and takes them first', async () => {
    const { s, order, wait } = weighed(4, 1);
    wait(s.take('running'), 'running');
    wait(s.take('next', '', 'first'), 'next');
    wait(s.back('answered', ''), 'answered');
    expect([s.blockedBy('answered'), s.positionOf('answered')]).toEqual(['memory', 1]);
    s.release('', 'running');
    await Promise.resolve();
    expect([order, s.state().waiting]).toEqual([['running', 'answered'], 1]);
  });
});

describe('a place given to the queue while its work waits on a person', () => {
  it('starts what waits, is taken again at once, one over the count, and is given back once', async () => {
    const { s, order, wait } = recorded(capsOf(1));
    wait(s.take('goal', 'repo-a'), 'goal');
    wait(s.take('build', 'repo-b'), 'build');
    s.stepAside('goal');
    s.stepAside('goal');
    await Promise.resolve();
    expect([order, s.state(), s.here('repo-a').running]).toEqual([['goal', 'build'], { taken: 1, waiting: 0, limit: 1 }, 0]);
    s.stepBack('goal');
    s.stepBack('goal');
    expect([s.state().taken, s.here('repo-a').running]).toEqual([2, 1]);
    s.stepAside('goal');
    s.release('repo-a', 'goal');
    s.stepBack('goal');
    expect(s.state().taken).toBe(1);
  });

  it('keeps its bytes booked, as its process is alive', async () => {
    const { s, wait } = weighed(4, 1);
    wait(s.take('goal'), 'goal');
    s.stepAside('goal');
    wait(s.take('build'), 'build');
    expect([s.state().taken, s.blockedBy('build')]).toEqual([0, 'memory']);
    s.release('', 'goal');
    await Promise.resolve();
    expect(s.state()).toMatchObject({ taken: 1, waiting: 0 });
  });
});

describe('a bound on how many starts wait', () => {
  it('refuses a new build start at the bound, said why, and still queues every better rank and every kept start', async () => {
    const { s, order, wait } = boundedBy({ n: 2 });
    await wait('running');
    void wait('b1');
    void wait('b2');
    await expect(wait('b3')).rejects.toThrow(fullFor('b3', '2 starts'));
    // The owner's pick, two reviews and a start that had its place each join past the bound.
    void wait('f1', 'repo-a', 'first');
    void wait('h1', 'repo-a', 'review');
    void wait('r1', 'repo-a', 'review');
    void wait('k1', 'repo-a', 'build', 'rejoin');
    await Promise.resolve();
    expect([s.state(), s.positionOf('b3'), s.positionOf('k1')]).toEqual([{ taken: 1, waiting: 6, limit: 1 }, 0, 6]);
    await expect(wait('b4')).rejects.toThrow(fullFor('b4', '6 starts'));
    // The refused starts never took a place: the next six slots go to the six that wait, best rank first.
    for (let i = 0; i < 6; i += 1) {
      s.release('repo-a');
      await Promise.resolve();
    }
    expect(order).toEqual(['running', 'f1', 'h1', 'r1', 'b1', 'b2', 'k1']);
  });

  it('meets only a start that would wait: one with room now takes its slot whatever waits', async () => {
    const { s, order, wait } = boundedBy({ n: 1 }, 2, { 'repo-a': 1 });
    await wait('a1');
    void wait('a2');
    await Promise.resolve();
    await wait('b1', 'repo-b');
    expect([order, s.state()]).toEqual([['a1', 'b1'], { taken: 2, waiting: 1, limit: 2 }]);
  });

  it('turns out no waiter when the bound falls below the queue, and reads a changed bound at the next start', async () => {
    const bound = { n: 5 };
    const { s, order, wait } = boundedBy(bound);
    await wait('running');
    for (const id of ['b1', 'b2', 'b3', 'b4']) void wait(id);
    await Promise.resolve();
    bound.n = 2;
    await expect(wait('b5')).rejects.toThrow(fullFor('b5', '4 starts'));
    expect(s.state().waiting).toBe(4);
    for (let i = 0; i < 3; i += 1) {
      s.release('repo-a');
      await Promise.resolve();
    }
    // Every waiter the lower bound found started in its turn; one waits, under the bound, so the next start queues.
    expect([order, s.state().waiting]).toEqual([['running', 'b1', 'b2', 'b3'], 1]);
    void wait('b6');
    await expect(wait('b7')).rejects.toThrow(fullFor('b7', '2 starts'));
    bound.n = 3;
    void wait('b8');
    await Promise.resolve();
    expect([s.state().waiting, s.positionOf('b8')]).toEqual([3, 3]);
  });
});

// A review that waited for a worker's place held its merge while new builds ran (one waited 18 minutes): reviews have
// places of their own, as many as the daemon's count, which no repo's count of workers holds.
describe('review places of their own', () => {
  /** `all` places in each lane, repo-a's workers held to `here`; `wait` takes in the lane it names and records it. */
  const lanes = (all: number, here = all): { readonly s: Semaphore; readonly order: string[]; readonly wait: (id: string, lane?: 'review') => Promise<void> } => {
    const s = createSemaphore(capsOf(all, { 'repo-a': here }));
    const order: string[] = [];
    const wait = (id: string, lane?: 'review'): Promise<void> => (lane === undefined ? s.take(id, 'repo-a') : s.lane(lane).take(id, 'repo-a', 'review')).then(() => { order.push(id); });
    return { s, order, wait };
  };

  it('starts a review while its repo’s workers are at their own cap, and counts it apart from them', async () => {
    const { s, order, wait } = lanes(2, 1);
    await wait('w1');
    void wait('w2');
    await wait('r1', 'review');
    expect([order, s.blockedBy('w2')]).toEqual([['w1', 'r1'], 'here']);
    expect([s.state(), s.reviews(), s.here('repo-a')]).toEqual([{ taken: 1, waiting: 1, limit: 2 }, { taken: 1, waiting: 0, limit: 2 }, { running: 1, limit: 1 }]);
  });

  it('bounds reviews by their own count, and gives a freed review place to the next review, never to a worker', async () => {
    const { s, order, wait } = lanes(1);
    await wait('w1');
    await wait('r1', 'review');
    void wait('r2', 'review');
    void wait('w2');
    await Promise.resolve();
    // Each waits first in its own lane, held by its own count.
    expect([s.positionOf('r2'), s.positionOf('w2'), s.blockedBy('r2'), s.reviews()]).toEqual([1, 1, 'count', { taken: 1, waiting: 1, limit: 1 }]);
    s.release('repo-a', 'r1');
    await Promise.resolve();
    expect([order, s.state()]).toEqual([['w1', 'r1', 'r2'], { taken: 1, waiting: 1, limit: 1 }]);
    s.release('repo-a', 'w1');
    await Promise.resolve();
    expect([order, s.reviews(), s.state()]).toEqual([['w1', 'r1', 'r2', 'w2'], { taken: 1, waiting: 0, limit: 1 }, { taken: 1, waiting: 0, limit: 1 }]);
  });

  it('lends a review’s sub-agent a review place, and its give-back frees that one', async () => {
    const { s, wait } = lanes(2);
    await wait('w1');
    await wait('r1', 'review');
    const unit = s.borrow('repo-a', 'r1');
    expect([s.state().taken, s.reviews().taken, s.here('repo-a').running, s.borrow('repo-a', 'r1')]).toEqual([1, 2, 1, null]);
    unit?.();
    expect([s.state().taken, s.reviews().taken]).toEqual([1, 1]);
  });

  it('shares the machine’s bytes with the workers, so neither lane overruns it', async () => {
    const MB = 1_048_576;
    const s = createSemaphore({ ...capsOf(4), memory: { budget: () => 1500 * MB, cost: () => 1000 * MB } });
    await s.take('w1', 'repo-a');
    let started = false;
    void s.lane('review').take('r1', 'repo-a', 'review').then(() => { started = true; });
    await Promise.resolve();
    expect([started, s.blockedBy('r1')]).toEqual([false, 'memory']);
    s.release('repo-a', 'w1');
    await Promise.resolve();
    expect([started, s.reviews().taken, s.state().taken]).toEqual([true, 1, 0]);
  });

  it('gives a worker’s freed bytes to a review waiting only on memory before the builds behind it', async () => {
    const m = weighed(2, 2);
    await reviewBehindTwo(m);
    for (const id of ['w3', 'w4', 'w5']) m.wait(m.s.take(id, 'repo-a'), id);
    await Promise.resolve();
    expect(m.s.blockedBy('r1')).toBe('memory');
    expect(await w1Freed(m)).toEqual([['r1'], 1, { taken: 1, waiting: 3, limit: 2 }]);
  });

  // A review weighing three units, builds one, on a machine of four: two builds run, so a third fits beside them but
  // not beside the review as well.
  const MB = 1_048_576;
  const units = (start?: Start): number => (start?.adapter === 'big' ? 3 : 1);
  it.each([
    ['bytes', 'memory', { memory: { budget: () => 4000 * MB, cost: (start?: Start) => units(start) * 1000 * MB } }],
    ['cores', 'cpu', { cpu: { budget: () => 4, cost: units } }],
  ] as const)('leaves the %s a heavier waiting review needs to it, so no lighter new build goes first', async (_, short, machine) => {
    const m = recorded({ ...capsOf(4), ...machine });
    await reviewBehindTwo(m, () => ({ adapter: 'big' }));
    for (const id of ['w3', 'w4']) m.wait(m.s.take(id, 'repo-c'), id);
    await Promise.resolve();
    expect([m.order, m.s.blockedBy('r1'), m.s.blockedBy('w3'), m.s.state().taken]).toEqual([[], short, short, 2]);
    expect(await w1Freed(m)).toEqual([['r1'], 1, { taken: 1, waiting: 2, limit: 4 }]);
    // Once the review is done, the builds take what is left, as they always did.
    m.s.release('repo-a', 'r1');
    await Promise.resolve();
    expect(m.order).toEqual(['r1', 'w3', 'w4']);
  });

  it('ages a build that reviews keep passing for the machine’s bytes, so it starts within a bounded count', async () => {
    const { s, order, wait } = weighed(8, 1);
    await s.lane('review').take('r0', 'repo-a', 'review');
    wait(s.take('w1', 'repo-a'), 'w1');
    let holder = 'r0';
    for (const id of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']) {
      if (order.includes('w1')) break;
      wait(s.lane('review').take(id, 'repo-a', 'review'), id);
      s.release('repo-a', holder);
      await Promise.resolve();
      holder = order.at(-1) ?? holder;
    }
    expect(order.filter((id) => id.startsWith('r'))).toHaveLength(4);
    expect(order.at(-1)).toBe('w1');
  });

  // A waiter lighter starts kept passing reserves its bytes, and one standing better than it leaves the machine to the
  // better ones it has. Where the two together pass the budget, each leaving room for the other held both for ever.
  type Taker = (s: Semaphore, id: string, start?: () => Start) => Promise<void>;
  const asBuild: Taker = (s, id, start) => s.take(id, 'repo-b', 'build', start);
  const asReview: Taker = (s, id, start) => s.lane('review').take(id, 'repo-b', 'review', start);
  const putFirst: Taker = (s, id, start) => {
    const taking = asBuild(s, id, start);
    s.first(id);
    return taking;
  };
  it.each([
    ['a build', 'a review', asBuild, asReview],
    ['a review', 'a build put first', asReview, putFirst],
  ] as const)('starts %s that reserved its bytes before %s standing better, where both do not fit', async (_, __, light, better) => {
    const m = recorded({ ...capsOf(8), memory: { budget: () => 4000 * MB, cost: (start?: Start) => (start?.adapter === 'big' ? 3 : start?.adapter === 'mid' ? 2 : 1) * 1000 * MB } });
    for (const id of ['l1', 'l2']) m.wait(light(m.s, id), id);
    m.wait(light(m.s, 'heavy', () => ({ adapter: 'big' })), 'heavy');
    for (const [gone, id] of [['', 'l3'], ['', 'l4'], ['l1', 'l5'], ['l2', 'l6']] as const) {
      if (gone !== '') m.s.release('repo-b', gone);
      m.wait(light(m.s, id), id);
    }
    m.wait(better(m.s, 'better', () => ({ adapter: 'mid' })), 'better');
    for (const id of ['l3', 'l4', 'l5', 'l6']) m.s.release('repo-b', id);
    await Promise.resolve();
    expect([m.order.at(-1), m.s.blockedBy('better')]).toEqual(['heavy', 'memory']);
    m.s.release('repo-b', 'heavy');
    await Promise.resolve();
    expect([m.order.slice(-2), m.s.state().waiting, m.s.reviews().waiting]).toEqual([['heavy', 'better'], 0, 0]);
  });
});
