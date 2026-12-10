// Part E item 3, split 2 — the supervisor answers a worker's question on its merits, and the owner can take
// the answer back.
//
// Split 1 built the judge and left the answerer a seam. This file is the other half wired: a **real**
// `supervisorOn` over a fake `once`, so what is proved here is the product's own path and not a lambda standing
// in for it. The four things the item promised, each with its own block: the answer and its record, what the
// supervisor is structurally unable to be shown, the fact that it can never make a worker wait, and `^Z`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASIDE_INPUT, WORKER } from '../core/budgets.js';
import { ownCallsInWorkers, type OwnCallsWord } from '../core/config.js';
import { asStamped, type Stamped } from '../core/events.js';
import { assemblePrefix } from '../core/prefix.js';
import { err, ok, type Result } from '../core/result.js';
import { lastUndo } from '../core/undo.js';
import { ANSWER_MS, REVERSE_MS, reverseDecision, supervisorOn, SUPERVISED, type Ask } from './answerer.js';
import { createAnswerer } from './answers.js';
import { createAsker, type Asker } from './ask.js';
import { digestLines, digestText } from './digest.js';
import { bootHarness, filedTask, keepRule } from './fixture.js';
import type { MemoryKind } from '../memory/kinds.js';
import { classifierOn } from './judge.js';
import { segments } from './prefix-segments.js';
import { turnWatch } from './silence.js';
import { tellPaused, tellRunning } from './tell-card.js';
import type { Profile } from './modes.js';

const REPO = '/repo';
const BRIEF = 'make the uploader retry on 5xx';
const QUESTION = 'should the retry back off exponentially?';
const OPTIONS: readonly string[] = ['exponential backoff', 'a fixed 5s delay'];
const NOW = 1_000_000;
const WHY = 'the uploader talks to a rate-limited API, and a fixed delay retries into the same wall.';
const ANSWERED = `ANSWER: exponential backoff\nWHY: ${WHY}`;
const SAFE = 'the least that cannot be undone';

/** Every call the supervisor's model was asked to make: the prompt, the cap and the deadline it was given. The
 *  deadline is recorded because "it cannot wait" is an accept line, not an implementation detail. */
type Spoke = { readonly prompt: string; readonly tokens: number; readonly ms: number | undefined };

type Room = {
  readonly ask: (question?: string, options?: readonly string[], signal?: AbortSignal) => Promise<string>;
  readonly reply: (answer: string) => boolean;
  readonly asker: Asker;
  readonly steer: (text: string) => Result<string, string>;
  readonly interrupts: () => number;
  readonly refuse: (reason: string | null) => void;
  readonly flush: () => void;
  readonly spoke: readonly Spoke[];
  readonly reads: () => number;
  readonly seen: readonly Stamped[];
  readonly cards: () => readonly string[];
  readonly digest: () => readonly string[];
  /** Who the bus says answered, in order — the one word `task.answered` carries. */
  readonly from: () => readonly string[];
  readonly made: () => readonly Extract<Stamped, { readonly type: 'decision.made' }>[];
  readonly told: readonly { readonly taskId: string; readonly text: string; readonly by: 'briefy' }[];
  readonly reverse: (now?: number) => Result<string, string>;
  /** A fact in this store. `project` is the kind that answers and the kind the card is compiled from;
   *  `reference` can do neither, which is what makes it the one that proves `recalled` is fed. */
  readonly remember: (kind: MemoryKind, text: string) => void;
  /** A call this task **announced** — briefy's own record of what it did, which is all a trace ever is. */
  readonly tool: (name: string, input: unknown) => void;
  /** The supervisor's sealed session opens now: its prefix is the one `createFront` seals, the card as it stands. */
  readonly open: () => void;
};

/** The answerer over one store with a **real** supervisor on a fake model. `says` is what the model replies;
 *  `null` is a model that fails, which is the same road as a timeout — and `late` one that fails at its deadline. */
