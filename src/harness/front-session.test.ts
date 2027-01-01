import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { asStamped, createBus, type Stamped } from '../core/events.js';
import type { ChatTimer } from '../core/chat-timers.js';
import { faulted } from '../core/fault.js';
import { err, ok } from '../core/result.js';
import { cancellationSignal, createCancellation } from '../core/abort.js';
import { openStore } from '../memory/store.js';
import type { Candidate } from '../providers/index.js';
import { KEYS } from '../providers/keys.js';
import { givenBack, LOADS_FIRST, modelTurn as takeModel, NO_WORD_YET, READS_CHAT, WAITS_FOR_MODEL, type ModelTurn } from '../providers/model-turns.js';
import { planOut, plansBack, SPENT_PLAN, SPENT_SPEC } from '../providers/openai-fixture.js';
import { planSpent } from '../providers/plan-limits.js';
import { EMPTY_USAGE, lastUserContent, type ChatMessage, type ChatRequest, type ModelTotals, type Provider, type StreamEvent } from '../providers/types.js';
import { tools } from '../tools/index.js';
import { askingPermits, createDispatcher } from './dispatch.js';
import { FRONT, RAW } from '../core/budgets.js';
import { spend } from './aside.js';
import { asideFor, chatOn, managedDoor, meterFor, modelTurn, moved, open, readied, reopen, resumed, settled, type Session, type Turn } from './front-session.js';
import type { SuggestMode } from './suggest-mode.js';
import { noTasks } from './fixture.js';
import { DEFAULT_LIMITS } from '../core/limits.js';

const LAPSED = 'Failed to authenticate: OAuth session expired and could not be refreshed';
const REFUSED = faulted(LAPSED, { cause: { kind: 'login' } });
const TURN: Turn = { turnId: 't1', kind: 'chat', input: 'hi', signal: new AbortController().signal };
const captureCancellation = (signals: AbortSignal[]): void => {
  const signal = cancellationSignal();
  if (signal === undefined) throw new Error('call is missing its cancellation scope');
  signals.push(signal);
};

it('names no two chats’ managed calls alike, so a card says whose call raised it', async () => {
  const ids: string[] = [];
  const chat = (): ReturnType<typeof managedDoor> => managedDoor({ call: (callId) => { ids.push(callId); return Promise.resolve(ok('ran')); } }, () => false);
  for (const dispatch of [chat(), chat()]) for (const name of ['board', 'delegate']) await dispatch(name, {});
  expect(new Set(ids).size).toBe(4);
});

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
const failing = (): Provider => provider([{ type: 'error', message: LAPSED, cause: { kind: 'login' } }]);
const answering = (text: string): Provider => provider([{ type: 'delta', text }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }]);
const candidate = (id: string, open: () => Provider): Candidate => ({ id, model: id.split(':')[1] ?? id, mark: '·', short: id.split(':')[1] ?? id, effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, open, sealed: open });

const memory = (): Session['o']['store'] => {
  const store = openStore(':memory:');
  if (!store.ok) throw store.error;
  return store.value;
};

/** A session on `first`, with a bus to read what it says. */
const HOUR = 3_600_000;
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
  return { s: { o: { bus, store: memory(), registry, tasks, cwd: '', repo: '' }, candidate: first, provider: first.open(), hidden: { count: 0 }, prefix: '', specs: [], dispatcher, history: [], inbox: [], recent: [], carry: null }, seen };
};

const lapsed = { attempted: ok(REFUSED), cancelled: false };
const reasons = (seen: readonly Stamped[]): string[] => seen.flatMap((e) => (e.type === 'front.selected' ? [e.reason] : []));
const said = (seen: readonly Stamped[]): string => seen.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])).join('');

it('keeps the native profile refusal on its one native fix card, without reopening or offering another login', async () => {
  let opened = 0;
  const native = candidate('codex-native-thread:model-a', () => { opened += 1; return failing(); });
  const { s, seen } = session(native);
  const result = await settled(s, [native, candidate('plan-b:model-b', () => answering('other login'))], TURN, { attempted: ok(REFUSED), cancelled: false });
  expect(result).toEqual(REFUSED);
  expect(opened).toBe(1);
  expect(seen.some((e) => e.type === 'login.lapsed' || e.type === 'front.selected')).toBe(false);
  s.o.store.close();
});

