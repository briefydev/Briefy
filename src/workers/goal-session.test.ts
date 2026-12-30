import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { channel } from '../core/channel.js';
import { BROWSER_GOAL } from '../browser/words.js';
import { err, ok, type Result } from '../core/result.js';
import type { WorkerDrive } from '../drive/worker.js';
import { DEVICE_GOAL } from '../device/words.js';
import { seedStore } from '../memory/fixture.js';
import { keysChanged, useKeyRing } from '../providers/keys.js';
import { pricedIds } from '../providers/models-fixture.js';
import { toldAnew, toldIn } from '../providers/claude-billed.js';
import { failedUsage, type Dispatch, type Provider, type StreamEvent } from '../providers/types.js';
import { goalSessions, spareSession, type GoalSessions } from './goal-session.js';

const USED: StreamEvent = { type: 'done', usage: { input: 31, output: 7, cacheRead: 4, cacheWrite: 0 }, finish: 'stop', providerTtftMs: 1 };
/** The session of a goal, whose model answers every message with the same end; `last`: what its stopped turn says. */
const rig = (o: { readonly last?: StreamEvent; readonly binary?: string | null; readonly roomy?: () => boolean; readonly codexOnPlan?: () => boolean; readonly account?: () => string | null; readonly ends?: Promise<void> } = {}) => {
  const store = seedStore([]), opened: unknown[] = [], ended: string[] = [], said: string[] = [], gone = { now: false };
  onTestFinished(() => { store.close(); });
  const sessions = goalSessions({ day: () => ({ over: '', own: false }), bus: { emit: (e) => { if (e.type === 'turn.unmodeled') said.push(`${e.turnId}: ${e.text}`); return null; } }, store, cwd: '/repo', codexOnPlan: o.codexOnPlan ?? (() => false), spare: spareSession(), account: () => Promise.resolve(o.account === undefined ? 'one' : o.account()), roomy: o.roomy ?? (() => false), binary: () => (o.binary === undefined ? '/installed/cli' : o.binary), open: ({ dispatch, tools, model, effort, binary, cwd }): Provider => {
    opened.push({ model, effort, binary, cwd, tools: tools.map((t) => t.name) });
    return session(dispatch);
  } });
  const session = (answer: Dispatch): Provider => {
    const events = channel<StreamEvent>();
    return {
      id: 'claude-session', toolMode: 'managed', keepsHistory: true,
      stream: () => { void answer('next', { message: 1, answer: { done: { answer: 'it is there' } } }); return events; },
      finish: () => { if (o.last !== undefined) events.push(o.last); events.close(); return Promise.resolve(); },
      gone: () => gone.now,
      close: async () => { await o.ends; ended.push('closed'); },
    };
  };
  const booked = () => { const rows = store.usage({ path: 'chat-browse:t1' }); return rows.ok ? rows.value.map((u) => [u.input, u.output, u.cacheKnown ?? true]) : rows; };
  return { store, sessions, session, opened, ended, booked, gone, said };
};
/** Sessions whose programs end only once `end` is called. */
const slowToEnd = () => {
  const ends = Promise.withResolvers<undefined>();
  return { r: rig({ last: USED, roomy: () => true, ends: ends.promise }), end: () => { ends.resolve(undefined); } };
};
type Whose = { readonly turnId: string; readonly adapter: string } | { readonly task: { readonly id: string; readonly workerId: string } };
/** One goal from its first message to its end. */
const heldOn = (sessions: GoalSessions, model = 'chosen', tool = BROWSER_GOAL, whose: Whose = { adapter: 'claude-code', turnId: 't1' }) => sessions.hold({ ...whose, model, effort: 'low' }, async (drive) => {
  const talk = await drive.converse?.(tool);
  if (talk?.ok !== true) return err('no conversation');
  const said = await talk.value.say({ text: 'the page' });
  await talk.value.close();
  return said.ok ? ok(said.value.move.done?.answer) : err(said.error.why);
});
/** The user's API keys, each of them the one in `kept`. */
const keyRing = (kept: { key: string }) => {
  for (const name of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_API_KEY']) vi.stubEnv(name, '');
  useKeyRing({ sealed: () => kept.key, off: () => false, plan: () => false });
  onTestFinished(() => { useKeyRing(null); vi.unstubAllEnvs(); });
};
/** What a goal leaves behind its result has had its moment. */
const settled = (): Promise<void> => new Promise((done) => { setImmediate(done); });
/** The same, with what a goal leaves behind its result done as well. */
const goalOn = async (...on: Parameters<typeof heldOn>): ReturnType<typeof heldOn> => {
  const result = await heldOn(...on);
  await settled();
  return result;
};

describe('the small session of a browser goal', () => {
  it('takes the CLI on the user’s own sign-in alone, and only where it is installed', () => {
    expect(['claude-code', 'claude-code-key'].map((on) => rig().sessions.takes(on, 'chosen'))).toEqual([true, false]);
    expect(rig({ binary: null }).sessions.takes('claude-code', null)).toBe(false);
  });

  it('takes Codex while the user’s plan pays for it', () => {
    const { takes } = rig({ codexOnPlan: () => true }).sessions;
    expect([takes('codex', null), takes('codex-native', null), rig().sessions.takes('codex', null)]).toEqual([true, false, false]);
  });

  it('takes a task’s goals on the CLI’s own sign-in alone, also where the chat’s are taken on Codex and on a key', () => {
    keyRing({ key: 'a key' });
    const { takes, takesTask } = rig({ codexOnPlan: () => true }).sessions, all = ['claude-code', 'claude-code-key', 'raw-openai', 'codex'];
    expect([all.map((on) => takes(on, 'chosen')), all.map(takesTask)]).toEqual([[true, true, true, true], [true, false, false, false]]);
    expect(rig({ binary: null }).sessions.takesTask('claude-code')).toBe(false);
  });

  it('opens Codex with no other CLI installed, and leaves no session of it waiting', async () => {
    const r = rig({ last: USED, binary: null, codexOnPlan: () => true, roomy: () => true });
    expect(await goalOn(r.sessions, 'chosen', BROWSER_GOAL, { adapter: 'codex', turnId: 't1' })).toEqual(ok('it is there'));
    expect([r.opened, r.ended, r.booked()]).toEqual([[{ model: 'chosen', effort: 'low', binary: null, cwd: '/repo', tools: ['next'] }], ['closed'], [[31, 7, true]]]);
  });

  it('opens no Codex once the plan is left, and prices a goal that a key took over on the way', async () => {
    const [model = ''] = pricedIds(), left = rig({ last: USED });
    expect(await goalOn(left.sessions, model, BROWSER_GOAL, { adapter: 'codex', turnId: 't1' })).toMatchObject({ ok: false });
    expect([left.opened, left.booked()]).toEqual([[], []]);
    const answers = [true, false], r = rig({ last: USED, codexOnPlan: () => answers.shift() ?? false });
    expect(await goalOn(r.sessions, model, BROWSER_GOAL, { adapter: 'codex', turnId: 't1' })).toEqual(ok('it is there'));
    const rows = r.store.usage({ path: 'chat-browse:t1' });
    expect(rows.ok ? rows.value.map((u) => u.costUsd > 0) : rows).toEqual([true]);
  });

  it('holds a goal on a key whose model was named: booked to the key, its cost said, ended at the user’s own limit or on another key, and asked about once at the default', async () => {
    const [model = ''] = pricedIds(), store = seedStore([]), day = { over: '', own: false }, cards: string[] = [];
    onTestFinished(() => { store.close(); });
    let n = 0;
    const path: Provider = {
      async *stream() {
        n += 1;
        yield await Promise.resolve({ type: 'tool_call' as const, call: { id: `c${String(n)}`, name: 'next', input: { message: n, answer: { steps: [] } } } });
        yield { type: 'done', usage: { input: 1_000_000, output: 7, cacheRead: 0, cacheWrite: 0 }, finish: 'tool', providerTtftMs: 1 };
      },
      id: 'anthropic', toolMode: 'dispatch', keepsHistory: false, close: () => Promise.resolve(),
    };
    const sessions = goalSessions({ day: () => day, onKey: () => path, store, cwd: '/repo', binary: () => null, roomy: () => false });
    expect([sessions.takes('claude-code-key', model), sessions.takes('claude-code-key', null)]).toEqual([true, false]);
    const card = (req: { readonly what: string }) => { cards.push(req.what); return Promise.resolve('allowed' as const); };
    const kept = { key: 'the first key' };
    keyRing(kept);
    await sessions.hold({ adapter: 'claude-code-key', turnId: 't1', model, effort: 'low' }, async (drive) => {
      const talk = await drive.converse?.(BROWSER_GOAL);
      if (talk?.ok !== true) return err('no conversation');
      const { say, may, cost, close } = talk.value;
      expect([await may?.(card), (await say({ text: 'the page' })).ok]).toEqual([null, true]);
      expect(cost?.()).toMatch(/^\$\d+\.\d\d$/u);
      day.over = '$51 spent, of a $50 daily ceiling';
      expect([await may?.(card), await may?.(card), cards]).toEqual([null, null, [expect.stringContaining(day.over)]]);
      day.own = true;
      expect(await may?.(card)).toEqual({ by: 'needs user', said: `raise the day’s limit with “/budget day <usd>”, or wait: ${day.over}` });
      Object.assign(day, { over: '', own: false });
      kept.key = 'the second key';
      keysChanged();
      expect(JSON.stringify(await may?.(card))).toMatch(/"needs user".*was changed or switched off/u);
      await close();
      return ok('');
    });
    const rows = store.usage({ path: 'chat-browse:t1' });
    expect(rows.ok ? rows.value.map((u) => [u.workerId, u.costUsd > 0]) : rows).toEqual([['claude-code-key', true]]);
  });

  describe('on a key that needs the user’s yes', () => {
    const KEY = 'sk-a-made-up-key-0123456789';
    /** Goals on that key: the cards put up, and the requests sent. */
    const asked = (answers: readonly ('allowed' | 'refused')[], kept: { key: string; during?: () => void }) => {
      const [model = ''] = pricedIds(), store = seedStore([]), cards: string[] = [], sent: string[] = [], left = [...answers];
      keyRing(kept);
      onTestFinished(() => { store.close(); });
      const path: Provider = {
        id: 'openai', toolMode: 'dispatch', keepsHistory: false, close: () => Promise.resolve(),
        stream: async function* () { sent.push('request'); await Promise.resolve(); yield { type: 'tool_call', call: { id: 'c1', name: 'next', input: { message: 1, answer: { done: { answer: 'it is there' } } } } }; yield USED; },
      };
      const sessions = goalSessions({ day: () => ({ over: '', own: false }), onKey: () => path, store, cwd: '/repo', binary: () => null, roomy: () => false });
      const goal = () => sessions.hold({ adapter: 'raw-openai', turnId: 't1', model, effort: 'low' }, async (drive) => {
        const talk = await drive.converse?.(BROWSER_GOAL) ?? err('no conversation');
        if (!talk.ok) return talk;
        const end = await talk.value.may?.((req) => { cards.push(req.what); kept.during?.(); return Promise.resolve(left.shift() ?? 'refused'); }) ?? null;
        if (end === null) await talk.value.say({ text: 'the page' });
        await talk.value.close();
        return end === null ? ok('ran') : err(`${end.by}: ${end.said}`);
      });
      return { goal, cards, sent };
    };

    it('sends nothing before a no, says how to allow it, and asks the next goal again', async () => {
      const r = asked(['refused', 'refused'], { key: KEY });
      expect(await r.goal()).toEqual(err(expect.stringMatching(/^refused: .*send the goal again and allow it$/u)));
      await r.goal();
      expect([r.cards.length, r.sent]).toEqual([2, []]);
    });

    it('asks once for a key, with an estimate, again for another key, and ends a goal whose key changed', async () => {
      const kept: Parameters<typeof asked>[1] = { key: KEY }, r = asked(['allowed', 'allowed'], kept), change = (key: string) => { kept.key = key; keysChanged(); };
      expect([await r.goal(), await r.goal()]).toEqual([ok('ran'), ok('ran')]);
      expect([r.cards, r.sent.length]).toEqual([[expect.stringMatching(/about \$\d+\.\d\d .*an estimate/u)], 2]);
      change(`${KEY}-another`);
      kept.during = () => { change(`${KEY}-a-third`); };
      expect(await r.goal()).toEqual(err(expect.stringContaining('was changed or switched off')));
      expect([r.cards.length, r.sent.length]).toEqual([2, 2]);
    });
  });

  it('names the CLI, the model and the effort asked for', async () => {
    const named = async (adapter: string, model: string | null, effort: 'low' | null): Promise<unknown> => {
      const on: unknown[] = [];
      await rig({ codexOnPlan: () => true }).sessions.hold({ adapter, turnId: 't1', model, effort }, async (drive) => {
        const talk = await drive.converse?.(BROWSER_GOAL);
        if (talk?.ok === true) { on.push(talk.value.on); await talk.value.close(); }
        return ok('');
      });
      return on;
    };
    expect(await named('claude-code', 'chosen', 'low')).toEqual(['claude-code · chosen · effort low']);
    expect(await named('codex', null, null)).toEqual(['codex · ChatGPT sign-in · its own default model · effort not set']);
  });

  it('holds the goals of a chat on the installed Codex there, on its model and plan, and says why where one goes to a worker', async () => {
    const [model = ''] = pricedIds(), r = rig({ last: USED }), said: string[] = [], opened: unknown[] = [], on: unknown[] = [];
    const chatOn = (chat: string, why?: string) => goalSessions({ day: () => ({ over: '', own: false }),
      store: r.store, cwd: '/repo', binary: () => null, roomy: () => false, codexOnPlan: () => false, spare: spareSession(), chat: () => chat, bus: { emit: (e) => { if (e.type === 'turn.unmodeled') said.push(`${e.turnId}: ${e.text}`); return null; } },
      chatThread: ({ dispatch, effort }) => { opened.push(effort); return Promise.resolve(why === undefined ? ok(r.session(dispatch)) : err(why)); },
    }).chats?.() ?? null;
    const goal = async (drive: WorkerDrive): Promise<Result<string | undefined, string>> => {
      const talk = await drive.converse?.(BROWSER_GOAL);
      if (talk?.ok !== true) return err('no conversation');
      on.push(talk.value.on);
      const move = await talk.value.say({ text: 'the page' });
      await talk.value.close();
      return move.ok ? ok(move.value.move.done?.answer) : err(move.error.why);
    };
    const worker = () => Promise.resolve(ok('a worker did it'));
    expect(chatOn('claude-session:chosen')).toBeNull();
    expect(await chatOn(`codex-native-thread:cli:${model}`)?.hold({ turnId: 't1' }, null, goal, worker)).toEqual(ok('it is there'));
    const rows = r.store.usage({ path: 'chat-browse:t1' });
    expect([on, opened, said, rows.ok ? rows.value.map((u) => [u.askedModel, u.input, u.costUsd]) : rows]).toEqual([[`codex · own login · ${model} · effort not set`], [undefined], [], [[model, 31, 0]]]);
    expect(await chatOn('codex-native-thread:cli', 'signed in with a key')?.hold({ turnId: 't2' }, 'high', goal, worker)).toEqual(ok('a worker did it'));
    expect(said).toEqual([expect.stringMatching(/^t2: .*signed in with a key$/u)]);
  });

  it.each([['what its last turn used', USED, [[31, 7, true]]], ['a turn that said nothing as unknown', undefined, [[0, 0, false]]]] as const)('opens on the user’s model with one tool, and books %s', async (_what, last, rows) => {
    const r = rig(last === undefined ? {} : { last });
    expect(await goalOn(r.sessions)).toEqual(ok('it is there'));
    expect(r.opened).toEqual([{ model: 'chosen', effort: 'low', binary: '/installed/cli', cwd: '/repo', tools: ['next'] }]);
    expect(r.booked()).toEqual(rows);
    expect(r.ended).toEqual(['closed']);
  });

  it('has one session ready for the next goal, on the same model, where the machine has room', async () => {
    let room = true;
    const r = rig({ roomy: () => room });
    await goalOn(r.sessions);
    expect(r.opened).toHaveLength(2);
    // The one that waited answers this goal, and the next one is opened behind it.
    expect(await goalOn(r.sessions)).toEqual(ok('it is there'));
    expect([r.opened.length, r.ended.length]).toEqual([3, 2]);
    // Another model takes a session of its own, and the one that waited is given back.
    room = false;
    await goalOn(r.sessions, 'another');
    expect([r.opened.length, r.ended.length]).toEqual([4, 4]);
    expect(r.opened.at(-1)).toMatchObject({ model: 'another' });
  });

  it('keeps a page’s session from a phone’s goal, and opens none behind work that held no conversation', async () => {
    const r = rig({ roomy: () => true });
    await r.sessions.hold({ turnId: 't1', adapter: 'claude-code', model: 'chosen', effort: 'low' }, () => Promise.resolve(ok('')));
    expect(r.opened).toHaveLength(0);
    await goalOn(r.sessions);
    // The one ready for a page is given back; the phone's goal and the next one on a phone open their own.
    await goalOn(r.sessions, 'chosen', DEVICE_GOAL);
    expect([r.opened.length, r.ended.length]).toEqual([4, 3]);
  });

  it('uses no session that waited since before the user changed their sign-in, or whose sign-in the CLI does not say', async () => {
    let now: string | null = 'one';
    const r = rig({ roomy: () => true, account: () => now }), counts: number[][] = [];
    // Each goal but the first finds one waiting, gives it back unused, opens its own and leaves one for the next.
    for (const by of ['one', 'another', null, null]) {
      now = by;
      await goalOn(r.sessions);
      counts.push([r.opened.length, r.ended.length]);
    }
    expect(counts).toEqual([[2, 1], [4, 3], [6, 5], [8, 7]]);
  });

  it('books a task’s goal on the task and its worker, and neither uses nor leaves a session that waits', async () => {
    const r = rig({ last: USED, roomy: () => true }), chat = { adapter: 'claude-code', turnId: 't1' }, task = { task: { id: '7', workerId: 'claude-code-3' } }, programs: number[][] = [];
    for (const whose of [chat, task, chat]) {
      await goalOn(r.sessions, 'chosen', BROWSER_GOAL, whose);
      programs.push([r.opened.length, r.ended.length]);
    }
    // The chat's second goal takes the session its first one left, and leaves the next.
    expect(programs).toEqual([[2, 1], [3, 2], [4, 3]]);
    expect(r.store.usage({ taskId: '7' })).toMatchObject({ value: [{ workerId: 'claude-code-3', path: 'worker', role: 'browser', input: 31, output: 7, costUsd: 0 }] });
    expect(r.booked()).toHaveLength(2);
  });

  it('books what a goal that was cut off is billed, to the chat and to a task, and tells the chat once who pays', async () => {
    const usage = { input: 31, output: 7, cacheRead: 4, cacheWrite: 0 }, line = 'the plan draws its paid extra usage';
    toldAnew('/repo');
    const r = rig({ last: { type: 'error', message: 'stopped', usageObservation: failedUsage(usage), billedUsd: 0.25, billedSaid: line } }), task = { task: { id: '7', workerId: 'claude-code-3' } };
    for (const whose of [task, { adapter: 'claude-code', turnId: 't1' }, { adapter: 'claude-code', turnId: 't2' }]) await goalOn(r.sessions, 'chosen', BROWSER_GOAL, whose);
    const rows = r.store.usage({});
    expect(rows.ok ? rows.value.map((u) => [u.taskId, u.input, u.costUsd]) : rows).toEqual([['7', 31, 0.25], [null, 31, 0.25], [null, 31, 0.25]]);
    expect([r.said, toldIn('/repo').has(line)]).toEqual([[`t1: ${line}`], true]);
  });

  it('leaves none behind once it is told to stop', async () => {
    const { sessions, opened, ended } = rig({ roomy: () => true });
    expect(await goalOn(sessions)).toEqual(ok('it is there'));
    expect(ended.length).toBe(opened.length - 1);
    await sessions.stop();
    expect(ended.length).toBe(opened.length);
  });

  it('gives the result with its usage booked before the program has ended, and stops only once it has', async () => {
    const { r, end } = slowToEnd();
    expect(await goalOn(r.sessions)).toEqual(ok('it is there'));
    expect([r.booked(), r.opened.length, r.ended.length]).toEqual([[[31, 7, true]], 1, 0]);
    let stopped = false;
    const stop = r.sessions.stop().then(() => { stopped = true; });
    await settled();
    expect(stopped).toBe(false);
    end();
    await stop;
    // None is opened for a next goal once it is told to stop.
    expect([r.opened.length, r.ended.length, r.booked()]).toEqual([1, 1, [[31, 7, true]]]);
  });

  it('opens a session of its own for a goal that comes while the last one’s program still ends, and leaves none over', async () => {
    const { r, end } = slowToEnd(), said = [await goalOn(r.sessions), await goalOn(r.sessions)];
    expect({ said, opened: r.opened.length, ended: r.ended, booked: r.booked() }).toEqual({ said: [ok('it is there'), ok('it is there')], opened: 2, ended: [], booked: [[31, 7, true], [31, 7, true]] });
    end();
    await r.sessions.stop();
    expect(r.ended).toHaveLength(r.opened.length);
  });

  it('gives a session back that no goal came for, and never uses one that ended by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const r = rig({ roomy: () => true });
      await goalOn(r.sessions);
      r.gone.now = true;
      await goalOn(r.sessions);
      expect([r.opened.length, r.ended.length]).toEqual([4, 3]);
      vi.runOnlyPendingTimers();
      await settled();
      expect(r.ended).toHaveLength(4);
    } finally { vi.useRealTimers(); }
  });
});
