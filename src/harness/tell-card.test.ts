// A tell while the task waits on your card, and a card the vendor stopped waiting on (a live session, 2026-10-01). A
// worker's card was up — run ./setup.sh — and "allow", said to the front, reached the task as a tell. The tell
// interrupted the worker under its card, the vendor ended the waiting call as rejected by the user, and the card,
// answered "allowed once" a minute later, answered into nothing.
import { describe, expect, it, vi } from 'vitest';
import type { Stamped, TellBy } from '../core/events.js';
import type { Plan } from '../core/goal.js';
import { err, ok } from '../core/result.js';
import type { Caused } from '../core/fault.js';
import { checkpointEvent, observe, oneStepWorker, reportEvent, toolEvent, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED, scriptedWorker } from '../evals/scripted.js';
import { denialOf, type PermissionRequest, type SpawnOptions, type SteeredLine } from '../workers/adapter.js';
import type { OwnerResume } from '../tools/types.js';
import { until } from '../workers/fixture.js';
import { cuttable } from '../workers/parking.js';
import { CHECKPOINT_PROMPT, emptyReport } from '../workers/report.js';
import type { Booted } from './boot.js';
import { filedTask, recordedHarness, recording } from './fixture.js';
import { handlersFor } from './handlers.js';
import { announce, parseCheckpoint, reportLeg } from './legs.js';
import { board, OWN_ERRORS } from './task-fixture.js';
import { saveTell, tellPaused, markedTells, ownedPlans, ownWords, queuedTells, tellRunning } from './tell-card.js';
import { fromTheUser, owedTo, taken, unanswered } from './early-ask.js';

const CALL: PermissionRequest = { tool: 'Bash', input: { command: './setup.sh' }, what: 'run: ./setup.sh', blastRadius: 'shell in the worktree', reversible: true };
/** What the vendor tells the worker about a call whose turn was interrupted under its card. */
const REJECTED = 'the Bash tool call was rejected by the user';
const WAIT_MS = 10_000;
const SETTLE_MS = 300;

