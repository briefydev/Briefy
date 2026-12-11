import { afterEach, describe, expect, it } from 'vitest';
import { asStamped, createBus, type Stamped } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { cancellationSignal, createCancellation } from '../core/abort.js';
import { localDate } from '../core/time.js';
import { openStore } from '../memory/store.js';
import type { Candidate } from '../providers/index.js';
import { KEYS } from '../providers/keys.js';
import { planOut, plansBack, SPENT_PLAN, SPENT_SPEC } from '../providers/openai-fixture.js';
import { planSpent } from '../providers/plan-limits.js';
import { EMPTY_USAGE, lastUserContent, type ChatMessage, type Provider, type StreamEvent } from '../providers/types.js';
import { tools } from '../tools/index.js';
import { askingPermits, createDispatcher } from './dispatch.js';
import { FRONT } from '../core/budgets.js';
import { managedDoor, modelTurn, readied, resumed, settled, type Session, type Turn } from './front-session.js';
import type { SuggestMode } from './suggest-mode.js';
import { noTasks } from './fixture.js';
import { spokenAnswer } from './front-wake.js';
import { ledgerSaid } from './ledger-owner.js';
import { notedDecision } from './turn-fixture.js';

const LAPSED = 'Failed to authenticate: OAuth session expired and could not be refreshed';
const TURN: Turn = { turnId: 't1', kind: 'chat', input: 'hi', signal: new AbortController().signal };
const captureCancellation = (signals: AbortSignal[]): void => {
  const signal = cancellationSignal();
  if (signal === undefined) throw new Error('call is missing its cancellation scope');
  signals.push(signal);
};

describe('managed call cancellation', () => {
  it('does not admit a call whose connection is already stopped', async () => {
    let calls = 0;
    const dispatch = managedDoor({ call: () => { calls += 1; return Promise.resolve(ok('ran')); } }, () => false);
    const stop = new AbortController();
    stop.abort();
    expect(await dispatch('browser', {}, stop.signal)).toEqual(err('tool call cancelled'));
    expect(calls).toBe(0);
  });

  it('detaches completed calls and keeps the next call’s cancellation separate', async () => {
    const signals: AbortSignal[] = [];
    const secondDone = Promise.withResolvers<undefined>();
    const dispatch = managedDoor({ call: async (_callId, name) => {
      captureCancellation(signals);
      if (name === 'second') await secondDone.promise;
      return ok(name);
    } }, () => false);
    const firstStop = new AbortController(), secondStop = new AbortController();
    expect(await dispatch('first', {}, firstStop.signal)).toEqual(ok('first'));
    const second = dispatch('second', {}, secondStop.signal);
    firstStop.abort();
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
    secondStop.abort();
    expect(signals.map((signal) => signal.aborted)).toEqual([false, true]);
    secondDone.resolve(undefined);
    await second;
    expect(cancellationSignal()).toBeUndefined();
  });

  // An installed CLI's own calls filed with no request, so each task it filed was a root outside the request's budget.
  it('carries the turn’s request into every call, with a stop of its own or not', async () => {
    const parents: unknown[] = [];
    const request = { repo: '/a', ref: 'r1', at: 1, origin: 'front' as const };
    let now: typeof request | undefined = request;
    const dispatch = managedDoor({ call: (_callId, _name, _input, parent) => { parents.push(parent); return Promise.resolve(ok('ran')); } }, () => false, () => now);
    await dispatch('delegate', {});
    await dispatch('delegate', {}, new AbortController().signal);
    now = undefined;
    await dispatch('delegate', {});
    expect(parents).toEqual([request, request, undefined]);
  });

  it('preserves the enclosing cancellation when a call has its own connection', async () => {
    const parent = createCancellation(), stop = new AbortController();
    const done = Promise.withResolvers<undefined>();
    const signals: AbortSignal[] = [];
    const dispatch = managedDoor({ call: async () => {
      captureCancellation(signals);
      await done.promise;
      return ok('finished');
    } }, () => false);
    const pending = parent.enter(() => dispatch('browser', {}, stop.signal));
    parent.stop();
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(stop.signal.aborted).toBe(false);
    done.resolve(undefined);
    await pending;
  });
});

