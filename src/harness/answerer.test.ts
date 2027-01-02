// The supervisor answers a worker's question where nobody is asked, and the user can take the answer back.
//
// The supervisor is Briefy's rule, `SUPERVISOR`, and no model: a worker's question on a task goes to the user's card
// first, with the rule's safe line offered first, and the rule answers only once nobody did. What is proved here: the
// answer and its record, the card before the default, the digest's one line, and `^Z`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKER } from '../core/budgets.js';
import { type EventBus, type Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { lastUndo, stillUndoable } from '../core/undo.js';
import { REVERSE_MS, reverseDecision, SAFEST, SUPERVISED, SUPERVISOR } from './answerer.js';
import { createAnswerer } from './answers.js';
import { createAsker, type Asker } from './ask.js';
import { digestText } from './digest.js';
import { digestBody } from './digest.js';
import { bootHarness, filedTask } from './fixture.js';
import { turnWatch } from './silence.js';
import { tellPaused, tellRunning } from './tell-card.js';
import type { AskSaid } from '../workers/adapter.js';
import type { Profile } from './modes.js';

const REPO = '/repo';
const BRIEF = 'make the uploader retry on 5xx';
const QUESTION = 'should the retry back off exponentially?';
const OPTIONS: readonly string[] = ['exponential backoff', 'a fixed 5s delay'];
const NOW = 1_000_000;
/** The reason the rule's default carries once nobody answered its card. */
const NOBODY = 'nobody answered in 10 min';

type Room = {
  readonly ask: (question?: string, options?: readonly string[], signal?: AbortSignal) => Promise<AskSaid>;
  readonly reply: (answer: string) => boolean;
  readonly asker: Asker;
  readonly steer: (text: string) => Result<string, string>;
  readonly interrupts: () => number;
  readonly refuse: (reason: string | null) => void;
  readonly flush: () => void;
  readonly seen: readonly Stamped[];
  readonly cards: () => readonly string[];
  readonly digest: () => readonly string[];
  /** Who the bus says answered, in order — the one word `task.answered` carries. */
  readonly from: () => readonly string[];
  readonly made: () => readonly Extract<Stamped, { readonly type: 'decision.made' }>[];
  readonly told: readonly { readonly taskId: string; readonly text: string; readonly by: 'briefy' }[];
  readonly reverse: (now?: number, question?: string) => Result<string, string>;
  readonly bus: EventBus;
};

/** The answerer over one store with the real supervisor, Briefy's rule. */
const room = (o: { readonly taskless?: boolean; readonly dial?: Profile } = {}): Room => {
  const h = bootHarness();
  const asker = createAsker(h.bus.forRepo(REPO));
  const told: { taskId: string; text: string; by: 'briefy' }[] = [];
  const interrupt = vi.fn(() => ok('interrupted'));
  const teller = { asker, bus: h.bus.forRepo(REPO), told: new Map<string, string[]>(), heard: new Map<string, string[]>(), interrupt, between: () => false, steer: () => false };
  let refused: string | null = null;
  const tell = (taskId: string, text: string, by: 'briefy'): Result<string, string> => {
    if (refused === 'is not running') return tellPaused({ bus: teller.bus, kept: new Map(), row: undefined, repo: REPO }, taskId, text, by);
    if (refused !== null) return err(refused);
    const result = tellRunning(teller, taskId, text, by);
    if (result.ok) told.push({ taskId, text, by });
    return result;
  };
  const task = o.taskless === true ? '' : filedTask(h, BRIEF, { repo: REPO });
  const answerer = createAnswerer({ store: h.store, asker, bus: h.bus.forRepo(REPO), repo: REPO, supervisor: SUPERVISOR, dial: () => o.dial ?? 'auto-edits', now: () => NOW, tell });
  return {
    told,
    asker,
    steer: (text) => tellRunning(teller, task, text),
    interrupts: () => interrupt.mock.calls.length,
    refuse: (reason) => { refused = reason; },
    flush: () => answerer.flush?.(task),
    seen: h.seen,
    ask: (question = QUESTION, options = OPTIONS, signal) => answerer.ask({ taskId: task, workerId: 'w' }, question, options, signal),
    reply: (answer) => asker.answer(asker.pending()[0]?.questionId ?? '', answer, 'owner'),
    cards: () => h.seen.flatMap((e) => (e.type === 'question.asked' ? [e.text] : [])),
    digest: () => digestBody(h.seen, Date.now(), { undoable: stillUndoable(h.seen) }),
    from: () => h.seen.flatMap((e) => (e.type === 'task.answered' ? [e.from] : [])),
    made: () => h.seen.flatMap((e) => (e.type === 'decision.made' ? [e] : [])),
    reverse: (now = NOW, question?: string) => reverseDecision({ tail: h.seen, taskId: task, now, bus: h.bus, tell, ...(question === undefined ? {} : { question }) }),
    bus: h.bus,
  };
};

/** The same room under timers the caller has faked: its question asked, and its clock run out. */
const timedOut = async (): Promise<Room> => {
  const r = room();
  await r.ask();
  await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
  return r;
};

/** A room below full-auto whose one question was put on the user's card and nobody answered it, so Briefy's
 *  default stands. Every block below starts from one, and writing it out at the top of each is what jscpd is a gate against. */
const asked = async (): Promise<Room> => {
  vi.useFakeTimers({ now: NOW });
  try {
    return await timedOut();
  } finally { vi.useRealTimers(); }
};

/** …and one whose answer has since been taken back, which is the other half of the same two lines. */
const withdrawn = async (): Promise<Room> => {
  const r = await asked();
  expect(r.reverse().ok).toBe(true);
  return r;
};

describe('the supervisor answers where nobody is asked, and the answer is the worker’s', () => {
  it.each([true, false])('answers a worker by its rule, before anybody is asked, on full-auto (taskless %s)', async (taskless) => {
    const r = room({ taskless, dial: 'full-auto' });
    const reason = "Briefy's rule is to finish the task with the least that cannot be undone";
    expect(await r.ask()).toEqual({ answer: `Nobody answered; briefy decided for you: ${SUPERVISED.text} (${reason})` });
    expect({ cards: r.cards(), from: r.from(), reasons: r.made().map((decision) => decision.reason) }).toEqual({ cards: [], from: ['supervisor'], reasons: [reason] });
  });

  it('records one decision carrying everything needed to take it back', async () => {
    const r = room({ dial: 'full-auto' });
    await r.ask();
    expect(r.made()).toHaveLength(1);
    expect(r.made()[0]).toMatchObject({
      taskId: '1',
      question: QUESTION,
      answer: SUPERVISED.text,
      // The window `^Z` has, from the moment it was made — not a flag saying it is reversible, the moment it stops being.
      until: NOW + REVERSE_MS,
    });
  });

  it.each([false, true])('below full-auto it is still a card (taskless %s)', async (taskless) => {
    const r = room({ taskless });
    let returned: AskSaid | null = null;
    const pending = r.ask().then((answer) => { returned = answer; return answer; });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(r.cards()).toHaveLength(1);
    if (taskless) expect(returned).toBeNull();
    else expect(r.asker.waitedOn('1')).toHaveLength(0);
    expect(r.reply('use exponential backoff')).toBe(true);
    const answer = await pending;
    if (taskless) {
      expect(answer).toEqual({ answer: 'use exponential backoff' });
      expect(r.told).toEqual([]);
      expect(r.seen.filter((e) => e.type === 'task.alert' || e.type === 'decision.made')).toEqual([]);
    }
  });
});

describe('a worker’s question goes to a person before its default', () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
  afterEach(() => { vi.useRealTimers(); });

  it('raises one card before any decision, with the default first', async () => {
    const r = room();
    const notice = await r.ask();
    expect(notice).toContain('owner is being asked');
    expect(notice).toContain('carry on with what does not depend on it');
    expect(await r.ask()).toBe(notice);
    const cards = r.seen.filter((e) => e.type === 'question.asked');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ text: `${BRIEF}\n${QUESTION}`, options: [SAFEST, ...OPTIONS], taskId: '1', repo: REPO, kind: 'question' });
    expect({ decisions: r.made(), answers: r.from() }).toEqual({ decisions: [], answers: [] });
  });

  it.each([
    ['the owner’s own words as they are', 'use a fixed delay for this endpoint', 'use a fixed delay for this endpoint'],
    ['the whole safest answer for the card’s short first choice', SAFEST, SUPERVISED.text],
  ])('gives the worker %s, as the user’s, without making a default decision', async (_, picked, told) => {
    const r = room();
    await r.ask();
    expect(r.reply(picked)).toBe(true);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(r.told).toEqual([{ taskId: '1', text: `To “${QUESTION}”: ${told}`, by: 'briefy' }]);
    expect(r.from()).toEqual(['user']);
    expect(r.made()).toEqual([]);
  });

  it('applies the default once after the existing wait and records how long nobody answered', async () => {
    const r = room();
    await r.ask();
    expect(r.made()).toEqual([]);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(r.made()).toEqual([expect.objectContaining({ question: QUESTION, answer: SUPERVISED.text, reason: 'nobody answered in 10 min', until: NOW + REVERSE_MS })]);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]?.text).toContain(SUPERVISED.text);
    expect(r.from()).toEqual(['supervisor']);
    await r.ask();
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect({ decisions: r.made().length, messages: r.told.length, cards: r.cards().length }).toEqual({ decisions: 1, messages: 1, cards: 1 });
  });

  it.each(['accepted', 'refused then retried', 'refused then asked again'])('takes back the timed-out default through reverseDecision with delivery %s', async (delivery) => {
    const r = await timedOut();
    if (delivery !== 'accepted') r.refuse('is not running');
    expect(r.reply('use exponential backoff')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    if (delivery !== 'accepted') {
      expect(r.seen.filter((e) => e.type === 'decision.reversed')).toEqual([]);
      expect(r.from()).toEqual(['supervisor']);
      expect(r.told).toHaveLength(1);
      if (delivery === 'refused then asked again') expect(await r.ask()).toHaveProperty('answer', expect.stringContaining('the answer now is “use exponential backoff”'));
      r.refuse(null);
      r.flush();
    }
    expect(r.seen.filter((e) => e.type === 'decision.reversed')).toMatchObject([{ question: QUESTION, withdrawn: SUPERVISED.text, instead: 'use exponential backoff' }]);
    expect(r.told).toHaveLength(delivery === 'refused then asked again' ? 1 : 2);
    if (delivery !== 'refused then asked again') expect(r.told[1]?.text).toContain('the answer now is “use exponential backoff”');
    expect(r.from()).toEqual(['supervisor', 'user']);
    expect(r.made()).toHaveLength(1);
  });

  it.each(['human', 'timeout'] as const)('retains a refused %s answer until the runner can receive it', async (source) => {
    const r = room();
    r.refuse('the tester is writing the checks');
    await r.ask();
    if (source === 'human') r.reply('use a fixed delay');
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect({ delivered: r.told, answered: r.from() }).toEqual({ delivered: [], answered: [] });
    expect(r.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : [])).toEqual([`answer to “${QUESTION}” is waiting for delivery: the tester is writing the checks`]);
    r.refuse(null);
    r.flush();
    r.flush();
    expect(r.told).toEqual([{ taskId: '1', text: `To “${QUESTION}”: ${source === 'human' ? 'use a fixed delay' : `Nobody answered; briefy decided for you: ${SUPERVISED.text} (nobody answered in 10 min)`}`, by: 'briefy' }]);
    expect(r.from()).toEqual([source === 'human' ? 'user' : 'supervisor']);
    expect(r.made()).toHaveLength(source === 'human' ? 0 : 1);
  });

  it('returns a retained answer on the next ask if the task could not accept a tell', async () => {
    const r = room();
    await r.ask();
    r.refuse('is not running');
    r.reply('use a fixed delay');
    await vi.advanceTimersByTimeAsync(0);
    expect(r.from()).toEqual([]);
    expect(await r.ask()).toEqual({ answer: 'use a fixed delay' });
    r.refuse(null);
    r.flush();
    expect({ messages: r.told, answers: r.from(), cards: r.cards().length }).toEqual({ messages: [], answers: ['user'], cards: 1 });
  });

  it('keeps the silence watchdog and interrupting tells active while the card stays open after timeout', async () => {
    const r = room();
    const quiet = turnWatch({}, WORKER.askTimeoutMs, () => r.asker.waitedOn('1').length > 0, vi.fn());
    try {
      await r.ask();
      const steered = r.steer('yes');
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
      expect({ accepted: steered.ok, interrupted: r.interrupts(), silent: quiet.fired() }).toEqual({ accepted: true, interrupted: 2, silent: true });
      expect(r.asker.pending()).toHaveLength(1);
      expect(r.seen.flatMap((e) => e.type === 'task.told' ? [e.atCard] : [])).toEqual([undefined, undefined]);
    } finally { quiet.stop(); }
  });
});

