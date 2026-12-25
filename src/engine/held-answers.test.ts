// A card answered while the daemon is away, or answered just as its socket goes, is the owner's word all the same: it
// is held, never said back as `rejected: disconnected`, and lands once the daemon is back — once, whether the daemon
// had read it already or not. Driven over the reconnect's own holder, the loop's own call and a daemon's own asker.
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { closedLine, createAsker } from '../harness/ask.js';
import { answerParams } from '../ui/card-keys.js';
import { DISCONNECTED, type Client } from '../ui/client.js';
import { fakeClient, type FakeClient } from '../evals/frame-fixture.js';
import { closesCards, keepsRefusedCards, sendsHeldAnswers } from './card-close.js';
import { sessionOn } from './loop-fixture.js';
import { createReconnect, holderOf } from './reconnect.js';
import { createCall } from './say.js';

const CARD = { questionId: 'q9', text: 'push?', options: ['allow', 'deny'], kind: 'permission' as const };
const POLL = { timeout: 500, interval: 5 };
const ANSWER = z.object({ questionId: z.string(), answer: z.string() });

/** One daemon behind every socket: its asker holds the card, and each socket answers from it. `lost`: the socket
 *  takes the first answer to the asker and dies before the ok gets back. */
const daemon = () => {
  const bus = createBus();
  let answered = 0;
  bus.subscribe((e) => { if (e.type === 'question.answered') answered += 1; });
  const asker = createAsker(bus);
  const decided = asker.ask(CARD.text, CARD.options, { id: CARD.questionId, kind: 'permission' });
  const socket = (o: { readonly lost?: true } = {}): FakeClient => {
    const fake = fakeClient((method) => (method === 'status' ? { candidate: 'fake:a', prefixHash: '', busy: false, pending: asker.pending(), adapters: [] } : method === 'repo.attach' ? { repo: '/a', candidate: 'fake:a', adapters: [] } : method === 'board.list' || method === 'transcript.tail' ? [] : method === 'profile.get' ? 'auto-edits' : true), (method, params) => {
      const p = ANSWER.safeParse(params).data;
      if (method !== 'question.answer' || p === undefined) return null;
      return asker.answer(p.questionId, p.answer) ? null : closedLine(asker.closed(p.questionId));
    });
    if (o.lost !== true) return fake;
    const call: Client['call'] = async (method, params) => {
      if (method !== 'question.answer') return fake.client.call(method, params);
      await fake.client.call(method, params);
      fake.die();
      return err(DISCONNECTED);
    };
    return { ...fake, client: { ...fake.client, call } };
  };
  return { asker, decided, socket, answered: () => answered };
};

/** The cockpit on the first socket, the card on screen, and a reconnect that opens `next` once `up` says so. */
const cockpit = (first: FakeClient, next: () => FakeClient) => {
  const holder = holderOf(first.client);
  const s = sessionOn(holder, { repo: '/a', candidate: 'fake:a', adapters: [] });
  const said: string[] = [];
  const say = (t: string): void => { said.push(t); };
  const call = closesCards(s, createCall(holder, say, keepsRefusedCards(s, say)));
  let up = false;
  const r = createReconnect(holder, { session: s, again: () => Promise.resolve(up ? ok(next().client) : err('ECONNREFUSED')), say, settle: () => { sendsHeldAnswers(s, call); }, everyMs: 5 });
  s.dispatch({ type: 'local.restore', questions: [CARD] });
  /** The owner answers the card; the answer is held, the daemon gone before it could say ok. */
  const answerHeld = async (): Promise<void> => {
    call('question.answer', answerParams(CARD, 'allow'), '#7 · allowed once');
    await vi.waitFor(() => { expect(s.state().extra.held).toHaveLength(1); }, POLL);
  };
  return { s, said, answerHeld, back: () => { up = true; }, stop: r.stop };
};

const open = (s: ReturnType<typeof cockpit>['s']): readonly string[] => s.state().screen.questions.map((q) => q.questionId);

/** The daemon back: the answer it was holding said as taken, nothing left held or open, one answer on the bus, and
 *  never a `rejected:` on the way. */
const landsOnce = async (c: ReturnType<typeof cockpit>, d: ReturnType<typeof daemon>): Promise<void> => {
  c.back();
  await vi.waitFor(() => { expect(c.said).toContain('#7 · allowed once'); }, POLL);
  expect([c.s.state().extra.held, open(c.s), d.answered(), c.said.some((t) => t.startsWith('rejected:'))]).toEqual([[], [], 1, false]);
  expect(await d.decided).toBe('allow');
  c.stop();
};

describe('a card answer the daemon took', () => {
  it.each([[true, '#7 · allowed once'], ['#7 is starting again in the sandbox with your text', '#7 is starting again in the sandbox with your text']])('is said as the client words it, or as the daemon does where the text went elsewhere: %s', async (value, line) => {
    const said: string[] = [], call = createCall({ call: () => Promise.resolve(ok(value)) }, (t) => { said.push(t); });
    call('question.answer', answerParams(CARD, 'allow'), '#7 · allowed once');
    await vi.waitFor(() => { expect(said).toEqual([line]); }, POLL);
  });
});

describe('a card answer across a reconnect', () => {
  it('entered while the daemon is gone: held, not rejected, the card left open on the daemon; back, it lands once', async () => {
    const d = daemon();
    const first = d.socket();
    const c = cockpit(first, () => d.socket());
    first.die();
    await c.answerHeld();
    // Nobody said no: the card is closed here, still open there, nothing decided and nothing said as a refusal.
    expect([open(c.s), d.asker.pending().map((q) => q.questionId), d.answered()]).toEqual([[], ['q9'], 0]);
    expect(c.said.some((t) => t.startsWith('rejected:'))).toBe(false);
    await landsOnce(c, d);
  });

  it('read by the daemon as its socket went: sent again, taken as said, decided once', async () => {
    const d = daemon();
    const first = d.socket({ lost: true });
    const c = cockpit(first, () => d.socket());
    await c.answerHeld();
    expect([c.s.state().extra.gone, d.answered()]).toEqual([true, 1]);
    await landsOnce(c, d);
    // Only the same answer is taken again: another, after it, is refused as it always was.
    expect(d.asker.answer('q9', 'deny')).toBe(false);
  });

  it('a secret card sent again is taken as said, decided once, and its words are kept nowhere', async () => {
    const bus = createBus();
    const answered: unknown[] = [];
    bus.subscribe((e) => (e.type === 'question.answered' ? answered.push(e.answer) : undefined));
    const asker = createAsker(bus);
    const pending = asker.ask('password?', [], { id: 's1', kind: 'question', secret: true });
    expect(asker.answer('s1', 'hunter2')).toBe(true);
    expect(await pending).toBe('hunter2');
    expect(asker.answer('s1', 'hunter2')).toBe(true);
    expect(answered).toHaveLength(1);
    expect(asker.answer('s1', 'hunter3')).toBe(false);
    expect(JSON.stringify(asker.closed('s1'))).not.toContain('hunter2');
  });
});