const provider = (events: readonly StreamEvent[]): Provider => ({
  id: 'openai',
  toolMode: 'none',
  keepsHistory: false,
  // eslint-disable-next-line @typescript-eslint/require-await
  stream: async function* stream() {
    yield* events;
  },
  close: () => Promise.resolve(),
});
const failing = (): Provider => provider([{ type: 'error', message: LAPSED }]);
const answering = (text: string): Provider => provider([{ type: 'delta', text }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }]);
const candidate = (id: string, open: () => Provider): Candidate => ({ id, model: id.split(':')[1] ?? id, mark: '·', short: id.split(':')[1] ?? id, effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, open, sealed: open });

const memory = (): Session['o']['store'] => {
  const store = openStore(':memory:');
  if (!store.ok) throw store.error;
  return store.value;
};

/** A session on `first`, with a bus to read what it says. */
const session = (first: Candidate, tasks: Session['o']['tasks'] = noTasks): { readonly s: Session; readonly seen: Stamped[] } => {
  const seen: Stamped[] = [];
  const bus = createBus();
  bus.subscribe((e) => seen.push(e));
  const registry = tools();
  const dispatcher = createDispatcher({
    registry,
    bus,
    permits: askingPermits,
    context: () => {
      throw new Error('no tool runs in this test');
    },
  });
  return { s: { o: { bus, store: memory(), registry, tasks, cwd: '', repo: '' }, candidate: first, provider: first.open(), prefix: '', specs: [], dispatcher, history: [], recent: [], carry: null }, seen };
};

const lapsed = { attempted: ok(err(LAPSED)), cancelled: false };
const reasons = (seen: readonly Stamped[]): string[] => seen.flatMap((e) => (e.type === 'front.selected' ? [e.reason] : []));
const said = (seen: readonly Stamped[]): string => seen.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])).join('');

it('keeps the native profile refusal on its one native fix card, without reopening or offering another login', async () => {
  let opened = 0;
  const native = candidate('codex-native-thread:model-a', () => { opened += 1; return failing(); });
  const { s, seen } = session(native);
  const result = await settled(s, [native, candidate('plan-b:model-b', () => answering('other login'))], TURN, { attempted: ok(err(LAPSED)), cancelled: false });
  expect(result).toEqual(err(LAPSED));
  expect(opened).toBe(1);
  expect(seen.some((e) => e.type === 'login.lapsed' || e.type === 'front.selected')).toBe(false);
  s.o.store.close();
});

