import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { channel } from '../core/channel.js';
import { ok } from '../core/result.js';
import { lastUserContent, type ChatRequest, type Dispatch, type Provider, type StreamEvent, type ToolAnswer } from '../providers/types.js';
import { goalTalk, type GoalTalk } from './talk.js';

const TOOL = { prompt: 'Drive the page.', description: 'The next steps.', shape: z.object({ steps: z.array(z.string()) }) };
type Move = { steps: string[] };
const DONE: StreamEvent = { type: 'done', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, finish: 'stop', providerTtftMs: 1 };

/** A conversation on a session the test plays: `call` is the model's call, `ends` the end of its turn. */
const played = (o: { readonly signal?: AbortSignal; readonly finishes?: false; /** How a stopped turn ends. */ readonly stopped?: readonly StreamEvent[] } = {}) => {
  const asked: string[] = [], booked: (StreamEvent | null)[] = [], did: string[] = [];
  let dispatch: Dispatch = () => Promise.reject(new Error('not open')), events = channel<StreamEvent>();
  const provider: Provider = {
    id: 'acp', toolMode: 'managed', keepsHistory: true,
    stream: (req: ChatRequest) => { asked.push(lastUserContent(req.messages)); events = channel<StreamEvent>(); return events; },
    ...(o.finishes === false ? {} : { finish: () => { did.push('finish'); (o.stopped ?? [DONE]).forEach((e) => { events.push(e); }); events.close(); return Promise.resolve(); } }),
    close: () => { did.push('close'); events.close(); return Promise.resolve(); },
  };
  const talk: GoalTalk<Move> & { readonly close: () => Promise<void> } = goalTalk<Move>({ tool: TOOL, model: 'm', signal: o.signal, book: (end) => { booked.push(end); }, open: (opened) => { dispatch = opened.dispatch; return provider; } });
  return {
    talk, asked, booked, did,
    call: (message: number, answer: unknown, signal?: AbortSignal): Promise<ToolAnswer> => dispatch('next', { message, answer }, signal),
    ends: (event: StreamEvent = DONE): void => { events.push(event); events.close(); },
  };
};
const move = (step: string) => ok({ move: { steps: [step] } });

/** The call that waits is given the second message, and the model answers it. */
const goesOn = async (p: ReturnType<typeof played>, waits: Promise<ToolAnswer>, first: () => Promise<void> = () => Promise.resolve()): Promise<void> => {
  const second = p.talk.say({ text: 'it changed' });
  expect(await waits).toEqual(ok('Message 2.\nit changed'));
  await first();
  void p.call(2, { steps: ['b'] });
  expect(await second).toEqual(move('b'));
};

describe('one goal as one conversation', () => {
  it('says only what is new, in one turn of the session', async () => {
    const p = played(), first = p.talk.say({ text: 'the page' }), one = p.call(1, { steps: ['a'] });
    expect(await first).toEqual(move('a'));
    await goesOn(p, one);
    expect(p.asked).toEqual(['Message 1.\nthe page']);
  });

  it('does not take a second call of one answer as the answer to the next message', async () => {
    const p = played(), first = p.talk.say({ text: 'the page' }), one = p.call(1, { steps: ['a'] });
    await first;
    expect(await p.call(1, { steps: ['beside it'] })).toMatchObject({ ok: false });
    await goesOn(p, one, async () => { expect(await p.call(1, { steps: ['after it'] })).toMatchObject({ ok: false }); });
  });

  it('gives the model the next message, and uses no move again, where its call was given up on while it waited', async () => {
    const p = played(), cut = new AbortController(), asked = p.talk.say({ text: 'the page' });
    const one = p.call(1, { steps: ['a'] }, cut.signal);
    await asked;
    cut.abort();
    expect(await one).toMatchObject({ ok: false });
    await goesOn(p, p.call(1, { steps: ['a'] }));
  });

  it('asks once more for an answer without the shape, and gives the message up at the second', async () => {
    const p = played(), first = p.talk.say({ text: 'the page' });
    expect(await p.call(1, { steps: 'a' })).toMatchObject({ ok: false });
    void p.call(1, { steps: 'a' });
    expect(await first).toMatchObject({ ok: false, error: { over: false } });
    const again = p.talk.say({ text: 'the page' });
    void p.call(2, { steps: ['a'] });
    expect(await again).toEqual(move('a'));
  });

  it('is over after two turns in a row that end in words alone', async () => {
    const p = played(), over: unknown[] = [];
    for (const text of ['the page', 'the page']) {
      const said = p.talk.say({ text });
      p.ends();
      over.push(await said);
    }
    expect(over).toMatchObject([false, true].map((ended) => ({ ok: false, error: { over: ended } })));
    expect(await p.talk.say({ text: 'the page' })).toMatchObject({ ok: false, error: { over: true } });
    expect(p.asked).toHaveLength(2);
  });

  it('is over with the session’s own words where it fails, its usage booked as unknown', async () => {
    const p = played(), first = p.talk.say({ text: 'the page' });
    p.ends({ type: 'error', message: 'signed out' });
    expect(await first).toEqual({ ok: false, error: { why: 'signed out', over: true } });
    expect(p.booked).toEqual([null]);
  });

  it('stops the model before it closes the session, at the user’s stop too, and books the turn once', async () => {
    const user = new AbortController(), p = played({ signal: user.signal }), first = p.talk.say({ text: 'the page' });
    user.abort();
    expect(await first).toMatchObject({ ok: false, error: { over: true } });
    expect(p.talk.signal().aborted).toBe(true);
    await p.talk.close();
    expect(p.did).toEqual(['finish', 'close']);
    expect(p.booked).toEqual([DONE]);
  });

  it('books a stopped turn on what it said on the way, marked as not whole where an answer was cut', async () => {
    const usage = { input: 9, output: 2, cacheRead: 0, cacheWrite: 0 }, said = { usage, completeness: 'partial' } as const;
    const stopped: StreamEvent[] = [{ type: 'alive', usageObservation: said }, { type: 'error', message: 'interrupted' }];
    const waits = played({ stopped }), first = waits.talk.say({ text: 'the page' });
    void waits.call(1, { steps: ['press'] });
    await first;
    await waits.talk.close();
    expect(waits.booked).toEqual([{ type: 'error', message: 'interrupted', usageObservation: said }]);
    const cut = played({ stopped });
    void cut.talk.say({ text: 'the page' });
    await cut.talk.close();
    expect(cut.booked).toEqual([{ type: 'error', message: 'interrupted', usageObservation: { ...said, usage: { ...usage, cacheKnown: false } } }]);
  });

  it('closes a session that cannot be stopped, and books its turn as unknown', async () => {
    const p = played({ finishes: false }), first = p.talk.say({ text: 'the page' });
    await p.talk.close();
    expect(await first).toMatchObject({ ok: false, error: { over: true } });
    expect(p.did).toEqual(['close']);
    expect(p.booked).toEqual([null]);
  });
});