describe('queued steering at the actual dispatch callback', () => {
  const task = { taskId: '1' }, text = 'Preserve filenames.';
  const received = () => ({ ...reportLeg(emptyReport()), requestDelivered: true });
  type Sent = readonly [typeof task, string, (() => void)?];
  /** A turn whose worker answers what it was sent, as `legs.ts oneLeg` tells it at the first answer. */
  const answered = (also: () => void = () => undefined) => vi.fn((...[, , heard]: Sent) => { heard?.(); also(); return Promise.resolve(received()); });
  const inputs = (calls: readonly Sent[]): readonly (readonly unknown[])[] => calls.map((c) => c.slice(0, 2));
  /** The words each delivered turn was said to have heard, as a daemon after this one reads them back. */
  const heardBy = (seen: readonly Stamped[]): readonly (readonly string[])[] => seen.flatMap((e) => (e.type === 'task.heard' ? [e.words] : []));
  const delivered = (calls: readonly Sent[], input: string, queue: ReadonlyMap<string, string[]>): void => {
    expect(inputs(calls)).toEqual([[task, `${input}${fromTheUser([text])}`]]);
    expect(queue.has('1')).toBe(false);
  };

  it('keeps queued words when input is rejected before any model response', async () => {
    const queue = new Map([['1', [text]]]);
    const rejected = { ...reportLeg(emptyReport()), output: null, error: 'turn start refused', requestDelivered: false };
    const send = vi.fn<(...sent: Sent) => Promise<typeof rejected>>(() => Promise.resolve(rejected)), { bus, seen } = recording();
    expect(await queuedTells({ ...owedTo(), told: queue }, bus, send)(task, 'Work.')).toEqual(rejected);
    expect(inputs(send.mock.calls)).toEqual([[task, `Work.${fromTheUser([text])}`]]);
    expect(queue.get('1')).toEqual([text]);
    expect(heardBy(seen)).toEqual([]);
  });

  // A daemon killed mid-leg never sees the leg end: the words are said heard at the worker's first answer, so the next
  // daemon does not hand a worker that already acted on them the same words again.
  it('says the words heard at the worker’s first answer, before its leg ends', async () => {
    const queue = new Map([['1', [text]]]), { bus, seen } = recording(), leg = Promise.withResolvers<ReturnType<typeof received>>();
    const going = queuedTells({ ...owedTo(), told: queue }, bus, (...[, , heard]: Sent) => { heard?.(); return leg.promise; })(task, 'Work.');
    expect(heardBy(seen)).toEqual([[text]]);
    leg.resolve(received());
    await going;
    expect([heardBy(seen), queue.has('1')]).toEqual([[[text]], false]);
  });

  // The words a leg's own input carries were said heard as they were put in it, and a daemon stopped before its worker
  // answered lost them: they are heard at that answer, with the words queued since, and not before.
  it.each([
    ['its worker answers', true, [[text, 'and keep it short']], []],
    ['it ends unanswered', false, [], ['and keep it short']],
  ])('says the words a leg’s input carries heard only once %s', async (_when, answers, heard, left) => {
    const owed = { ...owedTo(), told: new Map([['1', [text]]]) }, { bus, seen } = recording();
    const input = `Work.${fromTheUser(taken(owed.told, '1', owed))}`;
    owed.told.set('1', ['and keep it short']);
    const leg = { ...reportLeg(emptyReport()), requestDelivered: answers };
    await queuedTells(owed, bus, (...[, , said]: Sent) => { if (answers) said?.(); return Promise.resolve(leg); })(task, input);
    expect([heardBy(seen), owed.told.get('1') ?? []]).toEqual([heard, left]);
  });

  // A leg whose worker never answered had its words taken as spent: the next leg was not handed them, and a turn that
  // did not carry them could be said to have heard them.
  it('hands the words of a leg whose worker never answered to the next turn, heard there once', async () => {
    const owed = { ...owedTo(), told: new Map([['1', [text]]]) }, { bus, seen } = recording(), sent: string[] = [];
    const turn = ({ answers }: { readonly answers: boolean }) => (...[, input, heard]: Sent) => { sent.push(input); if (answers) heard?.(); return Promise.resolve({ ...received(), requestDelivered: answers }); };
    await queuedTells(owed, bus, turn({ answers: false }))(task, `Work.${fromTheUser(taken(owed.told, '1', owed))}`);
    unanswered(owed, '1');
    await queuedTells(owed, bus, turn({ answers: true }))(task, 'Next.');
    await queuedTells(owed, bus, turn({ answers: true }))(task, 'After.');
    expect([sent.map((input) => input.split(text).length - 1), heardBy(seen)]).toEqual([[1, 1, 0], [[text]]]);
  });

  it('never consumes or adds steering on a protocol checkpoint', async () => {
    const queue = new Map([['1', [text]]]), send = answered();
    await queuedTells({ ...owedTo(), told: queue }, recording().bus, send)(task, CHECKPOINT_PROMPT);
    expect(inputs(send.mock.calls)).toEqual([[task, CHECKPOINT_PROMPT]]);
    expect(queue.get('1')).toEqual([text]);
  });

  it('acknowledges only the captured prefix, keeping a later identical tell for the next turn', async () => {
    const queue = new Map([['1', [text]]]);
    const send = answered(() => { queue.set('1', [...(queue.get('1') ?? []), text]); });
    const { bus, seen } = recording();
    await queuedTells({ ...owedTo(), told: queue }, bus, send)(task, 'First.');
    expect(inputs(send.mock.calls)).toEqual([[task, `First.${fromTheUser([text])}`]]);
    expect(queue.get('1')).toEqual([text]);
    expect(heardBy(seen)).toEqual([[text]]);
    const next = answered();
    await queuedTells({ ...owedTo(), told: queue }, bus, next)(task, 'Next.');
    expect(inputs(next.mock.calls)).toEqual([[task, `Next.${fromTheUser([text])}`]]);
    expect(queue.has('1')).toBe(false);
    expect(heardBy(seen)).toEqual([[text], [text]]);
  });

  it('does not treat incidental matching brief text as delivery of a newly queued user message', async () => {
    const queue = new Map([['1', [text]]]), send = answered();
    const incidental = `The old example says: ${text}`;
    await queuedTells({ ...owedTo(), told: queue }, recording().bus, send)(task, incidental);
    delivered(send.mock.calls, incidental, queue);
  });

  it('captures a tell arriving while capacity waits, when the admitted callback finally runs', async () => {
    const queue = new Map<string, string[]>(), send = answered();
    const dispatch = queuedTells({ ...owedTo(), told: queue }, recording().bus, send), capacity = Promise.withResolvers<undefined>();
    const admitted = capacity.promise.then(() => dispatch(task, 'Admitted.'));
    queue.set('1', [text]);
    expect(send).toHaveBeenCalledTimes(0);
    capacity.resolve(undefined);
    await admitted;
    delivered(send.mock.calls, 'Admitted.', queue);
  });
});