describe('a turn that failed on its login', () => {
  it('is answered by a fresh session on the same login when that is all it took', async () => {
    let opened = 0;
    const plan = candidate('plan-a:model-a', () => (opened++ === 0 ? failing() : answering('hello')));
    const { s, seen } = session(plan);
    const r = await settled(s, [plan], TURN, lapsed);
    expect(r.ok && r.value.text).toBe('hello');
    expect(reasons(seen)).toEqual(['reopened after a failed login']);
    // Quietly: a first failure on a CLI never signed in read "the login had lapsed" (outside test, 2026-12-11).
    expect(said(seen)).not.toContain('lapsed');
    expect(s.candidate.id).toBe('plan-a:model-a');
  });

  it('draws the choice as a card when the same login fails twice, and moves nothing on its own', async () => {
    const plan = candidate('plan-a:model-a', failing);
    const other = candidate('plan-b:model-b', () => answering('from the other login'));
    const { s, seen } = session(plan);
    const r = await settled(s, [plan, other], TURN, lapsed);
    expect(!r.ok && r.error).toContain('model-a is not signed in');
    // The developer chooses: sign in here with the vendor's own command, or answer on the other login.
    const card = seen.find((e) => e.type === 'login.lapsed');
    expect(card).toMatchObject({ candidate: 'plan-a:model-a', model: 'model-a', alternative: { id: 'plan-b:model-b', model: 'model-b' } });
    expect(reasons(seen)).toEqual(['reopened after a failed login']);
    expect(s.candidate.id).toBe('plan-a:model-a');
  });

  it('calls an installed CLI on its own default by the CLI\'s name, never `default`: on the card and as the other login', async () => {
    // Such a row's model is the word `default`; what names it is the front of its row (`<CLI> · installed CLI`).
    const cli = (id: string, name: string, open: () => Provider): Candidate => ({ ...candidate(id, open), model: 'default', short: `${name} · installed CLI` });
    const [mine, other] = [cli('cli-a:cli', 'First CLI', failing), cli('cli-b:cli', 'Second CLI', () => answering('hello'))];
    const { s, seen } = session(mine);
    const r = await settled(s, [mine, other], TURN, lapsed);
    expect(!r.ok && r.error).toContain('First CLI is not signed in');
    expect(seen.find((e) => e.type === 'login.lapsed')).toMatchObject({ candidate: 'cli-a:cli', model: 'First CLI', alternative: { id: 'cli-b:cli', model: 'Second CLI' } });
  });

  it('offers no alternative when every other model shares the lapsed login', async () => {
    const plan = candidate('plan-a:model-a', failing);
    // A second model on the same login shares its failure: it is not another way in.
    const sibling = candidate('plan-a:model-c', failing);
    const { s, seen } = session(plan);
    const r = await settled(s, [plan, sibling], TURN, lapsed);
    expect(r.ok).toBe(false);
    expect(seen.find((e) => e.type === 'login.lapsed')).toMatchObject({ alternative: null, signIn: null });
    expect(s.candidate.id).toBe('plan-a:model-a');
  });

  // 2026-11-27: a key's models stand beside the installed CLIs and rank first, so the card offered one as "the other
  // login" to a chat on a plan — the same model's name, and nothing saying it bills the key.
  it('never offers a model on your key in place of a plan beside the installed CLIs', async () => {
    const plan = candidate('plan-a:model-a', failing);
    const keyed: Candidate = { ...candidate(`${KEYS[0]?.family ?? ''}:model-k`, () => answering('on the key')), quota: 'api' };
    const other = candidate('plan-b:model-b', () => answering('from the other login'));
    const offered = async (rows: readonly Candidate[], o: { readonly ownCalls: boolean }): Promise<unknown> => {
      const { s, seen } = session(plan, { ...noTasks, ownCalls: () => o.ownCalls });
      await settled(s, rows, TURN, lapsed);
      return seen.flatMap((e) => (e.type === 'login.lapsed' ? [e.alternative?.id ?? null] : []));
    };
    expect([await offered([plan, keyed], { ownCalls: true }), await offered([plan, keyed, other], { ownCalls: true })]).toEqual([[null], [other.id]]);
    // With own calls off the card is as it was.
    expect(await offered([plan, keyed], { ownCalls: false })).toEqual([keyed.id]);
  });

  it('says a key of yours was refused, at once: a fresh session would send the same key (2026-10-14)', async () => {
    let opened = 0;
    const keyed = candidate(`${KEYS[0]?.family ?? ''}:model-k`, () => (opened++, failing()));
    const other = candidate('plan-b:model-b', () => answering('from the plan'));
    const { s, seen } = session(keyed);
    const r = await settled(s, [keyed, other], TURN, lapsed);
    expect(!r.ok && r.error).toContain(`${KEYS[0]?.name ?? ''} was refused`);
    expect(seen.find((e) => e.type === 'login.lapsed')).toMatchObject({ candidate: keyed.id, key: { name: KEYS[0]?.name, word: KEYS[0]?.words[0] }, alternative: { id: 'plan-b:model-b' } });
    expect([opened, reasons(seen), said(seen)]).toEqual([1, [], '']);
  });

  it('leaves every other failure alone', async () => {
    const plan = candidate('plan-a:model-a', failing);
    const { s, seen } = session(plan);
    const r = await settled(s, [plan], TURN, { attempted: ok(err('rate limited')), cancelled: false });
    expect(!r.ok && r.error).toBe('rate limited');
    expect(reasons(seen)).toEqual([]);
    // An interrupted turn is not a failed login, whatever the provider said on the way out.
    const stopped = await settled(s, [plan], TURN, { attempted: ok(err(LAPSED)), cancelled: true });
    expect(!stopped.ok && stopped.error).toBe(LAPSED);
  });

  // S128: on a plan limit the chat retried every ~20 s (~20 times, turn.error + login.lapsed) instead of waiting on the
  // limit card the owner answered "Wait". Wait on the card; one retry when it says so.
  it('is the limit, not the login, while its plan is shut: no fresh session tries it, no sign-in card', async () => {
    let opened = 0;
    const plan = candidate('plan-a:model-a', () => (opened++, failing()));
    const { s, seen } = session(plan);
    const r = await settled(s, [plan], TURN, { ...lapsed, held: true });
    expect(!r.ok && r.error).toBe(LAPSED);
    expect([opened, reasons(seen), seen.filter((e) => e.type === 'login.lapsed')]).toEqual([1, [], []]);
  });
});

