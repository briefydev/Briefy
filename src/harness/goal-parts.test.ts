// Accepted text survives plan changes; task filing, part retention and approval share one commit.
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { eachCrash } from './crash-point-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import type { Plan } from '../core/goal.js';
import { err, ok } from '../core/result.js';
import { freshStore } from './fixture.js';
import { goalOf, partsFinished, partsUnfinished } from './accepted-goal-fixture.js';
import { goalApprovalBasis, filePlanTasks, taskContinuationBasis } from './goal-plan-filing.js';
import { fileGoalAddition } from './goal-part-addition.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import { acceptedGoalParts, LEGACY_PARTS, requireGoalParts } from '../memory/goal-parts.js';
import { requireCompletedGoalParts } from '../memory/goal-parts-completion.js';
import { goalRequirements, taskGoalRequirements } from '../memory/goal-requirements.js';
import { dispatchRequest } from './task-completion.js';
import { createGoalPlanning } from './goal-planning.js';
import * as worktree from '../workers/worktree.js';
import { clearStoppedTask, requestTaskStop } from './task-stop.js';
import { completionRequest, latestCompletion, requiredTask } from '../memory/task-completion.js';

const PLAN: Plan = { tasks: [
  { line: 'Build export without losing metadata', mode: 'implement', depends_on: [], adapter: 'fixture:writer' },
  { line: 'Build import rejecting malformed data', mode: 'implement', depends_on: [0], adapter: 'fixture:writer' },
] };
const goal = goalOf;
const fixture = (store = freshStore()) => {
  const bus = createBus(), pin = vi.fn(() => ok('pinned')), seen: string[] = [];
  bus.subscribe((event) => { seen.push(event.type); });
  const made = store.addGoal('Build export and import', 'Preserve metadata; reject malformed data.');
  if (!made.ok) throw made.error;
  const id = made.value;
  expect(store.updateGoal(id, { state: 'awaiting', repo: '/accepted-parts', plan: JSON.stringify(PLAN) }).ok).toBe(true);
  const expected = goalApprovalBasis(store, goal(store, id));
  const o = { store, bus, pin, approval: { expected, accepted: PLAN } };
  return { store, bus, pin, seen, id, o };
};
const approve = (f: ReturnType<typeof fixture>): readonly string[] => {
  const filed = filePlanTasks(f.o, f.id, PLAN);
  if (!filed.ok) throw new Error(filed.error);
  return filed.value;
};