/** What the worker heard back for its call, every input it was sent, how often it was interrupted, what the worker that
 *  asked was spawned with, and `cancel`: the vendor stopping its wait on that call by itself — no interrupt of ours. */
type Vendor = { readonly adapter: WorkerAdapter; readonly heard: readonly string[]; readonly inputs: readonly string[]; readonly interrupts: () => number; readonly spawns: readonly SpawnOptions[]; readonly cancel: () => void; readonly cutBeforeItRan: () => number };

/** A worker that asks one call and waits on its card the way the vendor's client does (SDK 0.3.282,
 *  `handleControlRequest`): the call carries an abort signal of its own, and an interrupt while the card is up is the
 *  vendor's cancel — the signal aborts, the turn ends, and the call reads as rejected by the user. A checkpoint ask is
 *  answered with a checkpoint, and every later input with a report. Answered, the call reports at once — or, with
 *  `runsOn`, gives its result and works on until it is interrupted, as a worker past its call does. `alongside` runs a
 *  second call in parallel, whose result comes after the answer and before the answered call's; `fails` ends the leg
 *  on that error of the vendor's own once the call is answered, before any result. */
const vendor = (o: { readonly runsOn?: boolean; readonly alongside?: boolean; readonly fails?: string; readonly known?: Caused } = {}): Vendor => {
  const heard: string[] = [];
  const inputs: string[] = [];
  const spawns: SpawnOptions[] = [];
  let interrupts = 0;
  let cutBeforeItRan = -1;
  let cancel = (): void => undefined;
  const adapter: WorkerAdapter = {
    capability: SCRIPTED,
    spawn: (s) => {
      const held = cuttable(s);
      const waiting = new AbortController();
      const cancelled = new Promise<null>((resolve) => {
        waiting.signal.addEventListener('abort', () => { resolve(null); }, { once: true });
      });
      const ran = async function* (): AsyncGenerator<WorkerEvent> {
        if (o.fails !== undefined) {
          yield { type: 'error', message: o.fails, ...o.known };
          return;
        }
        if (o.runsOn !== true) {
          yield reportEvent('ran ./setup.sh');
          return;
        }
        if (o.alongside === true) yield { type: 'result', id: 'lint', tail: 'linted', ok: true, lines: [] };
        cutBeforeItRan = interrupts;
        yield { type: 'result', id: 'setup', tail: 'set up', ok: true, lines: [] };
        await cancelled;
        yield { type: 'error', message: 'error_during_execution: interrupted' };
      };
      const call = async function* (): AsyncGenerator<WorkerEvent> {
        spawns.push(s);
        cancel = () => { waiting.abort(); };
        yield { type: 'tool', id: 'setup', name: CALL.tool, input: CALL.input, parent: null };
        if (o.alongside === true) yield { type: 'tool', id: 'lint', name: 'Bash', input: { command: 'npm run lint' }, parent: null };
        const decided = await Promise.race([held.onPermission(CALL, waiting.signal), cancelled]);
        heard.push(decided === null ? REJECTED : (denialOf(decided) ?? 'allowed'));
        if (decided === null) yield { type: 'error', message: `error_during_execution: ${REJECTED}` };
        else yield* ran();
      };
      const send = async function* (input: string): AsyncGenerator<WorkerEvent> {
        inputs.push(input);
        if (input === CHECKPOINT_PROMPT) yield checkpointEvent('run the setup', ['asked to run ./setup.sh']);
        else if (inputs.length > 1) yield reportEvent('carried on');
        else yield* call();
      };
      return {
        ...scriptedWorker(s, send),
        interrupt: () => { interrupts += 1; waiting.abort(); return Promise.resolve(); },
        close: () => { waiting.abort(); return Promise.resolve(); },
      };
    },
  };
  return { adapter, heard, inputs, spawns, interrupts: () => interrupts, cancel: () => { cancel(); }, cutBeforeItRan: () => cutBeforeItRan };
};

/** The permission cards up, by id: a lesson a tell offers is a card about the task too, and not one it waits on. */
const cardsUp = (b: Booted): readonly string[] => b.asker.pending().filter((q) => q.kind === 'permission').map((q) => q.questionId);

type OnItsCard = { readonly b: Booted; readonly seen: readonly Stamped[]; readonly v: Vendor; readonly card: string; readonly done: Promise<unknown> };

