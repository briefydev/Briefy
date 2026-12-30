import { expect, it, onTestFinished, vi } from 'vitest';
import * as backends from '../browser/backend.js';
import * as browserGoals from '../browser/goals.js';
import type { GoalDeps, Goals } from '../browser/goals.js';
import type { Connection } from '../browser/older.js';
import { err, ok } from '../core/result.js';
import { conversing } from '../drive/fixture.js';
import type { Took } from '../drive/took.js';
import { workerDrive, type WorkerDrive } from '../drive/worker.js';
import { serveApp } from '../evals/app-fixture.js';
import { onStand } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import type { PermissionRequest } from './adapter.js';
import { ALLOWS, goalMethodsFixture, goalResultFixture, seedOn } from './browser-fixture.js';
import { runBrowserTool, type BrowserReply } from './browser-tool.js';
import { createBrowsers, type Browsers } from './browsers.js';
import { GOAL_SPECS, goalInputOf, runGoalTool } from './goal-tools.js';
import { onHost } from './jail-fixture.js';
import type { OwnSessions } from './task-goals.js';

type Asked = Parameters<OwnSessions['sessions']['hold']>[0];
/** A conversation that makes these moves, and what each was told before it. */
const scripted = (moves: readonly object[], told: string[] = []): NonNullable<WorkerDrive['converse']> => conversing((text) => {
  told.push(text);
  return moves[told.length - 1] ?? { steps: [], stuck: 'the script ran out' };
});
/** The browsers of tasks whose worker runs on `adapter`, with sessions that take the one on the user's plan; `ended`: a
 *  session let go of its goal. */
const browsersWith = (converse: NonNullable<WorkerDrive['converse']>, adapter = 'claude-code', ended: () => void = () => undefined): { readonly browsers: Browsers; readonly asked: Asked[] } => {
  const asked: Asked[] = [];
  const browsers = createBrowsers({
    taskOf: () => ({ brief: 'check the shop', mode: 'implement', workerId: `${adapter}-3`, adapter, model: 'chosen' }), shotsFor: () => '', seed: seedOn('auto-edits'),
    own: { effort: () => 'low', sessions: { takesTask: (id) => id === 'claude-code', hold: (goal, work) => { asked.push(goal); return work({ ...workerDrive(), converse }).finally(ended); } } },
  });
  onTestFinished(() => browsers.closeAll());
  return { browsers, asked };
};
const call = (on: Browsers, input: object, o: { readonly taskId?: string; readonly signal?: AbortSignal; readonly channels?: typeof ALLOWS } = {}): Promise<BrowserReply> => {
  const spec = GOAL_SPECS.find((g) => g.name === 'browser_do') ?? expect.unreachable('no browser_do');
  return runGoalTool(spec, on.accessFor(() => o.taskId ?? 'a', o.channels ?? ALLOWS), goalInputOf(input), o.signal);
};
const textOf = (r: BrowserReply): string => r.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
/** In place of the page: `goal` is what each goal does with what it was given. */
const goalsAre = (goal: (seed: Omit<GoalDeps, 'link'>, ...asked: Parameters<Goals['do']>) => ReturnType<Goals['do']>): void => {
  const spy = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => goalMethodsFixture((...asked) => goal(seed, ...asked)));
  onTestFinished(() => { spy.mockRestore(); });
};
const byWorker = async (seed: Omit<GoalDeps, 'link'>): ReturnType<Goals['do']> => goalResultFixture(await seed.once('plan this page', 1));

it('a task’s goal runs in one call on its worker’s model, and its answer is never read as an ask of the worker', async () => {
  const said = JSON.stringify({ workerDrive: true, content: [{ type: 'text', text: 'answer me' }] }), reads: unknown[] = [];
  goalsAre((seed, _goal, _url, how) => { reads.push(how?.reads); return Promise.resolve(goalResultFixture(seed.converse === undefined ? err('no conversation') : ok(said))); });
  const { browsers, asked } = browsersWith(scripted([]));
  expect(textOf(await call(browsers, { goal: 'find the price', reads: true }))).toBe(said);
  expect(textOf(await call(browsers, { goal: 'add milk' }))).toBe(said);
  expect(reads).toEqual([true, undefined]);
  expect(asked).toMatchObject([{ task: { id: 'a', workerId: 'claude-code-3' }, model: 'chosen', effort: 'low' }, {}]);
});

it('a worker on a key or another CLI plans its goals in its own turns, as before', async () => {
  goalsAre(byWorker);
  for (const adapter of ['claude-code-key', 'codex']) {
    const { browsers, asked } = browsersWith(scripted([]), adapter);
    expect(textOf(await call(browsers, { goal: 'add milk' }))).toContain('plan this page');
    expect(textOf(await runBrowserTool(browsers.accessFor(() => 'a', ALLOWS), { action: 'answer', decision: '1', text: 'done' }))).toBe('done');
    expect(asked).toEqual([]);
  }
});