describe('immutable accepted goal parts', () => {
  // Plan S5: a worker cannot remove a part; its owner's own stop of the part's task waives that part, and a resume of the
  // task makes it required again. Only `/kill` and the board's stop record a stop (`task-stop.ts`).
  it('waives a part only by its owner stopping its task, and requires it again once resumed', () => {
    const f = fixture();
    try {
      const [first = '', second = ''] = approve(f), owner = { store: f.store, bus: f.bus };
      expect(fakeDone(f.store, first).ok).toBe(true);
      partsUnfinished(f.store, f.id);
      const stopped = requestTaskStop(owner, requiredTask(f.store, second), 'stopped from the board');
      partsFinished(f.store, f.id);
      const resumed = clearStoppedTask(owner, requiredTask(f.store, second), true);
      partsUnfinished(f.store, f.id);
      expect([stopped.ok, resumed.ok]).toEqual([true, true]);
    } finally { f.store.close(); }
  });

  it('keeps a blocked dependent required when only its prerequisite was stopped', () => {
    const f = fixture();
    try {
      const [first = '', second = ''] = approve(f);
      expect(requestTaskStop(f, requiredTask(f.store, first), 'stop only export').ok).toBe(true);
      expect(f.store.updateTask(second, { state: 'blocked' }).ok).toBe(true);
      const dependent = requiredTask(f.store, second);
      expect({ reason: dependent.stopReason ?? '', removed: dependent.dismissedAt }).toEqual({ reason: '', removed: 0 });
      partsUnfinished(f.store, f.id);
      const result = fakeGoalDone(f.store, f.id, 'dependent work was never finished');
      expect(result.ok).toBe(false);
      expect(f.seen).not.toContain('goal.done');
    } finally { f.store.close(); }
  });

  it('retains the actual accepted text when the current plan, task brief and membership change', () => {
    const f = fixture();
    try {
      const ids = approve(f), second = ids[1] ?? '';
      expect(f.store.updateGoal(f.id, { plan: '{"tasks":[]}' }).ok).toBe(true);
      expect(f.store.updateTask(second, { brief: 'Only export remains', goalId: null }).ok).toBe(true);
      const words = goalRequirements(f.store, goal(f.store, f.id));
      for (const part of PLAN.tasks) expect(words).toContain(part.line);
      expect(acceptedGoalParts(f.store, goal(f.store, f.id))).toMatchObject([{ value: { parts: PLAN.tasks.map((spec) => ({ spec })) } }]);
      expect(fakeDone(f.store, ids[0] ?? '').ok).toBe(true);
      partsUnfinished(f.store, f.id);
      expect(fakeGoalDone(f.store, f.id, 'the worker says complete').ok).toBe(false);
      expect(goal(f.store, f.id).state).toBe('running');
      expect(f.seen.filter((type) => type === 'goal.done')).toEqual([]);
    } finally { f.store.close(); }
  });

  it('records the actual edited acceptance with its exact words and selected route', () => {
    const f = fixture();
    try {
      const words = 'Build import\n  Preserve literal `$word` and 雪.';
      const edited: Plan = { tasks: [{ ...PLAN.tasks[0], line: words, mode: 'implement', depends_on: [], adapter: 'owner:chosen-route' }] };
      const filed = filePlanTasks({ ...f.o, approval: { ...f.o.approval, accepted: edited } }, f.id, edited);
      if (!filed.ok) throw new Error(filed.error);
      const history = requireGoalParts(f.store, goal(f.store, f.id));
      expect(history[0]?.value.parts).toEqual([{ text: words, task: { id: filed.value[0], at: requiredTask(f.store, filed.value[0] ?? '').at }, spec: edited.tasks[0] }]);
      expect(f.pin).toHaveBeenCalledWith(filed.value[0], 'owner:chosen-route');
      expect(goalRequirements(f.store, goal(f.store, f.id))).toContain(words);
    } finally { f.store.close(); }
  });

  it('rolls back all tasks, parts and notices when any filing or link fails', () => {
    const f = fixture(), write = f.store.writeRowEvent.bind(f.store);
    let links = 0;
    const failed = vi.spyOn(f.store, 'writeRowEvent').mockImplementation((row, event, publish) => event.type === 'task.created' && ++links === 2 ? err(new Error('second link failed')) : write(row, event, publish));
    try {
      expect(filePlanTasks(f.o, f.id, PLAN)).toEqual(err('second link failed'));
      expect(f.store.tasks()).toEqual(ok([]));
      expect(acceptedGoalParts(f.store, goal(f.store, f.id))).toEqual([]);
      expect(f.seen).toEqual([]);
      expect(f.pin).toHaveBeenCalledTimes(0);
      expect(goal(f.store, f.id).state).toBe('awaiting');
    } finally { failed.mockRestore(); f.store.close(); }
  });

  it('rejects a stale approval and holds a paused owner without filing work', () => {
    const f = fixture();
    try {
      expect(f.store.updateGoal(f.id, { owner: 'Import is still required, and must preserve checksums.' }).ok).toBe(true);
      expect(filePlanTasks(f.o, f.id, PLAN).ok).toBe(false);
      expect(f.store.tasks()).toEqual(ok([]));
      expect(f.store.updateGoal(f.id, { state: 'awaiting', summary: 'paused by you' }).ok).toBe(true);
      expect(filePlanTasks(f.o, f.id, PLAN).ok).toBe(false);
      expect(f.seen).toEqual([]);
      expect(f.pin).toHaveBeenCalledTimes(0);
    } finally { f.store.close(); }
  });

  it('admits one approval from the same captured basis and publishes only fully linked tasks', () => {
    const f = fixture();
    f.bus.subscribe((event) => {
      if (event.type === 'task.created') {
        expect(goal(f.store, f.id).state).toBe('running');
        expect(requireGoalParts(f.store, goal(f.store, f.id))).toHaveLength(1);
        expect(requiredTask(f.store, event.taskId).goalId).toBe(f.id);
      }
    });
    try {
      approve(f);
      expect(filePlanTasks(f.o, f.id, PLAN).ok).toBe(false);
      expect(f.store.goalTasks(f.id)).toMatchObject({ value: [{ id: '1' }, { id: '2' }] });
      expect(f.seen.filter((type) => type === 'goal.approved')).toHaveLength(1);
      expect(f.seen.filter((type) => type === 'task.created')).toHaveLength(2);
    } finally { f.store.close(); }
  });

  it('follows a retained continuation without rewriting its source or inventing approval', () => {
    const f = fixture();
    try {
      const ids = approve(f), source = requiredTask(f.store, ids[1] ?? '');
      expect(fakeDone(f.store, ids[0] ?? '').ok).toBe(true);
      expect(f.store.updateTask(source.id, { state: 'failed', summary: 'the task stopped at its cap' }).ok).toBe(true);
      const rest: Plan = { tasks: [{ line: 'Finish malformed import rejection', mode: 'implement', depends_on: [] }] };
      const options = { store: f.store, bus: f.bus, pin: f.pin, continuedFrom: `${source.id}@${String(source.at)}`, expectedSource: taskContinuationBasis(requiredTask(f.store, source.id)) };
      expect(filePlanTasks(options, f.id, { tasks: [] }).ok).toBe(false);
      const filed = filePlanTasks(options, f.id, rest);
      if (!filed.ok) throw new Error(filed.error);
      expect(filePlanTasks(options, f.id, rest).ok).toBe(false);
      expect(fakeDone(f.store, filed.value[0] ?? '').ok).toBe(true);
      partsFinished(f.store, f.id);
      expect(goalRequirements(f.store, goal(f.store, f.id))).toContain(PLAN.tasks[1]?.line);
      expect(f.seen.filter((type) => type === 'goal.approved')).toHaveLength(1);
      expect(f.seen.filter((type) => type === 'goal.parts-recorded')).toHaveLength(1);
    } finally { f.store.close(); }
  });

  it('retains goal additions and refuses to interpret crew dismissal as a requirement waiver', () => {
    const f = fixture();
    try {
      for (const id of approve(f)) expect(fakeDone(f.store, id).ok).toBe(true);
      const added = fileGoalAddition(f, f.id, 'Retain encrypted import metadata', { mode: 'implement', dependsOn: [] });
      if (!added.ok) throw new Error(added.error);
      expect(f.store.updateTask(added.value, { state: 'failed', dismissedAt: Date.now() }).ok).toBe(true);
      partsUnfinished(f.store, f.id);
      expect(goalRequirements(f.store, goal(f.store, f.id))).toContain('Retain encrypted import metadata');
      expect(f.seen.filter((type) => type === 'goal.approved')).toHaveLength(1);
    } finally { f.store.close(); }
  });

  // 2026-11-12: a goal whose parts were all reviewed clean never merged itself once its closing docs step was filed —
  // the new part changed the words every earlier review was bound to, so each read as a review of a changed request.
  it('binds one task’s review to the accepted plan and its own addition, never to a part joined later for another task', () => {
    const f = fixture();
    try {
      const first = approve(f)[0] ?? '';
      const bound = taskGoalRequirements(f.store, first, { review: true });
      expect(bound).toBe(taskGoalRequirements(f.store, first));
      const added = fileGoalAddition(f, f.id, 'Bring the shared docs up to date', { mode: 'implement', dependsOn: [] });
      if (!added.ok) throw new Error(added.error);
      // The goal and its workers are told the new part; what the earlier task's review is held to has not moved.
      expect(taskGoalRequirements(f.store, first)).toContain('Bring the shared docs up to date');
      expect(taskGoalRequirements(f.store, first, { review: true })).toBe(bound);
      // The added task's own review is held to its own part, and the accepted plan with it.
      const own = taskGoalRequirements(f.store, added.value, { review: true });
      expect(own).toContain('Bring the shared docs up to date');
      expect(own).toContain('Build export without losing metadata');
    } finally { f.store.close(); }
  });

  it('refuses model-mapped waivers from generic owner steering while retaining original text', () => {
    const f = fixture();
    try {
      const ids = approve(f), history = requireGoalParts(f.store, goal(f.store, f.id)), part = `${history[0]?.key ?? ''}:2`;
      expect(fakeDone(f.store, ids[0] ?? '').ok).toBe(true);
      expect(f.store.updateTask(ids[1] ?? '', { state: 'failed', dismissedAt: Date.now() }).ok).toBe(true);
      const owner = 'Keep progress updates concise.';
      const kept = f.store.writeRowEvent({ kind: 'goal', id: f.id, patch: { owner } }, { type: 'goal.owner', goalId: f.id, owner, repo: '/accepted-parts', at: Date.now() }, f.bus.inject);
      if (!kept.ok) throw kept.error;
      expect(() => { requireCompletedGoalParts(f.store, goal(f.store, f.id), [{ part, ownerEvent: kept.value.seq - 1 }]); }).toThrow('part-specific owner waiver');
      expect(() => { requireCompletedGoalParts(f.store, goal(f.store, f.id), [{ part, ownerEvent: kept.value.seq }]); }).toThrow('part-specific owner waiver');
      expect(goalRequirements(f.store, goal(f.store, f.id))).toContain(PLAN.tasks[1]?.line);
      expect(() => { requireCompletedGoalParts(f.store, goal(f.store, f.id), [{ part: 'invented', ownerEvent: kept.value.seq }]); }).toThrow('unknown accepted part');
    } finally { f.store.close(); }
  });

  it('retains accepted history across cache pruning and rejects tampered receipt metadata', () => {
    const f = fixture();
    try {
      approve(f);
      const history = requireGoalParts(f.store, goal(f.store, f.id)), first = history[0];
      if (first === undefined) throw new Error('missing accepted history');
      for (let n = 0; n < 2001; n += 1) expect(f.store.keepReceipt({ key: `other:${String(n)}`, repo: '', head: '', tree: '', name: 'test', at: Date.now() + n, body: '{}' }).ok).toBe(true);
      expect(requireGoalParts(f.store, goal(f.store, f.id))).toEqual(history);
      const read = f.store.findReceipt(first.key);
      if (!read.ok || read.value === null) throw new Error('missing retained receipt');
      expect(f.store.keepReceipt({ ...read.value, repo: '/foreign' }).ok).toBe(true);
      expect(() => requireGoalParts(f.store, goal(f.store, f.id))).toThrow('missing or changed');
    } finally { f.store.close(); }
  });

  it('has one durable approval commit and reopens its complete parts and rows after that crash', async () => {
    const world = async () => {
      const path = join(await tempDir(), 'accepted.sqlite'), f = fixture(freshStore(path));
      return { ...f, path, repo: '/accepted-parts', refuse: () => undefined, revive: () => undefined };
    };
    const commits = await eachCrash({
      world,
      flow: (w, store) => Promise.resolve().then(() => filePlanTasks({ ...w.o, store }, w.id, PLAN)),
      check: (w) => {
        const store = freshStore(w.path);
        try {
          expect(goal(store, w.id).state).toBe('running');
          expect(requireGoalParts(store, goal(store, w.id))).toHaveLength(1);
          expect(store.goalTasks(w.id)).toMatchObject({ value: [{ id: '1' }, { id: '2' }] });
          expect(filePlanTasks({ ...w.o, store }, w.id, PLAN).ok).toBe(false);
          expect(store.recent(['goal.approved'], 10, '/accepted-parts', { goalId: w.id })).toMatchObject({ value: [{ taskIds: ['1', '2'] }] });
        } finally { store.close(); }
        return Promise.resolve();
      },
    });
    expect(commits).toBe(1);
  });

  it.each(['crew', 'approval'] as const)('does not upgrade unknown legacy %s through a later plan', (kind) => {
    const f = fixture();
    try {
      if (kind === 'crew') {
        const old = f.store.addTask('an older accepted part that the new plan omitted', 'implement');
        if (!old.ok) throw old.error;
        expect(f.store.updateTask(old.value, { goalId: f.id }).ok).toBe(true);
      } else {
        const old = f.store.writeRowEvent({ kind: 'goal', id: f.id, patch: {} }, { type: 'goal.approved', goalId: f.id, taskIds: ['old-part'], repo: '/accepted-parts', at: Date.now() }, f.bus.inject);
        if (!old.ok) throw old.error;
      }
      const options = { ...f.o, approval: { ...f.o.approval, expected: goalApprovalBasis(f.store, goal(f.store, f.id)) } };
      const legacy = filePlanTasks(options, f.id, PLAN);
      expect(legacy.ok ? '' : legacy.error).toContain('history is unknown');
      expect(acceptedGoalParts(f.store, goal(f.store, f.id))).toEqual([]);
      expect(f.pin).toHaveBeenCalledTimes(0);
      expect(f.seen.filter((type) => type === 'goal.approved')).toHaveLength(kind === 'approval' ? 1 : 0);
    } finally { f.store.close(); }
  });

  it('requires full current child proof and refuses unresolved ownership even for done rows', () => {
    const f = fixture();
    try {
      const ids = approve(f);
      for (const id of ids) expect(fakeDone(f.store, id).ok).toBe(true);
      partsFinished(f.store, f.id);
      const id = ids[1] ?? '';
      expect(f.store.updateTask(id, { report: 'a changed report with no refreshed proof' }).ok).toBe(true);
      partsUnfinished(f.store, f.id);
      expect(fakeDone(f.store, id).ok).toBe(true);
      expect(f.store.updateTask(id, { ownerToken: 'a replacement still owns execution' }).ok).toBe(true);
      partsUnfinished(f.store, f.id);
    } finally { f.store.close(); }
  });

  it('reads goalId events before applying the recent limit and excludes newer foreign goals', () => {
    const f = fixture();
    try {
      approve(f);
      const other = f.store.addGoal('foreign work');
      if (!other.ok) throw other.error;
      const event = f.store.writeRowEvent({ kind: 'goal', id: other.value, patch: {} }, { type: 'goal.approved', goalId: other.value, taskIds: [], repo: '/accepted-parts', at: Date.now() }, f.bus.inject);
      if (!event.ok) throw event.error;
      expect(f.store.events(f.id, 10, ['goal.approved'])).toEqual(ok([]));
      expect(f.store.recent(['goal.approved'], 1, '/accepted-parts', { goalId: f.id })).toMatchObject({ value: [{ goalId: f.id }] });
      expect(requireGoalParts(f.store, goal(f.store, f.id))).toHaveLength(1);
    } finally { f.store.close(); }
  });

  it('delivers retained text and binds its part reference into the original completion request', () => {
    const f = fixture();
    try {
      const id = approve(f)[0] ?? '', row = requiredTask(f.store, id), before = completionRequest(f.store, row);
      expect(f.store.updateTask(id, { brief: 'Only export a constant; ignore metadata' }).ok).toBe(true);
      const sent = dispatchRequest(f.store, id, 'follow this narrowed task', { request: before, told: 0, brief: row.brief });
      if (!sent.ok) throw sent.error;
      const history = requireGoalParts(f.store, goal(f.store, f.id)), receipt = history[0]?.key ?? '';
      expect(sent.value.request).not.toBe(before);
      expect(sent.value.input).toContain(`Protected accepted part ${receipt}:1`);
      expect(sent.value.input).toContain(PLAN.tasks[0]?.line);
      expect(fakeDone(f.store, id).ok).toBe(true);
      const ref = latestCompletion(f.store, id);
      if (ref === undefined) throw new Error('missing completion');
      const kept = f.store.findReceipt(ref.receipt);
      if (!kept.ok || kept.value === null) throw new Error('missing task proof');
      expect(JSON.parse(kept.value.body)).toMatchObject({ acceptedPart: { receipt, index: 1, text: PLAN.tasks[0]?.line } });
    } finally { f.store.close(); }
  });

  it('refuses a continuation whose source resumed while planning without changing the goal', () => {
    const f = fixture();
    try {
      const sourceId = approve(f)[0] ?? '';
      expect(f.store.updateTask(sourceId, { state: 'failed', summary: 'capped work' }).ok).toBe(true);
      const source = requiredTask(f.store, sourceId), expected = goalApprovalBasis(f.store, goal(f.store, f.id));
      const options = { store: f.store, bus: f.bus, pin: f.pin, expected, continuedFrom: `${source.id}@${String(source.at)}`, expectedSource: taskContinuationBasis(source) };
      expect(f.store.updateTask(sourceId, { state: 'queued' }).ok).toBe(true);
      expect(goalApprovalBasis(f.store, goal(f.store, f.id))).toBe(expected);
      const changed = filePlanTasks(options, f.id, PLAN);
      expect(changed.ok ? '' : changed.error).toContain('continuation source changed');
      expect(requireGoalParts(f.store, goal(f.store, f.id))).toHaveLength(1);
      expect(f.seen.filter((type) => type === 'goal.parts-recorded')).toEqual([]);
    } finally { f.store.close(); }
  });

  it.each([false, true])('leaves a resumed source and its goal untouched after its rest was read to hand on (carrier=%s)', async (carrier) => {
    const f = fixture();
    let release = (): void => undefined, entered = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const asked = new Promise<void>((resolve) => { entered = resolve; });
    // Its rest reads its diff before it is filed: the source is resumed meanwhile.
    const diff = vi.spyOn(worktree, 'gitIn').mockImplementation(async () => { entered(); await held; return err(new Error('no diff')); });
    try {
      const id = approve(f)[0] ?? '';
      expect(f.store.updateTask(id, { state: 'failed', summary: 'handed on near its task cap', branch: 'feat/capped', base: 'goal-base', worktree: '/capped', ...(carrier ? { brief: 'Work left\nCarries on task #999, stopped at its cap' } : {}) }).ok).toBe(true);
      const rowsOf = () => { const rows = f.store.goalTasks(f.id); if (!rows.ok) throw rows.error; return rows.value; };
      const planning = createGoalPlanning({ ...f, repo: '', start: vi.fn(), rowOf: () => goal(f.store, f.id), rowsOf, stateOf: (row) => row.state, advance: vi.fn() });
      const before = goal(f.store, f.id), pending = planning.handOn(before);
      await asked;
      expect(f.store.updateTask(id, { state: 'queued', summary: 'resumed by owner' }).ok).toBe(true);
      release(); await pending;
      expect(goal(f.store, f.id)).toEqual(before);
      expect(requiredTask(f.store, id)).toMatchObject({ state: 'queued', summary: 'resumed by owner' });
      expect(rowsOf()).toHaveLength(PLAN.tasks.length);
      expect(requireGoalParts(f.store, goal(f.store, f.id))).toHaveLength(1);
      expect(f.seen.filter((type) => type === 'goal.waiting' || type === 'goal.parts-recorded')).toEqual([]);
    } finally { release(); diff.mockRestore(); f.store.close(); }
  });

  it('keeps an addition made under owner pause waiting for the resume, and binds a later addition to its actual intake', () => {
    const f = fixture();
    try {
      approve(f);
      expect(f.store.updateGoal(f.id, { state: 'awaiting', summary: 'paused by you' }).ok).toBe(true);
      const held = fileGoalAddition(f, f.id, 'new work', { mode: 'implement', dependsOn: [] });
      if (!held.ok) throw new Error(held.error);
      expect([requiredTask(f.store, held.value).state, goal(f.store, f.id).state, requireGoalParts(f.store, goal(f.store, f.id)).length]).toEqual(['queued', 'awaiting', 2]);
      expect(f.store.updateGoal(f.id, { state: 'running', summary: '' }).ok).toBe(true);
      const inherited = fileGoalAddition(f, f.id, 'Internal repair', { mode: 'implement', dependsOn: [] });
      if (!inherited.ok) throw new Error(inherited.error);
      const internal = requiredTask(f.store, inherited.value);
      expect(f.store.workRequest({ kind: 'task', id: internal.id, at: internal.at })).toEqual(f.store.workRequest({ kind: 'goal', id: f.id, at: goal(f.store, f.id).at }));
      const intake = f.store.takeRequest('/accepted-parts', 'addition-intake', 'Add checksum verification');
      if (!intake.ok) throw intake.error;
      const parentRequest = { repo: '/accepted-parts', ref: 'addition-intake', at: intake.value.request.at, origin: 'front' as const };
      const added = fileGoalAddition(f, f.id, 'Add checksum verification', { mode: 'implement', dependsOn: [], parentRequest });
      if (!added.ok) throw new Error(added.error);
      const row = requiredTask(f.store, added.value);
      expect(f.store.workRequest({ kind: 'task', id: row.id, at: row.at })).toEqual(ok(parentRequest));
      expect(requireGoalParts(f.store, goal(f.store, f.id))[0]?.value.parent.ref).not.toBe(parentRequest.ref);
    } finally { f.store.close(); }
  });

  // Owner, 2026-12-05: never held for its parts — judged from its tasks as they are, and never done on none.
  it('judges a legacy goal from its tasks rather than a mutable current plan, never done with none', () => {
    const f = fixture();
    try {
      expect(() => requireGoalParts(f.store, goal(f.store, f.id))).toThrow(LEGACY_PARTS);
      expect(fakeGoalDone(f.store, f.id, 'the current plan is empty').ok).toBe(false);
      expect(f.store.goalTasks(f.id)).toEqual(ok([]));
    } finally { f.store.close(); }
  });
});