// S206: a ChatGPT connection's sharing limit said "use an API key instead", and was read as a lapsed login.
describe('a turn on a plan whose usage is spent', () => {
  afterEach(plansBack);
  const SENTENCE = 'ChatGPT plan: subscription sharing limit reached';
  /** A session on the spent plan, its limit heard with `resetsAt`, counting what is put to it. */
  const spentOn = (resetsAt: number | null = null): ReturnType<typeof session> & { readonly c: Candidate; readonly streamed: () => number } => {
    let n = 0;
    const counted = (): Provider => ({ ...answering('back'), stream: (req, o) => { n += 1; return answering('back').stream(req, o); } });
    const c = candidate(`${SPENT_SPEC.plan.family}:m1`, counted);
    planOut(resetsAt);
    return { ...session(c), c, streamed: () => n };
  };

  it('is never a lapsed login: no fresh session, no reopened line, no sign-in card', async () => {
    let opened = 0;
    const plan = candidate(`${SPENT_SPEC.plan.family}:m1`, () => (opened++, failing()));
    const { s, seen } = session(plan);
    const r = await settled(s, [plan], TURN, { attempted: ok(err(SPENT_PLAN)), cancelled: false });
    expect(!r.ok && r.error).toBe(SPENT_PLAN);
    expect([opened, reasons(seen), said(seen)]).toEqual([1, [], '']);
    expect(seen.some((e) => e.type === 'login.lapsed')).toBe(false);
  });

  it('waits while the limit is held: told in the one sentence, never put to the plan, never recovered', async () => {
    const { c, streamed, s, seen } = spentOn();
    const r = await modelTurn(s, TURN);
    expect(!r.ok && r.error).toContain(SENTENCE);
    expect(streamed()).toBe(0);
    expect(seen.map((e) => e.type)).toEqual(['turn.started', 'turn.error']);
    expect(seen.flatMap((e) => (e.type === 'turn.error' ? [e.message] : []))).toEqual([!r.ok && r.error]);
    const after = await settled(s, [c], TURN, { attempted: ok(r), cancelled: false });
    expect(!after.ok && after.error).toContain(SENTENCE);
    expect([reasons(seen), seen.some((e) => e.type === 'login.lapsed')]).toEqual([[], false]);
  });

  it('shows the news unanswered while held, rather than a sentence per piece of news', async () => {
    const { streamed, s, seen } = spentOn();
    await modelTurn(s, event(1));
    expect([streamed(), seen.map((e) => e.type)]).toEqual([0, ['turn.started', 'turn.done']]);
  });

  it('is put to the plan again past its reset, and the limit is cleared on its answer', async () => {
    const { streamed, s } = spentOn(Date.now() - 1000);
    const r = await modelTurn(s, TURN);
    expect(r.ok && r.value.text).toBe('back');
    expect([streamed(), planSpent(SPENT_SPEC.plan.adapter)]).toEqual([1, null]);
  });
});

/** A path that keeps its own thread, as a vendor session does: every turn is billed the whole thread so far, and
 *  each `open()` is a thread of its own. A token is four characters. */
const tokens = (text: string): number => Math.ceil(text.length / 4);
const threaded = (reply: string, sent: string[] = []): Provider => {
  let held = 0;
  return {
    id: 'codex-thread',
    toolMode: 'none',
    keepsHistory: true,
    heldTokens: (u) => u.input + u.output,
    // eslint-disable-next-line @typescript-eslint/require-await
    stream: async function* stream(req) {
      const content = lastUserContent(req.messages);
      sent.push(content);
      held += tokens(content);
      const input = held;
      held += tokens(reply);
      yield { type: 'delta', text: reply };
      yield { type: 'done', usage: { ...EMPTY_USAGE, input, output: tokens(reply) }, finish: 'stop', providerTtftMs: 0 };
    },
    close: () => Promise.resolve(),
  };
};
const event = (n: number): Turn => ({ turnId: `e${String(n)}`, kind: 'event', input: `event: review of #${String(n)}: no must-fix — /report ${String(n)} has the details`, signal: new AbortController().signal, settle: spokenAnswer });
const typed = (input: string): Turn => ({ turnId: 't', kind: 'chat', input, signal: new AbortController().signal });
const inputOf = async (s: Session, t: Turn): Promise<number> => {
  const r = await modelTurn(s, t);
  return r.ok ? r.value.usage.input : -1;
};