/** An answer to the task's card through the daemon's own handler — the one every door sends (`question.answer`). */
const answerAfter = async (t: OnItsCard, answer: string, questionId = t.card): Promise<unknown> => handlersFor(t.b).handlers.get('question.answer')?.({ questionId, answer });
/** Why the task's card closed, asked of the daemon's own handler (`question.why`) — what the shell asks. */
const whyClosed = async (t: OnItsCard): Promise<unknown> => handlersFor(t.b).handlers.get('question.why')?.({ questionId: t.card });

/** Never interrupted, and its card still up to answer: the worker is where the tell found it. */
const stillOnItsCard = (t: OnItsCard): void => {
  expect([t.v.interrupts(), cardsUp(t.b)]).toEqual([0, [t.card]]);
};

/** Task 1 on that worker, on the manual dial so its call is a card, and up on the card. */
const onItsCard = async (v = vendor()): Promise<OnItsCard> => {
  const { b, seen } = await observe(v.adapter);
  b.tasks.setProfile('manual');
  if (!b.runner) throw new Error('no runner');
  const done = b.runner.run('1', 'run the setup script', 'implement');
  expect(await until(() => cardsUp(b).length > 0, WAIT_MS)).toBe(true);
  return { b, seen, v, card: cardsUp(b)[0] ?? '', done };
};

describe('a tell while the task waits on your card', () => {
  it('leaves the card answerable and the worker on it, and the words reach the worker at its next checkpoint', async () => {
    const t = await onItsCard();
    const said = t.b.tasks.tell('1', 'take your time');
    expect(said.ok ? said.value : said.error).toBe('task #1 is waiting on your answer to its card; it reads your message at its next checkpoint, after you answer');
    stillOnItsCard(t);
    expect(t.b.asker.answer(t.card, 'allow')).toBe(true);
    expect(await until(() => t.v.inputs.some((i) => i.includes('- take your time')), WAIT_MS)).toBe(true);
    // The worker never read a rejection: the card's answer is what reached it.
    expect(t.v.heard).toEqual(['allowed']);
    await t.b.stop();
  });

  it('refuses a line that is one of the card’s own answers, and says where the card is answered', async () => {
    const t = await onItsCard();
    for (const answer of ['allow', 'y', ' deny ', '3']) expect(t.b.tasks.tell('1', answer), answer).toEqual(err('task #1 is waiting on your answer to its card, and a message does not answer it — answer the card itself: y / a / n in Briefy, or on your phone'));
    stillOnItsCard(t);
    // Nothing was told, so nothing is offered as a lesson either.
    expect(t.seen.some((e) => e.type === 'task.told' || e.type === 'feedback.proposed')).toBe(false);
    await t.b.stop();
  });

  it('keeps any other words as a tell, however much they read like an answer', async () => {
    const t = await onItsCard();
    for (const words of ['ok', 'yes, go ahead', 'thanks', '4']) expect(t.b.tasks.tell('1', words), words).toEqual(ok('task #1 is waiting on your answer to its card; it reads your message at its next checkpoint, after you answer'));
    stillOnItsCard(t);
    expect(t.seen.filter((e) => e.type === 'task.told').map((e) => e.text)).toEqual(['ok', 'yes, go ahead', 'thanks', '4']);
    await t.b.stop();
  });
});

// S112: a pause interrupted the worker under its card, the vendor read that as the user's refusal, and the card was
// answered "rejected by the user" by nobody. A pause holds the task instead: the card stays up and yours, and the
// pause reaches the worker once you answered and the call ran.
/** `/pause 1` taken — after `first`, where a case has one — and a moment later the task still on its card: up,
 *  unanswered and task 1's, its worker never interrupted and told nothing for its call, and the task not ended. */
const pausedOnItsCard = async (v: Vendor, first?: (t: OnItsCard) => void): Promise<OnItsCard> => {
  const t = await onItsCard(v);
  first?.(t);
  expect(t.b.tasks.pause('1').ok).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  stillOnItsCard(t);
  expect(t.b.asker.pending().map((q) => q.taskId)).toEqual(['1']);
  expect(t.seen.some((e) => (e.type === 'question.answered' && e.questionId === t.card) || e.type === 'task.answered' || e.type === 'permission.decision')).toBe(false);
  expect(t.seen.some((e) => e.type === 'task.paused' || e.type === 'task.failed' || e.type === 'task.done')).toBe(false);
  expect(t.v.heard).toEqual([]);
  return t;
};

