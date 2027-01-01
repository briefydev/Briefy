import { describe, expect, it, vi } from 'vitest';
import { WITHDRAWN } from '../harness/ask.js';
import { notAnswered } from '../core/hello.js';
import { err, ok } from '../core/result.js';
import { STOPPED_BY_BRIEFY } from '../core/words.js';
import { pausedOutcome } from '../harness/legs.js';
import { seedStore } from '../memory/fixture.js';
import { resumeCarded } from './resume-card.js';
import { BY_YOU, type ResumeRefused, type ToolContext } from './types.js';

type Seeded = { readonly store: ReturnType<typeof seedStore>; readonly refused: ResumeRefused };
/** A task on a named agent and model, held as `patch` writes it, and the refusal the chat's resume met on it. */
const held = (patch: Parameters<Seeded['store']['updateTask']>[1]): Seeded => {
  const store = seedStore([]);
  const made = store.addTask('add the login route', 'implement');
  if (!made.ok) throw made.error;
  const id = made.value;
  expect(store.updateTask(id, { state: 'paused', adapter: 'worker-cli', model: 'big-model', ...patch }).ok).toBe(true);
  return { store, refused: { act: 'resume', id, revision: { stop: 1, hold: 0 }, said: `#${id} was stopped by the user; /resume ${id} carries it on` } };
};
/** The event a stop or a pause wrote, at `at`. */
const wrote = (s: Seeded, e: { readonly type: 'task.alert'; readonly kind: 'kill'; readonly detail: string } | { readonly type: 'task.paused'; readonly why: string; readonly lift: string }, at: number): void => {
  expect(s.store.appendEvent({ ...e, taskId: s.refused.id, seq: s.store.lastSeq() + 1, at, repo: '' }).ok).toBe(true);
};
const BOARD = 'stopped from the board';
/** A task the user stopped from the board. */
const stopped = (): Seeded => held({ stopRevision: 1, stopReason: BOARD });
const answering = (answer: string) => vi.fn<ToolContext['ask']>(() => Promise.resolve(answer));
const carded = async (s: Seeded): Promise<string | undefined> => {
  const ask = answering('n');
  await resumeCarded({ ask, store: s.store, untyped: false })(s.refused, () => Promise.resolve(ok('resumed')), { text: '' });
  return ask.mock.calls[0]?.[0];
};
const FIRST = Date.UTC(2026, 11, 1, 9, 0), SECOND = Date.UTC(2026, 11, 2, 17, 30);
const at = (ms: number): string => new Date(ms).toLocaleString();

