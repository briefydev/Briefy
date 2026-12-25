// `briefy pair --new`: who may cut a phone off, what is paused with it, and what the terminal says.
import { z } from 'zod';
import { createBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { CLOSED_ROW } from '../core/words.js';
import { byPhone, type Origin } from '../memory/work-origin.js';
import { forRepo } from '../memory/store-repo.js';
import type { Store } from '../memory/store.js';
import { freshStore, offlineFront } from '../harness/fixture.js';
import { expect, it, vi } from 'vitest';
import { onHost } from '../workers/jail-fixture.js';
import { tempRepo } from '../workers/fixture.js';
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
  const said = await cutsOn({ repos: { ...none, all: () => [b] } }).asks(() => Promise.resolve(ok('its push tickets could not be dropped')));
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
  expect(pause.mock.calls).toEqual([[known]]);
  slow.resolve(undefined);
  const [filedLate] = await Promise.all([late, other, reading]);
  expect(pause.mock.calls.slice(1)).toEqual([[filedLate?.ok === true ? z.object({ taskId: z.string() }).parse(filedLate.value).taskId : '']]);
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
