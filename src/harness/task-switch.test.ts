import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { emptyTree, reduceTree } from '../ui/tree.js';
import { emptyReport } from '../workers/report.js';
import { capabilityNamed } from '../evals/kit.js';
import { createCurator } from '../memory/curator.js';
import { taskIn, type Store } from '../memory/store.js';
import { unjailed } from '../workers/jail.js';
import type { Leased } from '../workers/pool.js';
import type { AdapterId, Worker, WorkerEvent } from '../workers/adapter.js';
import { announce, leg, settled, type Leg, type Progress } from './legs.js';
import { createCapacity, MOVE, taskCapacity, WAIT } from './capacity.js';
import { createSwitcher, type Wanted } from './task-switch.js';
import { freshStore, recording } from './fixture.js';
import { legProgress, switcherOn } from './task-fixture.js';
import { createAsker, type Asker } from './ask.js';
import { relayUsage } from './legs-usage.js';
import type { Alert } from './watch.js';
import { fakeWorkerDone } from './completion-fixture.js';
import * as salvage from './salvage.js';

type Going = { readonly taskId: string; readonly lease: Lease; readonly effort?: string | undefined };
type Seen = { readonly tuned: (string | null)[]; readonly models: string[]; interrupted: number };
type Lease = { readonly worker: Pick<Worker, 'id' | 'tune' | 'levelOf' | 'retarget'>; readonly adapter: AdapterId; readonly model: string | null };

/** A worker that records what a switch asked of it; `refuse` is the vendor's word for a model its client does not know. */
const leaseOf = (seen: Seen, o: { readonly live: boolean; readonly refuse?: string }): Lease => ({
  adapter: 'raw-openai',
  model: 'gpt-5.5',
  worker: {
    id: 'w1',
    tune: ({ effort }) => {
      seen.tuned.push(effort);
      return Promise.resolve();
    },
    ...(o.live
      ? {
          retarget: (model: string): Promise<Result<string, string>> => {
            seen.models.push(model);
            return Promise.resolve(o.refuse === undefined ? ok(model) : err(o.refuse));
          },
        }
      : {}),
  },
});

const setup = (o: { readonly live: boolean; readonly refuse?: string; readonly store?: Store }) => {
  const seen: Seen = { tuned: [], models: [], interrupted: 0 };
  const lease = leaseOf(seen, o);
  const active = new Map<string, Lease>([['7', lease]]);
  const switches = new Map<string, Wanted>();
  const told = new Map<string, string[]>();
  const boards: string[] = [];
  const events: Stamped[] = [];
  const bus = createBus();
  bus.subscribe((e) => { events.push(e); });
  const switcher = createSwitcher({
    ...(o.store === undefined ? {} : { store: o.store }),
    bus,
    active,
    switches,
    told,
    interrupt: (taskId, verb) => {
      if (!active.has(taskId)) return err(`task #${taskId} is not running`);
      seen.interrupted += 1;
      return ok(`task #${taskId} ${verb}`);
    },
    board: (_taskId, patch) => boards.push(patch.model),
  });
  return { seen, lease, active, switches, told, boards, events, switcher };
};

/** The task's progress as the loop reads it back at the leg's end. */
const heldOf = (t: ReturnType<typeof setup>): Going => t.switcher.held<Going>({ taskId: '7', lease: t.lease });