describe('the searches a turn opens with', () => {
  const searchable = (sent: ChatRequest[]): Candidate => candidate('key:m', () => ({ ...provider([]), toolMode: 'dispatch', searches: true, async *stream(req) {
    sent.push(req);
    yield await Promise.resolve<StreamEvent>({ type: 'delta', text: 'ok' });
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
  } }));
  const spend = (s: Session, costUsd: number): void => { s.o.store.addUsage({ taskId: null, workerId: 'w', path: 'worker', role: '', ...EMPTY_USAGE, costUsd }); };

  it('are what the day’s dollars left pay for, up to the turn’s cap, and a turn with none is told why in front of its line', async () => {
    const sent: ChatRequest[] = [], { s } = session(searchable(sent));
    const limits = { ...DEFAULT_LIMITS, dayUsd: 5 }, NO_PLACES = { taken: 0, waiting: 0, limit: 1 };
    const fleet = (): ReturnType<NonNullable<Session['o']['fleet']>> => ({ wip: NO_PLACES, reviews: NO_PLACES, quota: '', view: { limits, asked: 1, holds: 1, note: '', settings: {} } });
    const paid: Session = { ...s, o: { ...s.o, fleet } };
    await modelTurn(paid, TURN);
    spend(paid, 4.965);
    await modelTurn(paid, { ...TURN, turnId: 't2' });
    spend(paid, 0.03);
    await modelTurn(paid, { ...TURN, turnId: 't3', content: 'state\n\nhi' });
    expect(sent.map((r) => r.search?.most)).toEqual([FRONT.searchesPerTurn, 3, 0]);
    expect(sent.map((r) => lastUserContent(r.messages))).toEqual(['hi', 'hi', expect.stringMatching(/^Web search is off for this turn.+\n\nstate\n\nhi$/su)]);
    // Opened again, a thread asks an account that refused its searches once more.
    open(paid, paid.candidate, 'reopened');
    expect(paid.search).toBeUndefined();
    s.o.store.close();
  });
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

  it('is never sent again where it had already run a call or said a word: the card comes at once', async () => {
    const opens: Provider[] = [];
    const plan = candidate('plan-a:model-a', () => { const p = opens.length === 0 ? failing() : answering('hello'); opens.push(p); return p; });
    const { s, seen } = session(plan);
    const r = await settled(s, [plan], TURN, { ...lapsed, acted: true });
    expect(!r.ok && r.error).toContain('model-a is not signed in');
    expect([opens.length, said(seen)]).toEqual([2, '']);
    expect(seen.find((e) => e.type === 'login.lapsed')).toMatchObject({ candidate: 'plan-a:model-a' });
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

  it('goes on in the open chat on another of its models, and closes it for any other row or the same one afresh', async () => {
    let opened = 0;
    const closed: string[] = [];
    const row = (id: string, chat?: string): Candidate => ({ ...candidate(id, () => { opened += 1; return { ...answering('hello'), close: () => { closed.push(id); return Promise.resolve(); } }; }), ...(chat === undefined ? {} : { chat }) });
    const { s, seen } = session(row('cli-a:cli', 'cli-a:cli'));
    const provider = s.provider, before = opened;
    await moved(s, row('cli-a:cli:big', 'cli-a:cli'), 'chosen by the user');
    expect([s.candidate.id, s.provider === provider, opened - before, closed, seen.filter((e) => e.type === 'front.selected')]).toMatchObject(['cli-a:cli:big', true, 0, [], [{ candidate: 'cli-a:cli:big', reason: 'chosen by the user', kept: true }]]);
    // The same model name on another login of that CLI, on another CLI, and the same row signed in again.
    for (const next of [row('cli-a:big'), row('cli-b:cli:big', 'cli-b:cli'), row('cli-b:cli:big', 'cli-b:cli')]) {
      const was = s.provider;
      await moved(s, next, 'chosen by the user');
      expect([s.provider === was, s.candidate.id]).toEqual([false, next.id]);
    }
    expect(seen.flatMap((e) => (e.type === 'front.selected' ? [e.kept] : []))).toEqual([true, undefined, undefined, undefined]);
    expect([opened - before, closed]).toEqual([3, ['cli-a:cli', 'cli-a:big', 'cli-b:cli:big']]);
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
    const offered = async (rows: readonly Candidate[]): Promise<unknown> => {
      const { s, seen } = session(plan);
      await settled(s, rows, TURN, lapsed);
      return seen.flatMap((e) => (e.type === 'login.lapsed' ? [e.alternative?.id ?? null] : []));
    };
    expect([await offered([plan, keyed]), await offered([plan, keyed, other])]).toEqual([[null], [other.id]]);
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
    const stopped = await settled(s, [plan], TURN, { attempted: ok(REFUSED), cancelled: true });
    expect(!stopped.ok && stopped.error).toBe(LAPSED);
  });

  // On a plan limit the chat must not retry every ~20 s, with a turn.error and a login.lapsed each time, instead of
  // waiting on the limit card the user answered "Wait". Wait on the card; one retry when it says so.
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
    const r = await settled(s, [plan], TURN, { attempted: ok(faulted(SPENT_PLAN, { cause: { kind: 'spent' } })), cancelled: false });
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

  it('holds a question asked for a task too: never put to the plan, told in the one sentence', async () => {
    const { streamed, s } = spentOn();
    s.o.store.ensureTask('1', 'fix the parser', 'implement');
    const r = await asideFor(s, '1')('q', 64, 1000);
    expect([r.ok ? '' : r.error.includes(SENTENCE), streamed()]).toEqual([true, 0]);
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
/** The same conversation kept by Briefy, not by its CLI, each request's size as the vendor measured it. */
const keptHere = (inner: Provider): Provider => ({
  ...inner,
  keepsHistory: false,
  stream: async function* stream(req, signal) {
    for await (const ev of inner.stream(req, signal)) yield ev.type === 'done' && ev.reading === undefined ? { ...ev, reading: { context: ev.usage.input + ev.usage.output, window: null, model: null } } : ev;
  },
});
const typed = (input: string): Turn => ({ turnId: 't', kind: 'chat', input, signal: new AbortController().signal });
const inputOf = async (s: Session, t: Turn): Promise<number> => {
  const r = await modelTurn(s, t);
  return r.ok ? r.value.usage.input : -1;
};

describe('the front\'s thread', () => {
  it('kept by its CLI, is left to the CLI’s own compaction however full it reads', async () => {
    const sent: string[] = [];
    const { s, seen } = session(candidate('plan-a:model-a', () => threaded('noted', sent)));
    for (let n = 1; n <= 3; n += 1) await modelTurn(s, typed(`${String(n)} ${'x'.repeat(FRONT.threadTokens * 2)}`));
    expect(seen.filter((e) => e.type === 'front.restarted')).toHaveLength(0);
    expect(sent.some((line) => line.startsWith('This conversation'))).toBe(false);
  });

  it('kept here, is checkpointed and restarted past its share of the window, with its newest turns carried', async () => {
    const sent: string[] = [];
    const plan = candidate('plan-a:model-a', () => keptHere(threaded('noted', sent)));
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
    expect(seen.find((e) => e.type === 'turn.done')).toMatchObject({ held: 31_129, window: 1_000_000, contextPolicy: { kind: 'checkpoint', limit: 1_000_000 * FRONT.threadShare } });
  });

  it('carries the old thread\'s own account of itself, asked before it closed', async () => {
    const sent: string[] = [];
    const { s } = session(candidate('plan-a:model-a', () => keptHere(threaded('the draft is in notes.md:732', sent))));
    await modelTurn(s, typed(`1 ${'x'.repeat(FRONT.threadTokens * 4)}`));
    expect(sent.at(-1)).toMatch(/^This conversation restarts now/u);
    await modelTurn(s, typed('and now?'));
    expect(sent.at(-1)).toMatch(/^This conversation was restarted to keep it short\.\nWhat it held, in its own words:\nthe draft is in notes\.md:732\nIts newest turns/u);
  });

  // Two conversations on one local model took it in turns request by request, each pushing the other's prompt out.
  it('on a local model, takes turns with another chat on it, each saying what it waits on; another model goes at once', async () => {
    const answer = Promise.withResolvers<undefined>();
    const order: string[] = [];
    const server = `http://127.0.0.1:1/v1/${randomUUID()}`;
    const on = (who: string, wait?: Promise<undefined>): Provider => ({
      ...answering(who), local: { server, named: (model) => model },
      stream: async function* stream() {
        order.push(who);
        await wait;
        yield* [{ type: 'delta', text: who }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }] satisfies StreamEvent[];
        order.push(`${who} done`);
      },
    });
    const chat = async (id: string, open: Provider): Promise<readonly string[]> => {
      const { s, seen } = session(candidate(id, () => open));
      await modelTurn(s, typed('hi'));
      return seen.flatMap((e) => (e.type === 'turn.doing' ? [e.text] : []));
    };
    const first = chat('ollama:qwen3', on('first', answer.promise));
    await vi.waitFor(() => { expect(order).toEqual(['first']); });
    const second = chat('ollama:qwen3', on('second'));
    await chat('ollama:llama3', on('other'));
    answer.resolve(undefined);
    expect(await Promise.all([first, second])).toEqual([[`qwen3: ${NO_WORD_YET}`], [`qwen3: ${WAITS_FOR_MODEL}`, `qwen3: ${NO_WORD_YET}`]]);
    expect(order).toEqual(['first', 'other', 'other done', 'first done', 'second', 'second done']);
  });

  it.each([[true, READS_CHAT], [false, LOADS_FIRST], [null, NO_WORD_YET]])('on a local model whose server says loaded is %s, says what its first word waits on', async (loaded, words) => {
    const { s, seen } = session(candidate('ollama:qwen3', () => ({ ...answering('hi'), local: { server: `http://127.0.0.1:1/v1/${randomUUID()}`, named: (model) => model, loaded: () => Promise.resolve(loaded) } })));
    await modelTurn(s, typed('hi'));
    expect(seen.flatMap((e) => (e.type === 'turn.doing' ? [e.text] : []))).toEqual([`qwen3: ${words}`]);
  });

  // A full thread's account of itself was asked after its turn gave the local model back, beside the conversation that
  // took it then: each pushed the other's prompt out, and the account ran past its deadline.
  it('on a local model, asks its account in its own turn, before a conversation waiting for the model', async () => {
    const order: string[] = [];
    const inner = keptHere(threaded('the draft is in notes.md:732'));
    const others: ModelTurn[] = [];
    const provider: Provider = {
      ...inner, local: { server: `http://127.0.0.1:1/v1/${randomUUID()}`, named: (model) => model },
      stream: async function* stream(req, signal) {
        const account = lastUserContent(req.messages).startsWith('This conversation restarts now');
        order.push(account ? 'account' : 'turn');
        if (others.length === 0) {
          const other = takeModel(provider, 'model-a');
          others.push(other);
          void other.taken.then(() => { order.push('other'); });
        }
        // The account takes a while, as a model's answer does: the conversation waiting is not let in meanwhile.
        if (account) await new Promise((resolve) => setTimeout(resolve, 20));
        yield* inner.stream(req, signal);
        if (account) order.push('account done');
      },
    };
    const { s, seen } = session(candidate('plan-a:model-a', () => provider));
    await modelTurn(s, typed(`1 ${'x'.repeat(FRONT.threadTokens * 4)}`));
    await vi.waitFor(() => { expect(order).toEqual(['turn', 'account', 'account done', 'other']); });
    expect(seen.find((e) => e.type === 'front.restarted')).toMatchObject({ carried: 1 });
    others.forEach(givenBack);
  });

  // An API key's chat must not forget all but its last lines, nor its answers be capped short. A conversation kept here
  // is sent whole, as a plain agent's is, until its measured size restarts it.
  it('is kept beside it for another session to be told, no more of it than that session is', async () => {
    const { s } = session(candidate('plan-a:model-a', () => threaded('noted')));
    for (let n = 0; n < FRONT.recapTurns + 2; n += 1) await modelTurn(s, typed(String(n)));
    expect([s.recent.length, s.recent.at(-1)?.asked]).toEqual([FRONT.recapTurns, String(FRONT.recapTurns + 1)]);
  });

  it('kept here, sends every turn past twelve at the model’s own output room, until its measured size restarts it', async () => {
    const asked: ChatRequest[] = [];
    let context = 1_000;
    const api = apiChat((req) => asked.push(req), () => context);
    const { s, seen } = session(api);
    for (let n = 1; n <= 14; n += 1) await modelTurn(s, typed(String(n)));
    expect(asked.at(-1)?.messages.filter((m) => m.role === 'user')).toHaveLength(14);
    expect(asked.at(-1)?.maxOutputTokens).toBe(RAW.maxOutputTokens);
    expect(seen.filter((e) => e.type === 'front.restarted')).toHaveLength(0);
    context = FRONT.threadTokens;
    await modelTurn(s, typed('15'));
    // Its account of itself is asked with the whole conversation in front of it, and the next thread opens empty.
    const account = asked.at(-1)?.messages ?? [];
    expect([account.filter((m) => m.role === 'user').length, lastUserContent(account)]).toEqual([16, expect.stringMatching(/^This conversation restarts now/u)]);
    expect(seen.filter((e) => e.type === 'front.restarted')).toHaveLength(1);
    expect(s.history).toEqual([]);
  });
});

/** A kept thread that says it holds `size.now` tokens after each turn: past its share of its own 1M window, it restarts. */
const sized = (sent: string[], size: { now: number }): Provider => ({
  ...threaded('noted', sent),
  keepsHistory: false,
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

// A restart must keep more than 6 turns cut to 300 characters a side.
describe('a restarted thread', () => {
  /** A session whose next turn says its thread is full, so it restarts after it; `sent` is what each turn sent. */
  const restarting = (): { readonly s: Session; readonly seen: Stamped[]; readonly sent: string[]; readonly size: { now: number } } => {
    const sent: string[] = [];
    const size = { now: 1_000_000 * FRONT.threadShare };
    return { ...session(candidate('plan-a:model-a', () => sized(sent, size))), sent, size };
  };

  it('is handed the newest turn whole, and says what it carried', async () => {
    const { s, seen, sent, size } = restarting();
    const long = `${'the parser lives in src/parse.ts and reads every file once; '.repeat(8)}END`;
    await modelTurn(s, typed(long));
    expect(seen.find((e) => e.type === 'front.restarted')).toMatchObject({ carried: 1, decisions: 0, facts: 0, asks: 0 });
    const opening = await nextOpening(s, sent, size);
    expect(opening).toContain(`- asked: ${long}\n`);
    expect(opening).not.toContain('decided');
  });

  it('keeps the newest turns inside its budget, newest first, and drops the oldest', async () => {
    const sent: string[] = [];
    const size = { now: 10 };
    const { s, seen } = session(candidate('plan-a:model-a', () => sized(sent, size)));
    const part = 'y'.repeat(FRONT.carryTokens * 4 * 0.6);
    await modelTurn(s, typed(`oldest ${part}`));
    await modelTurn(s, typed(`middle ${part}`));
    size.now = 1_000_000 * FRONT.threadShare;
    await modelTurn(s, typed(`newest ${part}`));
    const opening = await nextOpening(s, sent, size);
    expect(opening).toContain(`- asked: newest ${part}\n`);
    expect(opening).toContain('- asked: middle y');
    expect(opening).not.toContain('- asked: oldest');
    expect(Math.round(opening.length / 4)).toBeLessThanOrEqual(FRONT.carryTokens + 200);
    expect(seen.find((e) => e.type === 'front.restarted')).toMatchObject({ carried: 2, decisions: 0, facts: 0, asks: 0 });
  });
});

/** An API-key chat (its thread kept here) that hands each request to `heard` and answers "ok", with `context` as the
 *  measured size of each request when given. */
const apiChat = (heard: (req: ChatRequest) => void, context?: () => number): ReturnType<typeof candidate> =>
  candidate('api-a:model-a', () => ({
    ...answering('ok'),
    // eslint-disable-next-line @typescript-eslint/require-await
    stream: async function* stream(req) {
      heard(req);
      const reading = context === undefined ? {} : { reading: { context: context(), window: null, model: 'model-a' } };
      yield* [{ type: 'delta', text: 'ok' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0, ...reading }] satisfies StreamEvent[];
    },
  }));

// Task row 52, item 7: a front booted where it talked before opens on its newest turns (`front-remembers.test.ts`).
describe('a front booted on turns it had before', () => {
  it('still holds them past its first answer on a path whose thread is kept here, not by the vendor', async () => {
    const asked: (readonly ChatMessage[])[] = [];
    const api = apiChat((req) => asked.push(req.messages));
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

/** A CLI that saves each conversation by id, its lines and what its own tools read, on whatever model it is opened. */
describe('a chat whose CLI saves its own conversation', () => {
  type Kept = { readonly line: string; readonly read: string };
  const failingStart = (): Provider => ({ ...provider([{ type: 'error', message: 'the CLI did not start' }]), toolMode: 'managed', keepsHistory: true });
  const cli = (saves = 'plan-a') => {
    const disk = new Map<string, Kept[]>();
    /** What the CLI held as each turn was answered, and the model it ran on. */
    const starts = { failing: 0 };
    const answered: { readonly model: string; readonly held: readonly Kept[]; readonly line: string }[] = [];
    const row = (model: string): Candidate => ({
      ...candidate(`${saves}:${model}`, () => answering('')), saves,
      open: (on) => {
        const resume = on?.resume ?? null, id = resume ?? randomUUID();
        if (resume !== null && starts.failing > 0) { starts.failing -= 1; return { ...failingStart(), saved: { named: () => undefined, kept: () => Promise.resolve('failed') } }; }
        const heard: { by?: (id: string) => void } = {};
        return {
          ...answering('ok'), toolMode: 'managed', keepsHistory: true,
          saved: { named: (by) => { heard.by = by; }, ...(resume === null ? {} : { kept: () => Promise.resolve(disk.has(resume) ? 'held' : 'gone') }) },
          // eslint-disable-next-line @typescript-eslint/require-await
          stream: async function* stream(req) {
            const line = lastUserContent(req.messages), held = disk.get(id) ?? [];
            answered.push({ model, held: [...held], line });
            disk.set(id, [...held, { line, read: `what the tool read for ${line}` }]);
            heard.by?.(id);
            yield* [{ type: 'delta', text: 'ok' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }] satisfies StreamEvent[];
          },
        };
      },
    });
    return { disk, answered, starts, row };
  };
  /** A daemon's chat on `c`, booted on what `store` holds, every event of it stored. */
  const booted = (c: Candidate, store: Session['o']['store'], from = 0) => {
    const { s, seen } = session(c);
    let seq = from;
    s.o.bus.subscribe((e) => { seq += 1; store.appendEvent(asStamped({ ...e }, { seq, at: Date.now() })); });
    const mine: Session = { ...s, o: { ...s.o, store } };
    mine.provider = chatOn(mine.o, c);
    readied(mine);
    resumed(mine);
    return { s: mine, seen, last: () => seq };
  };
  it('is taken up with the totals said with it, and with none where the save said none', () => {
    const totals = { m: { inputTokens: 5, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } };
    const heard: { by?: (id: string, totals?: ModelTotals) => void } = {}, opened: unknown[] = [];
    const row: Candidate = { ...cli().row('small'), open: (on) => { opened.push(on); return { ...answering('ok'), saved: { named: (by) => { heard.by = by; } } }; } };
    const at = booted(row, memory());
    opened.length = 0;
    chatOn(at.s.o, row);
    heard.by?.('c1');
    chatOn(at.s.o, row);
    heard.by?.('c1', totals);
    chatOn(at.s.o, row);
    expect(opened).toEqual([{ resume: null }, { resume: 'c1', totals: undefined }, { resume: 'c1', totals }]);
  });

  /** A chat booted on its saved conversation `c1`, whose CLI had listed `timers` two hours before. */
  const bootedWith = (timers: readonly ChatTimer[]) => {
    const heard: Parameters<NonNullable<Provider['timers']>>[0][] = [];
    const row: Candidate = { ...cli().row('small'), open: () => ({ ...answering('ok'), saved: { named: () => undefined }, timers: (listener) => { heard.push(listener); } }) };
    const store = memory(), at = Date.now() - 2 * HOUR;
    store.appendEvent(asStamped({ type: 'front.saved', by: 'plan-a', id: 'c1' }, { seq: 1, at }));
    store.appendEvent(asStamped({ type: 'chat.timers', session: 'c1', timers }, { seq: 2, at, repo: '' }));
    const chat = booted(row, store, 2);
    return { ...chat, heard, said: (): string[] => chat.seen.flatMap((e) => (e.type === 'chat.timer' ? [`${e.said} ${e.prompt}`] : [])) };
  };
  const every: ChatTimer = { id: 'r', schedule: '0 9 * * 1-5', recurring: true, prompt: 'stand-up notes' };
  it('says, as it boots on its saved conversation, a reminder that came due while it was closed', () => {
    const then = new Date(Date.now() - HOUR);
    const once: ChatTimer = { id: 'a', schedule: `${String(then.getMinutes())} ${String(then.getHours())} ${String(then.getDate())} ${String(then.getMonth() + 1)} *`, recurring: false, prompt: 'look at the deploy' };
    const at = bootedWith([once, every]);
    expect(at.said()).toEqual(['missed look at the deploy']);
    expect(at.heard).toHaveLength(1);
  });
  it('says, after /clear, a reminder that will not run while the chat that set it is closed', async () => {
    const at = bootedWith([every]);
    expect(at.said()).toEqual([]);
    await reopen(at.s, 'a new conversation', { blank: true });
    expect(at.said()).toEqual(['left stand-up notes']);
    expect(at.heard).toHaveLength(2);
  });

  const TEN = Array.from({ length: 10 }, (_, i) => `line ${String(i + 1)}`);
  const talked = async (at: ReturnType<typeof cli>) => {
    const store = memory(), first = booted(at.row('model-a'), store);
    for (const line of TEN) await modelTurn(first.s, typed(line));
    return { store, first };
  };
  const whole = TEN.map((line) => ({ line, read: `what the tool read for ${line}` }));
  /** The next daemon on that conversation, once `before` has happened to the CLI in between. */
  const nextDaemon = async (at: ReturnType<typeof cli>, before: () => void = () => undefined) => {
    const { store, first } = await talked(at);
    before();
    return booted(at.row('model-a'), store, first.last());
  };
  const restarts = (seen: readonly Stamped[]): readonly Stamped[] => seen.filter((e) => e.type === 'front.restarted');
  const stillOne = (at: ReturnType<typeof cli>, seen: readonly Stamped[]): void => { expect([at.disk.size, restarts(seen).length]).toEqual([1, 0]); };

  it('holds every turn, and what its tools read, after the daemon restarts, with no recap over them', async () => {
    const at = cli(), next = await nextDaemon(at);
    await modelTurn(next.s, typed('where were we?'));
    expect(at.answered.at(-1)).toEqual({ model: 'model-a', held: whole, line: 'where were we?' });
    stillOne(at, next.seen);
  });

  it('holds every turn on another model of that CLI', async () => {
    const at = cli(), { first } = await talked(at);
    open(first.s, at.row('model-b'), 'picked');
    await modelTurn(first.s, typed('go on'));
    expect(at.answered.at(-1)).toEqual({ model: 'model-b', held: whole, line: 'go on' });
  });

  it('holds every turn after another CLI saved a conversation of its own in between', async () => {
    const at = cli(), { first } = await talked(at);
    first.s.o.bus.emit({ type: 'front.saved', by: 'plan-b', id: 'another conversation' });
    open(first.s, at.row('model-a'), 'picked');
    await modelTurn(first.s, typed('go on'));
    expect(at.answered.at(-1)).toEqual({ model: 'model-a', held: whole, line: 'go on' });
  });

  it.each(['this daemon', 'the next'])('is told once, with its name, of what another CLI answered since its last line, in %s', async (where) => {
    const at = cli(), other = cli('plan-b'), store = memory(), first = booted(at.row('model-a'), store);
    const say = (s: Session, line: string) => modelTurn(s, { ...typed(line), launch: 'sandbox' });
    await say(first.s, 'one');
    open(first.s, other.row('model-b'), 'picked');
    await say(first.s, 'two');
    if (where === 'this daemon') open(first.s, at.row('model-a'), 'picked');
    const { s } = where === 'this daemon' ? first : booted(at.row('model-a'), store, first.last());
    await say(s, 'three');
    await say(s, 'four');
    expect(at.answered.map((a) => a.line)).toEqual(['one', expect.stringMatching(/^This chat also answered[^\n]*\n- asked: two\n {2}plan-b said: ok\n\nthree$/u), 'four']);
  });

  it('holds none after a clear, in this daemon and the next', async () => {
    const at = cli(), { store, first } = await talked(at);
    await reopen(first.s, 'a new conversation', { blank: true });
    first.s.o.bus.emit({ type: 'chat.cleared' });
    const next = booted(at.row('model-a'), store, first.last());
    for (const s of [first.s, next.s]) {
      await modelTurn(s, typed('hello'));
      expect(at.answered.at(-1)).toMatchObject({ held: [], line: 'hello' });
    }
  });

  // Only the CLI's own word that it has the conversation no longer lets go of it: a missing program or a bad setting is no such word.
  it.each([{ failing: 1, said: 'the next start in the same turn' }, { failing: 2, said: 'a later turn' }])('keeps the conversation through $failing starts that fail for another reason, and holds every turn at $said', async ({ failing }) => {
    const at = cli(), next = await nextDaemon(at, () => { at.starts.failing = failing; });
    const turns = [await modelTurn(next.s, typed('where were we?')), await modelTurn(next.s, typed('go on'))];
    expect(turns.map((r) => r.ok)).toEqual([failing === 1, true]);
    expect(at.answered.at(TEN.length)).toEqual({ model: 'model-a', held: whole, line: failing === 1 ? 'where were we?' : 'go on' });
    stillOne(at, next.seen);
  });

  describe('after a turn that ended in a browser goal', () => {
    const SAID = 'these may have run: click e2 "Send" · look at the page before doing any of them again';
    type Cut = { readonly said?: readonly string[]; readonly end?: 'turn.error' | 'turn.done' };
    /** A chat with one answered line, then a turn cut in a goal that said `said` of its presses. */
    const cut = async (at: ReturnType<typeof cli>, { said = [SAID], end = 'turn.error' }: Cut = {}) => {
      const store = memory(), first = booted(at.row('model-a'), store), { bus } = first.s.o;
      await modelTurn(first.s, typed('hello'));
      bus.emit({ type: 'turn.started', turnId: 't9', kind: 'chat', input: 'send it to Ada' });
      for (const words of said) bus.emit({ type: 'turn.acted', turnId: 't9', goal: 'g1', said: words });
      if (end === 'turn.done') bus.emit({ type: end, turnId: 't9', usage: EMPTY_USAGE, ttftMs: 1, totalMs: 2 });
      else bus.emit({ type: end, turnId: 't9', message: `stopped · ${said.at(-1) ?? ''}` });
      return { store, first };
    };
    const linesAfter = async (at: ReturnType<typeof cli>, s: Session): Promise<readonly string[]> => {
      const from = at.answered.length;
      for (const line of ['go on', 'and now?']) await modelTurn(s, typed(line));
      return at.answered.slice(from).map((a) => a.line);
    };
    const times = (line: string | undefined): number => (line ?? '').split(SAID).length - 1;

    it('is told of its presses once, before the next line', async () => {
      const at = cli(), { first } = await cut(at), [next, later] = await linesAfter(at, first.s);
      expect(next).toMatch(/^An earlier turn ended before its goal on a page or in an app was answered[\s\S]*\n\ngo on$/u);
      expect([times(next), later]).toEqual([1, 'and now?']);
    });

    it.each(['holds the conversation', 'lost it'])('is told of them once by the next daemon, where the CLI %s', async (cliNow) => {
      const at = cli(), { store, first } = await cut(at);
      if (cliNow === 'lost it') at.disk.clear();
      const [next, later] = await linesAfter(at, booted(at.row('model-a'), store, first.last()).s);
      expect(next).toMatch(/\n\ngo on$/u);
      expect([times(next), later]).toEqual([1, 'and now?']);
    });

    it.each<readonly [string, Cut]>([['was done', { said: [SAID, ''] }], ['was answered in a turn that finished', { end: 'turn.done' }]])('is told nothing where the goal %s', async (_how, o) => {
      const at = cli(), { first } = await cut(at, o);
      expect(await linesAfter(at, first.s)).toEqual(['go on', 'and now?']);
    });

    it('is told again where the line that carried them was cut too, and not by a command’s end', async () => {
      const at = cli(), { first } = await cut(at), { bus } = first.s.o;
      bus.emit({ type: 'turn.started', turnId: 't10', kind: 'command', input: '/status' });
      bus.emit({ type: 'turn.done', turnId: 't10', usage: EMPTY_USAGE, ttftMs: 1, totalMs: 2 });
      bus.emit({ type: 'turn.started', turnId: 't11', kind: 'chat', input: 'go on' });
      bus.emit({ type: 'turn.error', turnId: 't11', message: 'stopped' });
      expect((await linesAfter(at, first.s)).map(times)).toEqual([1, 0]);
    });
  });

  it('opens on the recap, once, and says so, where the CLI no longer has the conversation', async () => {
    const at = cli(), next = await nextDaemon(at, () => { at.disk.clear(); });
    await modelTurn(next.s, typed('where were we?'));
    expect(at.answered.at(-1)).toMatchObject({ held: [] });
    expect(at.answered.at(-1)?.line).toMatch(/^This conversation was restarted[\s\S]*- asked: line 10\n[\s\S]*where were we\?$/u);
    expect(restarts(next.seen)).toMatchObject([{ lost: true, carried: FRONT.recapTurns }]);
    await modelTurn(next.s, typed('go on'));
    expect(at.answered.at(-1)).toMatchObject({ held: [expect.anything()], line: 'go on' });
    expect(restarts(next.seen)).toHaveLength(1);
  });
});

describe('the path’s own guess at your next line (task row 96)', () => {
  it('is said for the newest turn on the session, unless `/suggest off`', async () => {
    let hear: (line: string) => void = () => undefined;
    const guessing: Provider = { ...threaded('Done. Push it?'), hears: (listener) => { hear = listener; } };
    const mode: { now: SuggestMode } = { now: 'on' };
    const { s, seen } = session(candidate('plan-a:model-a', () => guessing), { ...noTasks, suggestMode: () => mode.now });
    readied(s);
    hear('before any turn');
    await modelTurn(s, typed('add a retry'));
    mode.now = 'off';
    hear('not when off');
    mode.now = 'on';
    hear('push it');
    expect(seen.filter((e) => e.type === 'front.suggested')).toEqual([expect.objectContaining({ turnId: 't', line: 'push it' })]);
  });
});

// Review of #448: the front chat's row was booked with no model, and `/status` said its model was not recorded.
describe('the front chat’s ledger row', () => {
  it('keeps the model the turn was sent to apart from the served one its vendor never named', async () => {
    const { s } = session(candidate('plan-a:model-a', () => threaded('ok')));
    expect((await modelTurn(s, typed('hi'))).ok).toBe(true);
    const rows = s.o.store.usage({});
    expect(rows.ok && rows.value.map((r) => [r.workerId, r.path, r.model, r.askedModel])).toEqual([['front', 'plan-a:model-a', '', 'model-a']]);
  });

  it('books a question asked for a task on that task, through the model’s sealed door', async () => {
    const { s } = session(candidate('plan-a:model-a', () => answering('{"asked": true}')));
    s.o.store.ensureTask('1', 'fix the parser', 'implement');
    expect(await asideFor(s, '1')('q', 64, 1000)).toEqual(ok('{"asked": true}'));
    const rows = s.o.store.usage({});
    expect(rows.ok && rows.value.map((r) => [r.taskId, r.workerId, r.path, r.model, r.askedModel])).toEqual([['1', 'front', 'plan-a:model-a', '', 'model-a']]);
  });

  // The environment's variable names were asked of the chat's model with nothing booked.
  it('books a question asked for no task as the front’s own', async () => {
    const { s } = session(candidate('plan-a:model-a', () => answering('{"GOPROXY": false}')));
    expect(await asideFor(s, null)('q', 64, 1000)).toEqual(ok('{"GOPROXY": false}'));
    const rows = s.o.store.usage({});
    expect(rows.ok && rows.value.map((r) => [r.taskId, r.workerId, r.path, r.model, r.askedModel])).toEqual([[null, 'front', 'plan-a:model-a', '', 'model-a']]);
  });

  // A pick replaced while its question waited for the model's turn had that question booked on the row picked after it.
  it('books a question on the row it was asked of, though the chat moved to another meanwhile', async () => {
    const { s } = session(candidate('plan-a:model-a', () => answering('ok')));
    const asked = s.candidate, meter = meterFor(s, null, asked);
    s.candidate = candidate('plan-b:model-b', () => answering('ok'));
    expect((await spend(meter(asked.open()), { model: 'model-a', prefix: '', messages: [{ role: 'user', content: 'q' }], tools: [], maxOutputTokens: 16, effort: 'none' }, AbortSignal.timeout(1000))).ok).toBe(true);
    const rows = s.o.store.usage({});
    expect(rows.ok && rows.value.map((r) => [r.taskId, r.path, r.askedModel])).toEqual([[null, 'plan-a:model-a', 'model-a']]);
  });
});
