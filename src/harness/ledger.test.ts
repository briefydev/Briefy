// What this conversation decided, kept every turn (the owner, 2026-10-17): your answers and decisions in your own words
// with their date and turn, Briefy's promises until they land or are dropped, your facts — free where the record is
// already structured, one cheapest-rung call on a chat line inside a day's budget, and kept in the folder's own rows.
import { describe, expect, it, vi } from 'vitest';
import { MASKED, type TurnKind } from '../core/events.js';
import { ok, type Result } from '../core/result.js';

/** A call's answer as one line, for a match: `ok …` or `err …`. */
const told = (r: Result<unknown, string>): string => (r.ok ? `ok ${String(r.value)}` : `err ${r.error}`);
import { observe, quietWorker } from '../evals/kit.js';
import type { Once } from './answerer.js';
import { WITHDRAWN } from './ask.js';
import { recordedHarness, type TestHarness } from './fixture.js';
import { handlersFor } from './handlers.js';
import { createLedger, ledgerOf, type LedgerItem } from './ledger.js';
import { LEDGER } from './ledger-read.js';
import { AFTER_RECORDING } from './prefix-segments.js';
import { answeredTurn } from './turn-fixture.js';
import { tools } from '../tools/index.js';
import { recordingChat } from '../tools/turn-records-fixture.js';

type World = TestHarness & { readonly asked: readonly string[]; readonly reply: { now: string }; readonly stop: () => void };

/** A recorded harness with the ledger on it; its door answers `reply.now`, and `asked` is every prompt it was given. */
const world = (h: TestHarness = recordedHarness()): World => {
  const reply = { now: '{}' };
  const door = vi.fn<Once>(() => Promise.resolve(ok(reply.now)));
  const { stop } = createLedger({ bus: h.bus, store: h.store, folder: '', door });
  return { ...h, get asked() { return door.mock.calls.map(([p]) => p); }, reply, stop };
};

let turns = 0;
/** One turn of yours, answered: the seq it started at. */
const turn = (h: TestHarness, kind: TurnKind, input: string, said = 'ok'): number => {
  turns += 1;
  return answeredTurn(h.bus, { turnId: `t${String(turns)}`, kind, input, said }).seq;
};

const items = (h: TestHarness): readonly LedgerItem[] => ledgerOf(h.store, '');

const card = (h: TestHarness, id: string, answer: string, o: { readonly kind?: 'plan' | 'question'; readonly secret?: true } = {}): void => {
  h.bus.emit({ type: 'question.asked', questionId: id, text: 'Which database?', options: ['postgres', 'sqlite'], ...(o.kind === undefined ? {} : { kind: o.kind }), ...(o.secret === undefined ? {} : { secret: o.secret }) });
  h.bus.emit({ type: 'question.answered', questionId: id, answer, by: 'owner' });
};

const filed = (h: TestHarness, taskId: string, brief: string): void => {
  h.bus.emit({ type: 'task.created', taskId, brief, compiled: { task: brief, constraints: [], doneWhen: [], mode: 'implement' } });
};

