import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKER } from '../core/budgets.js';
import { alsoAnswers, createAsker, UNASKED } from './ask.js';
import { createAnswerer, ownersWord, steeringAtInput } from './answers.js';
import { SAFEST, SUPERVISED, type Supervisor } from './answerer.js';
import type { Stamped, TellBy } from '../core/events.js';
import { seedStore } from '../memory/fixture.js';
import { forRepo } from '../memory/store-repo.js';
import { err, ok, type Result } from '../core/result.js';
import { bootHarness, filedTask, workerStarted } from './fixture.js';
import type { AskSaid } from '../workers/adapter.js';
import type { Profile } from './modes.js';
import { NOT_DIALLED_HERE } from '../core/profile.js';

const QUESTION = 'should the endpoint be versioned?';
/** What a task's worker hears the moment it asks: it carries on while the user reads the card. */
const OWNER_ASKED = /^The owner is being asked/u;
/** The rule's default, said when a card's clock ran out with nobody's answer on it. */
const CLOCK_DEFAULT = `Nobody answered; briefy decided for you: ${SUPERVISED.text} (nobody answered in ${String(WORKER.askTimeoutMs / 60_000)} min)`;

/** A harness with the tell a task's worker hears its answers on (`answerer.ts tellAnswers`), and what it heard. */
const boot = (repo?: string): ReturnType<typeof bootHarness> & { readonly told: string[]; readonly tell: (taskId: string, text: string) => Result<string, string> } => {
  const told: string[] = [];
  return { ...bootHarness(repo), told, tell: (taskId, text) => { told.push(`#${taskId} ${text}`); return ok(text); } };
};

/** A task's worker, as the one who asks. */
const by = (taskId: string): { readonly taskId: string; readonly workerId: string } => ({ taskId, workerId: 'w' });

/** The question each card up asks, below the task's title the card heads it with. */
const asked = (b: ReturnType<typeof boot>): readonly string[] => b.asker.pending().map((q) => q.text.split('\n').at(-1) ?? '');

/** What the worker of task `taskId` is told when `answer` reaches it. */
const toldTo = (taskId: string, answer: string, question = QUESTION): string => `#${taskId} To “${question}”: ${answer}`;

/** A question on a card for task 3, raised and still up, and what its checkpoint was handed meanwhile. */
const cardUp = async (b: ReturnType<typeof boot>, answerer = createAnswerer(b)): Promise<{ readonly pending: Promise<string> }> => {
  const pending = answerer.answer('3', [QUESTION]);
  await new Promise((r) => setTimeout(r, 5));
  expect(asked(b)).toEqual([QUESTION]);
  return { pending };
};

/** What a case adds to the answerer: the dial, and the supervisor it runs. */
type Extra = Partial<Pick<Parameters<typeof createAnswerer>[0], 'dial' | 'dialledHere' | 'supervisor' | 'askChat'>>;

/** Task 3 asking a question mid-turn, the way a worker does, and what it is handed. `vendor`: the call's own cancel, as
 *  the worker's stream hands it over. */
const midTurn = (b: ReturnType<typeof boot>, extra: Extra = {}, vendor?: AbortSignal): { readonly answerer: ReturnType<typeof createAnswerer>; readonly said: Promise<AskSaid> } => {
  const answerer = createAnswerer({ ...b, ...extra });
  return { answerer, said: answerer.ask(by('3'), QUESTION, ['/v1', '/v2'], vendor) };
};

/** A tick: what a card's raise is behind its ask, and a close behind the cancel that caused it. */
const tick = (): Promise<unknown> => new Promise((r) => setTimeout(r, 5));

/** …with its card up: the raise is a tick behind the ask, and three tests were waiting that tick apart (R7). */
const midTurnUp = async (b: ReturnType<typeof boot>, extra: Extra = {}, vendor?: AbortSignal): Promise<ReturnType<typeof midTurn>> => {
  const m = midTurn(b, extra, vendor);
  await tick();
  return m;
};

/** Task 3's worker asked mid-turn and its card's clock ran out, and its checkpoint now carries the same words. */
const checkpointAfterClock = async (b: ReturnType<typeof boot>, extra: Extra = {}): Promise<{ readonly said: AskSaid; readonly checkpoint: Promise<string> }> => {
  const { answerer, said } = midTurn(b, extra);
  await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
  const checkpoint = answerer.answer('3', [QUESTION]);
  await vi.advanceTimersByTimeAsync(0);
  return { said: await said, checkpoint };
};

/** How many cards were ever put up. */
const raised = (b: ReturnType<typeof boot>): number => b.seen.filter((e) => e.type === 'question.asked').length;

/** The card, still up, answered late — and what the next ask of its words by task `asking` reads, on that one card
 *  with no second raised. `meanwhile` is what happens between the answer and that ask. */
const answeredLate = async (b: ReturnType<typeof boot>, answerer: ReturnType<typeof createAnswerer>, card: ReturnType<ReturnType<typeof boot>['asker']['pending']>[number] | undefined, o: { readonly asking: string; readonly meanwhile: () => void }): Promise<string> => {
  expect(b.asker.pending()).toEqual([card]);
  expect(b.asker.answer(card?.questionId ?? '', 'yes, /v2')).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  o.meanwhile();
  const next = answerer.answer(o.asking, [QUESTION]);
  await vi.advanceTimersByTimeAsync(0);
  expect(raised(b)).toBe(1);
  return next;
};

/** The late answer replacing the clock's default, as task 3's worker is told it. */
const reversed = `#3 briefy is withdrawing the answer it gave you: to “${QUESTION}” it said “${SUPERVISED.text}”, and the answer now is “yes, /v2”. Undo anything you did on the first answer that cannot stand beside the second.`;

/** Who answered each question so far, in the one word `task.answered` carries. */
const sources = (b: ReturnType<typeof boot>): readonly string[] => b.seen.flatMap((e) => (e.type === 'task.answered' ? [e.from] : []));

/** Task 3's question on the user's card, and the worker told the user is being asked. */
const ownerAsked = async (): Promise<{ readonly b: ReturnType<typeof boot>; readonly answerer: ReturnType<typeof createAnswerer> }> => {
  const b = boot();
  const answerer = createAnswerer(b);
  const { pending } = await cardUp(b, answerer);
  expect(await pending).toMatch(/A: The owner is being asked/u);
  return { b, answerer };
};

