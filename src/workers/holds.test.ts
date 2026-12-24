// A parked session is handed back once (P15). The runner calls `resume` exactly once, so nothing above this file can
// see a second call succeed — which is why the promise is kept here, where a second call is the whole test.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { UNANSWERED_ASK, UNANSWERED_CALL, type Decision, type PermissionRequest } from './adapter.js';
import { callKey } from './waits.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { Leased } from './pool.js';
import { createHolds, type Parked } from './holds.js';
import { blankScreen, until } from './fixture.js';
import { jailFor } from './jail.js';

const PARK_AFTER_MS = 20;
const CALL = { tool: 'Bash', input: { command: 'true' }, what: 'run: true', blastRadius: 'shell in the worktree', reversible: true };
/** A lease whose worker parks when asked, counting the asks; `screen` is there while `terminal.open` says so, and its
 *  program runs while `terminal.live` does not say otherwise. */
const leaseOf = (terminal: { open: boolean; live?: boolean }, parks: { n: number }): Leased => ({
  worker: {
    id: 'w-1',
    capability: SCRIPTED,
    send: async function* () {
      await Promise.resolve();
    },
    interrupt: () => Promise.resolve(),
    close: () => Promise.resolve(),
    park: () => {
      parks.n += 1;
      return Promise.resolve(ok('session-1'));
    },
    get screen() {
      return terminal.open ? { ...blankScreen(), live: () => terminal.live ?? true } : undefined;
    },
  },
  worktree: { repo: '/nowhere', path: '/nowhere', branch: 'feat/one', base: '' },
  adapter: 'codex',
  model: null,
  taskId: '1',
  mode: 'implement',
  jail: jailFor({ backend: 'off', worktree: '/nowhere', writable: [], net: 'none', home: '/nowhere', denied: [], guarded: [], vendor: [] }),
  port: 0,
  warm: false,
});

/** A worker's two channels over a person who answers each card when told to, and the resumes they are reopened by —
 *  each on the same worker id with the decisions it was handed, the way the pool's spawn does it. */
const standing = () => {
  const lease = leaseOf({ open: false }, { n: 0 });
  const cards: string[] = [];
  const answers: ((d: Decision) => void)[] = [];
  const decided: ReadonlyMap<string, Decision>[] = [];
  const questions: { readonly question: string; readonly options: readonly string[] }[] = [];
  const replies: ((said: string) => void)[] = [];
  const ask = {
    onPermission: (req: PermissionRequest) => {
      cards.push(req.what);
      return new Promise<Decision>((resolve) => answers.push(resolve));
    },
    onAsk: (question: string, options: readonly string[]) => {
      questions.push({ question, options });
      return new Promise<string>((resolve) => replies.push(resolve));
    },
  };
  const holds = createHolds({ afterMs: PARK_AFTER_MS, bus: createBus(), active: () => [lease], parkedOut: () => undefined, settle: () => undefined, busy: () => false, reopen: (l, _session, handed) => {
    decided.push(handed);
    channels = holds.channels('w-1', { decided: handed, ask });
    return l;
  } });
  let channels = holds.channels('w-1', { ask });
  /** The park the worker is held on, once it has parked. */
  const parkedNow = async (): Promise<Parked> => {
    expect(await until(() => holds.parked(lease) !== null, 5_000)).toBe(true);
    const parked = holds.parked(lease);
    if (parked === null) throw new Error('not parked');
    return parked;
  };
  /** The call made and held until it has parked the worker. */
  const parks = async (req: PermissionRequest): Promise<Parked> => {
    void channels.onPermission(req);
    return parkedNow();
  };
  /** The newest card answered — `allow` unless the case says otherwise — and the park's answers in. */
  const answered = async (parked: Parked, decision: Decision = 'allow'): Promise<void> => {
    answers.at(-1)?.(decision);
    await parked.answered;
  };
  /** The call made, held until it parked, and its card answered. */
  const held = async (req: PermissionRequest, decision: Decision = 'allow'): Promise<Parked> => {
    const parked = await parks(req);
    await answered(parked, decision);
    return parked;
  };
  /** …then resumed. */
  const parkedOn = async (req: PermissionRequest, decision: Decision = 'allow') => {
    const parked = await held(req, decision);
    return { parked, resumed: await parked.resume() };
  };
  /** The newest question's card answered with `said`, and the park's answers in. */
  const replied = async (parked: Parked, said: string): Promise<void> => {
    replies.at(-1)?.(said);
    await parked.answered;
  };
  /** A question raised mid-turn, held until it has parked the worker, and its card answered with `said`. */
  const asked = async (question: string, options: readonly string[], said: string): Promise<Parked> => {
    void channels.onAsk(question, options);
    const parked = await parkedNow();
    await replied(parked, said);
    return parked;
  };
  return { holds, lease, cards, questions, decided, parks, answered, held, parkedOn, asked, replied, call: (req: PermissionRequest) => channels.onPermission(req) };
};