describe('the conversation ledger', () => {
  it('keeps model tool quotes through the same ledger validation, supersession and daily bound without a door', async () => {
    const w = world();
    turn(w, 'command', '/merge 7');
    const superseded = items(w)[0]?.id ?? 0;
    const t = recordingChat(w, 'use sqlite — my laptop has 8 GB', 'I will switch the dial to full-auto');
    const reg = tools();
    // An item that does not hold is left out and named, never the call refused (matrix run 7: a refusal cost a second call).
    expect(await reg.call('record_ledger', { facts: [{ words: 'use postgres' }] }, t.ctx)).toEqual(ok(expect.stringMatching(/^No ledger items\. 1 left out: .*quotes the user’s line word for word/u)));
    expect(told(await reg.call('record_ledger', { done: [999] }, t.ctx))).toMatch(/^ok .*1 left out/u);
    const input = {
      decisions: [{ words: 'use  sqlite', replaces: null }],
      facts: [{ words: 'my laptop has 8 GB', replaces: null }],
      commitments: [{ words: 'I will switch the dial to full-auto', replaces: superseded }],
    };
    expect((await reg.call('record_ledger', input, t.ctx)).ok).toBe(true);
    expect(items(w)).toHaveLength(1);
    expect(told(await reg.call('record_ledger', input, t.ctx))).toMatch(/^ok .*already kept/u);
    expect(items(w)).toHaveLength(1);
    t.finish();
    const [first, ...rest] = items(w);
    expect(rest.map((i) => [i.kind, i.words, i.from, i.status])).toEqual([
      ['decision', 'use sqlite', 'chat', 'open'], ['fact', 'my laptop has 8 GB', 'chat', 'open'], ['commitment', 'I will switch the dial to full-auto', 'chat', 'open'],
    ]);
    expect([first?.status, first?.by]).toEqual(['superseded', rest[2]?.id]);
    expect(w.asked).toHaveLength(0);
    const canceled = recordingChat(w, 'keep sqlite', 'I will keep sqlite', 'cancel');
    expect((await reg.call('record_ledger', { decisions: [{ words: 'keep sqlite' }] }, canceled.ctx)).ok).toBe(true);
    canceled.finish(true);
    expect(items(w)).toHaveLength(4);
    for (let n = 1; n < LEDGER.callsPerDay; n += 1) recordingChat(w, 'hello', 'Hi.', `day${String(n)}`).finish();
    const bounded = recordingChat(w, 'keep sqlite', 'Okay.', 'bounded');
    expect(await reg.call('record_ledger', { decisions: [{ words: 'keep sqlite' }] }, bounded.ctx)).toEqual({ ok: false, error: 'the ledger daily bound is reached' });
    bounded.finish();
    expect(items(w)).toHaveLength(4);
    expect(w.asked).toHaveLength(0);
  });

  it('accepts empty tool output without an error and validates against clipped, steered words and shown open IDs', async () => {
    const w = world();
    const reg = tools();
    for (let n = 0; n <= LEDGER.openShown; n += 1) turn(w, 'command', `/merge ${String(n)}`);
    const oldest = items(w)[0]?.id ?? 0, newest = items(w).at(-1)?.id ?? 0;
    const t = recordingChat(w, `${'a'.repeat(LEDGER.lineChars)} unseen`, `${'b'.repeat(LEDGER.saidChars)} unsaid`);
    // What the model reads back (walk 5): its answer is already shown, so it writes nothing more — on a CLI whose own loop
    // goes on after a call, "recorded for this turn’s completion" alone had it write the whole answer again.
    expect(await reg.call('record_ledger', {}, t.ctx)).toEqual({ ok: true, value: 'No ledger items. Your answer is already on the owner’s screen, so write nothing more in this turn: only the other recording call may follow.' });
    expect(told(await reg.call('record_ledger', { facts: [{ words: 'unseen' }] }, t.ctx))).toMatch(/^ok .*1 left out/u);
    expect(told(await reg.call('record_ledger', { commitments: [{ words: 'unsaid' }] }, t.ctx))).toMatch(/^ok .*1 left out/u);
    expect(told(await reg.call('record_ledger', { done: [oldest] }, t.ctx))).toMatch(/^ok .*1 left out/u);
    expect((await reg.call('record_ledger', { done: [newest] }, t.ctx)).ok).toBe(true);
    t.finish();
    expect(items(w).find((i) => i.id === newest)?.status).toBe('done');
    expect(items(w).find((i) => i.id === oldest)?.status).toBe('open');
    const steered = recordingChat(w, 'hello', 'Hi.', 'steered');
    w.bus.emit({ type: 'turn.steered', turnId: 'steered', input: 'use sqlite' });
    expect((await reg.call('record_ledger', { decisions: [{ words: 'use sqlite' }] }, steered.ctx)).ok).toBe(true);
    steered.finish();
    expect(items(w).at(-1)?.words).toBe('use sqlite');
    expect(w.asked).toHaveLength(0);
  });

  // The live room, 2026-11-26: a line that files a task has the task's news land at once, as a turn of its own inside
  // the line's turn. The record that followed read the newest start, the news's, and was refused on every such line —
  // drawn in the chat as a failed call.
  it('records in a turn the daemon’s news landed inside', async () => {
    const w = world();
    const reg = tools();
    const t = recordingChat(w, 'add itemCount with a test', 'Filed.', 'filing');
    answeredTurn(w.bus, { turnId: 'news', kind: 'event', input: 'event: task #1 is not started — waits for your start', said: 'task #1 is not started — waits for your start' });
    expect((await reg.call('record_ledger', { decisions: [{ words: 'add itemCount with a test' }] }, t.ctx)).ok).toBe(true);
    t.finish();
    expect(items(w).at(-1)?.words).toBe('add itemCount with a test');
  });

  it('keeps the active owner line and the first spoken words after more than a ledger window of streamed chunks', async () => {
    const w = world();
    const reg = tools();
    for (const chunks of [1, LEDGER.read + 1]) {
      const turnId = `chunks${String(chunks)}`;
      const t = recordingChat(w, 'use sqlite', 'I will add a retry', turnId);
      for (let n = 1; n < chunks; n += 1) w.bus.emit({ type: 'turn.delta', turnId, text: '.' });
      w.bus.emit({ type: 'turn.steered', turnId, input: 'keep it local' });
      expect(await reg.call('record_ledger', {
        decisions: [{ words: 'use sqlite' }, { words: 'keep it local' }],
        commitments: [{ words: 'I will add a retry' }],
      }, t.ctx)).toEqual({ ok: true, value: `Ledger items kept for when this turn ends. ${AFTER_RECORDING}` });
      t.finish();
    }
    expect(items(w).map((i) => [i.kind, i.words])).toEqual([
      ['decision', 'use sqlite'], ['decision', 'keep it local'], ['commitment', 'I will add a retry'],
      ['decision', 'use sqlite'], ['decision', 'keep it local'], ['commitment', 'I will add a retry'],
    ]);
    expect(w.asked).toHaveLength(0);
    w.stop();
  });

  it('keeps a card answer word for word, with its date, the turn it was given in and the question', () => {
    const w = world();
    const at = Date.now();
    const seq = turn(w, 'task', 'add a cache to the reader');
    card(w, 'q1', 'sqlite, kept in ~/.briefy');
    card(w, 'q2', 'approve', { kind: 'plan' });
    expect(items(w)).toEqual([
      expect.objectContaining({ kind: 'decision', words: 'sqlite, kept in ~/.briefy', about: 'Which database?', turn: seq, from: 'card', status: 'open' }),
      expect.objectContaining({ kind: 'decision', words: 'approve', from: 'approval' }),
    ]);
    expect(items(w)[0]?.at).toBeGreaterThanOrEqual(at);
  });

  it('keeps no password and no card nobody answered', () => {
    const w = world();
    card(w, 'q1', MASKED, { secret: true });
    card(w, 'q2', WITHDRAWN);
    expect(items(w)).toEqual([]);
  });

  it('keeps a card you answered at the door, and none Briefy closed itself: a sign-in ending, a repo leaving shadow', async () => {
    const { b } = await observe(quietWorker());
    void b.asker.ask('Which database?', ['postgres', 'sqlite'], { id: 'q1' });
    void b.asker.ask('Sign the agent in on this machine', ['cancel'], { id: 'signin:agent' });
    void b.asker.ask('Merge finished work on its own here?', ['yes', 'not yet'], { id: 'dial-switch' });
    await handlersFor(b).handlers.get('question.answer')?.({ questionId: 'q1', answer: 'sqlite' });
    // As `room-device-login.ts` closes its own cards, and any card Briefy takes down itself.
    b.asker.answer('signin:agent', 'signed in');
    b.asker.answer('dial-switch', 'not yet');
    expect(ledgerOf(b.store, b.folder)).toEqual([expect.objectContaining({ kind: 'decision', words: 'sqlite', about: 'Which database?', from: 'card' })]);
  });

  it('keeps a command that acts, and none that only shows', () => {
    const w = world();
    const seq = turn(w, 'command', '/merge 12');
    turn(w, 'command', '/status');
    turn(w, 'command', '/mode');
    turn(w, 'command', '/diff 12');
    turn(w, 'command', '/mode full-auto');
    expect(items(w)).toEqual([expect.objectContaining({ kind: 'decision', words: '/merge 12', turn: seq, from: 'command' }), expect.objectContaining({ words: '/mode full-auto' })]);
  });

  // 0.1.4: a key typed on `/key`'s own line was kept as a decision, and the ledger quotes decisions to the model every turn.
  it('never keeps a /key line, whose words may be a key, and leaves out one kept before', () => {
    const w = world();
    turn(w, 'command', '/key openai sk-proj-typed-on-the-line');
    turn(w, 'command', '/key openai off');
    w.bus.emit({ type: 'ledger.noted', kind: 'decision', words: '/key openai sk-proj-kept-by-an-older-briefy', about: '', turn: 1, from: 'command', ref: '' });
    turn(w, 'command', '/merge 3');
    expect(items(w).map((i) => i.words)).toEqual(['/merge 3']);
  });

  it('keeps a line filed as a task as a promise, done when it lands and dropped when it is dismissed', () => {
    const w = world();
    turn(w, 'task', 'add a retry');
    filed(w, '7', 'add a retry');
    filed(w, '8', 'rename the flag');
    w.bus.emit({ type: 'task.created', taskId: '9', brief: 'review #7', compiled: null });
    expect(items(w).map((i) => [i.kind, i.ref, i.status])).toEqual([['commitment', '7', 'open'], ['commitment', '8', 'open']]);
    w.bus.emit({ type: 'task.merged', taskId: '7', branch: 'briefy/7', files: [], auto: false });
    w.bus.emit({ type: 'task.dismissed', taskId: '8' });
    expect(items(w).map((i) => i.status)).toEqual(['done', 'dropped']);
  });

  it('keeps a goal planned as one promise, however often it is planned, and drops it with the goal', () => {
    const w = world();
    const plan = { type: 'goal.planned' as const, goalId: 'g1', line: 'ship the ledger', tasks: [], estimate: null, note: '', file: '' };
    w.bus.emit(plan);
    w.bus.emit(plan);
    for (const state of ['awaiting', 'failed'] as const) {
      w.bus.emit({ type: 'goal.dropped', goalId: 'g1', state, reason: 'can resume' });
      expect(items(w).map((i) => i.status)).toEqual(['open']);
    }
    w.bus.emit({ type: 'goal.dropped', goalId: 'g1', reason: 'not now' });
    expect(items(w)).toEqual([expect.objectContaining({ kind: 'commitment', words: 'ship the ledger', from: 'goal', ref: 'g1', status: 'dropped' })]);
  });

  it('reads a chat line once, keeps only what was said word for word, and supersedes the item it names', async () => {
    const w = world();
    turn(w, 'command', '/mode manual');
    const old = items(w)[0]?.id ?? 0;
    w.reply.now = JSON.stringify({
      decisions: [{ words: 'use  sqlite', replaces: null }, { words: 'use postgres', replaces: null }],
      facts: [{ words: 'my laptop has 8 GB', replaces: null }],
      commitments: [{ words: 'I will switch the dial to full-auto', replaces: old }, { words: 'I will deploy it', replaces: null }],
      done: [999],
      dropped: [],
    });
    const seq = turn(w, 'chat', 'use sqlite — my laptop has 8 GB', 'Sure. I will switch the dial to full-auto now.');
    await vi.waitFor(() => {
      expect(items(w)).toHaveLength(4);
    });
    expect(w.asked).toHaveLength(1);
    expect(w.asked[0]).toContain(`#${String(old)} decision: /mode manual`);
    const [first, ...rest] = items(w);
    expect(rest).toEqual([
      expect.objectContaining({ kind: 'decision', words: 'use sqlite', turn: seq, from: 'chat', status: 'open' }),
      expect.objectContaining({ kind: 'fact', words: 'my laptop has 8 GB', status: 'open' }),
      expect.objectContaining({ kind: 'commitment', words: 'I will switch the dial to full-auto', status: 'open' }),
    ]);
    expect(first).toEqual(expect.objectContaining({ status: 'superseded', by: rest[2]?.id }));
  });

  it('continues independent legacy writes after a failed note or mark', async () => {
    const w = world();
    for (const line of ['/mode manual', '/merge 1', '/merge 2']) turn(w, 'command', line);
    const [replaced = 0, done = 0, dropped = 0] = items(w).map((i) => i.id);
    w.reply.now = JSON.stringify({
      decisions: [{ words: 'use sqlite' }], facts: [{ words: 'my laptop has 8 GB' }],
      commitments: [{ words: 'I will check', replaces: replaced }, { words: 'then merge' }],
      done: [done], dropped: [dropped],
    });
    const emit = w.bus.emit.bind(w.bus);
    const failure = vi.spyOn(w.bus, 'emit').mockImplementation((e) =>
      (e.type === 'ledger.noted' && e.kind === 'decision') || (e.type === 'ledger.marked' && e.item !== dropped) ? null : emit(e));
    turn(w, 'chat', 'use sqlite; my laptop has 8 GB', 'I will check then merge');
    await vi.waitFor(() => { expect(items(w).at(-1)?.words).toBe('then merge'); });
    expect(items(w).map((i) => [i.words, i.status])).toEqual([
      ['/mode manual', 'open'], ['/merge 1', 'open'], ['/merge 2', 'dropped'],
      ['my laptop has 8 GB', 'open'], ['I will check', 'open'], ['then merge', 'open'],
    ]);
    expect(w.asked).toHaveLength(1);
    failure.mockRestore();
  });

  it('shows every promise made in chat however many decisions come after, so a later line can still settle it', async () => {
    const w = world();
    w.reply.now = JSON.stringify({ commitments: [{ words: 'I will write the release notes', replaces: null }] });
    turn(w, 'chat', 'thanks', 'Sure — I will write the release notes tonight.');
    await vi.waitFor(() => {
      expect(items(w)).toHaveLength(1);
    });
    const promise = items(w)[0]?.id ?? 0;
    for (let n = 0; n <= LEDGER.openShown; n += 1) turn(w, 'command', `/merge ${String(n)}`);
    w.reply.now = JSON.stringify({ done: [promise] });
    turn(w, 'chat', 'did you write them?', 'Yes, they are in NOTES.md.');
    await vi.waitFor(() => {
      expect(items(w).find((i) => i.id === promise)?.status).toBe('done');
    });
    expect(w.asked[1]).toContain(`#${String(promise)} commitment: I will write the release notes`);
    expect(w.asked[1]?.match(/ decision: /gu)).toHaveLength(LEDGER.openShown);
    expect(w.asked[1]).not.toContain('decision: /merge 0');
  });

  it('spends no call on a command, a card, a task line, memory or the news', async () => {
    const w = world();
    turn(w, 'command', '/merge 3');
    turn(w, 'task', 'add a retry');
    turn(w, 'memory', 'always run the tests');
    turn(w, 'event', 'news: #3 merged');
    card(w, 'q1', 'yes');
    turn(w, 'chat', 'hello', 'Hi.');
    await vi.waitFor(() => {
      expect(w.asked).toEqual([expect.stringContaining('Owner: hello')]);
    });
  });

  it('makes no call past the day\'s budget, counting the chat lines already read today', async () => {
    const h = recordedHarness();
    for (let n = 0; n < LEDGER.callsPerDay - 1; n += 1) h.bus.emit({ type: 'turn.started', turnId: `old${String(n)}`, kind: 'chat', input: 'earlier' });
    const w = world(h);
    turn(w, 'chat', 'the last one today');
    turn(w, 'chat', 'one too many');
    await new Promise((r) => setTimeout(r, 20));
    expect(w.asked).toEqual([expect.stringContaining('the last one today')]);
  });

  it('survives a restart from the store, and starts again after /clear', async () => {
    const h = recordedHarness();
    const first = world(h);
    turn(first, 'command', '/merge 4');
    first.stop();
    const id = items(h)[0]?.id ?? 0;
    const again = world(h);
    turn(again, 'chat', 'hi', 'Hello.');
    await vi.waitFor(() => {
      expect(again.asked).toHaveLength(1);
    });
    expect(again.asked[0]).toContain(`#${String(id)} decision: /merge 4`);
    h.bus.emit({ type: 'chat.cleared' });
    expect(items(h)).toEqual([]);
    turn(again, 'chat', 'hi again', 'Hello.');
    await vi.waitFor(() => {
      expect(again.asked).toHaveLength(2);
    });
    expect(again.asked[1]).toContain('Open items:\n(none)');
  });
});