/** You answer the card, and the task runs to its end: paused, or failed. */
const answeredToItsEnd = async (t: OnItsCard): Promise<void> => {
  expect(t.b.asker.answer(t.card, 'allow')).toBe(true);
  expect(await until(() => t.seen.some((e) => e.type === 'task.paused' || e.type === 'task.failed'), WAIT_MS)).toBe(true);
};

/** Paused with the worker's checkpoint and nothing failed; your answer is all the worker heard for its call, and past
 *  its brief it was sent the checkpoint ask and nothing else — no refusal said in your name. */
const pausedWithItsCheckpoint = (t: OnItsCard): void => {
  const row = board(t.b.store, '1');
  expect([row?.state, parseCheckpoint(row?.checkpoint ?? null)?.goal, t.seen.some((e) => e.type === 'task.failed')]).toEqual(['paused', 'run the setup', false]);
  expect([t.v.heard, t.v.interrupts(), t.v.inputs.slice(1)]).toEqual([['allowed'], 1, [CHECKPOINT_PROMPT]]);
};

describe('a pause while the task waits on your card (S112)', () => {
  it('keeps the card up, unanswered and the task’s own, tells the worker no refusal, and ends paused with its checkpoint', async () => {
    const t = await pausedOnItsCard(vendor({ runsOn: true }));
    expect(await whyClosed(t)).toEqual(err('that card is still open'));
    // The worker under the card is the one spawned in the task's jail, and the pause spawned no other.
    const [spawned] = t.v.spawns;
    await answeredToItsEnd(t);
    pausedWithItsCheckpoint(t);
    expect(t.v.spawns).toEqual([spawned]);
    expect(spawned?.jail).toBeDefined();
    await t.b.stop();
  });

  // #291's review, blocker 1: a tell at the card interrupts nothing, and the pause after it was read as already said to
  // the worker — it then landed at a checkpoint that never came, and the card was the only thing holding the task.
  it('holds a pause that follows a tell at the card the same: the card stays up, and the task ends paused after your answer', async () => {
    const t = await pausedOnItsCard(vendor({ runsOn: true }), (told) => {
      expect(told.b.tasks.tell('1', 'take your time').ok).toBe(true);
    });
    await answeredToItsEnd(t);
    pausedWithItsCheckpoint(t);
    await t.b.stop();
  });

  // Blocker 2: the first result after the answer released the pause — a call run in parallel can give its result first,
  // and the interrupt then cut the answered call short. The pause waits for every call that was in flight when it came.
  it('waits for the answered call’s own result, not a parallel call’s that comes first', async () => {
    const t = await pausedOnItsCard(vendor({ runsOn: true, alongside: true }));
    await answeredToItsEnd(t);
    expect(t.v.cutBeforeItRan()).toBe(0);
    pausedWithItsCheckpoint(t);
    await t.b.stop();
  });

  // Blocker 3: a held pause turned any leg short of a report into a clean pause — a vendor's own crash after the answer
  // included, with a checkpoint made up for it. The pause never reached the worker, so the error is the worker's.
  it.each(OWN_ERRORS)('ends after the answer with %s as %s, without inventing a checkpoint', async (error, terminal, known) => {
    const t = await pausedOnItsCard(vendor({ fails: error, known }));
    await answeredToItsEnd(t);
    expect(t.seen.filter((e) => e.type === 'task.failed' || e.type === 'task.paused').map((e) => e.type)).toEqual([terminal]);
    expect(t.v.interrupts()).toBe(0);
    expect(t.v.inputs.includes(CHECKPOINT_PROMPT)).toBe(false);
    await t.b.stop();
  });
});