/** The user answers the card “yes, /v2”, and task 3's worker is told it once. */
const answersV2 = async (b: ReturnType<typeof boot>, questionId: string): Promise<void> => {
  b.asker.answer(questionId, 'yes, /v2');
  await tick();
  expect(b.told).toEqual([toldTo('3', 'yes, /v2')]);
};

/** Task 3 mid-turn, under faked timers. */
const midTurnTimed = (): ReturnType<typeof midTurn> & { readonly b: ReturnType<typeof boot> } => {
  vi.useFakeTimers();
  const b = boot();
  return { b, ...midTurn(b) };
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** A key Briefy holds: hidden by where it came from, never by its look. */
const HELD_KEY = `sk-${'a1'.repeat(10)}`;
const holdKey = (): void => { vi.stubEnv('OPENAI_API_KEY', HELD_KEY); };

describe('worker questions', () => {
  it('answers no task from memory, in any goal’s scope: the supervisor answers each', async () => {
    const b = boot('/repo');
    const rule = 'the database migrations run with prisma migrate deploy';
    const broad = 'database migrations follow the project runbook';
    const supervisor = vi.fn<Supervisor>(() => Promise.resolve({ text: 'consult the runbook', reason: 'project guidance' }));
    const answerer = createAnswerer({ ...b, dial: () => 'full-auto', supervisor });
    try {
      for (const input of [
        { text: rule, kind: 'rule' as const, tags: ['goal:g19'] },
        { text: broad, kind: 'reference' as const },
      ]) {
        const kept = b.store.insertMemory({ ...input, repo: b.repo });
        if (!kept.ok) throw kept.error;
      }
      const own = filedTask(b, 'Run goal database migrations', { goalId: 'g19', repo: b.repo });
      const tasks = [
        filedTask(b, 'Run other goal migrations', { goalId: 'g20', repo: b.repo }),
        filedTask(b, 'Run standalone migrations', { repo: b.repo }),
        filedTask(b, 'Run foreign migrations', { goalId: 'g19', repo: '/other' }),
        'missing', own,
      ];
      for (const taskId of tasks) {
        supervisor.mockClear();
        const answer = await answerer.ask(by(taskId), 'which command runs the database migrations?', []);
        expect(answer, taskId).toHaveProperty('answer', expect.stringContaining('Nobody answered; briefy decided for you: consult the runbook'));
        expect(supervisor, taskId).toHaveBeenCalledTimes(1);
      }
    } finally { b.store.close(); }
  });

  it('reports a task lookup failure instead of answering with unscoped memory', async () => {
    const b = boot();
    const answerer = createAnswerer(b);
    b.store.close();
    await expect(answerer.ask(by('3'), QUESTION, [])).rejects.toThrow('database is not open');
    expect(b.asker.pending()).toEqual([]);
  });

  // Two shared words — "vite", "mode" — must not answer a question about the dial with a note about CSS, from memory,
  // as if it were the answer.
  it('are not answered from memory by a fact that shares two common words and nothing of what was asked', async () => {
    const b = boot();
    b.curator.propose({ text: 'Tailwind v4 via @tailwindcss/vite rather than v3 + PostCSS; dark mode is opt-in through a custom variant', kind: 'project' });
    void createAnswerer(b).answer('3', ['Can the session switch to /mode auto-edits so that vite preview and the browser check can run?']);
    await new Promise((r) => setTimeout(r, 5));
    expect(sources(b)).not.toContain('memory');
  });
  // Measured on a real store, memory settled 11 worker questions by shared words, none with what was asked: two
  // with another task's dismissed finding, one with a 3,170-character note, eight with a worker's unverified lesson.
  // So no answer is guessed from memory by shared words, not even the user's own kept rule: the rules are
  // in the worker's brief already.
  it.each([
    ['the owner’s own kept rule that shares the words', { text: 'never install the eleven CLIs on a host', kind: 'rule', source: 'rule:owner' }],
    ['a confident fact of the owner’s that shares the words', { text: 'the eleven CLIs are installed on one host', kind: 'project', source: 'tool:t47' }],
    ['another project’s dismissed finding', { text: 'Reviewing src/host.ts: "the eleven CLIs be installed on a host" was dismissed — the owner installs', kind: 'feedback', source: 'dismiss:9' }],
    ['a worker’s unverified lesson', { text: 'the eleven CLIs are installed on one host', kind: 'project', source: 'task:9', provenance: 'worker', confidence: 0.9 }],
    ['a worker’s decision', { text: 'eleven CLIs installed on one host', kind: 'decision', source: 'task:9', provenance: 'worker', confidence: 0.9 }],
    ['a fact a scan read', { text: 'eleven CLIs installed, host', kind: 'project', source: 'scan', provenance: 'scan', confidence: 0.9 }],
    ['a long note that only holds the words', { text: `eleven CLIs, a host. ${Array.from({ length: 40 }, (_, i) => `point${String(i)}`).join(' ')}`, kind: 'project', source: 'tool:t46' }],
  ] as const)('are put on a card, never answered from memory, where it holds %s', async (_what, fact) => {
    const b = boot('/repo');
    const kept = b.store.insertMemory({ ...fact, repo: b.repo });
    if (!kept.ok) throw kept.error;
    const question = 'Should the eleven CLIs be installed on a host?';
    const said = createAnswerer(b).answer('3', [question]);
    await tick();
    expect([asked(b), sources(b)]).toEqual([[question], []]);
    expect(await said).toMatch(/A: The owner is being asked/u);
    b.asker.answer(b.asker.pending()[0]?.questionId ?? '', 'yes, all of them');
    await tick();
    expect(b.told).toEqual([toldTo('3', 'yes, all of them', question)]);
    expect(sources(b)).toEqual(['user']);
    b.store.close();
  });
  it('fall through to a card the developer answers, and the answer is kept for its task’s next time — until the task ends', async () => {
    const { b, answerer } = await ownerAsked();
    await answersV2(b, b.asker.pending()[0]?.questionId ?? '');
    expect(b.seen.some((e) => e.type === 'task.answered' && e.from === 'user')).toBe(true);
    expect(await answerer.ask(by('3'), QUESTION, [])).toEqual({ answer: 'yes, /v2' });
    // Let go with its asker: the task ended and run again, the same words are a card again.
    b.bus.emit({ type: 'task.failed', taskId: '3', message: 'the check is red' });
    b.bus.emit({ type: 'task.started', taskId: '3', workerId: 'w', adapter: 'a', cwd: '/r', rulesHash: '', cardHash: '', reason: '', light: false });
    expect(await answerer.ask(by('3'), QUESTION, [])).toMatch(/The owner is being asked/u);
    expect(asked(b)).toEqual([QUESTION]);
  });

  // Workers with no task — a browser's, a spare — each ask as themselves: the yes one of them was given is never the
  // next one's answer, and it is let go when its worker is.
  it('from a worker with no task are that worker’s own: its answer reaches no other worker, and goes when the worker does', async () => {
    const b = boot();
    const answerer = createAnswerer(b);
    const ask = (workerId: string): Promise<AskSaid> => answerer.ask({ taskId: null, workerId }, 'may I push this branch?', ['yes', 'no']);
    const first = ask('headless-1');
    await tick();
    b.asker.answer(b.asker.pending()[0]?.questionId ?? '', 'yes');
    expect(await first).toEqual({ answer: 'yes' });
    const second = ask('headless-2');
    await tick();
    expect(b.asker.pending()).toHaveLength(1);
    b.asker.answer(b.asker.pending()[0]?.questionId ?? '', 'no');
    expect(await second).toEqual({ answer: 'no' });
    // The same worker asking again reads its own answer; gone, it is asked afresh, and a card it left up comes down.
    expect(await ask('headless-1')).toEqual({ answer: 'yes' });
    void answerer.ask({ taskId: null, workerId: 'headless-1' }, 'which port?', []);
    await tick();
    answerer.gone('headless-1');
    expect(b.asker.pending()).toEqual([]);
    void ask('headless-1');
    await tick();
    expect(b.asker.pending()).toHaveLength(1);
  });

  // The card is its task's, not one ask's (`createCards`): the checkpoint asking the same words while it is up raises no
  // second card, and the answer reaches the worker once.
  it('is one card when its task’s checkpoint asks the same words, and the answer reaches the worker once', async () => {
    const b = boot();
    const { answerer } = await midTurnUp(b);
    expect(await answerer.answer('3', [QUESTION])).toMatch(/A: The owner is being asked/u);
    await tick();
    const [card, ...more] = b.asker.pending();
    expect([card?.options, more]).toEqual([[SAFEST, '/v1', '/v2'], []]);
    await answersV2(b, card?.questionId ?? '');
  });
});

describe('a question whose task was stopped under its card', () => {
  it('comes down, is nobody’s answer, is kept for nothing, and is said on no row', async () => {
    const { b, answerer } = await ownerAsked();
    b.bus.emit({ type: 'task.failed', taskId: '3', message: 'killed by you: stop' });
    await tick();
    expect(b.asker.pending()).toEqual([]);
    expect([b.told, b.seen.some((e) => e.type === 'task.answered')]).toEqual([[], false]);
    // Started again, the same question is a card again, not answered by the withdrawal.
    workerStarted(b.bus, '3');
    await cardUp(b, answerer);
  });

  // Full-auto asks nobody, confirmed or not: the answerer reads the dial as asked for, so shadow puts up no card with
  // the supervisor's would-be answer on it to wait for the user.
  it.each(['full-auto', 'auto-edits'] as const)('goes to the chat first, on %s: its answer is the one the worker reads, with no card and no default', async (dial) => {
    const b = boot();
    const asked: unknown[] = [];
    const { said } = midTurn(b, { dial: () => dial, askChat: (q) => { asked.push(q); return Promise.resolve('/v2, the request says so'); } });
    expect(await said).toEqual({ answer: 'Briefy’s chat answered for the owner: /v2, the request says so' });
    expect([asked, raised(b), sources(b), b.seen.some((e) => e.type === 'decision.made')]).toEqual([[{ taskId: '3', question: QUESTION, options: ['/v1', '/v2'] }], 0, ['chat'], false]);
  });

  it.each([['full-auto', 0, ['supervisor']], ['auto-edits', 1, []]] as const)('goes on where the chat has no answer, on %s: the card where somebody is asked, else the default — and never before the chat has said so', async (dial, cards, said) => {
    const b = boot();
    let unknown: (answer: null) => void = () => undefined;
    let turns = 0;
    const { answerer } = midTurn(b, { dial: () => dial, askChat: () => { turns += 1; return new Promise((resolve) => { unknown = resolve; }); } });
    await tick();
    expect([raised(b), sources(b)]).toEqual([0, []]);
    unknown(null);
    await tick();
    expect([raised(b), sources(b)]).toEqual([cards, said]);
    // The chat has said it does not know: its news does not ask it again.
    expect(b.seen.flatMap((e) => (e.type === 'task.answered' ? [e.chatAsked] : []))).toEqual(said.map(() => true));
    // Asked again while its card is up, it is the user's: the chat takes no second turn.
    if (cards === 1) await answerer.ask(by('3'), QUESTION, ['/v1', '/v2']);
    expect(turns).toBe(1);
  });

  it('goes to the person and never to the chat where only they can say: a code sent to them, a CAPTCHA', async () => {
    const b = boot();
    let turns = 0;
    const { answerer } = midTurn(b, { dial: () => 'auto-edits', askChat: () => { turns += 1; return Promise.resolve('123456'); } });
    await tick();
    const before = [turns, raised(b)];
    void answerer.ask({ ...by('3'), whose: 'owner' }, 'the code sent to your phone', []);
    await tick();
    expect([before, turns, raised(b)]).toEqual([[1, 0], 1, 1]);
  });

  it('is never a card at all on the full-auto dial: the supervisor answers it, and says the dial is why', async () => {
    const b = boot();
    const { said } = midTurn(b, { dial: () => 'full-auto', supervisor: () => Promise.resolve({ text: '/v2', reason: 'the routes are public' }) });
    expect(await said).toEqual({ answer: 'Nobody answered; briefy decided for you: /v2 (the routes are public)' });
    expect([raised(b), sources(b)]).toEqual([0, ['supervisor']]);
    expect(b.seen.find((e) => e.type === 'decision.made')).toMatchObject({ answer: '/v2', reason: 'the routes are public' });
  });

  it('takes down only the cards its run waits on: a card about the task nobody runs on outlives it', () => {
    const b = boot();
    void b.asker.ask('keep “never push to main” for every implement task?', ['y', 'n'], { taskId: '3', kind: 'question' });
    expect(b.asker.withdraw('3')).toBe(0);
    expect(b.asker.pending()).toHaveLength(1);
  });
});

// Row 41: a pause or a switch cut the worker's turn under its question, the vendor cancelled the call, and the card stayed
// up for an answer nothing would read — the permission card's cancel (`permissions.ts`), which the question never had.
describe('a question the worker stopped waiting on', () => {
  it('comes down the moment the vendor cancels the call: nobody’s answer, said on no row, and a late answer finds no card', async () => {
    const b = boot();
    const vendor = new AbortController();
    const { said } = await midTurnUp(b, {}, vendor.signal);
    const [card] = b.asker.pending();
    vendor.abort();
    await tick();
    expect([b.asker.pending(), b.asker.answer(card?.questionId ?? '', '/v2'), sources(b), b.told]).toEqual([[], false, [], []]);
    // The worker was never held: it heard at once that the user is asked, and carried on.
    expect(await said).toMatch(OWNER_ASKED);
  });

  it('cancelled before its card went up, raises none', async () => {
    const b = boot();
    void midTurn(b, {}, AbortSignal.abort());
    await tick();
    expect(raised(b)).toBe(0);
  });
});

// A card that is up when the dial moves to full-auto must not stay up. The dial takes it (`ask.ts unask`), and the
// supervisor answers as it would have had nobody been asked when the question came.
describe('a question of a worker that runs open', () => {
  const open = (b: ReturnType<typeof boot>, extra: Extra): ReturnType<typeof createAnswerer> => createAnswerer({ ...b, dial: () => 'full-auto', ...extra });
  const asks = (answerer: ReturnType<typeof createAnswerer>): Promise<AskSaid> => answerer.ask({ ...by('3'), open: true }, QUESTION, ['/v1', '/v2']);

  it('is a card that says why where the dial was not last set here, joined by the same question from the sandbox; set here, the dial answers', async () => {
    const b = boot(), answerer = open(b, { dialledHere: () => false });
    expect(await asks(answerer)).toMatch(OWNER_ASKED);
    const [card] = b.asker.pending();
    // An answer from another client is input to the task, so it is taken there too (`handlers.ts question.answer`).
    expect(card?.here).toBeUndefined();
    expect(card?.text).toContain(`${QUESTION}\n${NOT_DIALLED_HERE}`);
    // Its checkpoint's own words wait on the same card, and another client's move to full-auto leaves it up.
    await answerer.answer('3', [QUESTION], [], { open: true });
    expect(await answerer.ask(by('3'), QUESTION, ['/v1', '/v2'])).toMatch(OWNER_ASKED);
    expect([raised(b), b.asker.unask()]).toEqual([1, 0]);
    expect(b.asker.unask({ here: true })).toBe(1);
    await tick();
    expect(sources(b)).toEqual(['supervisor']);
    const set = boot();
    expect(await asks(open(set, { dialledHere: () => true }))).toHaveProperty('answer', expect.stringContaining('Nobody answered'));
    expect(raised(set)).toBe(0);
  });

  it('is not answered by what another client said to the same words from the sandbox', async () => {
    const b = boot(), answerer = open(b, { dial: () => 'manual' });
    expect(await answerer.ask(by('3'), QUESTION, ['/v1', '/v2'])).toMatch(OWNER_ASKED);
    const [first] = b.asker.pending();
    b.asker.answer(first?.questionId ?? '', '/v1', 'owner');
    await tick();
    expect(await asks(answerer)).toMatch(OWNER_ASKED);
    expect(raised(b)).toBe(2);
  });
});

describe('a question whose card the dial took on its way to full-auto', () => {
  const supervisor = (): Promise<{ text: string; reason: string }> => Promise.resolve({ text: '/v2', reason: 'the routes are public' });

  it('is the supervisor’s answer, said as such — with when — and the worker is told', async () => {
    const b = boot();
    const { said } = await midTurnUp(b, { supervisor });
    expect(await said).toMatch(OWNER_ASKED);
    expect(b.asker.unask()).toBe(1);
    await tick();
    expect(b.told).toEqual([toldTo('3', 'Nobody answered; briefy decided for you: /v2 (answered by the supervisor when you moved to full-auto: the routes are public)')]);
    expect([raised(b), sources(b), b.asker.pending()]).toEqual([1, ['supervisor'], []]);
    // The dial is named as why, and the card came down on every client.
    expect(b.seen.find((e) => e.type === 'decision.made')).toMatchObject({ answer: '/v2', reason: 'answered by the supervisor when you moved to full-auto: the routes are public' });
    expect(b.seen.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : []))).toEqual([UNASKED]);
  });

  it('is kept for nothing: the same words asked again are asked again, not answered with the dial’s word as yours', async () => {
    const b = boot();
    const { answerer } = await midTurnUp(b);
    b.asker.unask();
    await tick();
    // With no model the safe line stands, and it is a decision, not a late answer of the user's.
    expect(b.told).toEqual([expect.stringContaining(`Nobody answered; briefy decided for you: ${SUPERVISED.text}`)]);
    await cardUp(b, answerer);
    expect(sources(b)).toEqual(['supervisor']);
  });
});