// T67 row 1: on one family the front answered the news with the bare text `merge 3` — never the front's words.
describe('an answer to the news', () => {
  it('is shown as a command by Briefy when it is too short to be a sentence, and as written otherwise', async () => {
    expect(spokenAnswer('merge 3')).toBe('→ merge 3');
    expect(spokenAnswer(' drop 6\n')).toBe('→ drop 6');
    expect(spokenAnswer('Review of #3 found no must-fix — `/merge 3` lands it.')).toBe('Review of #3 found no must-fix — `/merge 3` lands it.');
    expect(spokenAnswer('')).toBe('');
    const { s, seen } = session(candidate('plan-a:model-a', () => threaded('merge 3')));
    await modelTurn(s, event(3));
    // Held and said once: the bare words never reach the screen on their own.
    expect(seen.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : []))).toEqual(['→ merge 3']);
  });
});

// T67 row 2: every event turn re-sent the whole thread — ~18k input for a 7-token answer, growing each time.
describe('an event turn', () => {
  it('costs a bounded input: ten of them, between typed turns, read the same', async () => {
    const plan = candidate('plan-a:model-a', () => threaded('Review of #1 found no must-fix; /merge 1 lands it.'));
    const { s } = session(plan);
    const events: number[] = [];
    const chats: number[] = [];
    for (let n = 1; n <= 10; n += 1) {
      chats.push(await inputOf(s, typed(`question ${String(n)}`)));
      events.push(await inputOf(s, event(n)));
    }
    expect(Math.max(...events) - Math.min(...events)).toBeLessThanOrEqual(1);
    // …and never grew the thread the developer talks on: each typed turn adds only its own two sides.
    const steps = chats.slice(1).map((n, i) => n - (chats[i] ?? 0));
    expect(Math.max(...steps)).toBeLessThan(40);
  });
});

// T67 row 3: nothing on Briefy's side ever trimmed a thread the vendor keeps.
describe('the front\'s thread', () => {
  it('is checkpointed and restarted past its share of the window, with its newest turns carried', async () => {
    const sent: string[] = [];
    const plan = candidate('plan-a:model-a', () => threaded('noted', sent));
    const { s, seen } = session(plan);
    const big = 'x'.repeat(FRONT.threadTokens * 2);
    for (let n = 1; n <= 2; n += 1) await modelTurn(s, typed(`${String(n)} ${big}`));
    const restarted = seen.find((e) => e.type === 'front.restarted');
    // Each turn is twice the carry's budget: the newest is cut to it, and the one before goes.
    expect(restarted).toMatchObject({ candidate: 'plan-a:model-a', carried: 1 });
    expect(seen.filter((e) => e.type === 'front.restarted')).toHaveLength(1);
    const next = await inputOf(s, typed('and now?'));
    // The fresh thread opens with the recap, fitted to its budget, and the line — not with what it replaced.
    expect(sent.at(-1)).toMatch(/^This conversation was restarted[\s\S]*- asked: 2 x{10}[\s\S]*and now\?$/u);
    expect(sent.at(-1)).not.toContain('- asked: 1 ');
    expect(next).toBeLessThan(FRONT.threadTokens / 10);
    const held = seen.flatMap((e) => (e.type === 'turn.done' && e.held !== undefined ? [e.held] : []));
    expect(held.at(-1)).toBe(next + tokens('noted'));
  });

  // Task row 95: five tool rounds on a 31k thread summed to 171,871 and the thread was restarted, everything it had
  // read gone with it. The size is the last request's, as the vendor measured it.
  it('is kept while its own size is small, however much the turn summed', async () => {
    const roomy: Provider = {
      ...threaded('read five files'),
      // eslint-disable-next-line @typescript-eslint/require-await
      stream: async function* stream() {
        yield* [{ type: 'delta', text: 'read five files' }, { type: 'done', usage: { ...EMPTY_USAGE, input: FRONT.threadTokens * 2 }, finish: 'stop', providerTtftMs: 0, reading: { context: 31_129, window: 1_000_000, model: 'model-a' } }] satisfies StreamEvent[];
      },
    };
    const { s, seen } = session(candidate('plan-a:model-a', () => roomy));
    await modelTurn(s, typed('read my notes'));
    expect(seen.filter((e) => e.type === 'front.restarted')).toHaveLength(0);
    expect(seen.find((e) => e.type === 'turn.done')).toMatchObject({ held: 31_129, window: 1_000_000, contextPolicy: { kind: 'checkpoint', limit: FRONT.threadTokens } });
  });

  it('carries the old thread\'s own account of itself, asked before it closed', async () => {
    const sent: string[] = [];
    const { s } = session(candidate('plan-a:model-a', () => threaded('the draft is in notes.md:732', sent)));
    await modelTurn(s, typed(`1 ${'x'.repeat(FRONT.threadTokens * 4)}`));
    expect(sent.at(-1)).toMatch(/^This conversation restarts now/u);
    await modelTurn(s, typed('and now?'));
    expect(sent.at(-1)).toMatch(/^This conversation was restarted to keep it short\.\nWhat it held, in its own words:\nthe draft is in notes\.md:732\nIts newest turns/u);
  });
});

