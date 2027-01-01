// `briefy pair --new`: who may cut a phone off, what is paused with it, and what the terminal says.
import { z } from 'zod';
import { createBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { CLOSED_ROW, FOR_AN_UPDATE } from '../core/words.js';
import { BY_YOU } from '../tools/types.js';
import { byPhone, type Origin } from '../memory/work-origin.js';
import { forRepo } from '../memory/store-repo.js';
import { taskIn, type Store, type TaskPatch } from '../memory/store.js';
import { pausedOutcome } from '../harness/legs.js';
import { heldByTheDay, ownerPaused } from '../harness/park.js';
import { fakeDone, fakeGoalDone } from '../harness/completion-fixture.js';
import { answerLease, answerRunner } from '../harness/model-fixture.js';
import { CLI, opened, roomsOn, WAIT_MS } from '../harness/rooms-fixture.js';
import { ownWorkIn } from '../memory/store-goals.js';
import * as environment from '../workers/env.js';
import { approveGoal } from '../harness/accepted-goal-fixture.js';
import { bootHarness, freshStore, goalRunnerOn, goalStateIn, goalSummaryIn, offlineFront, recordedHarness, reportDone } from '../harness/fixture.js';
import { waitFor } from '../core/wait.js';
import { expect, it, vi } from 'vitest';
import { onHost } from '../workers/jail-fixture.js';
import { tempRepo, until } from '../workers/fixture.js';
import { standUp } from '../evals/daemon-fixture.js';
import * as bootDeps from '../harness/boot.js';
import { NO_DAEMON, notCutSaid, phoneCuts, renewedSaid } from './phone-renew.js';

type Asker = 'here' | 'window' | 'child' | 'program';
const PHONE = { kind: 'phone', ref: 'l1' } as const;
const DONE = (): Promise<Result<string, string>> => Promise.resolve(ok(''));
const none = { all: () => [], moving: () => [] };

const cutsOn = (o: Partial<Parameters<typeof phoneCuts>[0]> = {}) => {
  const cuts = phoneCuts({ repos: none, store: freshStore(), bus: createBus(), ...o });
  return { route: cuts.route, asks: (renew = DONE, who: Asker = 'here') => cuts.renews(renew)({}, undefined, () => Promise.resolve(who)) };
};
const idOf = (r: Result<string, Error>): string => {
  if (!r.ok) throw r.error;
  return r.value;
};
const filer = (store: Pick<Store, 'addTaskFrom'>) => (origin: Origin, brief: string): string => idOf(store.addTaskFrom(origin, brief, 'implement'));

it.each(['child', 'program'] as const)('cuts nothing off for a caller that is no window of Briefy’s: %s', async (who) => {
  const renew = vi.fn(DONE);
  expect([(await cutsOn().asks(renew, who)).ok, renew.mock.calls]).toEqual([false, []]);
});

it('cuts nothing off for a call that came by the relay', async () => {
  const renew = vi.fn(DONE);
  expect([(await phoneCuts({ repos: none, store: freshStore(), bus: createBus() }).renews(renew)({})).ok, renew.mock.calls]).toEqual([false, []]);
});

it('pauses nothing where no key was replaced, and says why', async () => {
  const all = vi.fn(() => []);
  expect(await cutsOn({ repos: { ...none, all } }).asks(() => Promise.resolve(err('disk full')))).toEqual(err('disk full'));
  expect(all).not.toHaveBeenCalled();
});

onHost('pauses and names the open work a phone started, a goal whole, though the cut was not finished, and leaves the user’s own and what has ended', async () => {
  const b = await offlineFront(), pause = vi.spyOn(b.tasks, 'pause').mockReturnValue(ok('pauses at next checkpoint')), filed = filer(b.store);
  const goal = idOf(b.store.addGoalFrom(PHONE, 'ship retries')), piece = filed(PHONE, 'add retry');
  b.store.updateTask(piece, { goalId: goal });
  const line = filed(PHONE, 'add split'), chat = filed(byPhone({ kind: 'delegated', ref: 'l2' }), 'add join'), fix = filed({ kind: 'review', ref: line }, 'review split');
  filed({ kind: 'delegated', ref: 'l3' }, 'add pad');
  filed({ kind: 'typed', ref: 'l4' }, 'add trim');
  b.store.updateTask(filed(PHONE, 'add chop'), { state: 'merged' });
  const said = await cutsOn({ repos: { ...none, all: () => [b] }, store: b.store }).asks(() => Promise.resolve(ok('its push tickets could not be dropped')));
  expect(pause.mock.calls.map(([id]) => id).sort()).toEqual([goal, line, chat, fix].sort());
  expect(said.ok && said.value.left).toBe('its push tickets could not be dropped');
  expect(JSON.stringify(said)).toContain('add split');
  await b.stop();
});

it('pauses a phone’s work in a project that is not open on its rows, and names it; the user’s own there stays as it was', async () => {
  const store = freshStore(), there = forRepo(store, '/work/closed'), filed = filer(there);
  const goal = idOf(there.addGoalFrom(PHONE, 'ship retries')), piece = filed(PHONE, 'add retry');
  there.updateGoal(goal, { state: 'running' });
  there.updateTask(piece, { goalId: goal, state: 'running' });
  const line = filed(PHONE, 'add split'), agent = filed(byPhone({ kind: 'room', ref: '' }), 'an agent'), own = filed({ kind: 'typed', ref: 'l4' }, 'add trim');
  there.updateTask(agent, { state: 'running', room: 'session-1' });
  const said = await cutsOn({ store }).asks();
  const stands = (id: string): string | undefined => {
    const row = store.task(id);
    return row.ok ? row.value?.state : undefined;
  };
  expect([piece, line, agent, own].map(stands)).toEqual(['paused', 'paused', 'running', 'queued']);
  const [closed, whole] = [store.task(agent), store.goal(goal)];
  expect([closed.ok && closed.value?.lastAction, whole.ok && whole.value?.state]).toEqual([CLOSED_ROW, 'awaiting']);
  expect(said.ok && typeof said.value.work !== 'string' && said.value.work.map((w) => [w.repo, w.id]).sort()).toEqual([goal, line, agent].map((id) => ['/work/closed', id]).sort());
  store.close();
});

onHost('pauses what a call that outlasted the cut then filed, and not work the user took up again nor a call of a phone not cut off', async () => {
  const b = await offlineFront(), pause = vi.spyOn(b.tasks, 'pause').mockReturnValue(ok('paused')), filed = filer(b.store), phone = new AbortController();
  const known = filed(PHONE, 'add split'), slow = Promise.withResolvers<undefined>();
  const cuts = cutsOn({ repos: { ...none, all: () => [b] } });
  const files = cuts.route(() => async () => {
    await slow.promise;
    return ok({ taskId: filed(PHONE, 'add pad') });
  })('task.room', {});
  const reads = cuts.route(() => async () => {
    await slow.promise;
    return ok(null);
  })('task.diff', {});
  const late = files?.({}, phone.signal), other = files?.({}, new AbortController().signal), reading = reads?.({ taskId: known }, phone.signal);
  phone.abort();
  await cuts.asks();
  // The phone's pause is the user's own: it asks for their hold.
  expect(pause.mock.calls).toEqual([[known, undefined, 'user']]);
  slow.resolve(undefined);
  const [filedLate] = await Promise.all([late, other, reading]);
  expect(pause.mock.calls.slice(1)).toEqual([[filedLate?.ok === true ? z.object({ taskId: z.string() }).parse(filedLate.value).taskId : '', undefined, 'user']]);
  await b.stop();
});

/** A second project whose attachment is held after its own work was taken up and before the daemon lists it. */
const opening = async () => {
  const stood = await standUp(await tempRepo()), at = await tempRepo(), attach = bootDeps.attachRepo;
  const booted = Promise.withResolvers<string>(), release = Promise.withResolvers<undefined>(), paused: string[] = [];
  const held = vi.spyOn(bootDeps, 'attachRepo').mockImplementation(async (...args) => {
    const result = await attach(...args);
    if (result.ok) vi.spyOn(result.value.tasks, 'pause').mockImplementation((id) => { paused.push(id); return ok('paused'); });
    booted.resolve(result.ok ? result.value.repo : '');
    await release.promise;
    return result;
  });
  const attaching = stood.repos.attach(at);
  const id = filer(forRepo(stood.shared.store, await booted.promise))(PHONE, 'add split');
  const close = async (): Promise<void> => { release.resolve(undefined); await attaching; held.mockRestore(); await stood.close(); };
  return { repos: stood.repos, store: stood.shared.store, bus: stood.shared.bus, at, id, paused, release, close };
};

onHost('waits for a project that is opening, the keys replaced first, and pauses its work where it runs', async () => {
  const o = await opening();
  const said = await cutsOn({ repos: o.repos, store: o.store, bus: o.bus }).asks(() => { o.release.resolve(undefined); return DONE(); });
  expect(o.paused).toEqual([o.id]);
  expect(said.ok && typeof said.value.work !== 'string' && said.value.work.map((w) => w.id)).toEqual([o.id]);
  await o.close();
});

onHost('names a project still opening after the wait as not paused, and writes nothing on its rows', async () => {
  const o = await opening();
  const said = await cutsOn({ repos: o.repos, store: o.store, bus: o.bus, waitMs: 20 }).asks();
  expect(said.ok && typeof said.value.work !== 'string' && said.value.work.map((w) => [w.id, w.repo, w.said.includes('not paused')])).toEqual([['', o.at, true]]);
  expect([o.paused, o.store.task(o.id)]).toMatchObject([[], { value: { state: 'queued' } }]);
  await o.close();
});

onHost('names a phone’s tab that is still opening, and closes its other one before that opening has ended', async () => {
  const b = await offlineFront(), h = await roomsOn(''), port = Promise.withResolvers<undefined>(), { freePort } = environment, filed: string[] = [];
  const { rooms, runner } = h.inFrontOf(answerRunner(bootHarness(), answerLease(async function* () { await Promise.resolve(); })).runner);
  h.bus.subscribe((e) => { if (e.type === 'task.created') filed.push(e.taskId); });
  const other = await opened({ ...h, rooms }, { byPhone });
  const ports = vi.spyOn(environment, 'freePort').mockImplementationOnce(async () => { await port.promise; return freePort(); });
  const opening = rooms.open(CLI, { byPhone });
  expect(await until(() => ports.mock.calls.length > 0, WAIT_MS)).toBe(true);
  const id = filed.at(-1) ?? '', closed = (at: string): Promise<boolean> => until(() => h.row(at).lastAction.startsWith(`${CLOSED_ROW} · its CLI was closed by you`), WAIT_MS);
  const project = { ...b, repo: h.repo, store: h.store, bus: h.bus, tasks: { ...b.tasks, pause: runner.pause }, front: { ...b.front, ...ownWorkIn(() => h.store, () => undefined) } };
  const said = listed(await cutsOn({ repos: { ...none, all: () => [project] }, store: h.store, bus: h.bus }).asks());
  expect(said.map(([at]) => at).sort()).toEqual([other, id].sort());
  expect(said.find(([at]) => at === id)?.[1]).toContain(`#${id} is still opening — its CLI is closed as soon as it is open`);
  expect([await closed(other), h.row(id).lastAction]).toEqual([true, 'still opening — its CLI is closed as soon as it is open']);
  port.resolve(undefined);
  await opening;
  expect([await closed(id), rooms.holding()]).toEqual([true, []]);
  ports.mockRestore();
  rooms.shut();
  await h.close();
  await b.stop();
});

/** A finished task with a branch to land. */
const finishedOf = (store: Store, origin: Origin, brief: string): string => {
  const id = filer(store)(origin, brief);
  expect(fakeDone(store, id, { branch: `feat/${id}` }).ok).toBe(true);
  return id;
};
const listed = (r: Awaited<ReturnType<ReturnType<typeof cutsOn>['asks']>>): readonly (readonly [string, string])[] => (r.ok && typeof r.value.work !== 'string' ? r.value.work.map((w) => [w.id, w.said] as const) : []);
const marksOf = (store: Store, id: string): number => {
  const kept = store.events(id, Number.MAX_SAFE_INTEGER, ['task.alert']);
  return kept.ok ? kept.value.filter((e) => e.type === 'task.alert' && e.kind === 'cut-off').length : -1;
};

it('marks and lists a phone’s finished task and goal in a project that is not open, and not the user’s own, one a phone wrote to, or one with nothing to land', async () => {
  const store = freshStore(), there = forRepo(store, '/work/closed');
  const theirs = finishedOf(there, PHONE, 'add split'), goal = idOf(there.addGoalFrom(PHONE, 'ship retries'));
  there.updateGoal(goal, { state: 'running', branch: 'feat/retries' });
  const piece = filer(there)(PHONE, 'add retry');
  there.updateTask(piece, { goalId: goal });
  expect(fakeDone(there, piece, { branch: 'feat/retry' }).ok).toBe(true);
  expect(fakeGoalDone(there, goal, 'integrated').ok).toBe(true);
  const own = finishedOf(there, { kind: 'typed', ref: 'l4' }, 'add trim'), wroteTo = finishedOf(there, { kind: 'typed', ref: 'l5' }, 'add pad');
  store.heardOthers(wroteTo);
  const stopped = finishedOf(there, PHONE, 'add chop'), over = finishedOf(there, PHONE, 'add join');
  there.updateTask(stopped, { stopReason: 'stopped by you' });
  there.updateTask(over, { state: 'merged' });
  const said = listed(await cutsOn({ store }).asks());
  const lands = (id: string): string => `a phone that was cut off started it: /merge ${id} lands it, /pr ${id} opens a pull request`;
  expect(said.map(([id]) => id).sort()).toEqual([goal, theirs].sort());
  for (const [id, words] of said) expect(words).toContain(lands(id));
  expect([goal, theirs, own, wroteTo, stopped, over].map((id) => marksOf(store, id))).toEqual([1, 1, 0, 0, 0, 0]);
  const [row, whole] = [store.task(theirs), store.goal(goal)];
  expect([row.ok && row.value?.lastAction, whole.ok && whole.value?.summary]).toEqual([`not taken — ${lands(theirs)}`, `integrated · not taken — goal ${goal} did not merge: ${lands(goal)}`]);
  store.close();
});

it('names a pull request that is open already, and finished work that could not be marked', async () => {
  const store = freshStore(), there = forRepo(store, '/work/closed'), id = finishedOf(there, PHONE, 'add split');
  store.keepPr(id, { repo: '/work/closed', number: 7, url: 'https://github.com/o/r/pull/7', branch: `feat/${id}`, base: 'main', pushed: 'head' });
  expect(listed(await cutsOn({ store }).asks())).toEqual([[id, expect.stringContaining('a phone that was cut off started it: merge its pull request #7 on GitHub')]]);
  const full = { ...store, writeRowEvent: () => err(new Error('disk full')) };
  expect(listed(await cutsOn({ store: full }).asks())).toEqual([[id, expect.stringContaining('it could not be marked, so Briefy may still land it: disk full')]]);
  store.close();
});

onHost('marks a running task a phone started, a review’s fix it said yes to among them, before asking its pause', async () => {
  const b = await offlineFront(), filed = filer(b.store), marks: number[] = [];
  const pause = vi.spyOn(b.tasks, 'pause').mockImplementation((id) => { marks.push(marksOf(b.store, id)); return ok('pauses at next checkpoint'); });
  const [line, fix, own] = [filed(PHONE, 'add split'), filed(byPhone({ kind: 'pr-review', ref: 'pr:9#issuecomment-1' }), 'fix PR #9'), filed({ kind: 'pr-review', ref: 'pr:8#issuecomment-2' }, 'fix PR #8')];
  b.store.updateTask(line, { state: 'running' });
  for (const [id, pr] of [[fix, 'pr:9'], [own, 'pr:8']] as const) b.store.updateTask(id, { state: 'running', reviewOf: pr });
  const said = listed(await cutsOn({ repos: { ...none, all: () => [b] } }).asks());
  expect([pause.mock.calls.map(([id]) => id).sort(), said.map(([id]) => id).sort(), marks]).toEqual([[line, fix].sort(), [line, fix].sort(), [1, 1]]);
  expect(marksOf(b.store, own)).toBe(0);
  await b.stop();
});

onHost('pauses what is open before it waits for a project that is opening, and lists each piece of work once', async () => {
  const b = await offlineFront(), filed = filer(b.store), slow = Promise.withResolvers<undefined>(), pause = vi.spyOn(b.tasks, 'pause').mockReturnValue(ok('pauses at next checkpoint'));
  const goal = idOf(b.store.addGoalFrom(PHONE, 'ship retries')), piece = filed(PHONE, 'add retry'), line = filed(PHONE, 'add split');
  b.store.updateTask(piece, { goalId: goal, state: 'running' });
  b.store.updateTask(line, { state: 'running' });
  let waits = true;
  const moving = (): { readonly at: string; readonly ends: Promise<undefined> }[] => (waits ? [{ at: '/work/opening', ends: slow.promise }] : []);
  const asked = cutsOn({ repos: { all: () => [b], moving }, store: b.store }).asks();
  await vi.waitFor(() => { expect(pause.mock.calls.map(([id]) => id)).toEqual([goal, line]); });
  // The goal's pause has landed on its row, its task's has not; the other task ended meanwhile, and one more was filed.
  expect([b.store.updateGoal(goal, { state: 'awaiting' }).ok, fakeDone(b.store, line, { branch: 'feat/split' }).ok]).toEqual([true, true]);
  const late = filed(PHONE, 'add pad');
  waits = false;
  slow.resolve(undefined);
  expect(listed(await asked).map(([id]) => id)).toEqual([goal, line, late]);
  expect(pause.mock.calls.map(([id]) => id)).toEqual([goal, line, late]);
  await b.stop();
});

onHost('makes the pause of a phone’s work that is paused already the user’s, marked and listed, and leaves the user’s own as it was held', async () => {
  const b = await offlineFront(), filed = filer(b.store), pause = vi.spyOn(b.tasks, 'pause');
  const held = [pausedOutcome('until its login is back'), pausedOutcome(FOR_AN_UPDATE), pausedOutcome(heldByTheDay('$9 today', 'raise the day'))], own = filed({ kind: 'typed', ref: 'l4' }, 'add trim');
  const theirs = held.map((summary, n) => { const id = filed(PHONE, `add part ${String(n)}`); b.store.updateTask(id, { state: 'paused', summary }); return id; });
  b.store.updateTask(own, { state: 'paused', summary: held[0] ?? '' });
  const said = listed(await cutsOn({ repos: { ...none, all: () => [b] } }).asks());
  const stands = (id: string): readonly unknown[] => { const row = b.store.task(id); return [row.ok && row.value?.state, row.ok && row.value?.summary, marksOf(b.store, id)]; };
  expect([theirs.map(stands), stands(own)]).toEqual([held.map(() => ['paused', pausedOutcome(BY_YOU), 1]), ['paused', held[0], 0]]);
  expect([said.map(([id]) => id).sort(), said.every(([, words]) => words.includes('paused — /resume')), pause.mock.calls]).toEqual([[...theirs].sort(), true, []]);
  await b.stop();
});

it('lists a goal the user paused before as paused, and marks it', async () => {
  const store = freshStore(), there = forRepo(store, '/work/closed'), goal = idOf(there.addGoalFrom(PHONE, 'ship retries'));
  there.updateGoal(goal, { state: 'awaiting', summary: ownerPaused(goal), heldBy: 'user' });
  const said = listed(await cutsOn({ store }).asks());
  expect([said, marksOf(store, goal)]).toEqual([[[goal, expect.stringContaining(`paused — /resume ${goal}`)]], 1]);
  expect(said[0]?.[1]).not.toContain('not paused');
  store.close();
});

it.each(['open', 'closed', 'merged'] as const)('marks and lists a finished repair a phone said yes to while it is still to be pushed, and no other: its pull request is %s', async (state) => {
  const store = freshStore(), there = forRepo(store, '/work/closed'), own = finishedOf(there, { kind: 'typed', ref: 'l4' }, 'add trim');
  const repair = (origin: Origin): string => { const id = finishedOf(there, origin, 'fix PR #7'); there.updateTask(id, { reviewOf: own }); return id; };
  const [pushing, over, mine] = [repair(byPhone({ kind: 'pr-fix', ref: own })), repair(byPhone({ kind: 'pr-fix', ref: own })), repair({ kind: 'pr-fix', ref: own })];
  store.keepPr(own, { repo: '/work/closed', number: 7, url: 'https://github.com/o/r/pull/7', branch: `feat/${own}`, base: 'main', pushed: 'head', state, fixing: `landing:${pushing}` });
  expect(listed(await cutsOn({ store }).asks())).toEqual(state !== 'open' ? [] : [[pushing, expect.stringContaining('its fix is not pushed to pull request #7 unless that has begun')]]);
  expect([pushing, over, mine, own].map((id) => marksOf(store, id))).toEqual([state === 'open' ? 1 : 0, 0, 0, 0]);
  store.close();
});

it.each(['the repo’s merge queue', 'GitHub'])('says of work whose merge has left for %s that it lands unless it is taken out there, not that a command lands it', async (where) => {
  const store = freshStore(), there = forRepo(store, '/work/closed'), id = finishedOf(there, PHONE, 'add split'), queue = where !== 'GitHub';
  if (queue) there.updateTask(id, { landed: 'abc123' });
  else store.keepPr(id, { repo: '/work/closed', number: 7, url: 'https://github.com/o/r/pull/7', branch: `feat/${id}`, base: 'main', pushed: 'head', seen: ['head:merge-sent:1'] });
  const [words = ''] = listed(await cutsOn({ store }).asks()).map(([, said]) => said), row = store.task(id);
  expect(words).toContain(queue ? `waits in the merge queue as queue/task-${id} and lands unless` : 'pull request #7 was sent to GitHub: in the merge queue there, it lands unless');
  expect([words.includes('/merge'), row.ok && row.value?.lastAction.includes('not taken'), marksOf(store, id)]).toEqual([false, false, 1]);
  store.close();
});

const WORK = [{ id: '5', repo: '/work/alpha', said: '“add split” · pauses at next checkpoint' }];
it('says first that the phone is cut off, then what could not be done, then each piece of work in its project', () => {
  const said = renewedSaid({ work: WORK, left: 'its push tickets could not be dropped: disk full' });
  expect(said).toMatch(/^The phone paired before is cut off\. Not all of it was done: its push tickets could not be dropped: disk full\./u);
  expect(said).toContain('  /work/alpha: “add split” · pauses at next checkpoint\n');
  expect(renewedSaid({ work: [], left: '' })).toContain('It had no work open.');
  expect(renewedSaid({ work: NO_DAEMON, left: '' })).toContain('Briefy could not be reached, so no work was paused');
});

it('says first that the phone is not cut off where no key was replaced', () => {
  expect(notCutSaid('disk full')).toMatch(/^The phone paired before is not cut off: disk full/u);
});

const CLOSED = '/work/closed';
/** A goal of the user's in a project of its own, its one task on a worker, and beside it a task a phone started there. */
const goalWithTheirs = async (patch: (own: string) => TaskPatch) => {
  const whole = recordedHarness(), h = { ...whole, store: forRepo(whole.store, CLOSED), bus: whole.bus.forRepo(CLOSED) };
  const goal = idOf(h.store.addGoal('ship the login', 'Ship the login.')), [own = ''] = approveGoal(h, goal, ['add the login']);
  const theirs = filer(h.store)(PHONE, 'document the login');
  expect(h.store.updateTask(theirs, { goalId: goal, ...patch(own) }).ok).toBe(true);
  const s = goalRunnerOn(h, { plan: null, answer: null });
  s.goals.resume();
  await s.goals.whenIdle?.();
  h.store.updateTask(own, { state: 'running', workerId: 'w1' });
  return {
    h, s, goal, own, theirs,
    idle: async () => { await s.goals.whenIdle?.(); },
    started: () => s.started.map((t) => t.taskId),
    cut: async () => listed(await cutsOn({ store: whole.store, bus: whole.bus }).asks()),
  };
};

it.each([true, false])('pauses a phone’s task that waits behind the user’s in the user’s goal, until the user resumes it (cut off: %s)', async (cut) => {
  const g = await goalWithTheirs((own) => ({ state: 'blocked', dependsOn: JSON.stringify([own]), summary: `blocked: #${own} did not finish` }));
  if (cut) expect(await g.cut()).toEqual([[g.theirs, expect.stringContaining(`paused — /resume ${g.theirs}`)]]);
  reportDone(g.h, g.own);
  await g.idle();
  expect(g.started()).toEqual(cut ? [g.own] : [g.own, g.theirs]);
  if (cut) {
    expect([taskIn(g.h.store, g.theirs)?.state, goalStateIn(g.h), goalSummaryIn(g.h)]).toEqual(['paused', 'awaiting', expect.stringContaining(`/resume ${g.theirs}`)]);
    g.h.bus.emit({ type: 'turn.started', turnId: 'l9', kind: 'command', input: `/resume ${g.theirs}`, typed: 'window' });
    // The phone's pause is the user's: their `/resume` lifts it at its admission (`task-stop.ts resumeAuthority`), then goes back to the goal.
    expect(taskIn(g.h.store, g.theirs)?.heldBy).toBe('user');
    expect(g.h.store.updateTask(g.theirs, { heldBy: '' }).ok).toBe(true);
    const back = g.s.goals.relaunch(g.theirs);
    expect(back?.ok === true && back.value).toContain(`is back in goal ${g.goal}`);
    await g.idle();
    expect(g.started()).toEqual([g.own, g.theirs]);
  }
  g.s.goals.stop();
  g.h.store.close();
});

it('marks and lists a phone’s failed task in an open goal of the user’s, and says that goal’s wait anew', async () => {
  const g = await goalWithTheirs(() => ({ state: 'failed', summary: 'failed to fetch rate limits' }));
  g.h.bus.emit({ type: 'task.alert', taskId: g.theirs, kind: 'no-start', detail: 'quota: waiting 60 min', wait: waitFor.quota(Date.now() + 3_600_000) });
  reportDone(g.h, g.own);
  await g.idle();
  expect([goalStateIn(g.h), goalSummaryIn(g.h)]).toEqual(['awaiting', expect.stringContaining('resumes by itself')]);
  expect(await g.cut()).toEqual([[g.theirs, expect.stringContaining(`it failed; /resume ${g.theirs} starts it again`)]]);
  await g.idle();
  expect([goalStateIn(g.h), goalSummaryIn(g.h)]).toEqual(['awaiting', expect.stringContaining(`/resume ${g.theirs}`)]);
  expect([goalSummaryIn(g.h).includes('by itself'), taskIn(g.h.store, g.theirs)?.state, marksOf(g.h.store, g.theirs)]).toEqual([false, 'failed', 1]);
  g.s.goals.stop();
  g.h.store.close();
});

it('leaves a phone’s failed task alone where its goal is over, it was removed, or it has no goal', async () => {
  const store = freshStore(), there = forRepo(store, CLOSED), [open, over] = ['ship retries', 'ship pads'].map((line) => idOf(there.addGoalFrom({ kind: 'typed', ref: 'l4' }, line)));
  there.updateGoal(open ?? '', { state: 'running' });
  there.updateGoal(over ?? '', { state: 'failed' });
  const failed = (patch: TaskPatch): string => {
    const id = filer(there)(PHONE, 'add split');
    expect(there.updateTask(id, { state: 'failed', ...patch }).ok).toBe(true);
    return id;
  };
  const ids = [failed({ goalId: over ?? '' }), failed({ goalId: open ?? '', dismissedAt: 1 }), failed({})];
  expect([listed(await cutsOn({ store }).asks()), ids.map((id) => marksOf(store, id))]).toEqual([[], [0, 0, 0]]);
  store.close();
});
