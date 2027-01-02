// #180, #181 and #183 (2026-10-13): one API key the vendor refused, three tasks failed the same way. A refused login is
// not the work failing: the task pauses with the fix in its words, and nothing moves it to another way of paying.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { faulted, withCause } from '../core/fault.js';
import type { Failed } from './quota.js';
import { plansBack, SPENT_PLAN } from '../providers/openai-fixture.js';
import { KEYS } from '../providers/keys.js';
import { createRouteRefusals, noStart, refusedLogin, workerLoginCheck } from './login-refused.js';
import * as pools from '../workers/pool.js';
import { mustBoot, NO_AUTH, observed, oneActAdapter, rowOf } from '../evals/kit.js';
import { fixtureRepo } from '../workers/fixture.js';
import { asAdapterId } from '../workers/adapter.js';
import { announce, pausedOutcome } from './legs.js';
import { NO_QUOTA, recordedHarness, settled } from './fixture.js';
import type { Assign, Placement } from './assign.js';
import { answerLease, answerRunner } from './model-fixture.js';
import { createTaskRunner } from './tasks.js';
import type { Store } from '../memory/store.js';
import { alsoAnswers, createAsker } from './ask.js';
import { closeLeftCards } from './cards-left.js';
import { afterRestart, goOn, queueAfterRestart } from './restart.js';
import { ownerPaused } from './park.js';
import { forRepo } from '../memory/store-repo.js';
import { phoneCuts } from '../clients/phone-renew.js';
import { BY_YOU } from '../tools/types.js';
import { cutHolds } from './merge-wait.js';

/** The CLI's own words for a key its vendor refused (task #180's row). */
const REFUSED: Failed = { error: 'Invalid API key · Fix external API key', cause: { kind: 'login' } };
/** A shared plan's usage gone, as its error reaches the runner. */
const SPENT: Failed = { error: SPENT_PLAN, cause: { kind: 'spent' } };
const routeRows = (store: Store) => {
  const tasks = store.tasks();
  if (!tasks.ok) throw tasks.error;
  return tasks.value.map(({ id, state, taskPin }) => ({ id, state, taskPin })).sort((a, b) => a.id.localeCompare(b.id));
};

