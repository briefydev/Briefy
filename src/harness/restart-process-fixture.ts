// The restart harness's owned fake-work daemon. No model, user repo, socket or external service is involved.
// A synchronous pipe handshake holds even an open SQLite transaction until its parent kills this exact PID.
import { readFileSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ok } from '../core/result.js';
import { createBus } from '../core/events.js';
import { queuedLine } from '../core/limits.js';
import { setImmediate } from 'node:timers/promises';
import { openGoal } from './integrate.js';
import type { Gh } from './gh.js';
import { openDb } from '../memory/db.js';
import type { Store } from '../memory/store.js';
import { forRepo } from '../memory/store-repo.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { THIS_FENCE } from '../workers/owned.js';
import { OWNER, ownChildren } from '../workers/owner-mark.js';
import { attachRepo, bootShared, type Booted, type Shared, type BootOptions } from './boot.js';
import { ownedTaskRun } from './work-owner.js';
import { filePlanTasks, goalApprovalBasis } from './goal-plan-filing.js';
import { audit, countsOf, negativeControls, preservedAfterBoot, preservedTerminals, processProof, runningAtKill, snapshot, stepMark, value, type Proof, type Step } from './restart-proof-fixture.js';

/** Blocks this whole process: only the parent's kill ends it. */
const holdStill = (): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0); };
/** Where the command line names the step to be held at. */
const HELD_ARG = 6;
/** Says a step begins, for the parent to name if this daemon never gets to its cut. */
const begin = (step: Step): void => {
  writeSync(process.stderr.fd, stepMark(step, Date.now()));
  if (process.argv[HELD_ARG] === step) holdStill();
};

const seedWork = async (store: Store, repo: string, path: string): Promise<void> => {
  const { NO_RULES, headSha } = await import('../workers/fixture.js');
  const branch = value(await openGoal(repo, 'fake planned work', NO_RULES));
  const goal = value(store.addGoal('fake planned work'));
  value(store.updateGoal(goal, { state: 'running', repo, worktree: branch.path, branch: branch.branch, base: branch.base }));
  // The goal's work is its accepted part, filed through the real approval door (plan S5): task #1, as the proof reads it.
  const plan = { tasks: [{ line: 'fake work', mode: 'implement' as const, depends_on: [] }] }, row = value(store.goal(goal));
  if (row === null) throw new Error('no seeded goal');
  const [task = ''] = value(filePlanTasks({ store, bus: createBus(), pin: () => ok('pinned'), approval: { expected: goalApprovalBasis(store, row), accepted: plan } }, goal, plan));
  value(store.updateTask(task, { base: branch.base }));
  const held = value(store.addTask('owner-held work', 'implement'));
  value(store.updateTask(held, { repo, state: 'paused', summary: 'paused by you; /resume to continue' }));
  const blocked = value(store.addTask('dependent work', 'implement'));
  value(store.updateTask(blocked, { repo, state: 'blocked', dependsOn: JSON.stringify([held]) }));
  const queued = value(store.addTask('queued fake work', 'implement'));
  value(store.updateTask(queued, { repo, base: headSha(repo), lastAction: queuedLine({
    here: { running: 1, limit: 1 }, all: { taken: 1, limit: 1 }, place: 1, holds: 1, rank: 'build',
  }) }));
  value(store.keepPr(goal, { repo, state: 'open', number: 7, branch: branch.branch, base: 'main', pushed: 'fake-head' }));
  const raw = openDb(path);
  try { raw.prepare('INSERT INTO tasks (id, at, updated_at, brief, state, repo) VALUES (?, 1, 1, ?, ?, ?)').run('bad', 'historical work', 'future-state', repo); }
  finally { raw.close(); }
};

const FAKE_CORES = 2, FAKE_BYTES = 2_147_483_648;
const fakeGh: Gh = (_cwd, args) => Promise.resolve(args[0] === 'api' && args[1] === 'graphql'
  ? ok(JSON.stringify({ data: { repository: { pullRequest: {
    state: 'OPEN', headRefOid: 'fake-head', isCrossRepository: false, reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED',
    commits: { nodes: [] }, reviewThreads: { nodes: [] }, comments: { nodes: [] }, reviews: { nodes: [] },
  } } } })) : ok(''));