describe('a parked session', () => {
  it('is reopened once, however many times its resume is asked for', async () => {
    const s = standing();
    const parked = await s.held(CALL);
    const [resumed, again] = await Promise.all([parked.resume(), parked.resume()]);
    expect([resumed.ok, again.ok]).toEqual([true, false]);
    expect(s.decided).toHaveLength(1);
    expect(resumed.ok ? resumed.value.said : '').toContain('`run: true` is allowed');
  });
});

const OTHER = { ...CALL, input: { command: 'false' }, what: 'run: false' };

/** The call made again, and a second card raised for it rather than an answer kept from the first. */
const askedAgain = (s: ReturnType<typeof standing>): void => {
  void s.call(CALL);
  expect(s.cards).toEqual([CALL.what, CALL.what]);
};

describe('an answer a resumed worker has not used yet', () => {
  it('is carried across a second park, so the call it answered raises no second card (R20 pass 8)', async () => {
    const s = standing();
    await s.parkedOn(CALL);
    // Resumed, the worker makes another call first, and that one waits long enough to park it again.
    await s.parkedOn(OTHER);
    const again = s.call(CALL);
    expect(s.cards).toEqual([CALL.what, OTHER.what]);
    expect(await again).toBe('allow');
    expect([...(s.decided.at(-1)?.keys() ?? [])]).toHaveLength(2);
  });

  it('is dropped once the leg it was resumed for ends: the same call later is a card again (R20 pass 8)', async () => {
    const s = standing();
    const { resumed } = await s.parkedOn(CALL);
    if (!resumed.ok) throw new Error(resumed.error);
    resumed.value.over();
    askedAgain(s);
  });
});

describe('a refusal the resumed worker was told about, made again in the same leg', () => {
  it('is a card again when nobody gave it — a card that timed out is not an answer for the next time (filed by P15)', async () => {
    const s = standing();
    const { resumed } = await s.parkedOn(CALL, { refused: 'nobody answered the card, so this was not run' });
    expect(resumed.ok ? resumed.value.said : '').toContain('`run: true` was not run: nobody answered the card');
    askedAgain(s);
  });

  it('is refused again, with no card, when the developer gave it: their no stands for the leg it was given for', async () => {
    const s = standing();
    await s.parkedOn(CALL, 'deny');
    expect(await s.call(CALL)).toBe('deny');
    expect(s.cards).toEqual([CALL.what]);
  });
});

/** The checkout `leaseOf` is in, on its adapter: where its task's `/resume` claims it again. */
const HERE = { taskId: '1', path: '/nowhere', adapter: 'codex' } as const;
/** The worker a claim would start where nothing was shelved for it. */
const OTHER_LEASE = leaseOf({ open: false }, { n: 0 });

/** A park whose card nobody answered, put on the shelf. */
const shelved = async (): Promise<ReturnType<typeof standing>> => {
  const s = standing();
  const parked = await s.held(CALL, { refused: UNANSWERED_CALL });
  expect(await parked.shelve()).toBe(true);
  return s;
};

/** The shelf claimed again by its task's `/resume`, after the pool forgot the worker: the park it is held on anew. */
const claimedBack = async (s: ReturnType<typeof standing>): Promise<Parked> => {
  s.holds.forget('w-1');
  expect(await s.holds.again(HERE, { claim: (l) => l, fresh: () => Promise.reject(new Error('a fresh worker')) })).toBe(s.lease);
  const back = s.holds.parked(s.lease);
  if (back === null) throw new Error('not held again');
  return back;
};

