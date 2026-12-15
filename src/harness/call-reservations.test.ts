// What a call on a key holds of its day (`spend-reservations.ts callsToday`, `callFit`): a raw route's call the day cannot
// hold is never sent and its leg ends paused, and what a sent call reserved counts until its usage settles it, and for good
// when that never comes back. A plan bills nothing, so its calls hold nothing (2026-12-15).
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUDGET } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { openDb } from '../memory/db.js';
import { SDK_RETRIES } from '../providers/fetch-observation.js';
import type { ChatRequest, Provider, StreamEvent } from '../providers/types.js';
import { rawSpawn, tempDir } from '../workers/fixture.js';
import { mostOf, rawAdapter } from '../workers/raw.js';
import { freshStore } from './fixture.js';
import { humanTokens } from './front-format.js';
import { invocationProvider } from './invocation-stream.js';
import { standInProvider, typedLine } from './request-fixture.js';
import { callFit, callsToday, reconcileReservations, reserveDayTokens } from './spend-reservations.js';
import { reservationIdentity } from './spend-reservation-fixture.js';
import { dayAllowance } from './spend.js';

const USAGE = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };
const REQUEST: ChatRequest = { model: 'stand-in', prefix: 'You answer.', messages: [{ role: 'user', content: 'What is running?' }], tools: [], toolChoice: 'none', maxOutputTokens: 200, effort: 'low' };
const MOST = mostOf(REQUEST, {});
const done = (usage: typeof USAGE): StreamEvent => ({ type: 'done', usage, finish: 'stop', providerTtftMs: null });
const consume = async (events: AsyncIterable<StreamEvent>): Promise<readonly StreamEvent[]> => { const seen: StreamEvent[] = []; for await (const one of events) seen.push(one); return seen; };

type OpenStore = ReturnType<typeof freshStore>;
type Request = ReturnType<typeof typedLine>;
type Route = { readonly path?: string; readonly cost?: () => number };
const chat = (store: OpenStore, parent: Request, provider: Provider, route: Route = {}): Provider =>
  invocationProvider(provider, { store, parent, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: 'stand-in', role: 'front', model: 'stand-in', reserve: (_start, most) => most, ...route });

