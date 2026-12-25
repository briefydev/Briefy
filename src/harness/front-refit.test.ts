// The chat settles on a model it can run (task row 109): off moves it to your plan, on brings back your pick, a list that
// grew moves nothing, and a new key over the chat's own opens it again on that key.
import { afterEach, describe, expect, it } from 'vitest';
import type { Candidate } from '../providers/index.js';
import { KEYS, keysChanged, useKeyRing } from '../providers/keys.js';
import { offlineCandidate } from '../providers/offline.js';
import { PLAN_CHAT_SETUP } from '../providers/logins.js';
import { holdSettings } from '../core/setting.js';
import type { Mover } from '../workers/sandbox-move.js';
import { exactFit, onSandboxed, refitOnKeys, refitTo, rekeyed, type Refit } from './front-refit.js';

const c = (id: string, quota: Candidate['quota'] = 'plan'): Candidate => ({ id, model: id.split(':')[1] ?? '', mark: '·', short: '', effort: 'none', cacheMinTokens: null, quota, priced: false, open: () => { throw new Error('not opened'); }, sealed: null });

const KEYED = c('openai-api:gpt-a', 'api');
const PLAN = c('codex-thread:gpt-b');
const [FIRST, SECOND] = KEYS;
if (FIRST === undefined || SECOND === undefined) throw new Error('two vendors take a key');
const ON_KEY = c(`${FIRST.family}:model-k`, 'api');
const OLD_KEY = 'sk-ant-api03-the-lapsed-one-0123456789';
const NEW_KEY = 'sk-ant-api03-pasted-just-now-0123456789';

/** The first vendor's key as the ring holds it — kept sealed, switched on, never the shell's own — for a test to change. */
const keptRing = (): Map<string, string> => {
  process.env[FIRST.env] = '';
  const ring = new Map([[FIRST.door, OLD_KEY]]);
  useKeyRing({ sealed: (door) => ring.get(door) ?? null, off: () => false, plan: () => false });
  return ring;
};

describe('the chat after a key change', () => {
  it('stays on your pick while it is offered', () => {
    expect(refitTo([KEYED, PLAN], KEYED.id, KEYED.id)).toBeNull();
  });

  it('moves off a key switched off, to what you can still run, and says why', () => {
    const fit = refitTo([PLAN], KEYED.id, KEYED.id);
    expect(fit?.to.id).toBe(PLAN.id);
    expect(fit?.reason).toContain(`${KEYED.id} is not offered now`);
  });

  it('goes back to your pick once the key is on again', () => {
    expect(refitTo([KEYED, PLAN], PLAN.id, KEYED.id)).toMatchObject({ to: { id: KEYED.id }, reason: 'your pick is offered again' });
  });

  it('is moved by nothing else: a list that grew is no reason to leave the model answering you', () => {
    expect(refitTo([KEYED, PLAN], PLAN.id, null)).toBeNull();
  });

  it('says no model is signed in where nothing is left, once', () => {
    expect(refitTo([], KEYED.id, KEYED.id)?.to.id).toBe(offlineCandidate().id);
    expect(refitTo([], offlineCandidate().id, KEYED.id)).toBeNull();
  });
});