describe('a running task on another model (task row 50)', () => {
  it('moves the same provider live on its session: no interrupt, the lease and the row on the new model, the effort set now', async () => {
    const t = setup({ live: true });
    const r = await t.switcher.switch('7', { adapter: 'raw-openai', model: 'gpt-5.6-luna', effort: 'high' });
    expect(r.ok && r.value).toMatch(/from its next call — the same session, nothing redone/u);
    expect([t.seen.models, t.seen.tuned, t.seen.interrupted]).toEqual([['gpt-5.6-luna'], ['high'], 0]);
    expect([t.active.get('7')?.model, t.boards, t.switches.size]).toEqual(['gpt-5.6-luna', ['gpt-5.6-luna'], 0]);
    expect(t.events.some((e) => e.type === 'worker.retargeted' && e.model === 'gpt-5.6-luna' && e.effort === 'high')).toBe(true);
    // The running loop reads the moved model and the effort into its progress at the leg's end.
    const held = heldOf(t);
    expect([held.lease.model, held.effort]).toEqual(['gpt-5.6-luna', 'high']);
  });

  it('answers with the level the worker runs at, and keeps the word you typed for the next one', async () => {
    const t = setup({ live: true });
    t.active.set('7', { ...t.lease, worker: { ...t.lease.worker, levelOf: (word) => (word === 'minimal' ? 'low' : null) } });
    const said = async (effort: string): Promise<unknown> => { const r = await t.switcher.switch('7', { adapter: 'raw-openai', effort }); return r.ok && r.value; };
    expect(await said('minimal')).toContain('· low from its next call');
    expect([t.events.at(-1), heldOf(t).effort]).toEqual([expect.objectContaining({ type: 'worker.retargeted', effort: 'low' }), 'minimal']);
    expect(await said('no-level')).toContain('· its own level from its next call');
  });

  it('sets only the effort when the model stays, and `default` gives the leg back to the dial', async () => {
    const t = setup({ live: true });
    await t.switcher.switch('7', { adapter: 'raw-openai', effort: 'low' });
    expect([t.seen.models, t.seen.tuned]).toEqual([[], ['low']]);
    await t.switcher.switch('7', { adapter: 'raw-openai', effort: '' });
    expect(t.seen.tuned).toEqual(['low', null]);
    expect(heldOf(t).effort).toBeUndefined();
  });

  it('rotates at the checkpoint, on the model named, when the vendor refuses it live', async () => {
    const t = setup({ live: true, refuse: 'not described by this version' });
    const r = await t.switcher.switch('7', { adapter: 'raw-openai', model: 'gpt-5.6-terra', note: 'keep the tests' });
    expect(r.ok && r.value).toMatch(/at its checkpoint \(not described by this version\)/u);
    expect([t.seen.interrupted, t.switches.get('7'), t.told.get('7')]).toEqual([1, { adapter: 'raw-openai', model: 'gpt-5.6-terra' }, ['keep the tests']]);
    expect(t.active.get('7')?.model).toBe('gpt-5.5');
  });

  it('rotates to another provider at its checkpoint, the effort kept for every leg after', async () => {
    const t = setup({ live: true });
    const r = await t.switcher.switch('7', { adapter: 'codex', model: 'gpt-5.6-sol', effort: 'xhigh' });
    expect(r.ok && r.value).toMatch(/moves to codex · .* xhigh at its checkpoint/u);
    expect([t.seen.models, t.seen.interrupted, t.switches.get('7')]).toEqual([[], 1, { adapter: 'codex', model: 'gpt-5.6-sol' }]);
    expect(heldOf(t).effort).toBe('xhigh');
  });

  it('cuts the leg once for a second switch while the move is pending: the same move stays, another takes its place (S258)', async () => {
    const store = freshStore();
    store.ensureTask('7', 'do the task', 'implement');
    const t = setup({ live: true, store });
    const terra = { ok: true, value: { switchAdapter: 'codex', switchModel: 'gpt-5.6-terra' } };
    await t.switcher.switch('7', { adapter: 'codex-native', model: 'gpt-5.6-sol' });
    const same = await t.switcher.switch('7', { adapter: 'codex-native', model: 'gpt-5.6-sol' });
    expect(same.ok && same.value).toMatch(/^task #7 is already moving to codex-native · .+ at its checkpoint$/u);
    expect([t.seen.interrupted, t.switches.get('7')]).toEqual([1, { adapter: 'codex-native', model: 'gpt-5.6-sol' }]);
    const other = await t.switcher.switch('7', { adapter: 'codex', model: 'gpt-5.6-terra', note: 'keep the tests' });
    expect(other.ok && other.value).toMatch(/now moves to codex · .+ at its checkpoint instead/u);
    expect([t.seen.interrupted, t.switches.get('7'), t.told.get('7'), store.task('7')]).toMatchObject([1, { adapter: 'codex', model: 'gpt-5.6-terra' }, ['keep the tests'], terra]);
    // Once the leg's end has read the move (tasks.ts proceed) its rotation holds the target and only the row names it:
    // another is not taken — the next worker would clear it, and a `switches` entry would cut that worker's first leg.
    t.switches.delete('7');
    const late = await t.switcher.switch('7', { adapter: 'codex-native' });
    expect(late).toEqual(err('task #7 is already moving to codex · gpt-5.6-terra at its checkpoint — switch again once it has started there'));
    expect([t.seen.interrupted, t.switches.size, store.task('7')]).toMatchObject([1, 0, terra]);
    store.close();
  });

  it('rotates a worker that cannot change model live, and takes nothing while the tester writes or nothing runs', async () => {
    const t = setup({ live: false });
    expect(await t.switcher.retarget('7', { adapter: 'raw-openai', model: 'gpt-5.4' })).toEqual(err('this worker cannot change model live'));
    expect(await t.switcher.retarget('7', { adapter: 'codex', model: 'gpt-5.4' })).toEqual(err('this worker cannot change model live'));
    expect([t.seen.interrupted, t.switches.size]).toEqual([0, 0]);
    await t.switcher.switch('7', { adapter: 'raw-openai', model: 'gpt-5.6-luna' });
    expect([t.seen.interrupted, t.switches.get('7')?.model]).toEqual([1, 'gpt-5.6-luna']);
    const live = setup({ live: true });
    const recovered = await live.switcher.retarget('7', { adapter: 'raw-openai', model: 'gpt-5.4' });
    expect(recovered.ok).toBe(true);
    expect([live.seen.models, live.seen.interrupted]).toEqual([['gpt-5.4'], 0]);
    expect(await t.switcher.switch('8', { adapter: 'codex' })).toEqual(err('task #8 is not running'));
  });
});

afterEach(() => { vi.useRealTimers(); setCatalog(EMPTY_CATALOG); });

/** The owner's reply to the one card, and what it leaves: the word kept, whether the task moved, the cards asked and still up. */
type Reply = {
  readonly answer: string; readonly reply: (asker: Asker) => unknown; readonly line: readonly string[]; readonly allows: boolean; readonly fails: boolean;
  readonly saves: readonly unknown[]; readonly kept: string; readonly moved: boolean; readonly cards: number; readonly up: number;
};
const SOL = ['gpt-6.1-sol', 'gpt-6-sol'];
const said = (word: string) => (asker: Asker): boolean => asker.answer('model-fallback', word);
const MOVED: Reply = { answer: '', reply: said(MOVE), line: SOL, allows: true, fails: false, saves: [[{ modelFallback: 'move' }]], kept: 'move', moved: false, cards: 1, up: 0 };
const REPLIES: readonly Reply[] = [
  { ...MOVED, answer: 'move', moved: true },
  { ...MOVED, answer: 'wait', reply: said(WAIT), saves: [[{ modelFallback: 'wait' }]], kept: 'wait' },
  { ...MOVED, answer: 'excluded', allows: false },
  { ...MOVED, answer: 'other login', line: ['gpt-6.1-sol'] },
  { ...MOVED, answer: 'unanswered', reply: () => 0, saves: [], kept: '', up: 1 },
  { ...MOVED, answer: 'cancelled', reply: (asker) => asker.denyAll(), saves: [], kept: '', cards: 2, up: 1 },
  { ...MOVED, answer: 'not saved', fails: true, kept: '', moved: true },
];

describe('capacity keeps the task on its login and session', () => {
  // One card for every task and repo now, kept in the config, where each native task had its own card remembered in
  // memory: the owner said once whether a task may leave a model that is down (#2585, #2624, #2572).
  it.each(REPLIES)('asks once, for every task, whether a task may leave a model that is down: $answer', async (c) => {
    vi.useFakeTimers();
    setCatalog({ at: 'today', families: { 'codex-native-thread': [...c.line], 'codex-thread': SOL } });
    const store = freshStore(), bus = createBus(), asker = createAsker(bus);
    store.ensureTask('7', 'keep the work', 'implement');
    store.ensureTask('8', 'keep the work', 'implement');
    store.updateTask('7', { adapter: 'codex-native', model: 'gpt-6.1-sol', state: 'running' });
    const t = setup({ live: true });
    const lease: Lease = { ...t.lease, adapter: 'codex-native', model: 'gpt-6.1-sol' };
    t.active.set('7', lease);
    let kept = '';
    const save = vi.fn(async (patch: { readonly modelFallback: string }): Promise<void> => {
      await Promise.resolve();
      if (c.fails) throw new Error('disk full');
      kept = patch.modelFallback;
    });
    const capacity = taskCapacity({ store, bus, asker, config: () => ({ modelFallback: kept }), save, assign: { allowsModel: (_id, model) => c.allows || model !== 'gpt-6-sol' } }, t.switcher, () => false);
    const cards: Stamped[] = [], notices: string[] = [];
    bus.subscribe((event) => {
      if (event.type === 'question.asked') cards.push(event);
      if (event.type === 'task.alert') notices.push(`#${event.taskId} ${event.detail}`);
    });
    const at = (taskId: string): Progress => legProgress(taskId, {
      ...lease, worker: { ...lease.worker, capability: capabilityNamed('codex-native', 'plan'), async *send() { await Promise.resolve(); yield { type: 'error', message: 'at capacity' }; }, interrupt: () => Promise.resolve(), close: () => Promise.resolve() },
      worktree: { path: '/task', repo: '/repo', branch: 'task', base: '' }, taskId, mode: 'implement', port: 0, warm: false, jail: unjailed(),
    });
    const refusal = (taskId: string): void => { capacity.crowded(at(taskId), 'Selected model is at capacity. Please try a different model.'); };
    refusal('7'); refusal('8');
    expect(cards).toHaveLength(1);
    expect(asker.pending().map((q) => [q.questionId, q.options])).toEqual([['model-fallback', [MOVE, WAIT]]]);
    const turn = vi.fn((p: Progress): Promise<Leg> => {
      expect(p.watch.model(p.lease.model)).toBeNull();
      return Promise.resolve({
        output: null, error: 'Selected model is at capacity. Please try a different model.', cause: { kind: 'capacity' }, touched: false,
        contextTokens: null, window: null, spent: { raw: 0, weighted: 0, cacheRatio: 1 },
      });
    });
    const running = capacity.run(at('7'), 'continue', turn);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.seen.models).toEqual([]);
    c.reply(asker);
    await vi.runAllTimersAsync();
    const result = await running;
    expect([save.mock.calls, kept]).toEqual([c.saves, c.kept]);
    // Four turns on the first model, and four more on the next one only where the owner said move.
    expect([t.seen.models, turn.mock.calls.length]).toEqual(c.moved ? [['gpt-6-sol'], 8] : [[], 4]);
    expect(notices.filter((n) => n === '#7 gpt-6.1-sol at capacity: on gpt-6-sol')).toHaveLength(Number(c.moved));
    expect(notices.filter((n) => n.startsWith('#7 model fallback “Move to the next model” was not saved (disk full)'))).toHaveLength(Number(c.fails));
    // A task spawned while the model is down goes where the owner said, and its row says so.
    expect(capacity.model('codex-native', 'gpt-6.1-sol', '8')).toBe(c.moved ? 'gpt-6-sol' : 'gpt-6.1-sol');
    expect(notices.filter((n) => n === '#8 gpt-6.1-sol at capacity: on gpt-6-sol')).toHaveLength(Number(c.moved));
    expect(result.leg.error).toContain('paused');
    expect(result.leg.error).toContain('/resume to continue');
    expect(result.leg.touched).toBe(true);
    // An answer given is never asked again; one withdrawn is asked at the next outage, and one still up is not doubled.
    refusal('9');
    expect([cards.length, asker.pending().length]).toEqual([c.cards, c.up]);
    announce({ store, bus, curator: createCurator(store, bus), repo: '/repo' }, '7', settled(result.leg), lease.worker.id);
    expect(store.task('7')).toMatchObject({ ok: true, value: { state: 'paused', summary: result.leg.error } });
    store.close();
  });

  it.each(['move', 'wait'] as const)('sends the fresh session after a vendor stall to the next model only on a kept move: %s', (word) => {
    setCatalog({ at: 'today', families: { 'openai-api': ['gpt-5.5', 'gpt-5.4'] } });
    const t = setup({ live: true });
    const say = vi.fn(), ask = vi.fn();
    const capacity = createCapacity<Going>({ move: () => Promise.resolve(err('no live move here')), problem: vi.fn(), say, stopped: () => false, consent: { word: () => word, ask } });
    const going: Going = { taskId: '7', lease: t.lease };
    expect(capacity.instead(going)).toBeNull();
    capacity.down(going, 'can’t connect to the API');
    expect(ask.mock.calls).toEqual([['7', 'gpt-5.5: can’t connect to the API']]);
    expect(capacity.instead(going)).toEqual(word === 'move' ? { adapter: 'raw-openai', model: 'gpt-5.4' } : null);
    expect(say.mock.calls).toEqual(word === 'move' ? [['7', 'gpt-5.5 unreachable: on gpt-5.4']] : []);
  });

  it.each([
    { full: 2, fallbackFull: false, calls: 3, moves: 0, lines: 0 },
    { full: Infinity, fallbackFull: false, calls: 5, moves: 1, lines: 0 },
    { full: Infinity, fallbackFull: true, calls: 8, moves: 1, lines: 1 },
  ])('recovers or exhausts with $full first-model refusals and fallbackFull=$fallbackFull, a line on the row and no card', async (c) => {
    vi.useFakeTimers();
    // This unit uses /task and /repo as stand-ins. Real report persistence is covered with actual checkouts.
    const saved = vi.spyOn(salvage, 'keepReported').mockResolvedValue(ok(null));
    onTestFinished(() => { saved.mockRestore(); });
    setCatalog({ at: 'today', families: { 'openai-api': ['gpt-5.4', 'gpt-5.5', 'gpt-5.3', 'gpt-5.3-other'] }, facts: { 'gpt-5.4': { efforts: c.fallbackFull ? ['medium', 'high'] : ['high', 'xhigh'], fast: false } } });
    const t = setup({ live: true });
    const cards: string[] = [], notices: string[] = [], sent: string[] = [], closed: string[] = [];
    const store = freshStore(), bus = createBus();
    const asker = createAsker(bus);
    const curator = createCurator(store, bus);
    bus.subscribe((e) => {
      if (e.type === 'question.asked') cards.push(e.text);
      if (e.type === 'question.answered') closed.push(e.answer);
      if (e.type === 'task.alert') notices.push(e.detail);
    });
    let calls = 0;
    let recovered = false;
    await t.switcher.switch('7', { adapter: 'raw-openai', effort: 'xhigh' });
    // The owner's kept `move`: no card, and every move said on its row.
    const capacity = taskCapacity({ store, bus, asker, config: () => ({ modelFallback: 'move' }) }, t.switcher, () => false);
    const progress = (taskId: string, lease: Lease): Progress => {
      store.ensureTask(taskId, 'do the task', 'implement');
      return {
        effort: 'xhigh',
        ...legProgress(taskId, {
          ...lease, taskId, mode: 'implement', port: 0, warm: false, jail: unjailed(),
          worktree: { path: '/task', repo: '/repo', branch: 'task', base: '' },
          worker: {
            ...lease.worker, capability: capabilityNamed(lease.adapter, 'api'),
            interrupt: () => Promise.resolve(), close: () => Promise.resolve(),
            async *send(input): AsyncGenerator<WorkerEvent> {
              await Promise.resolve();
              calls += 1; sent.push(input);
              const model = t.active.get(taskId)?.model ?? null;
              const full = !recovered && (taskId === '8' || (model === 'gpt-5.5' ? calls <= c.full : c.fallbackFull));
              yield { type: 'usage', usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 20, window: null, costUsd: 0, model };
              yield full ? { type: 'error', message: 'Selected model is at capacity. Please try a different model.', cause: { kind: 'capacity' } } : { type: 'output', output: emptyReport({ summary: 'done' }) };
            },
          },
        }),
      };
    };
    const start = progress('7', t.lease);
    t.active.set('7', start.lease);
    const finish = (outcome: ReturnType<typeof settled>): void => {
      if (!outcome.ok) {
        expect(announce({ store, bus, curator, repo: '/repo' }, '7', outcome, start.lease.worker.id)).toEqual(ok(undefined));
        return;
      }
      expect(store.updateTask('7', { workerId: start.lease.worker.id, report: JSON.stringify(outcome.value) })).toEqual(ok(undefined));
      expect(fakeWorkerDone(store, '7', bus)).toEqual(ok(undefined));
    };
    const alerts = vi.fn();
    const options = { store, bus, recover: capacity.run };
    const running = leg(options, start, { input: 'do the task', onAlert: alerts });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(3);
    await vi.runAllTimersAsync();
    const result = await running;
    finish(settled(result));
    expect(calls).toBe(c.calls);
    expect(t.seen.models).toHaveLength(c.moves);
    // Out of models, the row says so with the way back: no card, since its one answer asked nothing.
    expect([cards.length, asker.pending().length]).toEqual([0, 0]);
    expect(notices.filter((n) => n.endsWith('— when capacity returns, /resume 7 tries it again'))).toHaveLength(c.lines);
    expect(result.spent.raw).toBe(c.calls);
    expect(result.on.lease.worker).toBe(start.lease.worker);
    expect(alerts).toHaveBeenCalledTimes(0);
    expect(store.tasks()).toMatchObject({ ok: true, value: [{ id: '7', state: c.lines > 0 ? 'failed' : 'done' }] });
    if (c.lines > 0) {
      expect(result.error).toContain('gpt-5.5');
      expect(result.error).toContain('gpt-5.4');
      expect(notices.filter((n) => n.startsWith(result.error ?? '-'))).toHaveLength(1);
    } else {
      expect(result.error).toBeNull();
      expect(result.output).toMatchObject({ kind: 'report', summary: 'done' });
    }
    expect(result.on.lease.model).toBe(c.moves === 0 ? 'gpt-5.5' : 'gpt-5.4');
    expect(notices.filter((n) => n === 'gpt-5.5 at capacity: on gpt-5.4')).toHaveLength(c.moves);
    expect(t.seen.tuned.at(-1)).toBe(c.fallbackFull ? 'high' : 'xhigh');
    expect(sent[0]).toBe('do the task');
    expect(sent.slice(1).every((s) => s.includes('Continue') && s.includes('completed work'))).toBe(true);
    expect(capacity.model('raw-openai', 'gpt-5.3-other')).toBe('gpt-5.3-other');
    expect(capacity.model('codex', 'gpt-5.5')).toBe('gpt-5.5');
    const resumeUntilRecovered = async (): Promise<void> => {
      for (const recovery of [{ worked: false, error: result.error, lines: 2 }, { worked: true, error: null, lines: 2 }]) {
        // The real resume commits queued before announcing it; this fixture drives the leg directly.
        expect(store.updateTask('7', { state: 'queued', fromStates: ['failed'] })).toEqual(ok(undefined));
        bus.emit({ type: 'task.resumed', taskId: '7' });
        recovered = recovery.worked;
        const retry = leg(options, result.on, { input: 'retry the task', onAlert: alerts });
        await vi.runAllTimersAsync();
        const retried = await retry;
        finish(settled(retried));
        expect(retried.error).toBe(recovery.error);
        expect([asker.pending().length, notices.filter((n) => n.endsWith('/resume 7 tries it again')).length]).toEqual([0, recovery.lines]);
      }
      expect([cards.length, closed.length]).toEqual([0, 0]);
      expect(calls).toBe(c.calls + 5);
      const resumed = store.tasks();
      expect(resumed.ok && resumed.value.find((r) => r.id === '7')?.state).toBe('done');
    };
    if (c.lines > 0) await resumeUntilRecovered();
    if (c.moves > 0 && c.lines === 0) {
      const second = progress('8', { ...t.lease, worker: { ...t.lease.worker, id: 'w2' }, model: capacity.model('raw-openai', 'gpt-5.5', '8') });
      expect(second.lease.model).toBe('gpt-5.4');
      expect(notices.filter((n) => n === 'gpt-5.5 at capacity: on gpt-5.4')).toHaveLength(2);
      t.active.set('8', second.lease);
      const next = leg(options, second, { input: 'next task', onAlert: alerts });
      await vi.runAllTimersAsync();
      const stopped = await next;
      expect(calls).toBe(9);
      expect(t.seen.models).toEqual(['gpt-5.4']);
      expect(cards).toHaveLength(0);
      expect(notices.filter((n) => n === `${stopped.error ?? '-'} — when capacity returns, /resume 8 tries it again`)).toHaveLength(1);
      expect(stopped.error).toContain('gpt-5.5 and gpt-5.4 at capacity');
      expect(capacity.model('raw-openai', 'gpt-5.5')).toBe('gpt-5.4');
      vi.setSystemTime(Date.now() + 180_000);
      expect(capacity.model('raw-openai', 'gpt-5.5')).toBe('gpt-5.5');
    }
    store.close();
  });

  const LINE = ['gpt-5.5', 'gpt-5.4'];
  const NO_NEXT = '; no next model is listed for this login and model line';
  const ASKED = ['7', 'gpt-5.5: 529 overloaded'];
  it.each([
    { why: 'no catalog', line: [], turns: 4, problems: 1, models: [], ask: ASKED, error: NO_NEXT },
    { why: 'different line', line: ['gpt-5.5', 'gpt-5.4-other'], turns: 4, problems: 1, models: [], ask: ASKED, error: NO_NEXT },
    { why: 'other login', line: [], turns: 4, problems: 1, models: [], ask: ASKED, error: NO_NEXT },
    { why: 'live refusal', line: LINE, turns: 4, problems: 1, models: ['gpt-5.4'], ask: ASKED, error: 'live fallback gpt-5.4 refused: model unavailable' },
    { why: 'stopped', line: LINE, turns: 1, problems: 0, models: [], ask: ASKED, error: '529 overloaded' },
    { why: 'ordinary error', line: LINE, turns: 1, problems: 0, models: [], ask: undefined, error: 'invalid request' },
    // The owner's wait pauses the task where it stands: no problem card, no failure.
    { why: 'kept waiting', line: LINE, turns: 4, problems: 0, models: [], ask: ASKED, error: 'paused gpt-5.5 at capacity: 529 overloaded; resume when capacity returns; /resume to continue' },
  ])('refuses unsafe fallback or stops waiting: $why', async (c) => {
    vi.useFakeTimers();
    setCatalog({ at: 'today', families: { 'openai-api': [...c.line], 'codex-thread': LINE } });
    const t = setup({ live: true, ...(c.why === 'live refusal' ? { refuse: 'model unavailable' } : {}) });
    const problem = vi.fn(), say = vi.fn(), ask = vi.fn();
    const capacity = createCapacity<Going>({
      move: async (p, model) => {
        const r = await t.switcher.retarget(p.taskId, { adapter: p.lease.adapter, model });
        return r.ok ? ok(t.switcher.held(p)) : r;
      },
      problem, say, stopped: () => c.why === 'stopped', consent: { word: () => (c.why === 'kept waiting' ? 'wait' : 'move'), ask },
    });
    const turn = vi.fn(async (): Promise<Leg> => {
      await Promise.resolve();
      return { output: null, error: c.why === 'ordinary error' ? 'invalid request' : '529 overloaded', cause: c.why === 'ordinary error' ? undefined : { kind: 'capacity' }, touched: false, contextTokens: null, window: null, spent: { raw: 0, weighted: 0, cacheRatio: 1 } };
    });
    const running = capacity.run({ taskId: '7', lease: t.lease }, 'do the task', turn);
    await vi.runAllTimersAsync();
    const result = await running;
    expect([turn.mock.calls.length, problem.mock.calls.length, ask.mock.calls[0], t.seen.models]).toEqual([c.turns, c.problems, c.ask, c.models]);
    expect([t.seen.interrupted, t.switches.size]).toEqual([0, 0]);
    expect(result.leg.touched).toBe(c.turns > 1);
    expect(result.leg.error).toContain(c.error);
  });
});