const room = (o: { readonly says?: string | null; readonly rule?: boolean; readonly late?: boolean; readonly brief?: string; readonly ownCalls?: OwnCallsWord; readonly taskless?: boolean; readonly dial?: Profile } = {}): Room => {
  const h = bootHarness();
  const asker = createAsker(h.bus.forRepo(REPO));
  const spoke: Spoke[] = [];
  const told: { taskId: string; text: string; by: 'briefy' }[] = [];
  const interrupt = vi.fn(() => ok('interrupted'));
  const teller = { asker, bus: h.bus.forRepo(REPO), told: new Map<string, string[]>(), interrupt, between: () => false, steer: () => false };
  let refused: string | null = null;
  const tell = (taskId: string, text: string, by: 'briefy'): Result<string, string> => {
    if (refused === 'is not running') return tellPaused({ bus: teller.bus, kept: new Map(), row: undefined, repo: REPO }, taskId, text, by);
    if (refused !== null) return err(refused);
    const result = tellRunning(teller, taskId, text, by);
    if (result.ok) told.push({ taskId, text, by });
    return result;
  };
  // What the session's prefix carries, as `front.ts` hands it over: nothing until it opens.
  let sealed = '';
  const once = Object.assign(
    (prompt: string, tokens: number, ms?: number): Promise<Result<string, string>> => {
      spoke.push({ prompt, tokens, ms });
      if (o.late === true) vi.setSystemTime(Date.now() + ANSWER_MS);
      return Promise.resolve(o.says === undefined || o.says === null ? err(o.late === true ? 'This operation was aborted' : 'no model is signed in') : ok(o.says));
    },
    { held: () => sealed },
  );
  const task = o.taskless === true ? '' : filedTask(h, o.brief ?? BRIEF, { repo: REPO });
  const read = vi.fn(() => ownCallsInWorkers({ ownCalls: { [REPO]: o.ownCalls ?? 'off' } }, REPO));
  const answerer = createAnswerer({ store: h.store, asker, bus: h.bus.forRepo(REPO), repo: REPO, supervisor: supervisorOn(once, read), dial: () => o.dial ?? 'auto-edits', now: () => NOW, tell });
  if (o.rule !== false) keepRule(h, 'never ask me', REPO);
  return {
    spoke,
    reads: () => read.mock.calls.length,
    told,
    asker,
    steer: (text) => tellRunning(teller, task, text),
    interrupts: () => interrupt.mock.calls.length,
    refuse: (reason) => { refused = reason; },
    flush: () => answerer.flush?.(task),
    seen: h.seen,
    ask: (question = QUESTION, options = OPTIONS, signal) => answerer.ask(task, question, options, signal),
    reply: (answer) => asker.answer(asker.pending()[0]?.questionId ?? '', answer, 'owner'),
    cards: () => h.seen.flatMap((e) => (e.type === 'question.asked' ? [e.text] : [])),
    digest: () => digestLines(h.seen),
    from: () => h.seen.flatMap((e) => (e.type === 'task.answered' ? [e.from] : [])),
    made: () => h.seen.flatMap((e) => (e.type === 'decision.made' ? [e] : [])),
    reverse: (now = NOW) => reverseDecision({ tail: h.seen, taskId: task, now, bus: h.bus, tell }),
    remember: (kind, text) => {
      h.store.insertMemory({ kind, text, source: 'test', repo: REPO });
    },
    tool: (name, input) => {
      h.store.appendEvent(asStamped({ type: 'worker.tool', taskId: task, workerId: 'w1', name, input, parent: null }, { seq: h.seen.length + 1, repo: REPO }));
    },
    open: () => {
      sealed = assemblePrefix(segments(REPO, h.store, REPO)).text;
    },
  };
};

/** A room whose one question has already been asked and answered. Every block below starts from one, and
 *  writing the same two lines out at the top of each is exactly what jscpd is a gate against. */
const asked = async (says: string | null = ANSWERED): Promise<Room> => {
  const r = room({ says });
  await r.ask();
  return r;
};

/** …and one whose answer has since been taken back, which is the other half of the same two lines. */
const withdrawn = async (): Promise<Room> => {
  const r = await asked();
  expect(r.reverse().ok).toBe(true);
  return r;
};