describe('one decision is one event, and the digest prints it once', () => {
  it('does not also emit the P12 line, which would print the same decision twice', async () => {
    // `supervisor.decided` said *that* briefy decided; `decision.made` says that **and** what and why and until
    // when. Both would be one act on two rows, and `^Z` reading one of them (R7).
    const r = await asked();
    expect(r.seen.filter((e) => e.type === 'supervisor.decided')).toEqual([]);
    // Told that the answer no longer stands, the worker can undo what it did with it: `^Z` asks first, and is marked.
    expect(r.digest()).toEqual([`#1 answered “${QUESTION}”: ${SUPERVISED.text} — ${NOBODY}  ^Z`]);
  });

  it('and the withdrawal is its own line, so a week’s digest shows both halves of one act', async () => {
    const r = await withdrawn();
    // Ranked by what taking each back would cost (`reversal.ts`): the withdrawal has no inverse, so it comes first.
    // The answer withdrawn is no longer `^Z`'s to take back, so it carries no mark.
    expect(r.digest()).toEqual([`#1 withdrew “${SUPERVISED.text}” on “${QUESTION}” — the question is yours again`, `#1 answered “${QUESTION}”: ${SUPERVISED.text} — ${NOBODY}`]);
  });

  it('reaches the digest the daemon actually prints, off the store and not off a list', async () => {
    const r = await asked();
    const h = bootHarness();
    for (const e of r.made()) h.store.appendEvent({ ...e, repo: REPO });
    expect(digestText(h.store, REPO, NOW)).toContain(`answered “${QUESTION}”`);
  });
});