const ORIGINAL = 'gpt-6.1-sol', SWITCHED = 'gpt-6-astra';
const usage = (model: string): Extract<WorkerEvent, { type: 'usage' }> => ({
  type: 'usage', usage: EMPTY_USAGE, contextTokens: 1, costUsd: 0, window: null, model,
});

/** Builder and tester calls share a lease shape; each case supplies the session's own behavior. */
const assignedLease = (worker: Pick<Worker, 'id' | 'send' | 'retarget'>, mode: Leased['mode']): Leased => ({
  taskId: '7', adapter: 'codex-native', model: ORIGINAL, mode, warm: false, port: 0,
  worktree: { repo: '/r', path: '/r', base: '', branch: `${mode}/models` }, jail: unjailed(),
  worker: {
    capability: capabilityNamed('codex-native', 'plan', [ORIGINAL, SWITCHED]),
    interrupt: () => Promise.resolve(), close: () => Promise.resolve(), ...worker,
  },
});

describe('the assigned model while calls finish', () => {
  it.each(['first call', 'later call'])('moves the watch and board live during the %s, keeps old usage billed, and detects an unasked change afterwards', async (when) => {
    const store = freshStore(), { bus, seen } = recording();
    let tree = emptyTree();
    bus.subscribe((event) => { tree = reduceTree(tree, event); });
    const rows: (readonly (string | null | undefined)[])[] = [], alerts: Alert[] = [], targets: string[] = [];
    const record = (): void => { rows.push([taskIn(store, '7')?.model, tree.workers['builder']?.model]); };
    const lease = assignedLease({
      id: 'builder',
      retarget: (model) => { targets.push(model); return Promise.resolve(ok(model)); },
      async *send(): AsyncGenerator<WorkerEvent> {
        if (when === 'later call') yield usage(ORIGINAL);
        await switcher.switch('7', { adapter: 'codex-native', model: SWITCHED });
        yield { type: 'context', contextTokens: 1, model: ORIGINAL };
        record();
        yield usage(ORIGINAL);
        record();
        yield usage(SWITCHED);
        record();
        yield usage(ORIGINAL);
      },
    }, 'investigate');
    store.ensureTask('7', 'inspect routing', 'investigate');
    store.updateTask('7', { state: 'running', adapter: lease.adapter, workerId: lease.worker.id, model: ORIGINAL });
    const switcher = switcherOn({ store, bus }, lease);
    try {
      const p = switcher.held(legProgress('7', lease));
      await leg({ store, bus }, p, { input: 'continue', onAlert: (alert) => { alerts.push(alert); } });
      expect(targets).toEqual([SWITCHED]);
      expect.soft(rows).toEqual([[SWITCHED, SWITCHED], [SWITCHED, SWITCHED], [SWITCHED, SWITCHED]]);
      expect.soft(alerts).toEqual([{ kind: 'model-mismatch', detail: `served ${ORIGINAL}, task started on ${SWITCHED}` }]);
      const billed = store.usage({ taskId: '7' });
      const models = [...(when === 'later call' ? [ORIGINAL] : []), ORIGINAL, SWITCHED, ORIGINAL];
      expect(billed.ok && billed.value.map((row) => row.model)).toEqual(models);
      expect(seen.flatMap((e) => e.type === 'worker.usage' ? [e.model] : [])).toEqual([
        ...(when === 'later call' ? [ORIGINAL] : []), ORIGINAL, ORIGINAL, SWITCHED, ORIGINAL,
      ]);
    } finally { store.close(); }
  });

  it('keeps the builder assignment when a previous tester reports usage', () => {
    const store = freshStore(), { bus } = recording();
    const lease = assignedLease({
      id: 'tester',
      async *send(): AsyncGenerator<WorkerEvent> { yield await Promise.resolve(usage(ORIGINAL)); },
    }, 'implement');
    store.ensureTask('7', 'build on the tests', 'implement');
    store.updateTask('7', { workerId: 'builder', adapter: 'codex-native', model: SWITCHED });
    try {
      relayUsage({ store, bus }, { ...legProgress('7', lease), role: 'tester' }, usage(ORIGINAL));
      expect(taskIn(store, '7')).toMatchObject({ workerId: 'builder', model: SWITCHED });
      const billed = store.usage({ taskId: '7' });
      expect(billed.ok && billed.value.map((row) => [row.role, row.model])).toEqual([['tester', ORIGINAL]]);
    } finally { store.close(); }
  });
});