describe('the supervisor answers the question, and the answer is the worker’s', () => {
  it('gives the worker the option it picked, in briefy’s own voice, with the reason beside it', async () => {
    // Briefy's voice, never the developer's: a worker that read this as the owner's words would defend it later.
    // And the reason rides with the answer — a worker told *why* can tell when the answer stops fitting.
    const r = room({ says: ANSWERED, ownCalls: 'off' });
    expect(await r.ask()).toBe(`briefy answered this for you: exponential backoff (${WHY})`);
    expect(r.spoke).toHaveLength(1);
    expect(r.reads()).toBe(2);
    expect({ cards: r.cards(), from: r.from(), made: r.made().length }).toEqual({ cards: [], from: ['supervisor'], made: 1 });
  });

  it.each(['rule', 'full-auto'] as const)('answers a taskless own-calls worker without a model when %s prevents asking', async (by) => {
    const r = room({ ownCalls: 'on', taskless: true, says: ANSWERED, rule: by === 'rule', dial: by === 'full-auto' ? 'full-auto' : 'auto-edits' });
    const reason = "Briefy's rule is to finish the task with the least that cannot be undone";
    expect(await r.ask()).toBe(`briefy answered this for you: ${SUPERVISED.text} (${reason})`);
    expect({ calls: r.spoke, cards: r.cards(), from: r.from(), reasons: r.made().map((decision) => decision.reason) }).toEqual({ calls: [], cards: [], from: ['supervisor'], reasons: [reason] });
  });

  it('raises no card, and the bus says the supervisor is who answered', async () => {
    const r = await asked();
    expect({ cards: r.cards(), from: r.from() }).toEqual({ cards: [], from: ['supervisor'] });
  });

  it('records one decision carrying everything needed to take it back', async () => {
    const r = await asked();
    expect(r.made()).toHaveLength(1);
    expect(r.made()[0]).toMatchObject({
      taskId: '1',
      question: QUESTION,
      answer: 'exponential backoff',
      rule: 'never ask me',
      // The window `^Z` has, from the moment it was made — not a flag saying it is reversible, the moment it stops being.
      until: NOW + REVERSE_MS,
    });
  });

  it.each([
    { ownCalls: 'off', taskless: false }, { ownCalls: 'on', taskless: false },
    { ownCalls: 'off', taskless: true }, { ownCalls: 'on', taskless: true },
  ] as const)('without the rule it is still a card, with worker calls $ownCalls (taskless $taskless)', async ({ ownCalls, taskless }) => {
    const r = room({ says: ANSWERED, rule: false, ownCalls, taskless });
    let returned: string | null = null;
    const pending = r.ask().then((answer) => { returned = answer; return answer; });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // And the model was never spoken to, which is what makes the dial a dial rather than a preference.
    expect({ cards: r.cards().length, spoke: r.spoke }).toEqual({ cards: 1, spoke: [] });
    if (taskless) expect(returned).toBeNull();
    else expect(r.asker.waitedOn('1')).toHaveLength(ownCalls === 'on' ? 0 : 1);
    expect(r.reply('use exponential backoff')).toBe(true);
    const answer = await pending;
    if (taskless) {
      expect(answer).toBe('use exponential backoff');
      expect(r.told).toEqual([]);
      expect(r.seen.filter((e) => e.type === 'task.alert' || e.type === 'decision.made')).toEqual([]);
    }
  });

  it('lets memory answer first, and never opens a model for a question memory already settled', async () => {
    const r = room({ says: ANSWERED });
    r.remember('project', 'the retry should back off exponentially, everywhere in this repo');
    expect(await r.ask()).toContain('everywhere in this repo');
    expect({ spoke: r.spoke, made: r.made(), from: r.from() }).toEqual({ spoke: [], made: [], from: ['memory'] });
  });
});