describe('^Z takes the answer back, end to end', () => {
  it('is what the undo stack offers after a decision, and says what pressing it does', async () => {
    const r = await asked();
    const undo = lastUndo(r.seen);
    expect(undo).toMatchObject({ kind: 'call', method: 'decision.reverse', params: { taskId: '1' } });
    expect(undo.kind === 'call' && undo.confirm).toContain('the question comes back to you');
  });

  it('tells the worker in one message that the answer is withdrawn and what to do instead', async () => {
    const r = await withdrawn();
    // The default's own delivery, then the withdrawal: one message for the take-back.
    expect(r.told).toHaveLength(2);
    // Briefy's words, so never a "you had to say this" card (row 79).
    expect(r.told[1]?.by).toBe('briefy');
    // A worker told only to stop has no idea what it is now supposed to do — so it is told that too.
    for (const line of ['withdrawing the answer it gave you', SUPERVISED.text, 'Do not act on it', 'needs_answer']) {
      expect(r.told[1]?.text).toContain(line);
    }
  });

  it('records the reversal, in the order a person reading the log would need', async () => {
    const r = await withdrawn();
    expect(r.seen.flatMap((e) => (e.type === 'decision.made' || e.type === 'decision.reversed' ? [e.type] : []))).toEqual(['decision.made', 'decision.reversed']);
    expect(r.seen.find((e) => e.type === 'decision.reversed')).toMatchObject({ question: QUESTION, withdrawn: SUPERVISED.text, instead: '' });
  });

  it('refuses once the window has closed, and says what to do instead of pretending', async () => {
    const r = await asked();
    const done = r.reverse(NOW + REVERSE_MS + 1);
    expect(done.ok ? '' : done.error).toContain('window has closed');
    // Nothing more was said to the worker than the default itself, and nothing was written down: a refusal that
    // half-acted would be worse than one that did not act at all.
    expect({ told: r.told.length, reversed: r.seen.filter((e) => e.type === 'decision.reversed') }).toEqual({ told: 1, reversed: [] });
  });

  it('refuses when there is no decision to withdraw at all', () => {
    const done = room().reverse();
    expect(done.ok ? '' : done.error).toContain('nothing briefy decided');
  });
});