describe('a card the vendor stopped waiting on', () => {
  it('comes down when the vendor cancels the call under it, and an answer after it is refused, not swallowed', async () => {
    const t = await onItsCard();
    // The vendor's own cancel, as its client's turn ends under the card — never a pause, which holds the card (S112).
    t.v.cancel();
    expect(await until(() => cardsUp(t.b).length === 0, WAIT_MS)).toBe(true);
    expect(t.v.interrupts()).toBe(0);
    expect(t.seen.some((e) => e.type === 'question.answered' && e.questionId === t.card)).toBe(true);
    expect(await answerAfter(t, 'allow')).toEqual(err('#1\'s card is closed — nothing waits on its answer any more'));
    expect(t.v.heard).toEqual([REJECTED]);
    await t.b.stop();
  });

  // Row 41: the worker's own question, the same — its cancel carried through the pool's channels to the card it raised.
  it('a question’s card the same: down the moment its worker stops waiting, on a task still running', async () => {
    const vendor = new AbortController();
    const asking = oneStepWorker(async function* ask(s) {
      yield toolEvent('Read', { file_path: 'setup.sh' });
      await s.onAsk('which setup script?', ['./setup.sh', './install.sh'], vendor.signal);
    });
    const { b } = await observe(asking);
    b.tasks.setProfile('manual');
    if (!b.runner) throw new Error('no runner');
    const running = b.runner.run('1', 'run the setup script', 'implement');
    expect(await until(() => b.asker.pending().length > 0, WAIT_MS)).toBe(true);
    const [card] = b.asker.pending();
    vendor.abort();
    expect(await until(() => b.asker.pending().length === 0, WAIT_MS)).toBe(true);
    expect(b.asker.answer(card?.questionId ?? '', './setup.sh')).toBe(false);
    await running;
    await b.stop();
  });
});

// Row 41: an answer that comes after its card — a phone's button pressed late, a Slack card drawn before the card came
// down — was refused as `no such question`, and each door wrapped that its own way. The daemon says it once, plainly:
// the card is closed, and why, where it knows.
describe('an answer that comes after its card', () => {
  it('is refused with why the card closed: answered already, or its task stopped', async () => {
    const answered = await onItsCard();
    expect(answered.b.asker.answer(answered.card, 'deny')).toBe(true);
    // Front-door E2: the answer that lost is told the one that applied.
    expect(await answerAfter(answered, 'allow')).toEqual(err('#1\'s card is closed — it was already answered: deny'));
    await answered.b.stop();
    const killed = await onItsCard();
    expect(killed.b.tasks.kill('1', 'user').ok).toBe(true);
    expect(await until(() => cardsUp(killed.b).length === 0, WAIT_MS)).toBe(true);
    expect(await answerAfter(killed, 'allow')).toEqual(err('#1\'s card is closed — its task was stopped'));
    await killed.b.stop();
  });

  it('says only that the card is closed where the daemon never held it', async () => {
    const t = await onItsCard();
    expect(await answerAfter(t, 'allow', 'p-gone-1')).toEqual(err('that card is closed'));
    t.v.cancel();
    await t.done;
    await t.b.stop();
    expect(t.b.runner?.running('1')).toBe(false);
  });

  it('does not learn a worker report after its runner stops', async () => {
    const t = await onItsCard();
    const ingest = vi.spyOn(t.b.curator, 'ingest');
    try {
      t.b.runner?.stop();
      expect(t.b.asker.waitedOn('1')).toEqual([]);
      expect(t.b.asker.answer(t.card, 'allow', 'owner')).toBe(false);
      await t.done;
      expect(ingest).not.toHaveBeenCalled();
    } finally {
      await t.b.stop();
      ingest.mockRestore();
    }
  });

  // Row 41: a card that came down under `briefy say --wait` with no key pressed was "answered elsewhere" there, its
  // task stopped included. Asked, the daemon says why in the same sentence — and never of a card still up.
  it('says why it closed to a client that asks, before any answer comes', async () => {
    const t = await onItsCard();
    expect(await whyClosed(t)).toEqual(err('that card is still open'));
    expect(t.b.tasks.kill('1', 'user').ok).toBe(true);
    expect(await until(() => cardsUp(t.b).length === 0, WAIT_MS)).toBe(true);
    expect(await whyClosed(t)).toEqual(ok('#1\'s card is closed — its task was stopped'));
    await t.b.stop();
  });
});