describe('a call that can no longer report all it spent', () => {
  const DAY = 86_400_000, TRIES = 1 + SDK_RETRIES, USD = 30;
  const ON_KEY = 'openai-api:gpt-5-nano', A_PLAN = 'codex-native-thread:cli', UNCOVERED = 'SDK transport retried or redirected; aggregate usage is unknown';
  const retry = (attempt: number | null): StreamEvent => ({ type: 'retry', attempt, of: 5, inMs: 0, reason: 'network' });
  const saying = (events: readonly StreamEvent[]): Provider => standInProvider(async function* (): AsyncGenerator<StreamEvent> { await Promise.resolve(); yield* events; });
  /** A key transport's terminal count, its SDK having sent the request again. */
  const sentAgain = (retries: number, usage: typeof USAGE): StreamEvent => ({ ...done(usage), usageObservation: { usage, completeness: 'complete', terminal: true, incompleteReason: UNCOVERED, retries } });
  const HELPERS_CUT: StreamEvent = { type: 'alive', usageObservation: { usage: USAGE, completeness: 'partial', incompleteReason: 'its helpers were cut off' } };
  const SAID: StreamEvent = { type: 'delta', text: 'so ' };
  const onLine = async (check: (store: OpenStore, request: Request) => Promise<void> | void): Promise<void> => {
    const store = freshStore();
    try { await check(store, typedLine(store, 'line-1')); } finally { store.close(); }
  };
  /** The tokens the day a call began in counts for it. */
  const tokens = (store: OpenStore): number => callsToday(store, Date.now()).tokens;
  /** A daemon's start over this store, and what it wrote in its log. */
  const boot = (store: OpenStore): readonly string[] => { const said: string[] = []; reconcileReservations(store, (line) => { said.push(line); }); return said; };
  /** The log line for a chat answer cut off with `held` tokens held for it. */
  const cutWords = (held: number, more = ''): unknown => expect.stringMatching(new RegExp(`^a chat answer was cut off when Briefy stopped; ${humanTokens(held)} tokens it reserved and did not report are counted as used${more} \\(call [\\w-]+\\)$`, 'u'));
  const FOR_ITS_TRIES = `, for the ${String(TRIES)} tries it may have made`;
  /** What holds work that can bill a key today, read `later` than now; `plan`, as work on those adapters alone reads it. */
  const dayLine = (store: OpenStore, later = 0, plan?: readonly string[]) => dayAllowance(store, BUDGET.perDayUsd, Date.now() + later, plan);

  /** A store whose daemon died with one chat call open on each route, each `heard` events in, opened again by the next. */
  const diedOn = async (routes: readonly string[], o: { readonly heard?: readonly StreamEvent[]; readonly cost?: () => number } = {}) => {
    const path = join(await tempDir(), 'store.sqlite'), store = freshStore(path), request = typedLine(store, 'line-1'), { heard = [SAID], ...billing } = o;
    for (const route of routes) {
      const running = chat(store, request, saying([...heard, done(USAGE)]), { path: route, ...billing }).stream(REQUEST)[Symbol.asyncIterator]();
      for (const event of heard) expect(await running.next()).toMatchObject({ value: { type: event.type } });
    }
    store.close();
    return { after: freshStore(path), request, path };
  };
  /** A call on a key, `lost`, begun at `tokens` with no dollars kept for it, as one from before they were kept. */
  const begun = (store: OpenStore, request: Request, o: { readonly model: string; readonly tokens: number }): void => {
    expect(store.beginInvocation({ id: 'lost', parent: request, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: `openai-api:${o.model}`, role: 'front', model: o.model, requestHash: 'request' }, () => o.tokens).ok).toBe(true);
  };

  it('closes a call the daemon died on at the next start: it holds no other work, and is said once', async () => {
    const { after } = await diedOn(['stand-in', A_PLAN]);
    try {
      expect(boot(after)).toEqual([cutWords(MOST), cutWords(MOST)]);
      // A second start books nothing again and says nothing again.
      expect(boot(after)).toEqual([]);
      // Neither bills a key: no day's line holds anything for them.
      expect([callsToday(after, Date.now()), dayLine(after)]).toEqual([{ tokens: 0, usd: 0 }, ok('')]);
    } finally { after.close(); }
  });

  it('holds a key’s call the daemon died on once for every try its connection may have made unseen, in its day', async () => {
    const died = await diedOn([ON_KEY], { cost: () => USD }), counted = () => callsToday(died.after, Date.now());
    const held = { tokens: TRIES * MOST, usd: TRIES * USD };
    try {
      expect([boot(died.after), counted()]).toEqual([[cutWords(TRIES * MOST, FOR_ITS_TRIES)], held]);
      expect(dayLine(died.after)).toEqual(ok('$90.00 spent today, $90.00 of it held for calls that never said what they spent, of a $50 daily ceiling'));
      expect([boot(died.after), counted()]).toEqual([[], held]);
    } finally { died.after.close(); }
  });

  it('closes without a word a call whose usage was whole before the daemon died: nothing more is held for it', async () => {
    const whole = await diedOn([ON_KEY], { heard: [done(USAGE)] });
    try {
      expect([boot(whole.after), tokens(whole.after)]).toEqual([[], 0]);
      expect(whole.after.reservedCalls(whole.request)).toMatchObject({ ok: true, value: [{ usageState: 'complete', cut: false }] });
    } finally { whole.after.close(); }
  });

  it('says what is held for a row from before its dollars were kept as "up to": its size with the room to reason added', async () => {
    const path = join(await tempDir(), 'older.sqlite'), before = freshStore(path), line = typedLine(before, 'line-1');
    begun(before, line, { model: 'gpt-5-nano', tokens: 1_000 });
    before.close();
    const older = freshStore(path);
    try {
      expect(boot(older)).toEqual([`a chat answer was cut off when Briefy stopped; up to 195k tokens it reserved and did not report are counted as used${FOR_ITS_TRIES} (call lost)`]);
      expect(callsToday(older, Date.now()).tokens).toBe(TRIES * 65_000);
    } finally { older.close(); }
  });

  it('charges a call cut off more than a day before the start to no later day', async () => {
    const { after, path } = await diedOn([ON_KEY], { cost: () => USD });
    try {
      const db = openDb(path);
      db.prepare('UPDATE invocations SET at = at - ?').run(2 * DAY);
      db.close();
      expect(boot(after)).toHaveLength(1);
      expect(callsToday(after, Date.now())).toEqual({ tokens: 0, usd: 0 });
    } finally { after.close(); }
  });

  it('never closes a call still running here, whose usage then settles it', () => onLine(async (store, request) => {
    const running = chat(store, request, saying([SAID, done(USAGE)]), { path: ON_KEY }).stream(REQUEST);
    expect(await running[Symbol.asyncIterator]().next()).toMatchObject({ value: SAID });
    expect([boot(store), callsToday(store, Date.now())]).toEqual([[], { tokens: 0, usd: 0 }]);
    await consume(running);
    expect(tokens(store)).toBe(0);
    expect(store.reservedCalls(request)).toMatchObject({ ok: true, value: [{ usageState: 'complete', cut: false }] });
  }));

  it('counts the tries a call said before the daemon died on it', async () => {
    const numbered = await diedOn([A_PLAN], { heard: [retry(1)] });
    try { expect(boot(numbered.after)).toEqual([cutWords(2 * MOST, ', for the 2 tries it may have made')]); } finally { numbered.after.close(); }
  });

  it.each([{ tries: 1, input: 100 }, { tries: 2, input: 5_000 }])('holds an ended call’s reservation once more for each of $tries counted retries on a key, beside its own usage of $input', ({ tries, input }) => onLine(async (store, request) => {
    await consume(chat(store, request, saying([sentAgain(tries, { ...USAGE, input, output: 0 })]), { path: ON_KEY, cost: () => 1 }).stream(REQUEST));
    // Its day holds what its booked usage left of the reservation, and the reservation again for each try before it.
    expect(callsToday(store, Date.now())).toEqual({ tokens: Math.max(0, MOST - input) + tries * MOST, usd: tries });
  }));

  const REDIRECTED: StreamEvent = { ...done(USAGE), usageObservation: { usage: USAGE, completeness: 'complete', terminal: true, incompleteReason: UNCOVERED } };
  it.each([
    { why: 'a retry nobody numbered', route: A_PLAN, events: [retry(null), done(USAGE)] },
    { why: 'a problem beside the retry', route: ON_KEY, events: [sentAgain(1, USAGE), HELPERS_CUT] },
    { why: 'a transport that counted no try', route: ON_KEY, events: [REDIRECTED] },
    { why: 'two counts that disagree', route: A_PLAN, events: [done(USAGE), done({ ...USAGE, output: 8 })] },
  ])('holds no other work for an ended call that never said all it used: $why', ({ route, events }) => onLine(async (store, request) => {
    await consume(chat(store, request, saying(events), { path: route }).stream(REQUEST));
    expect([dayLine(store), dayLine(store, 0, [route])]).toEqual([ok(''), ok('')]);
  }));

  it('holds a call whose count never reached its end at its reservation, not at that count', () => onLine(async (store, request) => {
    await consume(chat(store, request, saying([{ type: 'alive', usageObservation: { usage: USAGE, completeness: 'complete' } }]), { path: ON_KEY }).stream(REQUEST));
    // The 100 it did report are booked, and the rest of its reservation is held beside them.
    expect(tokens(store)).toBe(MOST - USAGE.input);
  }));

  it('reserves the output cap its path really sends, not the one it was asked for', () => onLine(async (store, request) => {
    await consume(chat(store, request, { ...saying([]), outputCap: () => 64_000 }, { path: ON_KEY }).stream(REQUEST));
    expect(tokens(store)).toBe(MOST - REQUEST.maxOutputTokens + 64_000);
  }));

  it('holds its dollars in the day it began, on a key alone', () => onLine(async (store, request) => {
    const lost = (path: string, events: readonly StreamEvent[]) => consume(chat(store, request, saying(events), { path, cost: () => USD }).stream(REQUEST));
    await lost('stand-in', []);
    await lost(ON_KEY, []);
    // Its last try is booked; the one before it is held.
    await lost(ON_KEY, [sentAgain(1, USAGE)]);
    expect(dayLine(store)).toEqual(ok('$90.00 spent today, $60.00 of it held for calls that never said what they spent, of a $50 daily ceiling'));
    // A plan's own reading of the day holds none of it, and neither does a day begun after these calls.
    expect([dayLine(store, 0, ['stand-in']), dayLine(store, 2 * DAY)]).toEqual([ok(''), ok('')]);
  }));

  it('holds its tokens in the day it began once it has ended, where the day is read and where a dispatch is reserved', () => onLine((store, request) => {
    begun(store, request, { model: 'unpriced', tokens: 8_000_600 });
    // Still running here, it is in no day's line yet.
    expect(dayLine(store)).toEqual(ok(''));
    expect(store.endInvocation('lost', { outcome: 'cancelled' }).ok).toBe(true);
    const ask = reservationIdentity(store, '1');
    expect(reserveDayTokens(store, ask, BUDGET.perDayUsd, Date.now())).toMatchObject({ ok: true, value: { id: null } });
    expect([dayLine(store), dayLine(store, 2 * DAY)]).toEqual([ok('8001k tokens on a key today, of a 8000k daily ceiling'), ok('')]);
  }));

  it('prices a row from before its dollars were kept at its model’s dearest, with the room to reason it left out', () => onLine((store, request) => {
    begun(store, request, { model: 'gpt-5-nano', tokens: 199_936_000 });
    expect(store.endInvocation('lost', { outcome: 'error' }).ok).toBe(true);
    const held = callsToday(store, Date.now());
    expect([held.tokens, Math.round(held.usd * 100) / 100]).toEqual([200_000_000, 80]);
    expect(dayLine(store)).toEqual(ok('$80.00 spent today, $80.00 of it held for calls that never said what they spent, of a $50 daily ceiling'));
  }));
});