/** Task 1 on the only worker there is, which fails at once with `error`: the row and what the bus said of it. */
const endedWith = async ({ error, cause }: Failed, refused = false, starts = 1) => {
  const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
  let otherCalls = 0;
  const spare = oneActAdapter(() => { otherCalls += 1; return { type: 'error', message: 'unexpected fallback' }; });
  const first = oneActAdapter(() => ({ type: 'error', message: error, ...withCause(cause) }));
  const { b, seen } = observed(await mustBoot({ adapters: [{ ...first, capability: { ...first.capability, id: 'codex' } }, { ...spare, capability: { ...spare.capability, id: 'raw-ollama' } }], cwd, db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' }));
  if (b.runner === null) throw new Error('this boot has no runner');
  const selected: Record<string, string> = {};
  if (refused) b.quota?.refused('codex', { error, cause });
  for (let n = 1; n <= starts; n += 1) {
    const id = String(n), line = 'inspect a.txt, b.txt, c.txt and d.txt';
    b.store.ensureTask(id, line, 'investigate');
    expect(b.tasks.pin(id, 'codex')).toMatchObject({ ok: true });
    selected[id] = rowOf(b, id)?.taskPin ?? '';
    await b.runner.run(id, line, 'investigate');
  }
  const row = rowOf(b, '1');
  if (row === null) throw new Error('the first task was not recorded');
  const { state, summary } = row;
  const tasks = routeRows(b.store), goals = b.store.goals();
  const pending = b.asker.pending();
  await b.stop();
  return { state, summary, seen, otherCalls, pending, tasks, goals, selected };
};

describe('a login the vendor refused', () => {
  it('pauses the task with its fix, never fails it', async () => {
    const { state, summary, seen, otherCalls } = await endedWith(REFUSED);
    expect(otherCalls).toBe(0);
    expect(state).toBe('paused');
    expect(summary).toContain('paste a working key with /key, or sign in again');
    expect(seen.some((e) => e.type === 'task.failed')).toBe(false);
    expect(seen.some((e) => e.type === 'task.paused')).toBe(true);
  }, 30_000);

  it('holds repeated starts behind one incident card without a repair or billing switch', async () => {
    const r = await endedWith(REFUSED, false, 3);
    expect(r.pending).toHaveLength(1);
    expect(r.seen.filter((e) => e.type === 'question.asked')).toHaveLength(1);
    expect(r.otherCalls).toBe(0);
    expect(r.tasks).toEqual(['1', '2', '3'].map((id) => ({ id, state: 'paused', taskPin: r.selected[id] })));
    expect(r.goals).toEqual({ ok: true, value: [] });
    expect(r.seen.filter((e) => e.type === 'task.failed')).toEqual([]);
    expect(r.seen.filter((e) => e.type === 'task.alert' && e.wait?.kind === 'card').map((e) => e.type === 'task.alert' ? e.wait?.on : '')).toEqual(Array.from({ length: 3 }, () => r.pending[0]?.questionId));
  }, 30_000);

  it('holds a sharing refusal and asks without spending on another route', async () => {
    try {
      for (const refused of [false, true]) {
        const { state, summary, seen, otherCalls } = await endedWith(SPENT, refused);
        expect(state).toBe('paused');
        expect(summary).toContain('choose another login or plan explicitly');
        expect(otherCalls).toBe(0);
        expect(seen.some((e) => e.type === 'question.asked')).toBe(true);
        expect(seen.some((e) => e.type === 'task.failed')).toBe(false);
      }
    } finally { plansBack(); }
  }, 30_000);

  // S206: "… or use an API key instead" is a plan's usage limit, not a refused key: nothing to sign in to.
  it('never reads a plan’s usage limit as a refused login', () => {
    const spent = faulted(SPENT_PLAN, SPENT);
    expect(refusedLogin(spent)).toEqual(err(expect.stringContaining('paused')));
    expect(noStart('codex', 'x', SPENT).detail).toBe("codex → x · couldn't start");
    expect(noStart('codex', 'x', REFUSED).detail).toBe('codex → x · not signed in — its login lapsed');
  });

  it('keeps the full unsupported-capability error instead of asking for another login', () => {
    const message = JSON.stringify({ error: { message: 'Remove unsupported input items or use an API key instead.', type: 'invalid_request_error', param: 'input', code: 'subscription_sharing_unsupported_capability' } }, null, 2);
    const failed = err(message);
    expect(refusedLogin(failed)).toBe(failed);
    expect(noStart('codex', 'x', { error: message })).toEqual({ detail: "codex → x · couldn't start", why: message });
  });

  it('any other start failure is still the task failing', async () => {
    const { state } = await endedWith({ error: 'spawn ENOENT: the CLI is not installed' });
    expect(state).toBe('failed');
  }, 30_000);
});

const restartState = (h: ReturnType<typeof recordedHarness>) => {
  const asker = createAsker(h.bus);
  closeLeftCards(h.store, h.bus, asker);
  return { asker, found: afterRestart(h.store, h.bus, h.repo, {}) };
};

/** Drive the production hold boundary with diagnostic facts, without a CLI or account. */
const holdsOn = () => {
  const h = recordedHarness(), picks = new Map<string, Placement>(), ready = new Set<string>();
  const quota = { ...NO_QUOTA };
  const login = vi.fn((pick: Placement, role: string) => Promise.resolve({ ready: ready.has(pick.adapter), line: `${role}: ${pick.adapter}:${pick.model ?? ''} — signed out — sign in: use the vendor CLI` }));
  const resume = vi.fn((id: string) => {
    h.store.updateTask(id, { state: 'queued', summary: '' });
    h.bus.emit({ type: 'task.resumed', taskId: id });
    return Promise.resolve();
  });
  const options = { ...h, quota, login, current: (id: string) => picks.get(id), resume };
  const holds = createRouteRefusals(options);
  const recoveries: { readonly holds: ReturnType<typeof createRouteRefusals>; readonly asker: ReturnType<typeof createAsker> }[] = [];
  const restart = () => {
    holds.stop();
    const { asker, found } = restartState(h);
    const recovered = createRouteRefusals({ ...options, asker });
    recoveries.push({ asker, holds: recovered });
    return { asker, holds: recovered, restore: async () => {
      goOn(found, { ...h, updated: [], resume, restoreHolds: recovered.restore });
      await recovered.recheck();
    } };
  };
  const start = async (id: string, pick: Placement) => {
    picks.set(id, pick);
    h.store.ensureTask(id, 'inspect the failure', 'investigate');
    const result = await holds.check({ taskId: id, pick, mode: 'investigate' });
    if (result !== null) announce(h, id, result, '');
    return result;
  };
  const close = () => { holds.stop(); for (const r of recoveries) { r.holds.stop(); r.asker.denyAll(); } h.asker.denyAll(); h.store.close(); };
  const restored = async () => { const next = restart(); await next.restore(); return next; };
  return { ...h, holds, picks, ready, login, quota, resume, start, close, restart, restored };
};

const heldRestart = async () => {
  const h = holdsOn();
  onTestFinished(h.close);
  await h.start('1', { adapter: 'codex', model: null });
  return h;
};

/** A selected route whose doctor can change while the sole slot is occupied. */
const queuedOn = async (o: { readonly ready?: boolean; readonly admits?: boolean }) => {
  const h = recordedHarness();
  const f = answerRunner(h, answerLease(() => { throw new Error('held work must not send'); }));
  let ready = o.ready ?? false;
  const runner = createTaskRunner({ ...f.options, ...(o.ready === undefined ? {} : { login: () => Promise.resolve({ ready, line: 'worker: selected route — signed out', ...(o.admits === undefined ? {} : { admits: o.admits }) }) }) });
  f.compile.mockResolvedValue({ brief: 'inspect the failure', refused: 'recovered admission reached compilation' });
  await f.slots.take('occupied', f.options.repo);
  const runs: ReturnType<typeof runner.run>[] = [], ids: string[] = [];
  const start = (tasks: string[]) => {
    ids.push(...tasks);
    const next = tasks.map((id) => runner.run(id, 'inspect the failure', 'investigate'));
    runs.push(...next);
    return Promise.all(next);
  };
  const close = async () => {
    await settled();
    for (const id of ids) runner.kill(id, 'user');
    await Promise.all(runs);
    runner.stop(); f.runner.stop(); h.asker.denyAll(); h.store.close();
  };
  const recover = async () => {
    ready = true;
    h.bus.emit({ type: 'settings.changed', what: 'login' });
    await settled();
  };
  return { ...h, ...f, runner, start, close, recover, lapse: () => { ready = false; }, release: () => { f.slots.release(f.options.repo, 'occupied'); } };
};

describe('worker admission uses the sign-in doctor', () => {
  it('restores one incident card across restarts and resumes each cleared hold once', async () => {
    const h = holdsOn();
    onTestFinished(h.close);
    for (const id of ['1', '2', '3']) await h.start(id, { adapter: 'codex', model: null });
    const card = h.asker.pending()[0]?.questionId;
    // What pays for the CLI may change while a task is held: its route is the same.
    h.picks.set('2', { adapter: 'codex', model: null, billed: true });
    const next = await h.restored();
    expect(next.asker.pending().map((q) => q.questionId)).toEqual([card]);
    expect(h.resume).not.toHaveBeenCalled();
    h.ready.add('codex');
    h.bus.emit({ type: 'settings.changed', what: 'login' });
    await next.holds.recheck();
    await next.holds.recheck();
    expect(h.resume.mock.calls.map(([id]) => id)).toEqual(['1', '2', '3']);
    expect(next.asker.pending()).toEqual([]);
    next.holds.stop();
    const again = await h.restored();
    expect(h.resume).toHaveBeenCalledTimes(3);
    expect(again.asker.pending()).toEqual([]);
  });

  it.each(['Keep paused', 'owner pause', 'changed route'] as const)('retains %s through restart recovery', async (pause) => {
    const h = await heldRestart();
    if (pause === 'Keep paused') h.asker.answer(h.asker.pending()[0]?.questionId ?? '', pause);
    if (pause === 'owner pause') h.store.updateTask('1', { summary: 'paused by the owner' });
    if (pause === 'changed route') h.picks.set('1', { adapter: 'codex', model: 'another model' });
    h.ready.add('codex');
    const next = await h.restored();
    expect(h.resume.mock.calls).toEqual([]);
    expect(routeRows(h.store).map((r) => r.state)).toEqual(['paused']);
    // Keep paused is the user's own decision: only their /resume lifts it, whatever the login does next.
    const row = h.store.task('1');
    expect(row.ok ? row.value?.heldBy : 'unread').toBe(pause === 'Keep paused' ? 'user' : undefined);
    expect(next.asker.pending()).toEqual([]);
  });

  it('keeps a restored incident behind its goal pause until the user resumes the goal', async () => {
    const h = await heldRestart();
    const goal = h.store.addGoal('inspect the incident');
    if (!goal.ok) throw goal.error;
    h.store.updateTask('1', { goalId: goal.value });
    h.store.updateGoal(goal.value, { state: 'awaiting', summary: ownerPaused(goal.value), heldBy: 'user' });
    h.ready.add('codex');
    const next = await h.restored();
    expect([h.resume.mock.calls.length, next.asker.pending().length]).toEqual([0, 1]);
    expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'paused' } });
    expect(h.store.updateGoal(goal.value, { state: 'running', summary: '', heldBy: '' }).ok).toBe(true);
    h.bus.emit({ type: 'goal.resumed', goalId: goal.value });
    await next.holds.recheck();
    expect(h.resume).toHaveBeenCalledExactlyOnceWith('1', expect.stringContaining('signed out'));
    expect(next.asker.pending()).toEqual([]);
  });

  it.each(['before its login is back', 'while its login is asked about', 'before a restart'])('starts and lands nothing of a cut-off phone’s held task, cut off %s, and starts the user’s own', async (when) => {
    const h = holdsOn(), there = forRepo(h.store, '/work/closed'), slow = Promise.withResolvers<undefined>();
    onTestFinished(h.close);
    const [theirs = '', own = ''] = (['phone', 'typed'] as const).map((kind) => {
      const filed = there.addTaskFrom({ kind, ref: 'l1' }, 'inspect the failure', 'investigate');
      return filed.ok ? filed.value : '';
    });
    for (const id of [theirs, own]) await h.start(id, { adapter: 'codex', model: null });
    const cut = () => phoneCuts({ repos: { all: () => [], moving: () => [] }, store: h.store, bus: h.bus }).renews(() => Promise.resolve(ok('')))({}, undefined, () => Promise.resolve('here'));
    const asking = when === 'while its login is asked about';
    if (!asking) expect((await cut()).ok).toBe(true);
    h.ready.add('codex');
    if (when === 'before a restart') await h.restored();
    else {
      h.login.mockClear();
      if (asking) h.login.mockImplementationOnce(() => slow.promise.then(() => ({ ready: true, line: 'worker: selected route ready' })));
      h.bus.emit({ type: 'settings.changed', what: 'login' });
      await vi.waitFor(() => { expect(h.login).toHaveBeenCalled(); });
      if (asking) expect((await cut()).ok).toBe(true);
      slow.resolve(undefined);
      await h.holds.recheck();
    }
    expect(h.resume.mock.calls.map(([id]) => id)).toEqual([own]);
    expect(h.store.task(theirs)).toMatchObject({ ok: true, value: { state: 'paused', summary: pausedOutcome(BY_YOU) } });
    expect([theirs, own].map((id) => cutHolds(h.store, id) !== null)).toEqual([true, false]);
  });

  it('reports unreadable recovery history without restoring a partial incident', async () => {
    const h = await heldRestart();
    const next = h.restart();
    const history = vi.spyOn(h.store, 'recent').mockReturnValue(err(new Error('incident history unavailable')));
    try {
      await next.restore();
      expect(h.resume).not.toHaveBeenCalled();
      expect(next.asker.pending()).toEqual([]);
      expect(h.seen.at(-1)).toMatchObject({ type: 'task.alert', kind: 'no-start', detail: 'sign-in recovery failed: incident history unavailable' });
      history.mockRestore();
      await next.restore();
      expect(next.asker.pending()).toHaveLength(1);
    } finally { history.mockRestore(); }
  });

  it('shows a failed diagnostic on its restored card and recovers on a later event', async () => {
    const h = await heldRestart();
    h.login.mockRejectedValue(new Error('doctor unavailable after restart'));
    const next = await h.restored();
    const detail = h.seen.flatMap((e) => e.type === 'task.alert' && e.taskId === '1' ? [e.detail] : []).at(-1);
    expect(detail).toContain('doctor unavailable after restart');
    expect(h.resume).not.toHaveBeenCalled();
    h.login.mockResolvedValue({ ready: true, line: 'worker: selected route ready' });
    h.bus.emit({ type: 'settings.changed', what: 'login' });
    await next.holds.recheck();
    expect(h.resume).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown recorded route and reports why recovery is held', async () => {
    const h = await heldRestart();
    const recorded = h.seen.find((e) => e.type === 'task.alert' && e.routeHold !== undefined);
    if (recorded?.type !== 'task.alert' || recorded.routeHold === undefined) throw new Error('missing incident record');
    h.bus.emit({ ...recorded, routeHold: { ...recorded.routeHold, adapter: 'uninstalled-route' } });
    h.ready.add('codex');
    const next = await h.restored();
    expect(h.seen.at(-1)).toMatchObject({ type: 'task.alert', detail: 'sign-in recovery failed: invalid incident route for task #1' });
    expect([next.asker.pending().length, h.resume.mock.calls.length]).toEqual([0, 0]);
  });

  it('enqueues starts without an extra async admission turn when no diagnostic is installed', async () => {
    const h = await queuedOn({});
    const runs = h.start(['1', '2']);
    try {
      await Promise.resolve();
      expect(h.slots.state()).toMatchObject({ taken: 1, waiting: 2 });
      expect(h.asker.pending()).toEqual([]);
      expect(h.runner.pause('1').ok).toBe(true);
      expect(h.runner.pause('2').ok).toBe(true);
      await runs;
      expect(h.slots.state()).toMatchObject({ taken: 1, waiting: 0 });
    } finally { await h.close(); }
  });

  it('starts work on a route whose row only notes a problem, such as a local window too small for the chat', async () => {
    const h = await queuedOn({ ready: false, admits: true });
    const runs = h.start(['1']);
    try {
      await settled();
      expect([routeRows(h.store).filter((r) => r.state === 'paused'), h.asker.pending()]).toEqual([[], []]);
      expect(h.runner.pause('1').ok).toBe(true);
      await runs;
    } finally { await h.close(); }
  });

  it.each([false, true])('holds signed-out queued work behind one card without waiting for capacity; keep paused: %s', async (keepPaused) => {
    const h = await queuedOn({ ready: false });
    const ids = ['1', '2', '3'];
    const runs = h.start(ids);
    try {
      await settled();
      expect(routeRows(h.store).map(({ id, state }) => ({ id, state }))).toEqual(ids.map((id) => ({ id, state: 'paused' })));
      expect(h.slots.state()).toMatchObject({ taken: 1, waiting: 0 });
      expect([h.compile.mock.calls.length, h.acquire.mock.calls.length]).toEqual([0, 0]);
      expect(h.seen.filter((e) => e.type === 'question.asked')).toHaveLength(1);
      const card = h.asker.pending()[0]?.questionId ?? '';
      expect(h.seen.filter((e) => e.type === 'task.alert' && e.wait?.kind === 'card').map((e) => e.type === 'task.alert' ? e.wait?.on : '')).toEqual(ids.map(() => card));
      await runs;
      if (keepPaused) expect(h.asker.answer(card, 'Keep paused')).toBe(true);
      await h.recover();
      expect(h.seen.filter((e) => e.type === 'task.resumed').map((e) => e.taskId)).toEqual(keepPaused ? [] : ids);
      expect(h.slots.state()).toMatchObject({ taken: 1, waiting: keepPaused ? 0 : 3 });
      h.release();
      await settled();
      expect(h.compile).toHaveBeenCalledTimes(keepPaused ? 0 : 3);
      expect(h.acquire).not.toHaveBeenCalled();
      expect(h.slots.state()).toMatchObject({ taken: 0, waiting: 0 });
      expect(h.seen.filter((e) => e.type === 'task.failed')).toEqual([]);
      expect(h.store.goals()).toEqual({ ok: true, value: [] });
    } finally { await h.close(); }
  });

  it('returns a granted slot when the route lapsed in the queue and preserves a queued user pause on recovery', async () => {
    const h = await queuedOn({ ready: true });
    const runs = h.start(['1', '2']);
    try {
      await settled();
      expect(h.slots.state()).toMatchObject({ taken: 1, waiting: 2 });
      expect(h.runner.pause('2').ok).toBe(true);
      h.lapse();
      h.release();
      await runs;
      expect(h.slots.state()).toMatchObject({ taken: 0, waiting: 0 });
      const refused = h.store.task('1');
      expect(refused.ok ? refused.value?.summary : '').toContain('signed out');
      expect(h.store.task('2')).toMatchObject({ ok: true, value: { state: 'paused', summary: 'paused by you; /resume to continue' } });
      expect(h.compile).not.toHaveBeenCalled();
      expect(h.asker.pending()).toHaveLength(1);
      await h.recover();
      expect(h.seen.filter((e) => e.type === 'task.resumed').map((e) => e.taskId)).toEqual(['1']);
      expect(h.compile).toHaveBeenCalledTimes(1);
      expect(h.store.task('2')).toMatchObject({ ok: true, value: { state: 'paused', summary: 'paused by you; /resume to continue' } });
      expect(h.acquire).not.toHaveBeenCalled();
      expect(h.asker.pending()).toEqual([]);
    } finally { await h.close(); }
  });

  it('uses the real role diagnostic for a missing API key and skips host probes for injected workers', async () => {
    const h = recordedHarness();
    try {
      const deps = { store: h.store, loginEvents: h.bus };
      const check = workerLoginCheck({}, NO_AUTH, deps);
      expect(await check.login?.({ adapter: 'raw-openai', model: 'chosen', billed: true }, 'reviewer')).toEqual({
        ready: false, line: 'reviewer: raw-openai:chosen — OpenAI API key — sign in: /key openai',
      });
      expect(check.loginEvents).toBe(h.bus);
      expect(workerLoginCheck({ adapters: [] }, NO_AUTH, deps)).toEqual({});
    } finally { h.store.close(); }
  });

  it.each([false, true])('holds worker and reviewer starts before compilation, preserving their scope on admission and recovery (restart: %s)', async (restart) => {
    const h = recordedHarness();
    const f = answerRunner(h, answerLease(() => { throw new Error('a signed-out worker must not send'); }));
    const brief = 'inspect the failure';
    const rank = vi.fn<Assign['rank']>((task) => [{ adapter: task.spec === brief ? 'raw-openai' : 'codex', model: null }]);
    const login = vi.fn((_pick: Placement, role: string) => Promise.resolve({ ready: false, line: `${role}: codex — signed out — sign in: vendor login` }));
    const options = { ...f.options, assign: { ...f.options.assign, rank }, login };
    let runner = createTaskRunner(options);
    let asker = h.asker;
    try {
      await runner.run('1', brief, 'investigate');
      await runner.run('2', brief, 'review');
      expect(f.compile).not.toHaveBeenCalled();
      expect(f.acquire).not.toHaveBeenCalled();
      expect(login.mock.calls.map(([, role]) => role)).toEqual(['worker', 'reviewer']);
      expect(login.mock.calls.map(([pick]) => pick.adapter)).toEqual(['raw-openai', 'raw-openai']);
      expect(h.asker.pending()).toHaveLength(1);
      expect(h.seen.filter((e) => e.type === 'task.paused').map((e) => e.taskId)).toEqual(['1', '2']);
      if (restart) {
        const card = asker.pending()[0]?.questionId;
        runner.stop();
        const recovered = restartState(h);
        asker = recovered.asker;
        runner = createTaskRunner({ ...options, asker });
        goOn(recovered.found, {
          ...h, updated: [], resume: () => Promise.resolve(),
          ...queueAfterRestart({ runner, assign: options.assign, offers: () => [] }, h),
        });
        expect(asker.pending().map((q) => q.questionId)).toEqual([card]);
      }
      rank.mockClear();
      login.mockResolvedValue({ ready: true, line: 'selected key is ready' });
      f.compile.mockResolvedValue({ brief, refused: 'recovered admission reached compilation' });
      h.bus.emit({ type: 'settings.changed', what: 'key' });
      await settled();
      expect(rank.mock.calls[0]?.[0]).toMatchObject({ taskId: '1', spec: brief });
      expect(f.compile).toHaveBeenCalledTimes(2);
      expect(f.acquire).not.toHaveBeenCalled();
      expect(asker.pending()).toEqual([]);
      expect(h.seen.filter((e) => e.type === 'task.resumed').map((e) => e.taskId)).toEqual(['1', '2']);
    } finally { runner.stop(); f.runner.stop(); asker.denyAll(); h.asker.denyAll(); h.store.close(); }
  });

  it('shares a key incident across models and resumes its holds when the doctor clears it', async () => {
    const other = KEYS.find((key) => key.cli !== undefined);
    const cli = asAdapterId(other?.cli ?? '');
    if (other === undefined || cli === null) throw new Error('a key with both API and CLI routes is required');
    const h = holdsOn();
    try {
      await h.start('1', { adapter: 'raw-openai', model: 'first', billed: true });
      await h.start('2', { adapter: 'raw-openai', model: 'second', billed: true });
      await h.start('3', { adapter: other.worker, model: 'other', billed: true });
      await h.start('4', { adapter: cli, model: 'other', billed: true });
      expect(h.asker.pending()).toHaveLength(2);
      h.ready.add('raw-openai');
      h.bus.emit({ type: 'settings.changed', what: 'key' });
      await h.holds.recheck();
      expect(h.resume.mock.calls.map(([id]) => id)).toEqual(['1', '2']);
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'queued' } });
      expect(h.store.task('3')).toMatchObject({ ok: true, value: { state: 'paused' } });
      expect(h.asker.pending()).toHaveLength(1);
      expect(h.asker.pending()[0]?.text).toContain(other.worker);
      expect(h.seen.some((e) => e.type === 'task.failed')).toBe(false);
    } finally { h.close(); }
  });

  it('resumes all cleared holds without waiting for worker completion and reports resume errors', async () => {
    const h = holdsOn(), running = Promise.withResolvers<undefined>();
    let recovering: Promise<void> | undefined;
    try {
      for (const id of ['1', '2']) await h.start(id, { adapter: 'codex', model: null });
      h.ready.add('codex');
      h.resume.mockImplementation((id) => id === '1' ? running.promise : Promise.reject(new Error('checkout unavailable')));
      recovering = h.holds.recheck();
      await settled();
      expect(h.resume.mock.calls.map(([id]) => id)).toEqual(['1', '2']);
      expect(h.seen.filter((e) => e.type === 'task.alert' && e.taskId === '2').at(-1)).toMatchObject({
        detail: 'sign-in recovered; resume failed: checkout unavailable',
      });
      expect(h.asker.pending()).toEqual([]);
    } finally { running.resolve(undefined); await recovering; h.close(); }
  });

  it.each(['Keep paused', 'settings.changed'] as const)('honors %s while a diagnostic is outstanding', async (trigger) => {
    const h = holdsOn(), started = Promise.withResolvers<undefined>();
    const diagnostic = Promise.withResolvers<{ ready: boolean; line: string }>();
    let recovering: Promise<void> | undefined;
    try {
      await h.start('1', { adapter: 'codex', model: null });
      h.login.mockImplementationOnce(() => { started.resolve(undefined); return diagnostic.promise; });
      recovering = h.holds.recheck();
      await started.promise;
      if (trigger === 'Keep paused') {
        expect(h.asker.answer(h.asker.pending()[0]?.questionId ?? '', trigger)).toBe(true);
      } else {
        h.ready.add('codex');
        h.bus.emit({ type: 'settings.changed', what: 'login' });
      }
      diagnostic.resolve({ ready: trigger === 'Keep paused', line: 'worker: earlier diagnostic result' });
      await recovering;
      if (trigger === 'Keep paused') expect(h.resume).not.toHaveBeenCalled();
      else expect(h.resume).toHaveBeenCalledExactlyOnceWith('1', expect.stringContaining('signed out'));
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: trigger === 'Keep paused' ? 'paused' : 'queued' } });
      expect(h.asker.pending()).toEqual([]);
    } finally { diagnostic.resolve({ ready: true, line: 'worker: ready' }); await recovering; h.close(); }
  });

  it('rechecks the card answer, while preserving a user pause and a changed billing route', async () => {
    const h = holdsOn();
    try {
      for (const id of ['1', '2', '3']) await h.start(id, { adapter: 'codex', model: null });
      h.store.updateTask('2', { summary: 'paused by the owner' });
      h.picks.set('3', { adapter: 'raw-openai', model: 'key', billed: true });
      h.ready.add('codex');
      const resumed = Promise.withResolvers<undefined>();
      h.resume.mockImplementation((id) => { h.store.updateTask(id, { state: 'queued' }); resumed.resolve(undefined); return Promise.resolve(); });
      expect(h.asker.answer(h.asker.pending()[0]?.questionId ?? '', 'Check again')).toBe(true);
      await resumed.promise;
      await h.holds.recheck();
      expect(h.resume.mock.calls.map(([id]) => id)).toEqual(['1']);
      expect(h.store.task('2')).toMatchObject({ ok: true, value: { state: 'paused', summary: 'paused by the owner' } });
      expect(routeRows(h.store).find((r) => r.id === '3')?.state).toBe('paused');
    } finally { h.close(); }
  });

  it('reports diagnostic errors, and leaves absent, stopped and unrelated starts alone', async () => {
    const h = holdsOn();
    try {
      h.login.mockRejectedValue(new Error('status unavailable'));
      expect(await h.holds.check({ taskId: 'missing', pick: undefined, mode: 'investigate' })).toBeNull();
      expect(await h.holds.check({ taskId: 'stopped', pick: { adapter: 'codex', model: null }, mode: 'investigate', killed: true })).toBeNull();
      expect(await h.holds.check({ taskId: 'code', pick: { adapter: 'codex', model: null }, mode: 'investigate', last: err('spawn ENOENT') })).toBeNull();
      expect(h.login).not.toHaveBeenCalled();
      expect(await h.start('1', { adapter: 'codex', model: null })).toEqual(err(expect.stringContaining('sign-in diagnostics unavailable: status unavailable')));
      expect(h.asker.pending()[0]?.text).toContain('status unavailable');
      const paused = h.seen.filter((e) => e.type === 'task.paused').at(-1);
      expect(paused?.taskId).toBe('1');
      expect(paused?.why).toContain('status unavailable');
    } finally { h.close(); }
  });

  it.each([false, true])('keeps a vendor window held even when its sign-in is ready (restart: %s)', async (restart) => {
    const h = holdsOn();
    try {
      h.ready.add('codex');
      h.quota.load = () => Number.POSITIVE_INFINITY;
      await h.start('1', { adapter: 'codex', model: null });
      const live = restart ? await h.restored() : { holds: h.holds, asker: h.asker };
      await live.holds.recheck();
      expect(h.resume).not.toHaveBeenCalled();
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'paused' } });
      expect(live.asker.pending()).toHaveLength(1);
      h.quota.load = () => 0;
      h.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed', utilization: 0, resetsAt: null, window: 'session' });
      await live.holds.recheck();
      expect(h.resume).toHaveBeenCalledExactlyOnceWith('1', expect.stringContaining('selected route refused more usage'));
      expect(live.asker.pending()).toEqual([]);
    } finally { h.close(); }
  });

  it.each([false, true])('shares the incident across repositories and retains its decision (keep paused: %s)', async (keepPaused) => {
    const h = recordedHarness();
    const own = [createAsker(h.bus.forRepo('one')), createAsker(h.bus.forRepo('two'))];
    const askers = own.map((asker) => alsoAnswers(asker, h.asker, () => own));
    let ready = false;
    const resume = vi.fn<(id: string, outcome: string) => Promise<void>>().mockResolvedValue(undefined);
    const pick: Placement = { adapter: 'codex', model: null };
    const controllers = askers.map((asker, n) => createRouteRefusals({
      ...h, asker, bus: h.bus.forRepo(String(n)), loginEvents: h.bus, quota: NO_QUOTA,
      login: () => Promise.resolve({ ready, line: 'worker: codex — signed out' }), current: () => pick, resume,
    }));
    try {
      for (const [n, holds] of controllers.entries()) {
        const taskId = String(n);
        h.store.ensureTask(taskId, 'inspect the failure', 'investigate');
        h.store.updateTask(taskId, { repo: taskId });
        const result = await holds.check({ taskId, pick, mode: 'investigate' });
        if (result !== null) announce(h, taskId, result, '');
      }
      expect(h.seen.filter((e) => e.type === 'question.asked')).toHaveLength(1);
      expect(askers.map((a) => a.pending().length)).toEqual([1, 1]);
      ready = true;
      if (keepPaused) {
        expect(askers[0]?.answer(askers[0].pending()[0]?.questionId ?? '', 'Keep paused')).toBe(true);
        for (const c of controllers) c.stop();
        const asker = createAsker(h.bus.forRepo('1'));
        own.push(asker);
        const recovered = createRouteRefusals({
          ...h, store: forRepo(h.store, '1'), asker, bus: h.bus.forRepo('1'), quota: NO_QUOTA,
          current: () => pick, resume, login: () => Promise.resolve({ ready, line: 'worker: route ready' }),
        });
        controllers.push(recovered);
        recovered.restore();
        await recovered.recheck();
        expect(resume).not.toHaveBeenCalled();
        expect(asker.pending()).toEqual([]);
        return;
      }
      h.bus.forRepo('two').emit({ type: 'settings.changed', what: 'login' });
      await Promise.all(controllers.map((c) => c.recheck()));
      expect(resume.mock.calls.map(([id]) => id).sort()).toEqual(['0', '1']);
      expect(askers.flatMap((a) => a.pending())).toEqual([]);
    } finally { for (const c of controllers) c.stop(); for (const a of own) a.denyAll(); h.store.close(); }
  });
});