/** A park that went on no shelf: a claim finds nothing kept and starts a fresh worker, and the park resumes as before. */
const resumedAsBefore = async (s: ReturnType<typeof standing>, parked: Parked): ReturnType<Parked['resume']> => {
  expect(await parked.shelve()).toBe(false);
  expect(await s.holds.again(HERE, { claim: () => s.lease, fresh: () => Promise.resolve(OTHER_LEASE) })).toBe(OTHER_LEASE);
  return parked.resume();
};

describe('a park whose card nobody answered (S57)', () => {
  it('goes on the shelf, and the claim that takes it off raises the same card and reopens the session on its answer', async () => {
    const s = await shelved();
    // The task pauses and the pool parks its lease, which forgets the worker — the shelf outlives that.
    const back = await claimedBack(s);
    expect(s.decided).toEqual([]);
    expect(s.cards).toEqual([CALL.what, CALL.what]);
    await s.answered(back);
    const resumed = await back.resume();
    expect(resumed.ok ? resumed.value.said : '').toContain('`run: true` is allowed');
    expect([...(s.decided.at(-1)?.keys() ?? [])]).toEqual([callKey(CALL)]);
  });

  it('is resumed as before when the developer answered it, or a stop took it down', async () => {
    for (const decision of ['deny', { refused: 'the task was stopped before anyone answered the card, so this was not run' }] as const) {
      const s = standing();
      expect((await resumedAsBefore(s, await s.held(CALL, decision))).ok).toBe(true);
    }
  });

  it('is taken off the shelf once, and never into another checkout', async () => {
    const s = await shelved();
    const fresh = { claim: () => s.lease, fresh: () => Promise.resolve(OTHER_LEASE) };
    expect(await s.holds.again({ ...HERE, path: '/elsewhere' }, fresh)).toBe(OTHER_LEASE);
    expect(await s.holds.again(HERE, fresh)).toBe(OTHER_LEASE);
    expect(s.cards).toEqual([CALL.what]);
  });
});

const QUESTION = 'Which branch do the fixes land on?';
const OPTIONS = ['main', 'the goal branch'] as const;
/** What a question card is closed with when it came down under a stop or a nudge (`answers.ts`). */
const TAKEN_DOWN = 'no answer yet — its card came down: take the safer option, keep the question in needs_answer, continue';

describe('a park whose mid-turn question nobody answered (S57, review of #591)', () => {
  it('goes on the shelf, and the claim that takes it off asks the same question again and reopens the session on its answer', async () => {
    const s = standing();
    const parked = await s.asked(QUESTION, OPTIONS, UNANSWERED_ASK);
    expect(await parked.shelve()).toBe(true);
    const back = await claimedBack(s);
    expect(s.questions).toEqual([
      { question: QUESTION, options: OPTIONS },
      { question: QUESTION, options: OPTIONS },
    ]);
    await s.replied(back, 'the goal branch');
    const resumed = await back.resume();
    expect(resumed.ok ? resumed.value.said : '').toContain(`- Q: ${QUESTION}\n  A: the goal branch`);
    expect(resumed.ok ? resumed.value.said : '').not.toContain('no answer yet');
  });

  it('is resumed as before when the developer answered it, or its card came down', async () => {
    for (const said of ['main', TAKEN_DOWN]) {
      const s = standing();
      const resumed = await resumedAsBefore(s, await s.asked(QUESTION, OPTIONS, said));
      expect(resumed.ok ? resumed.value.said : '').toContain(`A: ${said}`);
    }
  });
});

describe('a park its pool let go of', () => {
  it('tells its resume why — the pool closed — rather than that it was already resumed (R20 pass 8)', async () => {
    const s = standing();
    const parked = await s.parks(CALL);
    s.holds.forget('w-1', 'the pool for this repo has closed');
    const resumed = await parked.resume();
    expect(resumed.ok ? '' : resumed.error).toBe('the pool for this repo has closed');
  });
});

