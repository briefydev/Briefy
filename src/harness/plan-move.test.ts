// A worker chosen but signed out inside Briefy: workers ran on another plan, the quota the person was saving, with no word.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { err } from '../core/result.js';
import { adapterOf, capabilityNamed, checkpointEvent, mustBoot, NO_AUTH, reportEvent, rowOf } from '../evals/kit.js';
import { tempRepo } from '../workers/fixture.js';
import { bootHarness } from './fixture.js';
import { answerLease, answerRunner } from './model-fixture.js';
import { MOVE_ON, planMoves, WAIT_FOR } from './plan-move.js';
import type { RoleRow } from './roles.js';
import { createTaskRunner } from './tasks.js';

const LOST: RoleRow = { role: 'worker', model: 'plan-cli:strong', by: 'signed out', why: 'other-cli:big is not signed in inside Briefy — sign-in-command signs it in' };
/** The kept answer's key: the folder, the role and where its work would run. */
const MOVE = '/r · worker → plan-cli:strong';

/** A folder's card and its kept answers: `answers` are what the card gets, in turn. */
const folder = (answers: readonly string[], kept: Config['planMoves'] = {}) => {
  let config: Config = { ...DEFAULT_CONFIG, planMoves: kept };
  let asked = 0;
  const ask = vi.fn<(text: string, options: readonly string[]) => Promise<string>>(() => Promise.resolve(answers[asked++] ?? ''));
  const save = vi.fn((patch: (now: Config) => Partial<Config>) => { config = { ...config, ...patch(config) }; return Promise.resolve(); });
  const may = planMoves({ asker: { ask }, repo: '/r', config: () => config, save });
  return { may, ask, kept: () => config.planMoves };
};

/** A runner whose one worker nothing should lease. */
const unused = () => {
  const h = bootHarness();
  return { h, f: answerRunner(h, answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); })) };
};

describe('work moves off the worker you chose only on your word, asked once for each move in a folder', () => {
  it('asks once, says what was lost and where it would run, and keeps the answer for this folder', async () => {
    const f = folder([MOVE_ON]);
    expect([await f.may(LOST), await f.may(LOST)]).toEqual([true, true]);
    expect(f.ask.mock.calls.map(([text, options]) => [text.startsWith(`${LOST.why}.`) && text.includes(LOST.model) && text.endsWith('/role worker clear chooses what is here.'), options])).toEqual([[true, [MOVE_ON, WAIT_FOR]]]);
    expect(f.kept()).toEqual({ [MOVE]: 'move' });
  });

  it('holds every task of the folder on wait, asking nothing more, and asks again after a card withdrawn unanswered', async () => {
    const waits = folder([WAIT_FOR]);
    expect([await waits.may(LOST), await waits.may(LOST), waits.ask.mock.calls.length, waits.kept()]).toEqual([false, false, 1, { [MOVE]: 'wait' }]);
    const withdrawn = folder(['', MOVE_ON]);
    expect([await withdrawn.may(LOST), withdrawn.kept(), await withdrawn.may(LOST), withdrawn.ask.mock.calls.length]).toEqual([false, {}, true, 2]);
  });

  it('reads an answer kept before, and another folder’s answer is not this one’s', async () => {
    const kept = folder([], { [MOVE]: 'move' });
    const other = folder([WAIT_FOR], { '/elsewhere · worker → plan-cli:strong': 'move' });
    expect([await kept.may(LOST), kept.ask.mock.calls.length, await other.may(LOST), other.ask.mock.calls.length]).toEqual([true, 0, false, 1]);
  });

  it('asks again for a move onto another model or of another role: a yes covers only the move it answered', async () => {
    const f = folder([MOVE_ON, WAIT_FOR, MOVE_ON], { '/r': 'move' });
    expect(await f.may(LOST)).toBe(true);
    expect(await f.may({ ...LOST, model: 'api-key:paid' })).toBe(false);
    expect(await f.may({ ...LOST, role: 'reviewer' })).toBe(true);
    expect(f.ask).toHaveBeenCalledTimes(3);
    expect(await f.may({ ...LOST, model: 'api-key:paid' })).toBe(false);
    expect(f.ask).toHaveBeenCalledTimes(3);
  });

  it('pauses a task of a folder that waits, starting no worker, and says the way out', async () => {
    const { h, f } = unused();
    const runner = createTaskRunner({ ...f.options, asker: { ...h.asker, ask: () => Promise.resolve(WAIT_FOR) }, assign: { ...f.options.assign, lost: () => LOST } });
    expect(await runner.run('1', 'add auth', 'investigate')).toEqual(err(expect.stringContaining(`${LOST.why}; this folder waits for it — /role worker clear runs it on what is here`)));
    expect(f.acquire).not.toHaveBeenCalled();
    h.store.close();
  });
});