type Boundary = (point: Proof['cut'], admitted?: () => void) => void;
const cutKind = (write: Parameters<Store['writeRowEvent']>[0], event: Parameters<Store['writeRowEvent']>[1]): 'task' | 'goal' | 'pr' | null => {
  if (event.type === 'task.done') return 'task';
  if (event.type === 'goal.done') return 'goal';
  return write.kind === 'pr' && write.patch.state === 'waiting' ? 'pr' : null;
};
/** Observe the production store door. The runner, goals and watch supply every write and receipt. */
const observeStore = (store: Store, boundary: Boundary): void => {
  const original = store.writeRowEvent.bind(store), receipt = store.keepReceipt;
  store.writeRowEvent = (write, event, publish) => {
    const kind = cutKind(write, event);
    if (kind === null) return original(write, event, publish);
    return store.transaction(() => {
      const saved = original(write, event, (stamped) => { boundary(`${kind}-committed`); publish(stamped); });
      if (saved.ok) boundary(`${kind}-uncommitted`);
      return saved;
    });
  };
  const keepReceipt: Store['keepReceipt'] = (kept) => {
    const saved = receipt(kept);
    if (saved.ok && ['task-completion', 'goal-completion'].includes(kept.name)) boundary(kept.name === 'task-completion' ? 'task-receipt' : 'goal-receipt');
    return saved;
  };
  Object.assign(store, { keepReceipt });
};
const observeBoot = (shared: Shared, proof: Proof, boundary: Boundary): (() => boolean) => {
  let repaired = false;
  shared.bus.subscribe((e) => {
    if (e.type === 'task.paused' && e.taskId === '1') { repaired = true; proof.counts.bootRepairs += 1; }
    if (e.type === 'task.started' && e.taskId === '1') boundary('running');
  });
  shared.store.onRow((id, row) => { if (id === '1' && row?.state === 'verifying') boundary('verifying'); });
  return () => repaired;
};
const expectedRecord = (proof: Proof, path: string): Proof | null => {
  if (proof.phase !== 'restarted') return null;
  const expected = processProof.parse(JSON.parse(readFileSync(`${path}.expected`, 'utf8')));
  proof.counts.recordedStateChecks += 1;
  if (snapshot(path) !== expected.recorded) proof.counts.lostRecordedStates += 1;
  return expected;
};
const checkBoot = (expected: Proof | null, proof: Proof, path: string, repaired: () => boolean): void => {
  if (expected === null) return;
  preservedAfterBoot(expected.recorded, snapshot(path), proof.counts);
  if (proof.counts.lostRecordedStates !== 0 || proof.counts.completionEvidenceViolations !== 0) throw new Error(`boot lost recorded work: ${JSON.stringify(proof.counts)}`);
  if (runningAtKill(expected.recorded) && !repaired()) throw new Error('real attachment omitted visible repair');
};
const rejectDuplicateAttachment = async (shared: Shared, options: BootOptions, proof: Proof): Promise<void> => {
  const duplicate = await attachRepo(shared, options);
  proof.counts.duplicateAttempts += 1;
  if (duplicate.ok) { await duplicate.value.stop(); throw new Error('duplicate attachment admitted'); }
};
const rejectDuplicateRunner = async (b: Booted, proof: Proof): Promise<void> => {
  const duplicate = await ownedTaskRun(forRepo(b.store, b.repo), '1', 'busy', () => {
    proof.counts.duplicatePrimaryOwners += 1; return Promise.resolve(ok(undefined));
  });
  proof.counts.duplicateAttempts += 1;
  if (duplicate.ok) throw new Error('duplicate primary admitted');
};
const workState = (row: { readonly state: string; readonly summary: string; readonly lastAction?: string } | null) => ({ state: row?.state, summary: row?.summary, lastAction: row?.lastAction });
const finishWork = async (b: Booted): Promise<void> => {
  await b.runner?.whenIdle('1');
  begin('goal');
  await b.goals?.whenIdle?.();
  const task = value(b.store.task('1')), goal = value(b.store.goal('g1'));
  if (task?.state !== 'done' || goal?.state !== 'done') throw new Error(`real fake work did not complete: ${JSON.stringify({ task: workState(task), goal: workState(goal) })}`);
  await b.prs.tick();
};
const work = async (b: Booted, shared: Shared, proof: Proof): Promise<void> => {
  if (b.runner === null) throw new Error('no real runner');
  if (value(b.store.task('1'))?.state !== 'done') {
    while (shared.slots.positionOf('1') === 0) await setImmediate();
    // Run the real goal task first; the simulated busy machine takes capacity back when it ends.
    b.runner.first('1');
    shared.slots.release(b.repo, 'fixture-capacity');
    const capacity = shared.slots.take('fixture-capacity', b.repo, 'first');
    while (!b.runner.running('1') && value(b.store.task('1'))?.state !== 'done') await setImmediate();
    if (b.runner.running('1')) await rejectDuplicateRunner(b, proof);
    await finishWork(b);
    await capacity;
    return;
  }
  await finishWork(b);
};
const optionsFor = async (repo: string, path: string): Promise<BootOptions> => {
  const { quietWorker } = await import('../evals/kit.js');
  const { NO_DOORS } = await import('../evals/scripted.js');
  return { cwd: repo, db: path, auth: { ...NOTHING_SIGNED_IN, scripted: true }, workers: 'cold', adapters: [quietWorker()],
    preferred: null, doors: NO_DOORS, gh: fakeGh, suggest: 'off',
    fence: { ...THIS_FENCE, table: () => Promise.resolve(ok([])) }, machine: { cores: FAKE_CORES, totalBytes: FAKE_BYTES } };
};
const runDaemon = async (proof: Proof, path: string): Promise<void> => {
  const repo = `${path}-fake-repo`, expected = expectedRecord(proof, path);
  const { tempRepo } = await import('../workers/fixture.js');
  if (proof.phase === 'kill') { begin('repo'); await tempRepo(repo); }
  begin('boot');
  const options = await optionsFor(repo, path), shared = value(await bootShared(options));
  let b: Booted | null = null;
  const boundary: Boundary = (point, admitted) => {
    if (b === null) throw new Error(`transition before attachment: ${point}`);
    if (expected !== null) preservedTerminals(expected.recorded, snapshot(path), proof.counts);
    audit(b, proof.counts, shared.slots);
    if (proof.phase !== 'kill' || point !== proof.cut) return;
    admitted?.();
    writeSync(process.stdout.fd, `${JSON.stringify({ ...proof, recorded: snapshot(path) })}\n`);
    holdStill();
    throw new Error('the parent must kill this daemon');
  };
  try {
    await shared.save({ review: 'off', limits: { workers: 1 }, dials: { [repo]: 'full-auto' }, fullAuto: [repo] });
    if (proof.phase === 'kill') { begin('seed'); await seedWork(shared.store, repo, path); }
    observeStore(shared.store, boundary);
    const repaired = observeBoot(shared, proof, boundary);
    await shared.slots.take('fixture-capacity', repo);
    begin('attach');
    b = value(await attachRepo(shared, options));
    // Both boots must restore task 4 through attachRepo's ordinary queue recovery, without a fixture run/hold.
    while (shared.slots.positionOf('4') === 0) await setImmediate();
    while (value(b.store.task('1'))?.state !== 'done' && shared.slots.positionOf('1') === 0) await setImmediate();
    checkBoot(expected, proof, path, repaired);
    negativeControls(b, proof.counts);
    begin('second attach');
    await rejectDuplicateAttachment(shared, options, proof);
    begin('task');
    await work(b, shared, proof);
    const attached = b;
    boundary('shutdown', () => { void attached.stop(); });
  } finally { begin('stop'); await b?.stop(); await shared.close(); }
  if (expected !== null) preservedTerminals(expected.recorded, snapshot(path), proof.counts);
  if (proof.phase === 'restarted') writeSync(process.stdout.fd, `${JSON.stringify({ ...proof, recorded: 'closed' })}\n`);
};
const daemonMain = async (): Promise<void> => {
  const [, , phase, path, cut, seedText] = process.argv;
  if (path === undefined) throw new Error('missing owned database');
  const proof = processProof.parse({ phase, cut, seed: Number(seedText), owner: process.env[OWNER], recorded: '', counts: countsOf() });
  ownChildren();
  await runDaemon(proof, path);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await daemonMain();
  process.exit(0);
}