describe('a call of a raw route’s leg', () => {
  it('is sent where its day can hold its most tokens, and not where it cannot', () => {
    const store = freshStore(), now = Date.now(), at = { dayUsd: BUDGET.perDayUsd, now };
    try {
      const ask = reservationIdentity(store, '1');
      // Room for the leg's claim, the day's last thousand tokens.
      expect(store.addUsage({ taskId: null, workerId: 'raw-openai-9', path: 'worker', role: '', input: BUDGET.perDayTokens - 1_000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }).ok).toBe(true);
      expect(reserveDayTokens(store, ask, BUDGET.perDayUsd, now)).toMatchObject({ ok: true, value: { held: '' } });
      expect(callFit(store, ask, 900, at)).toMatchObject({ ok: true, value: { held: '' } });
      const over = callFit(store, ask, 1_100, at);
      expect(over.ok && over.value.held).toContain('nothing of the day\'s token limit on a key is left');
    } finally { store.close(); }
  });

  it('never reaches the provider once refused, and the turn ends in the words it was held in', async () => {
    let sent = 0;
    const provider = standInProvider(async function* (): AsyncGenerator<StreamEvent> { sent += 1; yield await Promise.resolve(done(USAGE)); });
    const worker = rawAdapter({ id: 'raw-openai', model: 'stand-in', window: 100_000, quota: 'api', open: () => provider }).spawn(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('deny') }));
    const heard = [];
    for await (const event of worker.send('do a thing', undefined, undefined, { callRoom: () => 'the day is spent' })) heard.push(event);
    expect([sent, heard.at(-1)]).toMatchObject([0, { type: 'error', message: 'the day is spent' }]);
  });
});