/** Tasks on the plan's own CLI, which `pays` moves onto a key: each turn sent counts, and `onTurn` runs inside it. */
const onePlanCli = async (o: { readonly pays?: 'plan' | 'api'; readonly onTurn?: (turn: number, move: (to: 'plan' | 'api') => void) => Promise<void> } = {}) => {
  let pays = o.pays ?? 'plan', turns = 0;
  const move = (to: 'plan' | 'api'): void => { pays = to; };
  const capability = { ...capabilityNamed('codex', 'plan'), get quota() { return pays; } };
  const codex = adapterOf(() => async function* () {
    turns += 1;
    await o.onTurn?.(turns, move);
    yield turns === 1 ? checkpointEvent('read the code', ['read one file'], ['read the rest']) : reportEvent('read it');
  }, capability);
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', adapters: [codex], auth: NO_AUTH, preferred: null, workers: 'cold', dial: 'auto-edits' });
  onTestFinished(() => b.stop());
  await b.tasks.setReviewMode('off');
  if (b.runner === null) throw new Error('no runner');
  const cards = () => b.asker.pending().filter((q) => q.options.includes(MOVE_ON));
  return { b, runner: b.runner, move, cards, turns: () => turns, state: (id: string) => rowOf(b, id)?.state };
};
const ASKS = err(expect.stringContaining('would be billed to your'));

describe('work asks before a task moves onto a key the user did not choose', () => {
  it('stops the next leg at one question, holds a resume and a second task on it, and goes on once it is answered', async () => {
    const f = await onePlanCli({ onTurn: (turn, move) => { if (turn === 1) move('api'); return Promise.resolve(); } });
    expect(await f.runner.run('1', 'read the code', 'investigate')).toEqual(ASKS);
    expect([f.turns(), f.state('1'), f.cards().length]).toEqual([1, 'paused', 1]);
    expect(await f.runner.resume('1')).toEqual(ASKS);
    f.b.store.ensureTask('2', 'read the tests', 'investigate');
    f.b.store.updateTask('2', { workerId: 'codex-9', adapter: 'codex' });
    expect(await f.runner.resume('2')).toEqual(ASKS);
    expect([f.turns(), f.cards().length]).toEqual([1, 1]);
    f.b.asker.answer(f.cards()[0]?.questionId ?? '', MOVE_ON);
    await vi.waitFor(() => { expect(f.turns()).toBeGreaterThan(1); }, 10_000);
    expect(f.cards()).toEqual([]);
  }, 30_000);

  it('interrupts a turn already open once a sign-out leaves only the key, and goes on once the plan is back', async () => {
    const f = await onePlanCli({ onTurn: async (turn, move) => {
      if (turn !== 1) return;
      move('api');
      f.b.bus.emit({ type: 'settings.changed', what: '/chatgpt' });
      await vi.waitFor(() => { expect(f.cards()).toHaveLength(1); });
    } });
    expect(await f.runner.run('1', 'read the code', 'investigate')).toEqual(ASKS);
    expect([f.turns(), f.state('1')]).toEqual([1, 'paused']);
    f.move('plan');
    f.b.bus.emit({ type: 'settings.changed', what: '/chatgpt' });
    await vi.waitFor(() => { expect(f.turns()).toBeGreaterThan(1); }, 10_000);
  }, 30_000);

  it('asks nothing of a task whose role the user put on it', async () => {
    const f = await onePlanCli({ onTurn: (turn, move) => { if (turn === 1) move('api'); return Promise.resolve(); } });
    await f.b.front.chooseRole('worker', 'codex');
    await f.runner.run('1', 'read the code', 'investigate');
    expect([f.turns() > 1, f.cards()]).toEqual([true, []]);
  }, 30_000);

  it.each(['review', 'implement'] as const)('leases no worker for a %s task before the answer', async (mode) => {
    const { h, f } = unused();
    const ask = vi.fn(() => Promise.resolve(WAIT_FOR));
    const runner = createTaskRunner({ ...f.options, asker: { ...h.asker, ask }, assign: { ...f.options.assign, onKey: () => ({ ...LOST, model: 'codex with a key', why: 'codex would be billed to your key' }) } });
    f.compile.mockResolvedValue({ brief: 'read it', refused: '' });
    expect(await runner.run('1', 'read it', mode)).toEqual(ASKS);
    expect(await runner.run('2', 'read it', mode)).toEqual(ASKS);
    expect([f.acquire.mock.calls.length, ask.mock.calls.length]).toEqual([0, 1]);
    runner.stop(); f.runner.stop(); h.store.close();
  });
});