describe('a withdrawal spends its question', () => {
  const OTHER = 'should the upload resume from the last chunk?';
  /** The questions withdrawn, in order. */
  const withdrawals = (r: Room): readonly string[] => r.seen.flatMap((e) => (e.type === 'decision.reversed' ? [e.question] : []));
  /** A full-auto room whose worker asked `questions`, each decided by the rule at once. */
  const decided = async (...questions: readonly string[]): Promise<Room> => {
    const r = room({ dial: 'full-auto' });
    for (const question of questions) await r.ask(question);
    return r;
  };

  /** A room whose one decision was withdrawn. */
  const withdrawnOnce = async (): Promise<Room> => {
    const r = await decided(QUESTION);
    expect(r.reverse().ok).toBe(true);
    return r;
  };

  it('tells the worker once, and ^Z goes on past it', async () => {
    const r = await withdrawnOnce();
    const told = r.told.length, again = r.reverse();
    expect([again.ok ? '' : again.error, r.told.length, withdrawals(r)]).toEqual(['briefy\'s answer to #1 was already withdrawn: the question is yours', told, [QUESTION]]);
    expect(lastUndo(r.seen)).not.toMatchObject({ method: 'decision.reverse' });
  });

  it('takes back the newest answer standing where an older one was withdrawn', async () => {
    const r = await decided(QUESTION, OTHER);
    expect(r.reverse(NOW, QUESTION).ok).toBe(true);
    expect(r.reverse().ok).toBe(true);
    expect([withdrawals(r), r.reverse().ok]).toEqual([[QUESTION, OTHER], false]);
  });

  it('leaves the older answer standing where the newer was withdrawn, and ^Z offers it next', async () => {
    const r = await decided(QUESTION, OTHER);
    expect(r.reverse().ok).toBe(true);
    expect(lastUndo(r.seen)).toMatchObject({ kind: 'call', method: 'decision.reverse', params: { taskId: '1' } });
    expect(r.reverse().ok).toBe(true);
    expect(withdrawals(r)).toEqual([OTHER, QUESTION]);
  });

  it('opens a question decided again after its withdrawal', async () => {
    const r = await withdrawnOnce();
    await r.ask(QUESTION);
    expect(lastUndo(r.seen)).toMatchObject({ kind: 'call', method: 'decision.reverse', params: { taskId: '1' } });
    expect([r.reverse().ok, withdrawals(r)]).toEqual([true, [QUESTION, QUESTION]]);
  });

  it.each([['throws', () => { throw new Error('disk full'); }], ['is closed', () => null]])('says a withdrawal told but not written, where the store %s, and writes nothing', async (_how, write) => {
    const r = await decided(QUESTION);
    const emit = r.bus.emit.bind(r.bus), told = r.told.length;
    vi.spyOn(r.bus, 'emit').mockImplementation((e, o) => (e.type === 'decision.reversed' ? write() : emit(e, o)));
    const done = r.reverse();
    expect([done.ok ? '' : done.error, r.told.length - told, withdrawals(r)]).toEqual([`#1 was told “${SUPERVISED.text}” no longer stands, but the withdrawal could not be written: ^Z may offer it again`, 1, []]);
  });
});
