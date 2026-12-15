// A request's calls are held to its room before they are sent (`call-room.ts`, `spend-reservations.ts callFit`; the
// plan's "Budget and context"): a raw route's call that cannot fit is never sent and its leg ends paused, and a chat
// turn or side call its request cannot hold is refused in one sentence; what a sent call reserved holds until its usage
// settles it, and for good when that never comes back.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUDGET } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { observe, rowOf } from '../evals/kit.js';
import { openDb } from '../memory/db.js';
import { SDK_RETRIES } from '../providers/fetch-observation.js';
import type { ChatRequest, Provider, StreamEvent } from '../providers/types.js';
import { tempDir } from '../workers/fixture.js';
import { mostOf, rawAdapter } from '../workers/raw.js';
import { callReserveOn } from './call-room.js';
import { freshStore } from './fixture.js';
import { humanTokens } from './front-format.js';
import { invocationProvider } from './invocation-stream.js';
import { standInProvider, typedLine } from './request-fixture.js';
import { admittedRequest, REQUEST_HELD } from './request-room.js';
import { callsToday, reconcileReservations, reserveDayTokens, roomOfRequest } from './spend-reservations.js';
import { reservationIdentity } from './spend-reservation-fixture.js';
import { allowanceRows, dayAllowance } from './spend.js';

const USAGE = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };
const REQUEST: ChatRequest = { model: 'stand-in', prefix: 'You answer.', messages: [{ role: 'user', content: 'What is running?' }], tools: [], toolChoice: 'none', maxOutputTokens: 200, effort: 'low' };
const MOST = mostOf(REQUEST, {});
/** A provider that answers with `USAGE`, or — `lost` — ends before saying what the call used; `sent`, how often asked. */
const answering = (lost?: 'lost') => {
  let sent = 0;
  const provider = standInProvider(async function* (): AsyncGenerator<StreamEvent> {
    sent += 1;
    if (lost === undefined) yield await Promise.resolve({ type: 'done', usage: USAGE, finish: 'stop', providerTtftMs: null } satisfies StreamEvent);
  });
  return { sent: () => sent, provider };
};
const consume = async (events: AsyncIterable<StreamEvent>): Promise<readonly StreamEvent[]> => { const seen: StreamEvent[] = []; for await (const one of events) seen.push(one); return seen; };

type OpenStore = ReturnType<typeof freshStore>;
type Request = ReturnType<typeof typedLine>;
type Route = { readonly allowance?: number; readonly path?: string; readonly cost?: () => number };
const chat = (store: OpenStore, parent: Request, provider: Provider, { allowance = BUDGET.perTaskRequestTokens, ...route }: Route = {}): Provider =>
  invocationProvider(provider, { store, parent, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: 'stand-in', role: 'front', model: 'stand-in', reserve: callReserveOn(store, () => ({ taskRequestTokens: allowance, goalRequestTokens: allowance })), ...route });

describe('a call made for a request and no leg', () => {
  it('is not sent past its request’s room, and says so in one sentence', async () => {
    const store = freshStore();
    try {
      const request = typedLine(store, 'line-1'), { sent, provider } = answering();
      // A chat turn may not draw the delivery reserve, so an allowance no larger than it holds no turn at all.
      const events = await consume(chat(store, request, provider, { allowance: BUDGET.deliveryReserveTokens }).stream(REQUEST));
      expect(sent()).toBe(0);
      const [said, ...more] = events;
      expect([said?.type, more]).toEqual(['error', []]);
      expect(said?.type === 'error' ? said.message : '').toMatch(/^Not sent: its request has no room left for this call, up to \d+ tokens \([^)]*kept for its review and delivery\); carrying its work on raises its allowance\.$/u);
      expect(store.reservedCalls(request)).toEqual(ok([]));
    } finally { store.close(); }
  });

  it('holds what it reserved until its usage settles it, and for good when none comes back', async () => {
    const store = freshStore();
    try {
      const request = typedLine(store, 'line-1');
      expect(await consume(chat(store, request, answering().provider).stream(REQUEST))).toHaveLength(1);
      await consume(chat(store, request, answering('lost').provider).stream(REQUEST));
      const row = { id: '', role: 'front', retries: 0, usd: null, booked: 0, cut: false, path: 'stand-in', workerId: 'front', model: 'stand-in' };
      const calls = store.reservedCalls(request);
      // Each call's id is its own; everything else it keeps is said here.
      expect(calls.ok ? calls.value.map((call) => ({ ...call, id: '' })) : calls.error).toEqual([{ ...row, reserved: MOST, usage: USAGE, usageState: 'complete' }, { ...row, reserved: MOST, usage: null, usageState: 'incomplete' }]);
      // The settled call counts what it spent, the lost one what it reserved, and the reserve is kept beside them.
      const left = roomOfRequest(store, { request, draws: false }, { open: [], lost: [] }).room;
      expect(left).toBe(BUDGET.perTaskRequestTokens - USAGE.input - MOST - BUDGET.deliveryReserveTokens);
    } finally { store.close(); }
  });
});