describe('own calls asks a person before applying its default', () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([true, false])('raises one card before any decision, with the default first (rule %s)', async (rule) => {
    const r = room({ ownCalls: 'on', says: ANSWERED, rule });
    const notice = await r.ask();
    expect(notice).toContain('owner is being asked');
    expect(notice).toContain('carry on with what does not depend on it');
    expect(await r.ask()).toBe(notice);
    const cards = r.seen.filter((e) => e.type === 'question.asked');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ text: `${BRIEF}\n${QUESTION}`, options: [SUPERVISED.text, ...OPTIONS], taskId: '1', repo: REPO, kind: 'question' });
    expect({ decisions: r.made(), answers: r.from(), calls: r.spoke }).toEqual({ decisions: [], answers: [], calls: [] });
  });

  it('delivers the card answer to the worker without making a default decision', async () => {
    const r = room({ ownCalls: 'on' });
    await r.ask();
    expect(r.reply('use a fixed delay for this endpoint')).toBe(true);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(r.told).toEqual([{ taskId: '1', text: `To “${QUESTION}”: use a fixed delay for this endpoint`, by: 'briefy' }]);
    expect(r.from()).toEqual(['user']);
    expect(r.made()).toEqual([]);
  });

  it('applies the default once after the existing wait and records how long nobody answered', async () => {
    const r = room({ ownCalls: 'on' });
    await r.ask();
    expect(r.made()).toEqual([]);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(r.made()).toEqual([expect.objectContaining({ question: QUESTION, answer: SUPERVISED.text, reason: 'nobody answered in 10 min', rule: 'never ask me', until: NOW + REVERSE_MS })]);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]?.text).toContain(SUPERVISED.text);
    expect(r.from()).toEqual(['supervisor']);
    await r.ask();
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect({ decisions: r.made().length, messages: r.told.length, cards: r.cards().length }).toEqual({ decisions: 1, messages: 1, cards: 1 });
  });

  it.each(['accepted', 'refused then retried', 'refused then asked again'])('takes back the timed-out default through reverseDecision with delivery %s', async (delivery) => {
    const r = room({ ownCalls: 'on' });
    await r.ask();
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    if (delivery !== 'accepted') r.refuse('is not running');
    expect(r.reply('use exponential backoff')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    if (delivery !== 'accepted') {
      expect(r.seen.filter((e) => e.type === 'decision.reversed')).toEqual([]);
      expect(r.from()).toEqual(['supervisor']);
      expect(r.told).toHaveLength(1);
      if (delivery === 'refused then asked again') expect(await r.ask()).toContain('the answer now is “use exponential backoff”');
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
    const r = room({ ownCalls: 'on' });
    r.refuse('the tester is writing the checks');
    await r.ask();
    if (source === 'human') r.reply('use a fixed delay');
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect({ delivered: r.told, answered: r.from() }).toEqual({ delivered: [], answered: [] });
    expect(r.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : [])).toEqual([`answer to “${QUESTION}” is waiting for delivery: the tester is writing the checks`]);
    r.refuse(null);
    r.flush();
    r.flush();
    expect(r.told).toEqual([{ taskId: '1', text: `To “${QUESTION}”: ${source === 'human' ? 'use a fixed delay' : `briefy answered this for you: ${SUPERVISED.text} (nobody answered in 10 min)`}`, by: 'briefy' }]);
    expect(r.from()).toEqual([source === 'human' ? 'user' : 'supervisor']);
    expect(r.made()).toHaveLength(source === 'human' ? 0 : 1);
  });

  it('returns a retained answer on the next ask if the task could not accept a tell', async () => {
    const r = room({ ownCalls: 'on' });
    await r.ask();
    r.refuse('is not running');
    r.reply('use a fixed delay');
    await vi.advanceTimersByTimeAsync(0);
    expect(r.from()).toEqual([]);
    expect(await r.ask()).toBe('use a fixed delay');
    r.refuse(null);
    r.flush();
    expect({ messages: r.told, answers: r.from(), cards: r.cards().length }).toEqual({ messages: [], answers: ['user'], cards: 1 });
  });

  it('keeps the silence watchdog and interrupting tells active while the card stays open after timeout', async () => {
    const r = room({ ownCalls: 'on' });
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
    expect(r.digest()).toEqual([`#1 answered “${QUESTION}”: exponential backoff — ${WHY} (your rule: never ask me)`]);
  });

  it('and the withdrawal is its own line, so a week’s digest shows both halves of one act', async () => {
    const r = await withdrawn();
    expect(r.digest()).toHaveLength(2);
    expect(r.digest()[1]).toBe(`#1 withdrew “exponential backoff” on “${QUESTION}” — the question is yours again`);
  });

  it('reaches the digest the daemon actually prints, off the store and not off a list', async () => {
    const r = await asked();
    const h = bootHarness();
    for (const e of r.made()) h.store.appendEvent({ ...e, repo: REPO });
    expect(digestText(h.store, REPO, NOW)).toContain(`answered “${QUESTION}”`);
  });
});