/** A kept thread that says it holds `size.now` tokens after each turn: past `FRONT.threadTokens`, it restarts. */
const sized = (sent: string[], size: { now: number }): Provider => ({
  ...threaded('noted', sent),
  // eslint-disable-next-line @typescript-eslint/require-await
  stream: async function* stream(req) {
    sent.push(lastUserContent(req.messages));
    yield* [{ type: 'delta', text: 'noted' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0, reading: { context: size.now, window: 1_000_000, model: 'model-a' } }] satisfies StreamEvent[];
  },
});

/** The first message the fresh thread is sent, on a turn that does not restart it again. */
const nextOpening = async (s: Session, sent: readonly string[], size: { now: number }): Promise<string> => {
  size.now = 10;
  await modelTurn(s, typed('and now?'));
  return sent.at(-1) ?? '';
};

// Part B of the owner's 2026-10-17 goal: the restart kept 6 turns cut to 300 characters a side and nothing else.
describe('a restarted thread', () => {
  const noted = (seq: number, kind: 'decision' | 'fact' | 'commitment', words: string, at = seq): Stamped => asStamped({ type: 'ledger.noted', kind, words, about: '', turn: 1, from: 'chat', ref: '' }, { seq, at });
  /** A session whose next turn says its thread is full, so it restarts after it; `sent` is what each turn sent. */
  const restarting = (): { readonly s: Session; readonly seen: Stamped[]; readonly sent: string[]; readonly size: { now: number } } => {
    const sent: string[] = [];
    const size = { now: FRONT.threadTokens };
    return { ...session(candidate('plan-a:model-a', () => sized(sent, size))), sent, size };
  };

  it('is handed the whole open ledger and the newest turn whole, and says what it carried', async () => {
    const { s, seen, sent, size } = restarting();
    [noted(1, 'decision', 'ship the parser on Friday'), noted(2, 'fact', 'the CI runs on Linux only'), noted(3, 'commitment', 'I will write the release notes'), noted(4, 'decision', 'use tabs'), asStamped({ type: 'ledger.marked', item: 4, status: 'done', by: null }, { seq: 5 })].forEach((e) => s.o.store.appendEvent(e));
    const long = `${'the parser lives in src/parse.ts and reads every file once; '.repeat(8)}END`;
    await modelTurn(s, typed(long));
    expect(seen.find((e) => e.type === 'front.restarted')).toMatchObject({ carried: 1, decisions: 1, facts: 1, asks: 1 });
    const opening = await nextOpening(s, sent, size);
    expect(opening).toContain(`- asked: ${long}\n`);
    expect(opening).toContain(`- decision, ${localDate(1)}: ship the parser on Friday\n- fact, ${localDate(2)}: the CI runs on Linux only\n- you said you would, ${localDate(3)}: I will write the release notes\n`);
    expect(opening).not.toContain('use tabs');
  });

  // E170: a thread asked about a decision after a restart had its words and nothing else — no day, and nothing to say
  // that the one it replaced no longer stands.
  it('carries the day each item was said, and what a decision took the place of', async () => {
    const { s, sent, size } = restarting();
    const day = (n: number): number => new Date(2026, 9, n, 12).getTime();
    [
      noted(1, 'decision', 'use sqlite', day(3)),
      noted(2, 'decision', 'use postgres', day(9)),
      asStamped({ type: 'ledger.marked', item: 1, status: 'superseded', by: 2 }, { seq: 3, at: day(9) }),
    ].forEach((e) => s.o.store.appendEvent(e));
    await modelTurn(s, typed('which database?'));
    const opening = await nextOpening(s, sent, size);
    expect(opening).toContain('\n- decision, 2026-10-09: use postgres (supersedes, from 2026-10-03: use sqlite)\n');
    expect(opening).not.toMatch(/^- decision, 2026-10-03/mu);
  });

  it('keeps the newest turns inside its budget, newest first, and drops the oldest', async () => {
    const sent: string[] = [];
    const size = { now: 10 };
    const { s, seen } = session(candidate('plan-a:model-a', () => sized(sent, size)));
    const part = 'y'.repeat(FRONT.carryTokens * 4 * 0.6);
    await modelTurn(s, typed(`oldest ${part}`));
    await modelTurn(s, typed(`middle ${part}`));
    size.now = FRONT.threadTokens;
    await modelTurn(s, typed(`newest ${part}`));
    const opening = await nextOpening(s, sent, size);
    expect(opening).toContain(`- asked: newest ${part}\n`);
    expect(opening).toContain('- asked: middle y');
    expect(opening).not.toContain('- asked: oldest');
    expect(Math.round(opening.length / 4)).toBeLessThanOrEqual(FRONT.carryTokens + 200);
    expect(seen.find((e) => e.type === 'front.restarted')).toMatchObject({ carried: 2, decisions: 0, facts: 0, asks: 0 });
  });

  // The review of task #705: a filed task's promise is its whole brief, and a few of them took all of the budget.
  it('quotes each item short and keeps room for the turns when the ledger outgrows its share', async () => {
    const { s, seen, sent, size } = restarting();
    const decisions = Array.from({ length: 100 }, (_, n) => noted(n + 1, 'decision', `decision ${String(n)} ${'z'.repeat(190)}`));
    const briefs = [101, 102].map((seq) => noted(seq, 'commitment', `brief ${String(seq)} ${'w'.repeat(FRONT.carryTokens * 5)}`));
    [...decisions, ...briefs].forEach((e) => s.o.store.appendEvent(e));
    await modelTurn(s, typed('where is the parser?'));
    const restarted = seen.find((e) => e.type === 'front.restarted');
    expect(restarted).toMatchObject({ carried: 1, asks: 2 });
    const kept = restarted?.type === 'front.restarted' ? restarted.decisions : 0;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(100);
    const opening = await nextOpening(s, sent, size);
    expect(opening).toContain('- asked: where is the parser?\n');
    expect(opening).toContain('decision 99 z');
    expect(opening).not.toContain('decision 0 z');
    expect(opening).not.toContain('w'.repeat(400));
    expect(Math.round(opening.length / 4)).toBeLessThanOrEqual(FRONT.carryTokens + 200);
  });
});