describe('the card for a resume the user holds', () => {
  it('says whose stop it was, why, what starts on what, that it spends the plan, and the chat’s words as the chat’s', async () => {
    const { store, refused } = stopped(), ask = answering('n');
    await resumeCarded({ ask, store, untyped: false })(refused, () => Promise.resolve(ok('resumed')), { text: 'the route is settled now', by: 'briefy' });
    const [text, options] = ask.mock.calls[0] ?? [];
    expect(options).toEqual(['y', 'n']);
    expect(text).toBe(`Carry on #${refused.id} “add the login route”? It was stopped by you from the board. The chat asks to resume it on worker-cli · big-model, which spends your plan. With the chat’s words: “the route is settled now”.`);
    await resumeCarded({ ask, store, untyped: false })(refused, () => Promise.resolve(ok('resumed')), { text: 'the route is settled now' });
    expect(ask.mock.calls[1]?.[0]).toContain('With your words: “the route is settled now”.');
  });

  // Events come oldest first: the card's time is the newest stop's, never the first one's.
  it('says the time of the newest stop, and whose stop it was from the stop’s own reason', async () => {
    const yours = stopped();
    wrote(yours, { type: 'task.alert', kind: 'kill', detail: BOARD }, FIRST);
    wrote(yours, { type: 'task.alert', kind: 'kill', detail: 'stopped with /kill' }, SECOND);
    expect(await carded(yours)).toContain(`It was stopped by you from the board at ${at(SECOND)}. The chat asks`);
    const briefys = held({ stopRevision: 1, stopReason: `${STOPPED_BY_BRIEFY}: its work landed without it` });
    wrote(briefys, { type: 'task.alert', kind: 'kill', detail: `${STOPPED_BY_BRIEFY}: its work landed without it` }, FIRST);
    expect(await carded(briefys)).toContain(`It was stopped by Briefy — its work landed without it at ${at(FIRST)}. The chat asks`);
  });

  // The pause's own words ("paused by you; /resume to continue") say nothing the card does not: no reason is added.
  it('says the user’s pause and its time, and adds no reason to it', async () => {
    const paused = held({ summary: pausedOutcome(BY_YOU), heldBy: 'user' });
    wrote(paused, { type: 'task.paused', why: 'for an update', lift: `/resume ${paused.refused.id}` }, FIRST);
    wrote(paused, { type: 'task.paused', why: BY_YOU, lift: `/resume ${paused.refused.id}` }, SECOND);
    expect(await carded(paused)).toContain(`It was paused by you at ${at(SECOND)}. The chat asks`);
  });

  // Its worker has not reached the pause yet: the user's earlier pause event is not this one's time.
  it('says no time for a pause its running row has not reached', async () => {
    const running = held({ heldBy: 'user' });
    wrote(running, { type: 'task.paused', why: BY_YOU, lift: `/resume ${running.refused.id}` }, FIRST);
    expect(running.store.updateTask(running.refused.id, { state: 'queued', heldBy: '' }).ok && running.store.updateTask(running.refused.id, { state: 'running' }).ok).toBe(true);
    expect(running.store.updateTask(running.refused.id, { heldBy: 'user' }).ok).toBe(true);
    expect(await carded(running)).toContain('It was paused by you. The chat asks');
  });

  it('resumes on yes with exactly the stop and pause the card asked about, and says what the resume said', async () => {
    const { store, refused } = stopped(), yes = vi.fn(() => Promise.resolve(ok(`task #${refused.id} resumes from its last checkpoint`)));
    expect(await resumeCarded({ ask: answering('y'), store, untyped: false })(refused, yes, { text: '' })).toEqual(ok(`task #${refused.id} resumes from its last checkpoint`));
    expect(yes.mock.calls).toEqual([[{ stop: 1, hold: 0 }]]);
    // A yes that meets a newer hold is told in the resume's own words, never as a card again.
    const again = vi.fn(() => Promise.resolve(err(`#${refused.id} was paused or stopped again since that card; /resume ${refused.id} carries it on`)));
    expect(await resumeCarded({ ask: answering('y'), store, untyped: false })(refused, again, { text: '' })).toEqual(err(`#${refused.id} was paused or stopped again since that card; /resume ${refused.id} carries it on`));
  });

  it.each([['n', 'denied by user: resume'], [WITHDRAWN, 'not allowed: resume']])('lifts nothing when the card closes with %s', async (answer, why) => {
    const { store, refused } = stopped(), yes = vi.fn(() => Promise.resolve(ok('resumed')));
    const said = await resumeCarded({ ask: answering(answer), store, untyped: false })(refused, yes, { text: '' });
    expect([said.ok ? '' : said.error.startsWith(`${refused.said} · ${why}`), yes.mock.calls.length]).toEqual([true, 0]);
  });

  // Answered where the same answerer's typed `/resume` would lift: the card adds no rule of its own to the chat's.
  it('is answered by the phone that typed the line, and never by a child of the chat', async () => {
    const { store, refused } = stopped(), ask = answering('n');
    await resumeCarded({ ask, store, untyped: false })(refused, () => Promise.resolve(ok('resumed')), { text: '' });
    const card = ask.mock.calls[0]?.[2];
    expect([notAnswered('program', card, 'phone-key'), notAnswered('program', { ...card, here: true }, 'phone-key'), notAnswered('child', card) === null]).toEqual([null, null, false]);
  });

  // A no stands for the counts it answered, on every chat of the store, until the user types or the hold changes.
  it('keeps a real no for its counts on turns nobody typed, and asks again when the user types or pauses anew', async () => {
    const s = stopped(), yes = vi.fn(() => Promise.resolve(ok('resumed')));
    const ask = (answer: string, turn: { readonly untyped: boolean }) => { const asked = answering(answer); return { asked, card: resumeCarded({ ask: asked, store: s.store, ...turn }) }; };
    const no = ask('n', { untyped: true });
    await no.card(s.refused, yes, { text: '' });
    const again = ask('y', { untyped: true });
    expect(await again.card(s.refused, yes, { text: '' })).toEqual(err(`#${s.refused.id}: the user said no to this on its card; /resume ${s.refused.id} carries it on`));
    expect([again.asked.mock.calls.length, yes.mock.calls.length]).toEqual([0, 0]);
    const typed = ask('n', { untyped: false });
    await typed.card(s.refused, yes, { text: '' });
    const paused = ask('n', { untyped: true });
    await paused.card({ ...s.refused, revision: { stop: 1, hold: 1 } }, yes, { text: '' });
    expect([typed.asked.mock.calls.length, paused.asked.mock.calls.length]).toEqual([1, 1]);
  });

  it('keeps no answer from a card that closed by itself', async () => {
    const s = stopped(), yes = vi.fn(() => Promise.resolve(ok('resumed')));
    await resumeCarded({ ask: answering(WITHDRAWN), store: s.store, untyped: true })(s.refused, yes, { text: '' });
    const after = answering('n');
    await resumeCarded({ ask: after, store: s.store, untyped: true })(s.refused, yes, { text: '' });
    expect(after.mock.calls.length).toBe(1);
  });

  it('asks nothing about a task that is gone', async () => {
    const store = seedStore([]), ask = answering('y'), yes = vi.fn(() => Promise.resolve(ok('resumed')));
    const refused: ResumeRefused = { act: 'resume', id: '404', revision: { stop: 0, hold: 1 }, said: '#404 was paused by the user; /resume 404 carries it on' };
    expect(await resumeCarded({ ask, store, untyped: false })(refused, yes, { text: '' })).toEqual(err(refused.said));
    expect([ask.mock.calls.length, yes.mock.calls.length]).toEqual([0, 0]);
  });
});