describe('what the supervisor is shown, and what it structurally cannot be', () => {
  it('is given the owner’s line, the project card, what memory recalled and the task’s trace', async () => {
    const r = room({ says: ANSWERED });
    // A `project` fact is what the card is compiled from; a `reference` can neither answer nor reach the card,
    // so it is the one that proves `recalled` is actually fed rather than the card being read twice.
    r.remember('project', 'the uploader is the only thing in here that talks to a third party');
    r.remember('reference', 'the retry budget note says exponentially, off a five second floor');
    r.tool('Read', { file_path: 'src/upload.ts' });
    r.tool('Bash', { command: 'npm test' });
    await r.ask();
    const prompt = r.spoke[0]?.prompt ?? '';
    for (const line of [`the owner asked for: ${BRIEF}`, 'the project: ', 'talks to a third party', 'what is already known here:', 'off a five second floor', 'Read → Bash', QUESTION, OPTIONS.join(' · ')]) {
      expect(prompt).toContain(line);
    }
  });

  it('points to the card its session opened with and sends what changed since, so a long brief still reaches the model', async () => {
    // The owner's store, 2026-10-24: a card at its ~2000-token cap and a ~2200-token brief. The session sealed the card
    // when it opened, every decision filed since changed it, so it went whole and over the budget, and 83 of 83
    // answers were the safe line.
    const r = room({ says: ANSWERED, brief: `${BRIEF}\n${'the spec says the uploader keeps every byte it was handed. '.repeat(150)}` });
    for (let i = 0; i < 42; i += 1) r.remember('project', `fact ${String(i)}: the uploader ${'keeps its state in sqlite and its logs in one folder '.repeat(3)}`);
    r.open();
    r.remember('decision', `the uploader writes its logs under .briefy/logs, never in the repo, ${'and rotates them daily so a long run never fills the disk '.repeat(3)}`);
    expect(await r.ask()).toContain('exponential backoff');
    const prompt = r.spoke[0]?.prompt ?? '';
    expect(prompt).toContain('- decided: the uploader writes its logs under .briefy/logs');
    expect(prompt).not.toContain('fact 41:');
    // Review of #1534: the decision pushed the oldest fact the session holds off the card's cap. Pointed to as the same
    // text, the instructions above would still read it as in force, so it is named as gone.
    expect(prompt).toContain('removed since, and no longer in force:\n- fact 7: the uploader keeps its state');
  });

  it('has no field that could carry the worker’s prose, which is stronger than remembering not to pass one', () => {
    // The same promise `JudgeAsk` makes, for the same reason: a supervisor that reads the worker's argument for
    // what it wants to do is a supervisor being argued into it. Six fields, and none of them is the worker's.
    const ask: Ask = { question: QUESTION, options: OPTIONS, brief: '', card: '', recalled: [], trace: [] };
    expect(Object.keys(ask).sort()).toEqual(['brief', 'card', 'options', 'question', 'recalled', 'trace']);
  });

  it('is told it is standing in for the owner, and that there is nothing further to ask for', async () => {
    const r = await asked();
    expect(r.spoke[0]?.prompt).toContain('on behalf of the repo owner who is not here');
    expect(r.spoke[0]?.prompt).toContain('You are NOT shown anything the worker said');
  });
});