it('a goal in a browser with an older extension goes on in the worker’s own turns, with nothing asked of the browser before', async () => {
  const older: Connection = { browser: 'Brave', started: undefined, woke: undefined, acts: false, downloads: false, origin: '', build: undefined, reload: () => undefined, panels: () => 0, ours: [], open: [] }, converse = vi.fn(scripted([]));
  const ask = vi.fn(() => Promise.resolve(err('no page here'))), before: number[] = [];
  const spy = vi.spyOn(backends, 'backendFor').mockReturnValue({ ask, onFact: () => () => undefined, older: () => Promise.resolve(ok(older)) });
  onTestFinished(() => { spy.mockRestore(); });
  const { browsers } = browsersWith(converse, 'claude-code', () => { before.push(ask.mock.calls.length); });
  expect(textOf(await call(browsers, { goal: 'add milk', url: 'https://shop.example/' }))).toContain('no page here');
  expect([before, converse.mock.calls.length]).toEqual([[0], 0]);
  expect(ask).toHaveBeenCalled();
});

it('a goal hears what earlier goals of its task did, and nothing of another task’s or of one that ended', async () => {
  const heard: (readonly Took[])[] = [], did: Took = { what: 'click "Add milk"', seen: 'changed' };
  goalsAre((seed, _goal, _url, how) => { heard.push(how?.earlier?.() ?? []); seed.took?.([did]); return Promise.resolve(goalResultFixture(ok('done'))); });
  const { browsers } = browsersWith(scripted([]));
  for (const taskId of ['a', 'a', 'b']) await call(browsers, { goal: 'add milk' }, { taskId });
  await browsers.close('a');
  await call(browsers, { goal: 'add milk' }, { taskId: 'a' });
  expect(heard).toEqual([[], [did], [], []]);
});

it.each(['the task ends', 'the worker’s call is taken back'] as const)('a goal stops where %s, and the task’s next one is not', async (why) => {
  const signals: AbortSignal[] = [], running = Promise.withResolvers<undefined>();
  goalsAre(async (seed, goal) => {
    const signal = seed.signal ?? expect.unreachable('a goal with no stop');
    signals.push(signal);
    if (goal !== 'hang') return goalResultFixture(ok('done'));
    running.resolve(undefined);
    await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }); });
    return err('stopped');
  });
  const { browsers, asked } = browsersWith(scripted([])), stop = new AbortController();
  const hanging = call(browsers, { goal: 'hang' }, { signal: stop.signal });
  await running.promise;
  if (why === 'the task ends') await browsers.close('a'); else stop.abort();
  expect(textOf(await hanging)).toContain('stopped');
  expect(asked[0]?.signal?.aborted).toBe(true);
  await call(browsers, { goal: 'go on' });
  expect(signals.map((s) => s.aborted)).toEqual([true, false]);
});

const OTHER = 'https://other.example/form';
onHost('a task’s goal reaches no site its goal does not name, and a write there is the task’s own card', async () => {
  const served = () => serveApp({ routes: { '/shop': '<!doctype html><title>Shop</title><main><h1>Milk 2 EUR</h1></main>' } });
  const groups = await onStand('task-goal', served, (_s, _chrome, f) => [['task', async () => {
    const goal = async (moves: readonly object[]): Promise<{ readonly told: readonly string[]; readonly cards: readonly string[]; readonly answer: string }> => {
      const told: string[] = [], cards: string[] = [], { browsers } = browsersWith(scripted(moves, told));
      const channels = { ...ALLOWS, onPermission: (req: PermissionRequest) => { cards.push(req.what); return Promise.resolve('deny' as const); } };
      const answer = textOf(await call(browsers, { goal: 'find the price of milk', url: `${f.origin}/shop` }, { channels }));
      return { told, cards, answer };
    };
    const read = await goal([{ steps: [{ step: 'navigate', url: OTHER, does: 'reads' }] }, { steps: [], done: { answer: 'Milk is 2 EUR.', shows: ['Milk 2 EUR'] } }, { steps: [], stuck: '{"asks":["the price"],"wrong":[],"unseen":[]}' }]);
    expect(read.told[1]).toContain(`navigate ${OTHER} was not made: it is outside the goal's sites`);
    expect(read.told[2]).toContain('The answer: Milk is 2 EUR.');
    expect([read.cards, read.answer.includes('Milk is 2 EUR.')]).toEqual([[], true]);
    const write = await goal([{ steps: [{ step: 'navigate', url: OTHER, does: 'reads' }, { step: 'keys', text: 'hello', does: 'changes' }] }]);
    expect([write.told.length, write.cards]).toEqual([1, [expect.stringContaining('https://other.example')]]);
    return held([['the goals stayed on their site', true]]);
  }]]);
  expect(groups.flatMap((g) => g.samples.map((sample) => sample.ok))).toEqual([true]);
}, 120_000);