describe('a call that can no longer report all it spent', () => {
  const DAY = 86_400_000, TRIES = 1 + SDK_RETRIES, USD = 30;
  const ON_KEY = 'openai-api:gpt-5-nano', A_PLAN = 'codex-native-thread:cli', UNCOVERED = 'SDK transport retried or redirected; aggregate usage is unknown';
  const retry = (attempt: number | null): StreamEvent => ({ type: 'retry', attempt, of: 5, inMs: 0, reason: 'network' });
  const saying = (events: readonly StreamEvent[]): Provider => standInProvider(async function* (): AsyncGenerator<StreamEvent> { await Promise.resolve(); yield* events; });
  const done = (usage: typeof USAGE): StreamEvent => ({ type: 'done', usage, finish: 'stop', providerTtftMs: null });
  /** A key transport's terminal count, its SDK having sent the request again. */
  const sentAgain = (retries: number, usage: typeof USAGE): StreamEvent => ({ ...done(usage), usageObservation: { usage, completeness: 'complete', terminal: true, incompleteReason: UNCOVERED, retries } });
  const HELPERS_CUT: StreamEvent = { type: 'alive', usageObservation: { usage: USAGE, completeness: 'partial', incompleteReason: 'its helpers were cut off' } };
  const SAID: StreamEvent = { type: 'delta', text: 'so ' };
  const heldWhy = (store: OpenStore): string => { const read = allowanceRows(store, {}); return read.ok ? '' : read.error.message; };
  const onLine = async (check: (store: OpenStore, request: Request) => Promise<void> | void): Promise<void> => {
    const store = freshStore();
    try { await check(store, typedLine(store, 'line-1')); } finally { store.close(); }
  };
  /** What the request's line counts against it: what it spent and what its calls hold. */
  const room = (store: OpenStore, request: Request): number => BUDGET.perTaskRequestTokens - BUDGET.deliveryReserveTokens - roomOfRequest(store, { request, draws: false }, { open: [], lost: [] }).room;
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

  it('closes a call the daemon died on at the next start: it holds no other work, its reservation counted once', async () => {
    const { after, request } = await diedOn(['stand-in', A_PLAN]);
    try {
      // Until a start closes them they hold every task, as they always did.
      // Counted, never named by their ids: the reason is read by a person.
      expect(heldWhy(after)).toContain('usage is incomplete: 2 model calls did not report their usage');
      expect(boot(after)).toEqual([cutWords(MOST), cutWords(MOST)]);
      expect([heldWhy(after), room(after, request)]).toEqual(['', 2 * MOST]);
      // A second start books nothing again and says nothing again.
      expect([boot(after), heldWhy(after), room(after, request)]).toEqual([[], '', 2 * MOST]);
      // Neither bills a key: no day's line holds anything for them.
      expect([callsToday(after, Date.now()), dayLine(after)]).toEqual([{ tokens: 0, usd: 0 }, ok('')]);
    } finally { after.close(); }
  });

  it('holds a key’s call the daemon died on once for every try its connection may have made unseen, in its day too', async () => {
    const died = await diedOn([ON_KEY], { cost: () => USD }), counted = () => [heldWhy(died.after), room(died.after, died.request), callsToday(died.after, Date.now())];
    const held = ['', TRIES * MOST, { tokens: TRIES * MOST, usd: TRIES * USD }];
    try {
      expect([boot(died.after), counted()]).toEqual([[cutWords(TRIES * MOST, FOR_ITS_TRIES)], held]);
      expect(dayLine(died.after)).toEqual(ok('$90.00 spent today, $90.00 of it held for calls that never said what they spent, of a $50 daily ceiling'));
      expect([boot(died.after), counted()]).toEqual([[], held]);
    } finally { died.after.close(); }
  });

  it('closes without a word a call whose usage was whole before the daemon died: nothing more is held for it', async () => {
    const whole = await diedOn([A_PLAN], { heard: [done(USAGE)] });
    try {
      expect([boot(whole.after), heldWhy(whole.after), room(whole.after, whole.request)]).toEqual([[], '', USAGE.input]);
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

  it('charges a call cut off more than a day before the start to no later day, and to its request for good', async () => {
    const { after, request, path } = await diedOn([ON_KEY], { cost: () => USD });
    try {
      const db = openDb(path);
      db.prepare('UPDATE invocations SET at = at - ?').run(2 * DAY);
      db.close();
      expect(boot(after)).toHaveLength(1);
      expect([heldWhy(after), room(after, request), callsToday(after, Date.now())]).toEqual(['', TRIES * MOST, { tokens: 0, usd: 0 }]);
    } finally { after.close(); }
  });

  it('never closes a call still running here, whose usage then settles it', () => onLine(async (store, request) => {
    const running = chat(store, request, saying([SAID, done(USAGE)]), { path: ON_KEY }).stream(REQUEST);
    expect(await running[Symbol.asyncIterator]().next()).toMatchObject({ value: SAID });
    expect([boot(store), callsToday(store, Date.now())]).toEqual([[], { tokens: 0, usd: 0 }]);
    await consume(running);
    expect([heldWhy(store), room(store, request)]).toEqual(['', USAGE.input]);
    expect(store.reservedCalls(request)).toMatchObject({ ok: true, value: [{ usageState: 'complete', cut: false }] });
  }));

  it('counts the tries a call said before the daemon died on it, and keeps holding one whose retry nobody numbered', async () => {
    const numbered = await diedOn([A_PLAN], { heard: [retry(1)] });
    try {
      boot(numbered.after);
      expect([heldWhy(numbered.after), room(numbered.after, numbered.request)]).toEqual(['', 2 * MOST]);
    } finally { numbered.after.close(); }
    const unnumbered = await diedOn([A_PLAN], { heard: [retry(null)] });
    try {
      expect(boot(unnumbered.after)).toHaveLength(1);
      expect(heldWhy(unnumbered.after)).toContain('provider retry has no proven aggregate usage coverage');
    } finally { unnumbered.after.close(); }
  });

  it.each([{ on: A_PLAN, tries: 2, input: 100 }, { on: A_PLAN, tries: 1, input: 5_000 }, { on: ON_KEY, tries: 1, input: 100 }, { on: ON_KEY, tries: 2, input: 5_000 }])('holds an ended call’s reservation once more for each of $tries counted retries on $on, beside the $input it used', ({ on, tries, input }) => onLine(async (store, request) => {
    const usage = { ...USAGE, input, output: 0 }, key = on === ON_KEY;
    const heard = key ? [sentAgain(tries, usage)] : [...Array.from({ length: tries }, (_, at) => retry(at + 1)), done(usage)];
    await consume(chat(store, request, saying(heard), { path: on, cost: () => 1 }).stream(REQUEST));
    expect(allowanceRows(store, {})).toMatchObject({ ok: true, value: [{ input }] });
    expect(room(store, request)).toBe(Math.max(MOST, input) + tries * MOST);
    // Its day holds what its booked usage left of the reservation, and the reservation again for each try before it.
    expect(callsToday(store, Date.now())).toEqual(key ? { tokens: Math.max(0, MOST - input) + tries * MOST, usd: tries } : { tokens: 0, usd: 0 });
  }));

  const REDIRECTED: StreamEvent = { ...done(USAGE), usageObservation: { usage: USAGE, completeness: 'complete', terminal: true, incompleteReason: UNCOVERED } };
  it.each([
    { why: 'a retry nobody numbered', route: A_PLAN, events: [retry(null), done(USAGE)] },
    { why: 'a problem beside the retry', route: ON_KEY, events: [sentAgain(1, USAGE), HELPERS_CUT] },
    { why: 'a transport that counted no try', route: ON_KEY, events: [REDIRECTED] },
    { why: 'two counts that disagree', route: A_PLAN, events: [done(USAGE), done({ ...USAGE, output: 8 })] },
  ])('still holds admission for an ended call as before: $why', ({ route, events }) => onLine(async (store, request) => {
    await consume(chat(store, request, saying(events), { path: route }).stream(REQUEST));
    expect(heldWhy(store)).toContain('usage is incomplete');
  }));

  it('holds a call whose count never reached its end at its reservation, not at that count', () => onLine(async (store, request) => {
    await consume(chat(store, request, saying([{ type: 'alive', usageObservation: { usage: USAGE, completeness: 'complete' } }])).stream(REQUEST));
    expect([heldWhy(store), room(store, request)]).toEqual(['', MOST]);
  }));

  it('reserves the output cap its path really sends, not the one it was asked for', () => onLine(async (store, request) => {
    await consume(chat(store, request, { ...saying([]), outputCap: () => 64_000 }).stream(REQUEST));
    expect(room(store, request)).toBe(MOST - REQUEST.maxOutputTokens + 64_000);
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
    expect(reserveDayTokens(store, ask, BUDGET.perDayUsd, Date.now())).toMatchObject({ ok: true, value: { id: null, by: 'day' } });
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
  it('is not sent where its request cannot hold its most tokens, and its leg ends paused', async () => {
    const { sent, provider } = answering();
    const { b } = await observe(rawAdapter({ id: 'raw-ollama', model: 'stand-in', window: 100_000, quota: 'plan', open: () => provider }));
    try {
      // Room for the leg's claim, a thousand tokens past the reserve, and none for a call of the brief's size.
      b.store.ensureTask('1', 'do a thing', 'implement');
      const allowance = BUDGET.deliveryReserveTokens + 1_000;
      expect(admittedRequest(b.store, '1', { taskRequestTokens: allowance, goalRequestTokens: allowance }).ok).toBe(true);
      const outcome = await b.runner?.run('1', 'do a thing', 'implement');
      expect(sent()).toBe(0);
      expect(outcome?.ok === false ? outcome.error : '').toMatch(new RegExp(`^paused — ${REQUEST_HELD}: .*kept for its review and delivery; its work is kept; /resume to continue$`, 'u'));
      expect(rowOf(b, '1')?.state).toBe('paused');
    } finally { await b.stop(); }
  });
});