// Task row 52, item 7: a front booted where it talked before opens on its newest turns (`front-remembers.test.ts`).
describe('a front booted on turns it had before', () => {
  it('still holds them past its first answer on a path whose thread is kept here, not by the vendor', async () => {
    const asked: (readonly ChatMessage[])[] = [];
    const api = candidate('api-a:model-a', () => ({
      ...answering('ok'),
      // eslint-disable-next-line @typescript-eslint/require-await
      stream: async function* stream(req) {
        asked.push(req.messages);
        yield* [{ type: 'delta', text: 'ok' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }] satisfies StreamEvent[];
      },
    }));
    const { s } = session(api);
    const rows = [{ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'how do I run the parser?' }, { type: 'turn.delta', turnId: 't1', text: 'with npm run parse' }, { type: 'turn.done', turnId: 't1', usage: EMPTY_USAGE, ttftMs: 1, totalMs: 2 }];
    rows.forEach((e, i) => s.o.store.appendEvent(asStamped(e, { seq: i + 1 })));
    resumed(s);
    await modelTurn(s, typed('where were we?'));
    await modelTurn(s, typed('go on'));
    const opening = asked[1]?.[0];
    expect(opening?.role === 'user' ? opening.content : '').toMatch(/^This conversation was restarted[\s\S]*- asked: how do I run the parser\?\n {2}you said: with npm run parse\n\nwhere were we\?$/u);
    expect(lastUserContent(asked[1] ?? [])).toBe('go on');
  });
});