// Loose-ends filing #2 (M17, R11): the last client going resolves every card NO_CLIENT, and the answerer took that word
// for the developer's — the late answer to the question, said `from: 'user'`, and handed to the worker as what they
// said. It is nobody's answer, as WITHDRAWN is; unlike a stopped task's, this task goes on, so it parks as its clock
// parks it.
describe('a question the last client left open', () => {
  it('waits out its clock: nobody’s answer, the rule’s default reaches the worker, and kept for nothing', async () => {
    const { b, answerer, said } = midTurnTimed();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.asker.denyAll()).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect([await said, b.told]).toEqual([expect.stringMatching(OWNER_ASKED), []]);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(b.told).toEqual([toldTo('3', CLOCK_DEFAULT)]);
    expect(b.seen.filter((e) => e.type === 'task.answered')).toMatchObject([{ from: 'supervisor', answer: CLOCK_DEFAULT }]);
    // The same question from another task is a card again, not answered by a word nobody said.
    void answerer.ask(by('4'), QUESTION, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked(b)).toEqual([QUESTION]);
  });
});

// Loose-ends filing #1's other half, ruled by design (M17, P1): unlike a permission card, a question's card outlives
// its clock, because an answer given to it late is used — it answers the same question the next time it comes, and
// says it was yours. It stays up only while its task could still read that answer: it comes down when the answer
// closes it, when its task's checkpoint no longer carries its words, when those words are answered another way, and
// when its task is stopped or ends (`answers.ts createCards`).
describe('a question nobody answered in time', () => {
  it('stays up, and the answer given late is the answer the next time its task asks', async () => {
    vi.useFakeTimers();
    const b = boot();
    const answerer = createAnswerer(b);
    const pending = answerer.answer('3', [QUESTION]);
    await vi.advanceTimersByTimeAsync(0);
    const [card] = b.asker.pending();
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(await pending).toMatch(/A: The owner is being asked/u);
    expect(b.told).toEqual([toldTo('3', CLOCK_DEFAULT)]);
    const next = answeredLate(b, answerer, card, { asking: '3', meanwhile: () => { expect(b.seen.filter((e) => e.type === 'question.answered')).toHaveLength(1); } });
    expect(await next).toContain('A: yes, /v2');
    // The late answer replaces the clock's default for the worker that heard it, and says it was yours.
    expect(b.told).toEqual([toldTo('3', CLOCK_DEFAULT), reversed]);
    expect(sources(b)).toEqual(['supervisor', 'user', 'user']);
    // Another task asking the same words is asked on a card of its own: the answer was task 3's.
    void answerer.ask(by('4'), QUESTION, []);
    await vi.advanceTimersByTimeAsync(0);
    expect([raised(b), asked(b)]).toEqual([2, [QUESTION]]);
  });

  // The ruling above leaves the card up for a late answer. The next time its task asks the same words — its checkpoint,
  // which the parked line sends the question to — a second card must not go up beside it: the user would see two,
  // answering one would end the checkpoint, and the other would stay in `status.pending`.
  it('asked again by its own task, is waited on where it is: one card, and its answer reaches the asking', async () => {
    vi.useFakeTimers();
    const b = boot();
    const { said, checkpoint } = await checkpointAfterClock(b);
    expect(said).toMatch(OWNER_ASKED);
    // The checkpoint is handed what its worker was already told: the clock's default.
    expect(await checkpoint).toContain(`A: ${CLOCK_DEFAULT}`);
    const [card, ...more] = b.asker.pending();
    expect(more).toEqual([]);
    // Where it is, not closed and raised again in its place: one card was ever asked, still with the options the
    // worker offered. One entry in `pending` alone passes a checkpoint that took the card down and put up its own
    // (the lane's second R20 review, blocker) — and an answer on its way to the first card went nowhere.
    expect(raised(b)).toBe(1);
    expect(card?.options).toEqual([SAFEST, '/v1', '/v2']);
    b.asker.answer(card?.questionId ?? '', 'yes, /v2');
    await vi.advanceTimersByTimeAsync(0);
    expect(b.told).toEqual([toldTo('3', CLOCK_DEFAULT), reversed]);
    expect(b.asker.pending()).toEqual([]);
    expect(sources(b)).toEqual(['supervisor', 'user']);
  });

  // …and when the checkpoint does not carry those words — reworded, or settled — nothing of that task's will ever
  // read the answer, so the card comes down there rather than wait in every client's inbox for words that never come.
  it('that its task’s checkpoint no longer carries, comes down there — and only that task’s, and only one nobody waits on', async () => {
    vi.useFakeTimers();
    const b = boot();
    const answerer = createAnswerer(b);
    const up = (): readonly string[] => b.asker.pending().map((q) => `${q.taskId ?? ''} ${q.text.split('\n').at(-1) ?? ''}`);
    void answerer.ask(by('3'), QUESTION, []);
    void answerer.ask(by('4'), QUESTION, []);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    void answerer.ask(by('3'), 'which port?', []);
    await vi.advanceTimersByTimeAsync(0);
    void answerer.answer('3', ['should /users be versioned?']);
    await vi.advanceTimersByTimeAsync(0);
    expect(up()).toEqual([`4 ${QUESTION}`, '3 which port?', '3 should /users be versioned?']);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(await answerer.answer('3', [])).toBe('');
    expect(up()).toEqual([`4 ${QUESTION}`]);
    // Closed on a task still running, with a word the transcript keeps: it says nobody waits, and nothing of a stop
    // (the lane's second R20 review, nit).
    const closes = b.seen.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : []));
    expect(closes).toHaveLength(3);
    expect(closes.join(' · ')).not.toMatch(/stop/u);
    // Taken down, it is nobody's answer: the same words from another task are a card again.
    void answerer.ask(by('5'), QUESTION, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(up()).toEqual([`4 ${QUESTION}`, `5 ${QUESTION}`]);
  });

  // The lane's second R20 review (M17): the most common flow reached no settle point at all. A worker told "no answer
  // yet" carries on and finishes with a report — no checkpoint, no second ask — and its card stayed up for every
  // client that attached, for a task that will never read the answer.
  it('comes down when its task ends, done or failed — and another task’s stays until its own ends', async () => {
    vi.useFakeTimers();
    const b = boot();
    const answerer = createAnswerer(b);
    for (const task of ['3', '4']) void answerer.ask(by(task), QUESTION, []);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    const waiting = answerer.ask(by('5'), QUESTION, []);
    await vi.advanceTimersByTimeAsync(0);
    b.bus.emit({ type: 'task.done', taskId: '3', summary: 'delivered', confidence: 1, workerId: 'w3', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-3', firstDone: true, reviewOf: null });
    b.bus.emit({ type: 'task.failed', taskId: '4', message: 'the checks failed' });
    expect(b.asker.pending().map((q) => q.taskId)).toEqual(['5']);
    // A leg that ended with its ask still on the card: nothing of the task reads it now, so it goes too, and is said
    // on no row — the way a stopped task's card is.
    b.bus.emit({ type: 'task.failed', taskId: '5', message: 'the worker exited' });
    expect(b.asker.pending()).toEqual([]);
    expect(await waiting).toMatch(OWNER_ASKED);
    await vi.advanceTimersByTimeAsync(0);
    expect(b.told).toEqual([toldTo('3', CLOCK_DEFAULT), toldTo('4', CLOCK_DEFAULT)]);
    expect(sources(b)).toEqual(['supervisor', 'supervisor']);
  });

  // S112 (#291's review): a pause took its task's cards down with the run, and the answer given during it was lost. A
  // pause answers, skips and takes down no card: it stays up, still its task's, and the run that resumes reads the answer.
  it('stays up when its task is paused, and the answer given while it is paused is what the resumed run reads', async () => {
    vi.useFakeTimers();
    const b = boot();
    const { answerer } = midTurn(b);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    const [card] = b.asker.pending();
    b.bus.emit({ type: 'task.paused', taskId: '3', why: 'by you', lift: '/resume 3' });
    expect(card?.taskId).toBe('3');
    // The run that resumes is task 3's again, and asks the same words.
    expect(await answeredLate(b, answerer, card, { asking: '3', meanwhile: () => { workerStarted(b.bus, '3'); } })).toContain('A: yes, /v2');
  });

  // The lane's second R20 review (M17): the card was found as the one `pending` did not list a moment before. A repo's
  // asker lists the machine's cards too, and those number themselves `q<n>` exactly as the repo's own do — a card the
  // machine held under the same number hid the new one, and the checkpoint took down a card with no name.
  it('is taken down by its own name, beside a card of the machine’s under the same number', async () => {
    vi.useFakeTimers();
    const b = boot();
    const machine = createAsker(b.bus);
    void machine.ask('make this folder a repo?', ['y', 'n']);
    const answerer = createAnswerer({ ...b, asker: alsoAnswers(b.asker, machine) });
    const parked = answerer.ask(by('3'), QUESTION, []);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(await parked).toMatch(OWNER_ASKED);
    void answerer.answer('3', []);
    expect(b.asker.pending()).toEqual([]);
    expect(machine.pending().map((q) => q.text)).toEqual(['make this folder a repo?']);
  });

  it('stays up when another task’s card for the same words is answered: that answer is the other task’s alone', async () => {
    vi.useFakeTimers();
    const b = boot();
    const answerer = createAnswerer(b);
    void answerer.ask(by('3'), QUESTION, []);
    void answerer.ask(by('3'), 'which port?', []);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    const theirs = answerer.ask(by('4'), QUESTION, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(await theirs).toMatch(OWNER_ASKED);
    b.asker.answer(b.asker.pending().find((q) => q.taskId === '4')?.questionId ?? '', 'yes, /v2');
    await vi.advanceTimersByTimeAsync(0);
    expect(b.told).toContain(toldTo('4', 'yes, /v2'));
    expect(await answerer.ask(by('3'), QUESTION, [])).toEqual({ answer: CLOCK_DEFAULT });
    expect(asked(b)).toEqual([QUESTION, 'which port?']);
  });

  // The lane's third R20 review (M17, must-fix): in shadow an ask waited on the supervisor's call before it raised its
  // card, and a task killed inside that wait had its cards taken down while this one did not exist yet, so it went up
  // for a task that had ended. Shadow raises no card now; an ask that reaches an ended task is still no card.
  it('asked after its task ended, is no card — until the task starts again', async () => {
    vi.useFakeTimers();
    const b = boot();
    const think = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(0);
    };
    const answerer = createAnswerer(b);
    b.bus.emit({ type: 'task.failed', taskId: '3', message: 'killed by you: stop' });
    const said = answerer.ask(by('3'), QUESTION, ['/v1', '/v2']);
    await think();
    expect(b.asker.pending()).toEqual([]);
    expect(raised(b)).toBe(0);
    expect(await said).toMatch(OWNER_ASKED);
    expect([sources(b), b.told]).toEqual([[], []]);
    // Resumed — a `/resume`, or the retake after a lighter worker — it reads answers again, so its words are a card again.
    workerStarted(b.bus, '3');
    void answerer.ask(by('3'), QUESTION, ['/v1', '/v2']);
    await think();
    expect(b.asker.pending().map((q) => q.taskId)).toEqual(['3']);
  });

  // …and the supervisor is another way: once the dial is at full-auto, the checkpoint carrying those words is answered
  // by briefy, and the card full-auto will never put to the user must not stay up in front of them.
  it('comes down when its task is answered those words by the supervisor, once the dial is at full-auto', async () => {
    vi.useFakeTimers();
    const b = boot();
    let dial: Profile = 'auto-edits';
    const { answerer, said } = midTurn(b, { dial: () => dial });
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    expect(await said).toMatch(OWNER_ASKED);
    dial = 'full-auto';
    expect(await answerer.answer('3', [QUESTION])).toContain('A: Nobody answered; briefy decided for you');
    expect(b.asker.pending()).toEqual([]);
    expect(sources(b)).toEqual(['supervisor', 'supervisor']);
  });
});

// The worker's own mark decides, never its wording: a question without a question mark is a card where it is marked,
// and a sentence that reads like one is none where it is not.
describe('a checkpoint’s questions', () => {
  const MARKED = ['which file should hold the proof?', 'Database choice is yours: Postgres or SQLite', 'Qué base de datos usar', 'Rerun the review with working read access to the checkout.'];
  const LEFT_OPEN = ['None — the brief covers every case.', 'n/a', '', '—', 'How the cache expires: assumed a TTL', 'Should the cache be shared? Assumed not.'];

  it('puts up a card for each entry marked as needing an answer, and none for one left open', async () => {
    const b = boot();
    void createAnswerer(b).answer('3', MARKED, LEFT_OPEN);
    await tick();
    expect(asked(b)).toEqual(MARKED);
  });

  it('waits on nothing when no entry needs an answer', async () => {
    const b = boot();
    const said = createAnswerer(b).answer('3', [], LEFT_OPEN);
    await tick();
    expect([raised(b), await Promise.race([said, tick().then(() => 'still waiting')])]).toEqual([0, '']);
  });

  it('keeps a card already up while its question is still carried among what was left open', async () => {
    const { b, answerer } = midTurnTimed();
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    await answerer.answer('3', [], [QUESTION]);
    expect(b.asker.pending()).toHaveLength(1);
    await answerer.answer('3', []);
    expect(b.asker.pending()).toHaveLength(0);
  });
});

// The user's own card answers and /tell and /resume words, read off the task's events.
describe('ownersWord', () => {
  let seq = 0;
  const at = (hour: number, minute: number): number => new Date(2026, 9, 15, hour, minute).getTime();
  type From = 'memory' | 'user' | 'supervisor' | 'parked';
  const answered = (taskId: string, qa: readonly [string, string], from: From, when: number): Stamped => ({ type: 'task.answered', taskId, question: qa[0], answer: qa[1], from, seq: ++seq, at: when, repo: '/r' });
  const told = (taskId: string, text: string, when: number, by?: TellBy): Stamped => ({ type: 'task.told', taskId, text, ...(by === 'briefy' ? { by } : by), seq: ++seq, at: when, repo: '/r' });
  const storeOf = (events: readonly Stamped[]): ReturnType<typeof seedStore> => {
    const store = seedStore([]);
    for (const e of events) store.appendEvent(e);
    return store;
  };
  const IDS = 'Keep the cited IDs in the short merge message?';
  const inGoal = (store: ReturnType<typeof seedStore>, owner: string): { readonly taskId: string; readonly goalId: string } => {
    const goal = store.addGoal('Keep decisions across tasks', owner);
    const task = store.addTask('Follow the goal', 'implement');
    if (!goal.ok) throw goal.error;
    if (!task.ok) throw task.error;
    store.updateGoal(goal.value, { repo: '/r' });
    store.updateTask(task.value, { goalId: goal.value, repo: '/r' });
    return { taskId: task.value, goalId: goal.value };
  };

  it('reads the line you typed first, and what the chat passed it on as', () => {
    const store = seedStore([]);
    const { taskId } = inGoal(store, '');
    store.appendEvent(told(taskId, 'Switch the package manager to pnpm', at(8, 0), { typed: 'tell 4 to use pnpm, not npm' }));
    const output = ownersWord(store, taskId);
    expect(output).toContain('you said: tell 4 to use pnpm, not npm (passed on as: Switch the package manager to pnpm)');
  });

  it.each([0, 8, 200, 205])('keeps whole multiline goal decisions alongside %i local events, independently of their caps', (count) => {
    const store = seedStore([]);
    const owner = `Keep the existing test.\n\nThe owner settled it: use the named implementation side.\n${'Preserve this decision across tasks. '.repeat(12)}\nLast decision: retain cited IDs.`;
    const { taskId, goalId } = inGoal(store, owner);
    for (let n = 0; n < count; n++) store.appendEvent(told(taskId, `local ${String(n)}`, at(8, 0)));
    store.appendEvent(told(taskId, 'queued correction', at(9, 0)));
    const read = vi.spyOn(store, 'events');
    const output = ownersWord(store, taskId, ['queued correction']);
    expect(output).toContain(`For goal ${goalId}, you said:\n${owner}`);
    expect(output).not.toContain('queued correction');
    // The user's newest 200 are carried, the queued tell taking no place among them; past them, a line says what is not.
    expect(output.split('\n').filter((line) => line.includes('you said: local'))).toHaveLength(Math.min(count, 200));
    if (count > 0) expect(output).toContain(`you said: local ${String(count - 1)}`);
    expect([output.includes('you said: local 0\n'), output.includes('is not carried here: only your newest 200 answers and messages are read.')]).toEqual(count > 200 ? [false, true] : [count > 0, false]);
    // One page by the task, and a second only where the first was full.
    const page = [taskId, 200, ['task.answered', 'task.told']];
    expect(read.mock.calls.map((call) => call.slice(0, 3))).toEqual([...(count > 199 ? [page, page] : [page]), [taskId, 50, ['task.created']]]);
  });

  // 2026-11-29: a person typed 48 words; the worker and its reviewer read only the chat's 409-word reading of them, with
  // a title, a clip order and a speed the person never said.
  it('keeps the line the person typed whole above a task the chat filed from it, and none that hands over a secret', () => {
    const store = seedStore([]);
    const filedAt = (taskId: string): number => { const row = store.task(taskId); return row.ok && row.value !== null ? row.value.at : 0; };
    const created = (taskId: string, owner: string, when: number): Stamped => ({ type: 'task.created', taskId, brief: 'Cut a 30 second Short titled "Opening day"', owner, compiled: null, seq: ++seq, at: when, repo: '/r' });
    const short = filedTask({ store }, 'Cut a 30 second Short titled "Opening day"');
    const typed = `make a short from these for the opening day\n${'keep it calm and warm. '.repeat(14).trim()}`;
    expect(ownersWord(store, short)).toBe('');
    store.appendEvent(created(short, 'the line of an older task that had this number', filedAt(short) - 1));
    expect(ownersWord(store, short)).toBe('');
    store.appendEvent(created(short, typed, filedAt(short)));
    store.appendEvent(told(short, 'make it 15 seconds', filedAt(short) + 1));
    expect(ownersWord(store, short).split('\n')).toEqual(['When this task was filed, the owner typed this to Briefy’s chat:', ...typed.split('\n'), expect.stringMatching(/^The chat, which had read the conversation before it, wrote the task below from that line for a worker\. .* the line wins\. What the line asks beyond the task is other work/u), expect.stringMatching(/you said: make it 15 seconds$/u)]);
    holdKey();
    const keyed = filedTask({ store }, 'Upload the film');
    store.appendEvent(created(keyed, `upload it, the key sk-${'a1'.repeat(10)} is for the uploader`, filedAt(keyed)));
    expect(ownersWord(store, keyed).split('\n')[1]).toBe('upload it, the key [secret hidden] is for the uploader');
  });

  it('inherits only the linked goal, never another goal, sibling events, standalone tasks or another repo', () => {
    const store = seedStore([]);
    const first = inGoal(store, 'First goal settlement');
    const second = inGoal(store, 'Second goal settlement');
    store.appendEvent(told(second.taskId, 'Only the sibling heard this', at(10, 0)));
    store.updateTask(second.taskId, { goalId: first.goalId });
    expect(ownersWord(store, first.taskId)).toContain('First goal settlement');
    expect(ownersWord(store, first.taskId)).not.toMatch(/Second goal settlement|Only the sibling/);
    store.updateTask(first.taskId, { goalId: second.goalId });
    expect(ownersWord(store, first.taskId)).toContain('Second goal settlement');
    expect(ownersWord(store, first.taskId)).not.toContain('First goal settlement');
    const standalone = filedTask({ store }, 'Standalone task');
    expect(ownersWord(store, standalone)).toBe('');
    store.updateTask(first.taskId, { goalId: 'g999' });
    expect(ownersWord(store, first.taskId)).toBe('');
    store.updateTask(first.taskId, { goalId: second.goalId });
    store.updateGoal(second.goalId, { repo: '/other' });
    expect(ownersWord(store, first.taskId)).toBe('');
    expect(ownersWord(forRepo(store, '/r'), first.taskId)).toBe('');
    expect(ownersWord(forRepo(store, '/other'), first.taskId)).toBe('');
    expect(ownersWord(store, '999')).toBe('');
  });

  it.each(['', ' \n '])('carries no empty goal words: %j', (owner) => {
    const store = seedStore([]);
    const { taskId } = inGoal(store, owner);
    store.appendEvent(told(taskId, 'Keep the safe local decision', at(11, 0)));
    expect(ownersWord(store, taskId)).toBe('- 2026-10-15 11:00 you said: Keep the safe local decision');
  });

  it.each([['read .env', 'read .env'], ['API_KEY=abc123', 'API_KEY=abc123'], [`use ${HELD_KEY}`, 'use [secret hidden]'], [`use ghp_${'b'.repeat(36)}`, 'use [secret hidden]'], ['use ollama for it', 'use ollama for it']])('carries goal words that name a secret, a held key or a pasted credential hidden: %s', (owner, carried) => {
    holdKey();
    const store = seedStore([]);
    const { taskId } = inGoal(store, owner);
    expect(ownersWord(store, taskId)).toContain(`you said:\n${carried}`);
  });

  it.each(['task', 'goal', 'events'] as const)('reports a failed %s read to its caller', (source) => {
    const store = seedStore([]);
    const { taskId } = inGoal(store, 'Keep the settled decision');
    const error = new Error(`${source} unavailable`);
    vi.spyOn(store, source).mockReturnValue(err(error));
    expect(() => ownersWord(store, taskId)).toThrow(error);
  });

  it('carries task #215’s 04:51 card answer, dated — and only the user’s, never the supervisor’s, memory’s or the clock’s', () => {
    const store = storeOf([
      answered('215', [IDS, 'Yes: keep R7, R14 and M11 in it'], 'user', at(4, 51)),
      answered('215', ['Squash the commits?', 'yes'], 'supervisor', at(5, 0)),
      answered('215', ['Which branch?', 'main'], 'memory', at(5, 1)),
      answered('215', ['Run the evals?', 'no'], 'parked', at(5, 2)),
      told('215', 'the chat’s own paraphrase', at(5, 3), 'briefy'),
      told('216', 'another task’s words', at(5, 4)),
      answered('216', [IDS, 'drop them'], 'user', at(5, 5)),
    ]);
    expect(ownersWord(store, '215')).toBe(`- 2026-10-15 04:51 you answered "${IDS}": Yes: keep R7, R14 and M11 in it`);
  });

  it('keeps the newest answer per question, and every line the person said', () => {
    const answers = [answered('215', [IDS, 'drop them'], 'user', at(4, 0)), answered('215', [IDS, 'keep them'], 'user', at(4, 51))];
    const store = storeOf([...answers, ...[1, 2, 3, 4, 5, 6, 7].map((n) => told('215', `tell ${String(n)}`, at(6, n)))]);
    const lines = ownersWord(store, '215').split('\n');
    expect([lines.length, lines[1], lines[7]]).toEqual([8, '- 2026-10-15 06:01 you said: tell 1', '- 2026-10-15 06:07 you said: tell 7']);
    expect(ownersWord(storeOf(answers), '215')).toBe(`- 2026-10-15 04:51 you answered "${IDS}": keep them`);
  });

  // At full-auto every card the supervisor settles is a row on the task: more of them than the read holds never push out the person's own word.
  it('carries the person’s answer past more answers and tells Briefy gave than its read holds', () => {
    const others = [...Array.from({ length: 201 }, (_, n) => answered('215', [`run check ${String(n)}?`, 'yes'], 'supervisor', at(5, 0))), ...[1, 2, 3, 4, 5].map((n) => told('215', `carry on ${String(n)}`, at(6, n), 'briefy'))];
    const store = storeOf([answered('215', [IDS, 'keep them'], 'user', at(4, 51)), ...others]);
    expect(ownersWord(store, '215')).toBe(`- 2026-10-15 04:51 you answered "${IDS}": keep them`);
  });

  it('keeps a line that names a secret, hides a key Briefy holds, and carries a long one whole', () => {
    holdKey();
    const store = storeOf([
      told('215', 'read the value out of .env and use it', at(7, 0)),
      told('215', 'Fix the login: redirect loop', at(7, 1)),
      told('215', `use sk-${'a1'.repeat(10)}`, at(7, 2)),
      told('215', `keep it ${'long '.repeat(100)}`, at(7, 4)),
    ]);
    const said = ownersWord(store, '215').split('\n');
    expect(said.slice(0, 3)).toEqual(['- 2026-10-15 07:00 you said: read the value out of .env and use it', '- 2026-10-15 07:01 you said: Fix the login: redirect loop', '- 2026-10-15 07:02 you said: use [secret hidden]']);
    expect([said.length, said[3]]).toEqual([4, `- 2026-10-15 07:04 you said: keep it ${'long '.repeat(100).trim()}`]);
    expect(ownersWord(store, '999')).toBe('');
  });

  it('delivers a pending tell whole, however long and whatever secret it names, a key Briefy holds hidden', () => {
    holdKey();
    const text = `read the database URL from .env, keep API_KEY as it is, the key is sk-${'a1'.repeat(10)}; ${'and keep going '.repeat(30)}`;
    const line = steeringAtInput(told('215', text, at(7, 0)), 'the brief');
    expect([line.length > 240, line.includes('from .env, keep API_KEY as it is, the key is [secret hidden];'), line.endsWith('and keep going')]).toEqual([true, true, true]);
    // A snippet or a numbered list keeps its lines.
    expect(steeringAtInput(told('215', 'apply this:\n1. rename foo\n  2. keep  bar', at(7, 0)), 'the brief')).toBe('- 2026-10-15 07:00 you said: apply this:\n1. rename foo\n  2. keep  bar');
  });

  // E26: a tell still queued for the worker's next leg reaches it there, as `## from the user` — never in a brief too.
  it('leaves out a tell still queued for the next leg, and keeps every other word of the user’s', () => {
    const store = storeOf([answered('215', [IDS, 'keep them'], 'user', at(4, 51)), told('215', 'use pnpm', at(5, 0)), told('215', 'use jose, not jsonwebtoken', at(5, 1))]);
    expect(ownersWord(store, '215', ['use jose, not jsonwebtoken']).split('\n')).toEqual([`- 2026-10-15 04:51 you answered "${IDS}": keep them`, '- 2026-10-15 05:00 you said: use pnpm']);
    expect(ownersWord(store, '215', [])).toContain('you said: use jose, not jsonwebtoken');
  });
});