describe('it always answers, because a worker’s tool call is held open while it thinks', () => {
  it('gives the model five seconds and no more', async () => {
    const r = await asked();
    expect(r.spoke[0]?.ms).toBe(ANSWER_MS);
    expect(ANSWER_MS).toBe(5_000);
  });

  it('falls back to the safe line when the model fails or runs out of time, and the daemon log says which', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const r = await asked(null);
    await room({ says: null, late: true }).ask();
    vi.useRealTimers();
    // Still a decision, still on the record, still reversible: a fallback nobody can see is one nobody can correct.
    expect(r.made()[0]?.answer).toContain(SAFE);
    expect({ cards: r.cards(), made: r.made().length }).toEqual({ cards: [], made: 1 });
    // Neither books a usage row, so this is the one place a person reads why a worker had the safe line: once each.
    const said = stderr.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('answerer'));
    stderr.mockRestore();
    expect(said.map((line) => line.replace(/^\S+ /u, ''))).toEqual(["the answerer's call was refused: no model is signed in\n", "the answerer's call timed out at 5s: This operation was aborted\n"]);
  });

  it('refuses a pick that was never on offer rather than inventing a third choice for the worker', async () => {
    const answer = await room({ says: 'ANSWER: rewrite the uploader in Rust\nWHY: it would be faster.' }).ask();
    expect(answer).not.toContain('Rust');
    expect(answer).toContain(SAFE);
  });

  it('and a reply with no ANSWER line at all is not an answer either', async () => {
    expect(await room({ says: 'I think probably the first one, though it depends on the API.' }).ask()).toContain(SAFE);
  });

  it('takes a free-text answer whole when the worker offered no options', async () => {
    const r = room({ says: 'ANSWER: version it as /v2\nWHY: the old shape is already public.' });
    expect(await r.ask('should the endpoint be versioned?', [])).toContain('version it as /v2');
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
    expect(r.told).toHaveLength(1);
    // Briefy's words, so never a "you had to say this" card (row 79).
    expect(r.told[0]?.by).toBe('briefy');
    // A worker told only to stop has no idea what it is now supposed to do — so it is told that too.
    for (const line of ['withdrawing the answer it gave you', 'exponential backoff', 'Do not act on it', 'open_questions']) {
      expect(r.told[0]?.text).toContain(line);
    }
  });

  it('records the reversal, in the order a person reading the log would need', async () => {
    const r = await withdrawn();
    expect(r.seen.flatMap((e) => (e.type === 'decision.made' || e.type === 'decision.reversed' ? [e.type] : []))).toEqual(['decision.made', 'decision.reversed']);
    expect(r.seen.find((e) => e.type === 'decision.reversed')).toMatchObject({ question: QUESTION, withdrawn: 'exponential backoff', instead: '' });
  });

  it('refuses once the window has closed, and says what to do instead of pretending', async () => {
    const r = await asked();
    const done = r.reverse(NOW + REVERSE_MS + 1);
    expect(done.ok ? '' : done.error).toContain('window has closed');
    // Nothing was said to the worker and nothing was written down: a refusal that half-acted would be worse
    // than one that did not act at all.
    expect({ told: r.told, reversed: r.seen.filter((e) => e.type === 'decision.reversed') }).toEqual({ told: [], reversed: [] });
  });

  it('refuses when there is no decision to withdraw at all', () => {
    const done = room({ says: ANSWERED }).reverse();
    expect(done.ok ? '' : done.error).toContain('nothing briefy decided');
  });
});

describe('the judge’s model half, on the same one call', () => {
  const seen: { prompt: string; ms: number | undefined }[] = [];
  const saying = (said: string | null): ReturnType<typeof classifierOn> =>
    classifierOn((prompt, _tokens, ms) => {
      seen.push({ prompt, ms });
      return Promise.resolve(said === null ? err('no model') : ok(said));
    });

  it('reads the three words it is allowed to answer with, and nothing else', async () => {
    for (const [said, word] of [
      ['ordinary', 'ordinary'],
      ['sensitive', 'sensitive'],
      ['unknown', 'unknown'],
      ['Ordinary.', 'ordinary'],
      // Neither of the other two is the person's; nor is a model that hedged with both, nor no model at all.
      ['it depends', 'unknown'],
      ['ordinary, though possibly sensitive', 'sensitive'],
      ['not ordinary', 'unknown'],
      ['ordinary enough', 'unknown'],
      [null, 'unknown'],
    ] as const) {
      expect(await saying(said)({ line: 'l', call: 'c' })).toBe(word);
    }
  });

  it('gets the same five seconds, for the same reason: a tool call is held open while it runs', async () => {
    seen.length = 0;
    await saying('ordinary')({ line: 'ship the uploader', call: 'run: curl https://api.stripe.com' });
    expect(seen[0]?.ms).toBe(ANSWER_MS);
    for (const line of ['ship the uploader', 'run: curl https://api.stripe.com', 'You are NOT shown anything the worker said']) {
      expect(seen[0]?.prompt).toContain(line);
    }
  });

  it('sends no call over the aside’s budget — never a cut one — and the person reads it', async () => {
    seen.length = 0;
    // Eight characters a token is twice the estimate, so this is over the budget however it is counted.
    expect(await saying('ordinary')({ line: 'ship it', call: `run: ${'x'.repeat(ASIDE_INPUT.judge * 8)}` })).toBe('unknown');
    expect(seen).toHaveLength(0);
  });
});