describe('a new key over the one the chat runs on', () => {
  const was = new Map<string, string | null>([[FIRST.family, OLD_KEY], [SECOND.family, null]]);
  it('opens the chat again on the same model, now on the new key', () => {
    expect(rekeyed([ON_KEY, PLAN], ON_KEY.id, was, new Map([...was, [FIRST.family, NEW_KEY]]))).toEqual({ to: ON_KEY, reason: 'opened again on your new key' });
  });

  it('leaves a chat whose key did not change, or that runs on another key or a plan', () => {
    expect(rekeyed([ON_KEY], ON_KEY.id, was, new Map(was))).toBeNull();
    expect(rekeyed([ON_KEY, KEYED], ON_KEY.id, was, new Map([...was, [SECOND.family, 'sk-proj-new-0123456789abcdefgh']]))).toBeNull();
    expect(rekeyed([PLAN], PLAN.id, was, new Map([...was, [FIRST.family, NEW_KEY]]))).toBeNull();
  });

  const shell = process.env[FIRST.env];
  afterEach(() => {
    useKeyRing(null);
    process.env[FIRST.env] = shell ?? '';
  });

  it('is heard from the ring: the paste reopens the chat in its own order, on the same model', async () => {
    process.env[FIRST.env] = '';
    const sealed = new Map([[FIRST.door, OLD_KEY]]);
    useKeyRing({ sealed: (door) => sealed.get(door) ?? null, off: () => false, plan: () => false });
    const applied: Refit[] = [];
    const queue: Promise<void>[] = [];
    const stop = refitOnKeys({ available: () => [ON_KEY, PLAN], current: () => ON_KEY.id, preferred: () => ON_KEY.id, run: (work) => (queue.push(work()), Promise.resolve()), apply: (fit) => (applied.push(fit), Promise.resolve()) });
    sealed.set(FIRST.door, NEW_KEY);
    keysChanged();
    keysChanged();
    await Promise.all(queue);
    stop();
    expect(applied).toEqual([{ to: ON_KEY, reason: 'opened again on your new key' }]);
  });

  // A chat kept in Briefy (`/settings chat keep`) is the one a key change can move off the installed CLIs.
  it('shows a kept chat the plan setup guidance after the last key is removed', async () => {
    process.env[FIRST.env] = '';
    const ring = new Map([[FIRST.door, OLD_KEY]]), queue: Promise<void>[] = [];
    useKeyRing({ sealed: (door) => ring.get(door) ?? null, off: () => false, plan: () => false });
    const replies: string[] = [];
    const stop = refitOnKeys({
      available: () => [], current: () => ON_KEY.id, preferred: () => ON_KEY.id,
      setup: { planLogin: true, planChat: () => false }, keepChat: () => 'keep',
      run: (work) => { queue.push(work()); return Promise.resolve(); },
      apply: async (fit) => {
        const provider = fit.to.open();
        try {
          for await (const event of provider.stream({ model: fit.to.model, prefix: '', messages: [], tools: [], maxOutputTokens: 1, effort: 'none' })) {
            if (event.type === 'delta') replies.push(event.text);
          }
        } finally { await provider.close(); }
      },
    });
    try {
      ring.delete(FIRST.door);
      keysChanged();
      await Promise.all(queue);
      expect(replies).toEqual([PLAN_CHAT_SETUP]);
    } finally { stop(); }
  });

  it('reads the keep answer when queued key work runs', async () => {
    const ring = keptRing();
    let answer = 'move';
    const applied: Refit[] = [], queue: (() => Promise<void>)[] = [];
    const stop = refitOnKeys({
      available: () => [ON_KEY], current: () => ON_KEY.id, preferred: () => ON_KEY.id,
      keepChat: () => answer,
      run: (work) => { queue.push(work); return Promise.resolve(); },
      apply: (fit) => { applied.push(fit); return Promise.resolve(); },
    });
    try {
      for (const mode of ['move', 'keep']) {
        ring.set(FIRST.door, `${NEW_KEY}-${mode}`);
        keysChanged();
        answer = mode;
        for (const work of queue.splice(0)) await work();
      }
      // Beside the installed CLIs too (`move`): a key's row is offered there since 2026-11-27, and a chat on it holds
      // the key it opened with as every session does.
      expect(applied.map((fit) => [fit.to.id, fit.reason])).toEqual(Array(2).fill([ON_KEY.id, 'opened again on your new key']));
    } finally { stop(); }
  });

  // `/key off` says "every role on it is back on your plan", and `/key on` that they run on it again: the chat too, at
  // once, with no line typed — the bar said `api` over a key that was off until the next turn.
  it('beside the installed CLIs, a chat on a key’s row goes to that vendor’s installed CLI when the key goes off, and back when it is on', () => {
    process.env[FIRST.env] = '';
    const ring = new Map<string, string>();
    let off = true;
    useKeyRing({ sealed: (door) => ring.get(door) ?? null, off: () => off, plan: () => false });
    ring.set(FIRST.door, OLD_KEY);
    keysChanged();
    const cli = FIRST.plan.installed.family;
    const [own, same] = [c(`${cli}:cli`), c(`${cli}:${ON_KEY.model}`)];
    const keys = { was: new Map([[FIRST.family, OLD_KEY]]), now: new Map<string, string | null>([[FIRST.family, null]]) };
    expect(exactFit([own, same], { current: ON_KEY.id, saved: ON_KEY.id }, keys)).toMatchObject({ to: { id: same.id } });
    expect(exactFit([own], { current: ON_KEY.id, saved: ON_KEY.id }, keys)).toMatchObject({ to: { id: own.id } });
    expect(exactFit([own], { current: own.id, saved: ON_KEY.id }, keys)).toBeNull();
    off = false;
    keysChanged();
    const back = { was: keys.now, now: keys.was };
    expect(exactFit([own, ON_KEY], { current: own.id, saved: ON_KEY.id }, back)).toEqual({ to: ON_KEY, reason: 'your pick is offered again' });
    expect(exactFit([own, ON_KEY], { current: ON_KEY.id, saved: ON_KEY.id }, { was: back.now, now: back.now })).toBeNull();
    // Nothing this repo chose: nothing moves. Nor does a chat on a CLI this repo chose, when a key appears beside it.
    expect(exactFit([own, ON_KEY], { current: own.id, saved: null }, back)).toBeNull();
    expect(exactFit([PLAN, ON_KEY], { current: PLAN.id, saved: PLAN.id }, back)).toBeNull();
    // A key's row gone, and no installed CLI of its vendor here: it stays, and its next turn says so.
    off = true;
    keysChanged();
    expect(exactFit([PLAN], { current: ON_KEY.id, saved: ON_KEY.id }, keys)).toBeNull();
    // Forgotten just now — here before this change, gone after it — is your word too, as `/key forget` says. A key that
    // was never here is not: a shell started without its variable moves the chat onto no other login.
    off = false;
    ring.delete(FIRST.door);
    keysChanged();
    expect(exactFit([own], { current: ON_KEY.id, saved: ON_KEY.id }, keys)).toMatchObject({ to: { id: own.id } });
    expect(exactFit([own], { current: ON_KEY.id, saved: ON_KEY.id }, { was: keys.now, now: keys.now })).toBeNull();
  });
});

describe('the chat’s part of a move', () => {
  it('closes the user’s own session where it is set to the sandbox, and stops only an answer that sat there or is about to', async () => {
    const movers = new Set<Mover>(), did: string[] = [], at = { yours: false };
    const part = onSandboxed({ repo: '/work/app', movers }, { sits: () => at.yours, stop: () => { did.push('stop'); }, unseat: () => { did.push('unseat'); } });
    const moved = (): readonly string[] => { did.length = 0; for (const move of movers) move.open(); return [...did]; };
    at.yours = true;
    expect(moved(), 'the switch lets the chat run as the user').toEqual([]);
    holdSettings({ '': { ownWork: 'sandbox' } });
    expect(moved()).toEqual(['stop', 'unseat']);
    at.yours = false;
    expect(moved()).toEqual(['unseat']);
    for (const mine of [true, false]) expect(await part.sit({ mine }, () => Promise.resolve(moved()))).toEqual(mine ? ['stop', 'unseat'] : ['unseat']);
    expect(moved()).toEqual(['unseat']);
    part.off();
    expect(movers.size).toBe(0);
    holdSettings({});
  });
});