// The chat told a worker in its own words, and the lesson card offered those words back as "you had to say this". A
// resume's words are the person's only where each is a whole line they typed: a letter of theirs carried their authority.
describe('whose words the chat’s tell carries', () => {
  it('is the person’s where each of its lines is a whole line the person typed', () => {
    expect(ownWords('tell 4 to use pnpm, not npm', 'tell 4 to use pnpm, not npm')).toBe(true);
    expect(ownWords(' don’t touch #3 ', 'resume 3\n  don’t touch #3  ')).toBe(true);
    expect(ownWords('use pnpm\n\nkeep it short', 'resume 4\nuse pnpm\nkeep it short')).toBe(true);
  });

  it('is Briefy’s where the model wrote its own, lifted a part of a line, changed a case or a mark, or nobody typed a line', () => {
    expect(ownWords('Switch the package manager to pnpm', 'tell 4 to use pnpm, not npm')).toBe(false);
    expect(ownWords('use pnpm', 'tell 4 to use pnpm, not npm')).toBe(false);
    expect(['4', 'a', 'pnpm'].map((part) => ownWords(part, 'resume 4: use pnpm'))).toEqual([false, false, false]);
    expect(ownWords('use pnpm\nand ship it', 'use pnpm')).toBe(false);
    expect(ownWords('Use pnpm.', 'use pnpm')).toBe(false);
    expect(ownWords('don’t touch #3', "don't touch #3")).toBe(false);
    expect(ownWords('use pnpm', '')).toBe(false);
    expect(ownWords('  ', 'use pnpm')).toBe(false);
  });

  it('takes a tell the chat passes on in a typed turn as the person’s, with the line they typed where the chat worded it; Briefy’s on a news turn', () => {
    const calls: unknown[] = [];
    let line = 'tell 4 to use pnpm';
    const tasks = markedTells({ tell: (_id: string, _text: string, by?: TellBy) => { calls.push(by); return ok('told'); } }, () => line);
    tasks.tell('4', 'tell 4 to use pnpm');
    tasks.tell('4', 'Switch the package manager to pnpm');
    tasks.tell('4', 'use pnpm', 'briefy');
    line = '';
    tasks.tell('4', 'use pnpm');
    expect(calls).toEqual([undefined, { typed: 'tell 4 to use pnpm' }, 'briefy', 'briefy']);
  });

  // Only the user's own /resume words ride above the brief; the chat's paraphrase of them is Briefy's.
  it('marks a resume’s settled words as a tell’s, and passes an empty one through as it was', async () => {
    const calls: (string | undefined)[] = [];
    const authority: (OwnerResume | undefined)[] = [];
    const tasks = markedTells({ tell: () => ok('told'), resume: (_id: string, _settled?: string, by?: 'briefy', ownerResume?: OwnerResume) => { calls.push(by); authority.push(ownerResume); return Promise.resolve(ok('resumed')); } }, () => 'resume 279\nTake your option (a), I authorise it');
    await tasks.resume('279', 'Take your option (a), I authorise it');
    await tasks.resume('279', 'the owner authorised the test edit');
    await tasks.resume('279', 'I authorise it');
    await tasks.resume('279', 'Take your option (a), I authorise it', 'briefy');
    await tasks.resume('279');
    expect(calls).toEqual([undefined, 'briefy', 'briefy', 'briefy', undefined]);
    expect(authority).toEqual([undefined, undefined, undefined, undefined, undefined]);
    await tasks.resume('279', '', undefined, true);
    expect(authority).toEqual([undefined, undefined, undefined, undefined, undefined, true]);
  });

  // The planner must not look the user's words up by time, or a `/plan` after a question plans the question.
  it('hands a goal the model files the line typed this turn as the user’s words — none on a news turn — unless named', () => {
    const filed: (string | undefined)[] = [];
    let line = 'make snake worth replaying: a high score, p pauses, and it speeds up';
    const tasks = ownedPlans({ plan: (_goal: string, _plan: Plan, owner?: string) => { filed.push(owner); return ok({ goalId: 'g1', ack: '' }); } }, () => line);
    const two: Plan = { tasks: [{ line: 'add a high score', mode: 'implement', depends_on: [] }, { line: 'p pauses it', mode: 'implement', depends_on: [] }] };
    tasks.plan('Make the terminal snake game worth replaying', two);
    line = '';
    tasks.plan('Fix what the review of #2 found', two);
    tasks.plan('the line itself', two, 'their own words');
    expect(filed).toEqual(['make snake worth replaying: a high score, p pauses, and it speeds up', '', 'their own words']);
  });

  it.each(['running', 'paused', 'resume'].flatMap((state) => ['null', 'throw'].map((failure) => ({ state, failure }))))('does not acknowledge or queue $state steering when its event $failure fails', ({ state, failure }) => {
    const h = recordedHarness(), words = new Map<string, string[]>(), interrupt = vi.fn(() => ok('interrupted'));
    const id = filedTask(h, 'original request', { state: 'paused' });
    const save = vi.spyOn(h.bus, 'emit').mockImplementation(() => { if (failure === 'throw') throw new Error('event write failed'); return null; });
    try {
      const result = state === 'resume' ? saveTell(h.bus, { type: 'task.told', taskId: id, text: 'new requirement', atResume: true })
        : state === 'running' ? tellRunning({ ...h, told: words, heard: new Map(), interrupt, between: () => false, steer: () => false }, id, 'new requirement')
          : tellPaused({ ...h, row: board(h.store, id), kept: words }, id, 'new requirement');
      expect(result.ok).toBe(false);
      expect(words.size).toBe(0);
      expect(interrupt).not.toHaveBeenCalled();
      expect(h.store.events(id, 1, ['task.told'])).toMatchObject({ ok: true, value: [] });
    } finally { save.mockRestore(); h.store.close(); }
  });

  it('says on the log whose words reached the task', () => {
    const { bus, seen } = recording();
    const t = { asker: { waitedOn: () => [] }, bus, told: new Map<string, string[]>(), heard: new Map<string, string[]>(), interrupt: () => ok(''), between: () => false, steer: () => false };
    tellRunning(t, '4', 'use pnpm');
    tellRunning(t, '4', 'the answer is withdrawn', 'briefy');
    expect(seen.map((e) => (e.type === 'task.told' ? (e.by ?? 'you') : e.type))).toEqual(['you', 'briefy']);
  });

  // The drive of 2026-12-10: a message to a worker at work cut its turn for a checkpoint. Where the worker takes it into
  // the turn it is running, nothing is cut and nothing queued — and the log still says whose words they were. A line a
  // stop then cancels before any turn took it is queued for the next leg, as one never steered is.
  // Heard only once a turn begins the line: a CLI that dies with the daemon before that never read it, and the next
  // daemon hands it on (`keptTells`).
  it.each([
    ['a stop or the send’s end gives it back', (line: SteeredLine): void => { line.back(); }, [['use pnpm'], []]],
    ['a turn begins it', (line: SteeredLine): void => { line.taken(); }, [undefined, [['use pnpm']]]],
  ])('takes a message into the turn the worker is running, with no interrupt and nothing heard or queued until %s', (_end, end, after) => {
    const { bus, seen } = recording();
    const interrupt = vi.fn(() => ok('')), steer = vi.fn<(id: string, text: string, line: SteeredLine) => boolean>(() => true);
    const t = { asker: { waitedOn: () => [] }, bus, told: new Map<string, string[]>(), heard: new Map<string, string[]>(), interrupt, between: () => false, steer };
    const heard = (): readonly (readonly string[])[] => seen.flatMap((e) => (e.type === 'task.heard' ? [e.words] : []));
    expect(tellRunning(t, '4', 'use pnpm')).toEqual(ok('task #4 reads your message in the turn it is running'));
    expect([steer.mock.calls.map((c) => c.slice(0, 2)), interrupt.mock.calls.length, t.told.size, seen.filter((e) => e.type === 'task.told').length, heard()]).toEqual([[['4', 'use pnpm']], 0, 0, 1, []]);
    const line = steer.mock.calls[0]?.[2];
    if (line !== undefined) end(line);
    expect([t.told.get('4'), heard(), interrupt.mock.calls.length]).toEqual([...after, 0]);
  });

  // S9: a line said while the task waited on a card answers that card, and is never offered back as a standing line.
  it('marks a line said while the task waits on a card, and only that one', () => {
    const { bus, seen } = recording();
    const card = { questionId: 'q', text: 'run it?', options: ['y', 'n'] };
    let waiting = [card];
    const t = { asker: { waitedOn: () => waiting }, bus, told: new Map<string, string[]>(), heard: new Map<string, string[]>(), interrupt: () => ok(''), between: () => false, steer: () => false };
    tellRunning(t, '4', 'use pnpm for it');
    waiting = [];
    tellRunning(t, '4', 'use pnpm');
    expect(seen.map((e) => (e.type === 'task.told' ? [e.text, e.atCard ?? false] : e.type))).toEqual([['use pnpm for it', true], ['use pnpm', false]]);
  });
});

describe('task endings', () => {
  it.each([
    'a worker answer must be investigate or review',
    'budget exceeded',
    'pool acquire failed',
    'an unexpected exception',
    'killed: cost cap exceeded',
  ])('keeps an unrelated failure failed: %s', (error) => {
    const h = recordedHarness();
    const taskId = filedTask(h, 'implement arithmetic', { state: 'running' });
    try {
      announce(h, taskId, err(error), 'worker');
      expect(board(h.store, taskId)).toMatchObject({ state: 'failed', summary: error, lastAction: '' });
      expect(h.seen.filter((e) => e.type === 'task.failed' || e.type === 'task.paused'))
        .toMatchObject([{ type: 'task.failed', taskId, message: error }]);
    } finally { h.store.close(); }
  });
});