describe('a start whose worker may not run with no sandbox', () => {
  it('is made once more on the same CLI, for the reason it ended on, and passes to the next one only after that', async () => {
    const calls: string[] = [], given: unknown[] = [], { createPool } = pools;
    vi.spyOn(pools, 'createPool').mockImplementationOnce((o) => {
      const pool = createPool(o);
      return { ...pool, acquire: (a) => { given.push(a.sandboxedFor); return pool.acquire(a); } };
    });
    const adapters = (['codex', 'raw-ollama'] as const).map((id) => {
      const adapter = oneActAdapter(() => ({ type: 'error', message: 'not here', ...withCause(calls.push(id) === 1 ? { kind: 'sandbox', why: 'its hook is off' } : undefined) }));
      return { ...adapter, capability: { ...adapter.capability, id } };
    });
    const { b, seen } = observed(await mustBoot({ adapters, cwd: await fixtureRepo({ 'a.txt': 'a\n' }, 'base'), db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' }));
    if (b.runner === null) throw new Error('this boot has no runner');
    b.store.ensureTask('1', 'inspect a.txt', 'investigate');
    await b.runner.run('1', 'inspect a.txt', 'investigate');
    await b.stop();
    const [first, again, next] = calls;
    expect(given).toEqual([undefined, 'its hook is off', undefined]);
    expect([again, next]).toEqual([first, first === 'codex' ? 'raw-ollama' : 'codex']);
    expect(seen.filter((e) => e.type === 'task.alert' && e.detail.startsWith(`${first ?? ''} → `))).toHaveLength(1);
  }, 30_000);
});