describe('the path’s own guess at your next line (task row 96)', () => {
  it('is said for the newest turn on the session, on `/suggest every` and on nothing else', async () => {
    let hear: (line: string) => void = () => undefined;
    const guessing: Provider = { ...threaded('Done. Push it?'), hears: (listener) => { hear = listener; } };
    const mode: { now: SuggestMode } = { now: 'every' };
    const { s, seen } = session(candidate('plan-a:model-a', () => guessing), { ...noTasks, suggestMode: () => mode.now });
    readied(s);
    hear('before any turn');
    await modelTurn(s, typed('add a retry'));
    mode.now = 'sure';
    hear('not on sure');
    mode.now = 'every';
    hear('push it');
    expect(seen.filter((e) => e.type === 'front.suggested')).toEqual([expect.objectContaining({ turnId: 't', line: 'push it', sure: false })]);
  });
});

// Review of #448: the front chat's row was booked with no model, and `/status` said its model was not recorded.
describe('the front chat’s ledger row', () => {
  it('is booked under the model the turn was sent to', async () => {
    const { s } = session(candidate('plan-a:model-a', () => threaded('ok')));
    expect((await modelTurn(s, typed('hi'))).ok).toBe(true);
    const rows = s.o.store.usage({});
    expect(rows.ok && rows.value.map((r) => [r.workerId, r.path, r.model])).toEqual([['front', 'plan-a:model-a', 'model-a']]);
  });
});

// Part D of the owner's 2026-10-17 goal: `/ledger strike` and `/ledger correct` changed the rows, and the thread went
// on reading what it had been told before.
describe('the turn after the owner corrects the ledger', () => {
  /** The day the bus stamps each row with, as the carry says it. */
  const today = localDate(Date.now());
  /** Three decisions noted, `before` run on the session, the owner strikes `use tabs` and corrects `use sqlite` to
   *  `use postgres`, `after` runs, then two turns: what each thread's turns were sent, in order. */
  const corrected = async (before: (s: Session) => Promise<unknown>, after: (s: Session) => void): Promise<readonly string[]> => {
    const sent: string[] = [];
    const { s } = session(candidate('plan-a:model-a', () => threaded('noted', sent)));
    s.o.bus.subscribe((e) => s.o.store.appendEvent(e));
    const noted = (words: string): number => notedDecision(s.o, words);
    const db = noted('use sqlite');
    noted('the CI runs on Linux only');
    const tabs = noted('use tabs');
    await before(s);
    const owner = { store: s.o.store, bus: s.o.bus, folder: '' };
    expect(ledgerSaid(owner, ['strike', String(tabs)]).ok).toBe(true);
    expect(ledgerSaid(owner, ['correct', String(db), 'use', 'postgres']).ok).toBe(true);
    after(s);
    await modelTurn(s, typed('which database?'));
    await modelTurn(s, typed('and now?'));
    return sent;
  };

  it('reads the corrected open ledger once, with what was struck or superseded said to no longer stand', async () => {
    const sent = await corrected((s) => modelTurn(s, typed('hello')), () => undefined);
    expect(sent[0]).toBe('hello');
    expect(sent[1]).toBe(
      `The owner corrected this conversation’s ledger; this stands over anything said before it:\n- was: decision: use sqlite\n  now: use postgres\n- struck, it no longer stands: decision: use tabs\nWhat it holds open now, oldest first:\n- decision, ${today}: the CI runs on Linux only\n- decision, ${today}: use postgres (supersedes, from ${today}: use sqlite)\n\nwhich database?`,
    );
    expect(sent[2]).toBe('and now?');
  });

  // The review of task #707: a restart hands the fresh thread the ledger as corrected, so the edits made before it are
  // not told again on top of it.
  it('reads the corrected ledger once after a restart, in the carry and not again as the owner’s edits', async () => {
    // A daemon booted after the edits: nothing told yet on this session, and its first thread carries the ledger.
    const sent = await corrected(() => Promise.resolve(), resumed);
    expect(sent[0]).toBe(`This conversation was restarted in a new session.\nWhat this conversation decided and holds open, oldest first:\n- decision, ${today}: the CI runs on Linux only\n- decision, ${today}: use postgres (supersedes, from ${today}: use sqlite)\n\nwhich database?`);
    expect(sent[1]).toBe('and now?');
  });
});
