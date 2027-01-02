import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { stampedSchema } from '../core/events.js';
import { forRepo, onlyWork } from '../memory/store-repo.js';
import type { Store } from '../memory/store.js';
import { toolCtx } from './fixture.js';
import { recall } from './recall.js';
import { createRegistry } from './registry.js';
import type { ToolContext } from './types.js';

const APP = '/r/app';
const SITE = '/r/site';
const day = (d: number, h = 10): number => new Date(2026, 9, d, h, 0).getTime();

/** A store's conversation, written as the bus stamps it: one seq after another, each row with its repo. */
const said = (store: Store) => {
  let seq = 0;
  const put = (e: Record<string, unknown>, at: number, repo: string): number => {
    seq += 1;
    const done = store.appendEvent(stampedSchema.parse({ ...e, seq, at, repo }));
    if (!done.ok) throw done.error;
    return seq;
  };
  type Line = { readonly repo?: string; readonly turnId?: string; readonly kind?: string; /** Who the row says sent it: the person at their terminal where not given. */ readonly by?: { readonly from?: string; readonly typed?: string } };
  return {
    line: (input: string, at: number, o: Line = {}): number => put({ type: 'turn.started', turnId: o.turnId ?? `t${String(seq)}`, kind: o.kind ?? 'chat', input, ...(o.by ?? { typed: 'here' }) }, at, o.repo ?? APP),
    answer: (turnId: string, text: string, at: number, repo = APP): number => put({ type: 'turn.delta', turnId, text }, at, repo),
    steer: (turnId: string, input: string, at: number): number => put({ type: 'turn.steered', turnId, input }, at, APP),
    mark: (type: string, at: number, repo = APP, more: Record<string, unknown> = {}): number => put({ type, ...more }, at, repo),
  };
};

/** A front serving APP (`toolCtx` names its folder the repo too), on a store of its own, and a pen for its chat. */
const chat = (): { readonly ctx: ToolContext; readonly s: ReturnType<typeof said> } => {
  const ctx = toolCtx(APP);
  return { ctx, s: said(ctx.store) };
};