describe('a worker that is not free to go', () => {
  /** Holds over one waiting card on `lease`, and whether it has been parked yet. */
  const waiting = (lease: Leased, busy: { on: boolean }) => {
    const holds = createHolds({ afterMs: PARK_AFTER_MS, bus: createBus(), active: () => [lease], parkedOut: () => undefined, settle: () => undefined, busy: () => busy.on, reopen: (l) => l });
    const channels = holds.channels('w-1', { ask: { onPermission: () => new Promise(() => undefined), onAsk: () => Promise.resolve('') } });
    void channels.onPermission(CALL);
    return holds;
  };

  it('is not parked while its sub-agents run, and is once they have ended (R20 review)', async () => {
    const parks = { n: 0 };
    const busy = { on: true };
    const lease = leaseOf({ open: false }, parks);
    const holds = waiting(lease, busy);
    await new Promise((resolve) => setTimeout(resolve, PARK_AFTER_MS * 4));
    expect([parks.n, holds.parked(lease)]).toEqual([0, null]);
    busy.on = false;
    expect(await until(() => holds.parked(lease) !== null, 5_000)).toBe(true);
    expect(parks.n).toBe(1);
  });

  it('is not parked while a terminal is open on its session, and is once it has closed (R20 review)', async () => {
    const parks = { n: 0 };
    const terminal = { open: true };
    const lease = leaseOf(terminal, parks);
    const holds = waiting(lease, { on: false });
    await new Promise((resolve) => setTimeout(resolve, PARK_AFTER_MS * 4));
    expect(parks.n).toBe(0);
    terminal.open = false;
    expect(await until(() => holds.parked(lease) !== null, 5_000)).toBe(true);
  });

  it('is parked under a terminal whose program has exited by itself: it writes the session no more (filed by P15)', async () => {
    const parks = { n: 0 };
    const lease = leaseOf({ open: true, live: false }, parks);
    waiting(lease, { on: false });
    expect(await until(() => parks.n === 1, 5_000)).toBe(true);
  });
});

/** A worker waiting on a card raised inside a call of Briefy's own tool, and what it has been told so far. */
const insideACall = () => {
  const parks = { n: 0 }, told: Decision[] = [], cards: ((d: Decision) => void)[] = [];
  const lease = leaseOf({ open: false }, parks);
  const holds = createHolds({ afterMs: PARK_AFTER_MS, bus: createBus(), active: () => [lease], parkedOut: () => undefined, settle: () => undefined, busy: () => false, reopen: (l) => l });
  const { calling, onPermission } = holds.channels('w-1', { ask: { onPermission: () => new Promise<Decision>((resolve) => cards.push(resolve)), onAsk: () => Promise.resolve('') } });
  void calling(() => onPermission(CALL)).then((d) => told.push(d));
  return { parks, told, calling, onPermission, answer: (d: Decision): void => { cards[0]?.(d); } };
};
const pastThePark = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, PARK_AFTER_MS * 4); });

describe('a card raised inside a call a park would end', () => {
  it.each(['allow', { refused: UNANSWERED_CALL }] as const)('keeps its worker past the park, and hands that very call %o', async (end) => {
    const s = insideACall();
    await pastThePark();
    expect([s.parks.n, s.told]).toEqual([0, []]);
    s.answer(end);
    expect(await until(() => s.told.length === 1, 5_000)).toBe(true);
    await pastThePark();
    expect([s.parks.n, s.told]).toEqual([0, [end]]);
  });

  it('keeps its worker while the call runs on after its card, and parks it on another once the call ended', async () => {
    const s = insideACall();
    const run = Promise.withResolvers<undefined>();
    void s.calling(() => run.promise);
    s.answer('allow');
    void s.onPermission(CALL);
    await pastThePark();
    expect(s.parks.n).toBe(0);
    run.resolve(undefined);
    expect(await until(() => s.parks.n === 1, 5_000)).toBe(true);
  });
});

describe('what a resumed session is told of its cards', () => {
  it('says one was answered only where it was', async () => {
    const said = async (d: Decision): Promise<string> => { const { resumed } = await standing().parkedOn(CALL, d); return resumed.ok ? resumed.value.said : ''; };
    expect(await said('deny')).toMatch(/^While this session was parked, what you were waiting on was answered/u);
    expect(await said({ refused: 'the task was stopped before anyone answered the card, so this was not run' })).toMatch(/^While this session was parked, nobody answered this/u);
  });
});