const reg = createRegistry([recall]);
const ask = async (ctx: ToolContext, input: Record<string, unknown>): Promise<unknown> => {
  const r = await reg.call('recall', { in: 'conversation', ...input }, ctx);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe('recall in the conversation (Part C: every word ever said here)', () => {
  it('asked with nothing named, gives the last things said before the turn that asks, never that turn’s own pieces', async () => {
    const { ctx, s } = chat();
    s.line('ship it on Friday', day(1), { turnId: 'old' });
    s.line('what did we say last?', day(2), { turnId: ctx.turnId });
    for (let i = 0; i < 300; i += 1) s.answer(ctx.turnId, `piece ${String(i)}`, day(2) + i);
    const said = JSON.stringify(await ask(ctx, {}));
    expect([said.includes('ship it on Friday'), said.includes('piece')]).toEqual([true, false]);
  });

  it('finds the first turn ever said, behind thousands of later turns and a /clear, word for word', async () => {
    const { ctx, s } = chat();
    const first = s.line('Pin node to 24 before the Zephyr migration, please.', day(1));
    for (let i = 0; i < 3000; i += 1) s.line(`line ${String(i)} about nothing much`, day(2));
    s.mark('chat.cleared', day(3));
    expect(await ask(ctx, { query: 'zephyr' })).toEqual([{ date: new Date(day(1)).toISOString(), turn: first, seq: first, who: 'you', words: 'Pin node to 24 before the Zephyr migration, please.' }]);
  });

  it('answers "what did I say about the npm release last week" with your own sentence, its date and turn', async () => {
    const { ctx, s } = chat();
    s.line('Cut the npm release on Monday.', day(3));
    const turn = s.line('Hold the npm release until the docs land — Friday at the earliest.', day(12), { turnId: 't7' });
    const held = s.answer('t7', 'Held: the npm release waits for the docs.', day(12) + 1);
    s.line('Ship the npm release now.', day(19));
    s.line('The docs are in, finally.', day(13));
    expect(await ask(ctx, { query: 'npm release', from: '2026-10-10', to: '2026-10-16' })).toEqual([
      { date: new Date(day(12)).toISOString(), turn, seq: turn, who: 'you', words: 'Hold the npm release until the docs land — Friday at the earliest.' },
      { date: new Date(day(12) + 1).toISOString(), turn, seq: held, who: 'briefy', words: 'Held: the npm release waits for the docs.' },
    ]);
  });

  it('reads a period by its dates alone, each day whole, and never a daemon news line or an ack', async () => {
    const { ctx, s } = chat();
    s.line('before the week', day(4, 23));
    const early = s.line('first thing monday', day(5, 0));
    s.line('task #3 landed', day(6), { turnId: 't9', kind: 'event' });
    s.answer('t9', '→ implement #3', day(6));
    const late = s.line('last thing friday', day(9, 23));
    s.line('the next monday', day(10, 0));
    const found = await ask(ctx, { from: '2026-10-05', to: '2026-10-09', limit: 50 });
    expect(found).toEqual([
      { date: new Date(day(5, 0)).toISOString(), turn: early, seq: early, who: 'you', words: 'first thing monday' },
      { date: new Date(day(9, 23)).toISOString(), turn: late, seq: late, who: 'you', words: 'last thing friday' },
    ]);
  });

  it('never answers with another repo\'s words, on the shared store or on the view an attachment holds', async () => {
    const { ctx, s } = chat();
    s.line('the site keeps its own npm release', day(5), { repo: SITE });
    const mine = s.line('the app npm release is ours', day(6));
    const want = [{ date: new Date(day(6)).toISOString(), turn: mine, seq: mine, who: 'you', words: 'the app npm release is ours' }];
    expect(await ask(ctx, { query: 'npm release' })).toEqual(want);
    expect(await ask({ ...ctx, store: forRepo(ctx.store, APP) }, { query: 'npm release' })).toEqual(want);
    expect(await ask({ ...ctx, repo: '', store: forRepo(ctx.store, '', '/tmp/bare') }, { query: 'npm release' })).toEqual([]);
  });

  it('reads a searched word as its characters, and asks for every word given', async () => {
    const { ctx, s } = chat();
    s.line('cap it at 50 and more', day(5));
    const pct = s.line('cap it at 50% of the budget', day(6));
    s.line('the budget is fine', day(7));
    expect(await ask(ctx, { query: '50%' })).toEqual([{ date: new Date(day(6)).toISOString(), turn: pct, seq: pct, who: 'you', words: 'cap it at 50% of the budget' }]);
    expect(await ask(ctx, { query: 'cap budget', limit: 50 })).toEqual([{ date: new Date(day(6)).toISOString(), turn: pct, seq: pct, who: 'you', words: 'cap it at 50% of the budget' }]);
  });

  it('keeps the first turn when a word was said more often than the limit, and reads on after the last seq', async () => {
    const { ctx, s } = chat();
    const turns = Array.from({ length: 8 }, (_, i) => s.line(`npm note ${String(i + 1)}`, day(i + 1)));
    const hit = (i: number) => ({ date: new Date(day(i + 1)).toISOString(), turn: turns[i], seq: turns[i], who: 'you', words: `npm note ${String(i + 1)}` });
    expect(await ask(ctx, { query: 'npm' })).toEqual([0, 1, 2, 3, 4].map(hit));
    expect(await ask(ctx, { query: 'npm', after: turns[4] })).toEqual([5, 6, 7].map(hit));
    expect(await ask(ctx, { query: 'npm', from: new Date(day(5)).toISOString() })).toEqual([4, 5, 6, 7].map(hit));
  });

  it('reads on past more rows than the limit said in one millisecond, each once, and none of another repo\'s', async () => {
    const { ctx, s } = chat();
    const at = day(12);
    const turns = Array.from({ length: 8 }, (_, i) => {
      s.line(`npm tie ${String(i + 1)} on the site`, at, { repo: SITE });
      return s.line(`npm tie ${String(i + 1)}`, at);
    });
    const hit = (i: number) => ({ date: new Date(at).toISOString(), turn: turns[i], seq: turns[i], who: 'you', words: `npm tie ${String(i + 1)}` });
    const asked = { query: 'npm', from: '2026-10-12', to: '2026-10-12' };
    const first = await ask(ctx, asked);
    expect(first).toEqual([0, 1, 2, 3, 4].map(hit));
    const last = z.array(z.object({ seq: z.number() })).parse(first).at(-1)?.seq;
    expect(await ask(ctx, { ...asked, after: last })).toEqual([5, 6, 7].map(hit));
    expect(await ask(ctx, { ...asked, after: turns[7] })).toEqual([]);
  });

  it('counts only what was said toward the limit: a busy day of news lines and acks hides no line of yours', async () => {
    const { ctx, s } = chat();
    const news = (n: number, h: number): void => {
      for (let i = 0; i < n; i += 1) {
        s.line(`task #${String(i)} landed`, day(12, h), { turnId: `n${String(i)}`, kind: 'event' });
        s.answer(`n${String(i)}`, `→ implement #${String(i)}`, day(12, h));
      }
    };
    news(300, 9);
    const mine = s.line('ship it after lunch', day(12, 14));
    news(10, 16);
    expect(await ask(ctx, { from: '2026-10-12', to: '2026-10-12' })).toEqual([{ date: new Date(day(12, 14)).toISOString(), turn: mine, seq: mine, who: 'you', words: 'ship it after lunch' }]);
  });

  it('names the turn a steer or a late answer belongs to, after a newer turn started, and none for a row whose start is gone', async () => {
    const { ctx, s } = chat();
    const t3 = s.line('rename the queue', day(5), { turnId: 't3' });
    s.line('and the worker cap', day(5) + 1, { turnId: 't4' });
    const steer = s.steer('t3', 'call the queue "line" instead', day(5) + 2);
    const renamed = s.answer('t3', 'Renamed the queue to line.', day(5) + 3);
    const again = s.line('queue again, a new session', day(6), { turnId: 't3' });
    const pruned = s.answer('t9', 'the queue answer whose start was pruned', day(7));
    const found = await ask(ctx, { query: 'queue', limit: 50 });
    expect(found).toEqual([
      { date: new Date(day(5)).toISOString(), turn: t3, seq: t3, who: 'you', words: 'rename the queue' },
      { date: new Date(day(5) + 2).toISOString(), turn: t3, seq: steer, who: 'you', words: 'call the queue "line" instead' },
      { date: new Date(day(5) + 3).toISOString(), turn: t3, seq: renamed, who: 'briefy', words: 'Renamed the queue to line.' },
      { date: new Date(day(6)).toISOString(), turn: again, seq: again, who: 'you', words: 'queue again, a new session' },
      { date: new Date(day(7)).toISOString(), turn: null, seq: pruned, who: 'briefy', words: 'the queue answer whose start was pruned' },
    ]);
  });

  it('names who sent each line as its row does: the user only where it says so, and any other sender by name', async () => {
    const { ctx, s } = chat();
    const by = [{ typed: 'here' }, { typed: 'window' }, { from: 'briefy say' }, { from: 'an agent' }, { from: 'your phone' }, { from: 'a program' }, {}];
    by.forEach((sender, i) => {
      s.line(`line ${String(i)}`, day(5) + 2 * i, { turnId: `s${String(i)}`, by: sender });
      s.steer(`s${String(i)}`, `added to ${String(i)}`, day(5) + 2 * i + 1);
    });
    const who = z.array(z.object({ words: z.string(), who: z.string() })).parse(await ask(ctx, { limit: 50 }));
    expect(who.filter((l) => l.words.startsWith('line')).map((l) => l.who)).toEqual(['you', 'you', 'briefy say', 'an agent', 'your phone', 'a program', 'not known']);
    expect(who.filter((l) => l.words.startsWith('added')).map((l) => l.who)).toEqual(['you', ...by.slice(1).map(() => 'not known')]);
  });

  it('finds a word only Briefy said, as Briefy\'s, and a word said on both sides of a summary', async () => {
    const { ctx, s } = chat();
    const turn = s.line('what does the cache hold', day(3), { turnId: 't1' });
    const held = s.answer('t1', 'It holds the Zephyr manifests.', day(3) + 1);
    const before = s.line('the release notes say zephyr', day(4));
    s.mark('front.restarted', day(5), APP, { candidate: 'c', held: 150000, carried: 4 });
    const after = s.line('zephyr is gone now', day(6));
    const answer = { date: new Date(day(3) + 1).toISOString(), turn, seq: held, who: 'briefy', words: 'It holds the Zephyr manifests.' };
    expect(await ask(ctx, { query: 'manifests' })).toEqual([answer]);
    expect(await ask(ctx, { query: 'zephyr' })).toEqual([
      answer,
      { date: new Date(day(4)).toISOString(), turn: before, seq: before, who: 'you', words: 'the release notes say zephyr' },
      { date: new Date(day(6)).toISOString(), turn: after, seq: after, who: 'you', words: 'zephyr is gone now' },
    ]);
  });

  it('reads from alone as onward, to alone as up to its whole day, and a moment as itself through its millisecond', async () => {
    const { ctx, s } = chat();
    s.line('one', day(4));
    s.line('two', day(5));
    s.line('three', day(6));
    const words = async (input: Record<string, unknown>) => z.array(z.object({ words: z.string() })).parse(await ask(ctx, { limit: 50, ...input })).map((x) => x.words);
    expect(await words({ from: '2026-10-05' })).toEqual(['two', 'three']);
    expect(await words({ to: '2026-10-05' })).toEqual(['one', 'two']);
    expect(await words({ from: new Date(day(5)).toISOString(), to: new Date(day(5)).toISOString() })).toEqual(['two']);
    expect(await words({ from: new Date(day(5) + 1).toISOString() })).toEqual(['three']);
    expect(await words({ to: new Date(day(5) - 1).toISOString() })).toEqual(['one']);
  });

  it('answers a conversation asked with nothing to search by with the last things said, and refuses a date it cannot read', async () => {
    const ctx = toolCtx(APP);
    expect(await reg.call('recall', { in: 'conversation' }, ctx)).toEqual({ ok: true, value: [] });
    expect(await reg.call('recall', { in: 'conversation', query: 'x', from: 'last week' }, ctx)).toEqual({ ok: false, error: 'recall: not a date: last week' });
    expect(await reg.call('recall', {}, ctx)).toEqual({ ok: false, error: 'recall: memory is searched by words' });
  });

  // On a turn the chat takes by itself for the person, the store shows only their work, and no line names a task.
  // Read through it, recall found nothing and said so as an empty list, as if nothing had been said.
  it('says plainly that a turn nobody typed reads no conversation, rather than answering that nothing was said', async () => {
    const { ctx, s } = chat();
    s.answer('t0', 'the release waits for QA on Friday', day(3));
    const narrowed = { ...ctx, store: onlyWork(ctx.store, () => true) };
    expect(await reg.call('recall', { in: 'conversation', query: 'Friday' }, narrowed)).toEqual({ ok: false, error: 'recall: nobody typed this turn, so it reads only the work it is about and no conversation. The conversation can be searched on the user\'s next line.' });
    expect(JSON.stringify(await ask(ctx, { query: 'Friday' }))).toContain('the release waits for QA on Friday');
  });
});
