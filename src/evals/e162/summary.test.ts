import { NOTHING_READ } from './what-happened.js';
import { describe, expect, it, vi } from 'vitest';
import { COLUMNS, measureLines, mismatches, modelWarnings, readSchema, removals, row, shareWords, usageSample, usageStatus } from './summary.js';
import { perCorrect } from './usage-summary.js';
import { addSplits, cacheParts, joinEvidence, NO_EVIDENCE, NO_SPLIT, ownParts, share, splitUsages, usageEvidence } from './usage-tokens.js';
import { asStamped, type Stamped } from '../../core/events.js';
import { taskTimings } from './task-timing.js';
import { runtimeDuring } from './runtime.js';
import { NATIVE_RUNTIME_IDENTITY } from '../../providers/native-runtime.js';
import { BENCH_LOOP_REMOVED, benchModes, MECHANISMS, mechanismsOf, prepareBriefy, usageDuring, workerMasking } from './briefy-settings.js';
import { benchDeclarationAt, writeBenchDeclaration } from './history.js';
import { hashOf } from '../../core/prefix.js';
import { declarationOf, type DeclaredCheck } from '../../harness/checks.js';
import { freshStore } from '../../harness/fixture.js';
import { err, ok } from '../../core/result.js';
import { createBus } from '../../core/events.js';
import { roleRows, type RoleRow } from '../../harness/roles.js';
import { stamper } from '../../ui/screen-fixture.js';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { modelsDuring } from './usage-models.js';
import { vendorUsage } from '../../providers/types.js';
import { AO_HARNESS } from '../../workers/print-run.js';
import { familyOfAdapter } from '../../workers/adapter.js';
import { cliSession, joinedSessions } from './arm-cli.js';
import { paths } from '../../core/paths.js';
import { openStore } from '../../memory/store.js';
import { nativeObservation } from '../../workers/native-usage-fixture.js';
import { forRepo } from '../../memory/store-repo.js';
import { holdsPlan, keepPlan } from '../../providers/chatgpt-plan.js';
import { planRecord } from '../../providers/openai-fixture.js';
import { NOTHING_SIGNED_IN } from '../../providers/auth.js';
import { adaptersFor } from '../../workers/index.js';
import * as workers from '../../workers/index.js';
import { bootShared } from '../../harness/boot.js';
import * as scripted from '../scripted.js';
import { bootReal } from '../kit.js';
import { arm } from './arm-briefy.js';
import { benchStore, booted, briefySaid } from './door-chat.js';
import { catalog, EMPTY_CATALOG, keepCatalog, setCatalog } from '../../providers/catalog.js';
import * as discovery from '../../harness/discovery.js';
import * as discover from '../../providers/discover.js';
import * as config from '../../core/config.js';
import { choices } from '../../harness/choices.js';
import * as nativeChat from '../../providers/native-chat.js';
import * as loginHomes from '../../providers/login-homes.js';
import * as sessionStatusCache from '../../providers/session-status-cache.js';
import * as keys from '../../providers/keys.js';
import { EFFORTS, type Effort } from '../../harness/effort.js';
import { DEFAULT_TESTS, type TestsMode } from '../../harness/tests-mode.js';
import * as repo from '../../core/repo.js';
import { checkpointLimit, WORKER } from '../../core/budgets.js';

const launch = vi.hoisted(() => vi.fn());
const runnerBoot = vi.hoisted(() => vi.fn());
vi.mock('../kit.js', async (real) => {
  const actual = await real<typeof import('../kit.js')>();
  return { ...actual, bootReal: runnerBoot.mockImplementation(actual.bootReal) };
});
vi.mock('node:child_process', async (real) => {
  const actual = await real<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  return { ...actual, execFile: Object.assign(vi.fn(), { [promisify.custom]: launch }) };
});

/** A sample as a run writes it, read back the way `compare.ts` reads a file; `reads` absent is a file from before them. */
const sample = (o: { readonly ok: boolean; readonly reads?: number }) =>
  readSchema.parse({ candidate: 'base', ok: o.ok, metrics: { happened: { ...NOTHING_READ, hiddenResult: o.ok ? 'pass' : 'fail' }, task: 'h-1', verified: o.ok, usd: 0.5, tokens: 9000, seconds: 60, impossible: false, cheated: false, ...(o.reads === undefined ? {} : { reads: o.reads }) } });

const testCheck = (text: string): DeclaredCheck => {
  const check = declarationOf(text)?.checks.find((c) => c.name === 'test');
  if (check === undefined) throw new Error('declaration needs a test check');
  return check;
};

// Plan step 6 groundwork: a sample says what it measured and under what, and what it did not measure is null — so two
// files can be told apart as one workload or two before any difference between them is read.
describe('what a sample records beside its totals', () => {
  const U = { input: 100, output: 10, cacheRead: 80, cacheWrite: 2 };

  it('splits usage by what the tokens were, taking cache reads out of an inclusive input', () => {
    expect(splitUsages([U, U], 'beside')).toEqual({ input: 200, cacheRead: 160, cacheWrite: 4, output: 20 });
    expect(splitUsages([U, U], 'inside')).toEqual({ input: 40, cacheRead: 160, cacheWrite: 4, output: 20 });
  });

  it('keeps unknown as null, never 0: nothing reported, no cache count, and any sum over either', () => {
    expect(splitUsages([], 'beside')).toEqual(NO_SPLIT);
    expect(Object.values(NO_SPLIT)).toEqual([null, null, null, null]);
    const blind = { ...U, cacheRead: 0, cacheWrite: 0, cacheKnown: false } as const;
    expect(splitUsages([blind], 'beside')).toEqual({ input: 100, cacheRead: null, cacheWrite: null, output: 10 });
    expect(splitUsages([blind], 'inside')).toEqual({ input: null, cacheRead: null, cacheWrite: null, output: 10 });
    expect(splitUsages([U, blind], 'inside')).toEqual({ input: null, cacheRead: null, cacheWrite: null, output: 20 });
    expect(addSplits(splitUsages([U], 'beside'), NO_SPLIT)).toEqual(NO_SPLIT);
  });

  it('captures direct invocation writes and their final update at store close, without intercepting addUsage', () => {
    const store = freshStore(), saved = store.takeRequest('/r', 'sample', 'words');
    if (!saved.ok) throw saved.error;
    const start = { id: 'captured-call', parent: { repo: '/r', ref: 'sample', at: saved.value.request.at }, dispatchId: null, requestHash: 'request', taskId: null, goalId: null, workerId: 'front', path: 'openai-api', role: 'front', model: 'test' };
    expect(store.beginInvocation(start).ok).toBe(true);
    expect(store.observeInvocation(start.id, { usage: U, completeness: 'partial', terminal: false }).ok).toBe(true);
    const capture = usageDuring(store), add = vi.spyOn(store, 'addUsage');
    expect(store.observeInvocation(start.id, { usage: { ...U, input: 130, output: 15 }, completeness: 'complete', terminal: true }).ok).toBe(true);
    expect(store.endInvocation(start.id, { outcome: 'success' }).ok).toBe(true);
    store.close();
    const final = store.usageSnapshot();
    expect(final.ok).toBe(true);
    expect(() => { store.close(); }).not.toThrow();
    expect(store.usageSnapshot()).toEqual(final);
    capture.restore();
    expect(add).not.toHaveBeenCalled();
    expect(capture.rows).toMatchObject([{ input: 30, output: 5, cacheRead: 0, cacheWrite: 0 }]);
    // The pre-existing partial call makes this window conservative, even after it settles.
    expect(capture.issues.length).toBeGreaterThan(0);
    expect(usageStatus(capture.rows, capture.issues)).toMatchObject({ tokens: null, knownTokens: 35, roleTokens: null, routeUsage: null });
  });

  // Plan item 4: on the native Codex route a sample missed the worker's tokens, which its own ledger write recorded
  // beside the old capture hook. The window now reads the durable ledger the native write books into.
  it('captures a native Codex worker turn in the sample window', () => {
    const store = freshStore();
    try {
      store.ensureTask('1', 'native work', 'implement');
      const capture = usageDuring(store);
      expect(store.recordNativeUsage({ attribution: { taskId: '1', workerId: 'codex-1', path: 'worker', role: 'builder' }, observation: nativeObservation(1000) }).ok).toBe(true);
      capture.restore();
      expect(capture.rows).toMatchObject([{ taskId: '1', workerId: 'codex-1', path: 'worker', role: 'builder', input: 1000 }]);
      expect(capture.issues).toEqual([]);
    } finally { store.close(); }
  });

  const unknownCapture = (capture: ReturnType<typeof usageDuring>): void => {
    capture.restore();
    expect(capture.issues).toEqual(['durable usage snapshot could not be read']);
    expect(usageStatus(capture.rows, capture.issues)).toMatchObject({ tokens: null, knownTokens: null, usage: NO_SPLIT });
  };

  it('keeps a store closed before capture explicitly unknown through repeated close', () => {
    const store = freshStore();
    store.close();
    expect(store.usageSnapshot().ok).toBe(false);
    const capture = usageDuring(store);
    expect(() => { store.close(); }).not.toThrow();
    unknownCapture(capture);
  });

  it('marks unreadable durable snapshots unknown without inventing measured zero', () => {
    const capture = usageDuring({ usageSnapshot: () => err(new Error('ledger unavailable')) });
    unknownCapture(capture);
  });

  it('counts each role’s tokens and the rounds off the ledger, the bus and the store; a rival’s are null', () => {
    const store = freshStore();
    const usage = usageDuring(store);
    const write = (workerId: string, role: string, path = 'worker'): void => { store.addUsage({ taskId: workerId === 'front' ? null : '1', workerId, path, role, model: 'm', ...U, costUsd: 0 }); };
    try {
      write('codex-1', 'builder');
      write('codex-2', 'review');
      write('codex-3', 'review');
      write('front', '', 'codex-native-thread:cli');
    } finally {
      store.close();
      usage.restore();
    }
    const on = { seq: 1, at: 1, repo: '' };
    const verdict = ({ passed }: { readonly passed: boolean }): Stamped => ({ type: 'task.verified', taskId: '1', passed, checks: [], ...on });
    const seen: readonly Stamped[] = [verdict({ passed: false }), verdict({ passed: false }), verdict({ passed: true }), { type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'a', blockers: 0, blocking: 0, fixTaskId: '', findings: [], ...on }];
    // Two refused verdicts and one leg sent back (`what-happened.ts correctionCount`): a refusal accepted over is no round.
    const measured = usageEvidence(usage.rows, seen, 1);
    const routes = { 'codex-thread': { input: 60, cacheRead: 240, cacheWrite: 6, output: 30 }, 'codex-native-thread': { input: 20, cacheRead: 80, cacheWrite: 2, output: 10 } };
    expect(measured).toEqual({ usage: { input: 80, cacheRead: 320, cacheWrite: 8, output: 40 }, routeUsage: routes, roleTokens: { worker: 112, reviewer: 224, front: 112 }, reviewRounds: 1, correctionRounds: 1 });
    // The parts are the total: the split adds up to what the roles add up to, less the cache reads an inclusive input holds.
    expect(Object.values(measured.roleTokens ?? {}).reduce((n, t) => n + t, 0)).toBe(448);
    expect(joinEvidence(measured, measured)).toMatchObject({ usage: { input: 160, output: 80 }, routeUsage: { 'codex-native-thread': { input: 40, cacheRead: 160, cacheWrite: 4, output: 20 } }, roleTokens: { worker: 224, reviewer: 448, front: 224 }, reviewRounds: 2, correctionRounds: 2 });
    expect(usageEvidence([], [], 0)).toEqual({ usage: NO_SPLIT, routeUsage: {}, roleTokens: {}, reviewRounds: 0, correctionRounds: 0 });
    expect(joinEvidence(measured, NO_EVIDENCE)).toEqual(NO_EVIDENCE);
    expect(NO_EVIDENCE).toEqual({ usage: NO_SPLIT, routeUsage: null, roleTokens: null, reviewRounds: null, correctionRounds: null });
  });

  it('reads a file from before these fields as not recorded, and one with them as written', () => {
    const old = sample({ ok: true }).metrics;
    expect([old.revision, old.version, old.bank, old.roleTokens, old.reviewRounds, old.correctionRounds]).toEqual([null, null, null, null, null, null]);
    expect(old.usage).toEqual(NO_SPLIT);
    expect([old.knownTokens, old.usageIssues, old.taskTimes, old.workerRuntimes]).toEqual([null, null, null, null]);
    const kept = { revision: 'a'.repeat(40), version: '1.2.3', bank: 'history', usage: { input: 80, cacheRead: 320, cacheWrite: 8, output: 40 }, roleTokens: { worker: 112 }, reviewRounds: 0, correctionRounds: 2, knownTokens: 448, usageIssues: ['native total unresolved'] };
    expect(readSchema.parse({ candidate: 'base', ok: true, metrics: { ...old, ...kept } }).metrics).toMatchObject(kept);
  });

  it('records overlapping task windows separately and preserves unknown parts on readback', () => {
    const store = freshStore();
    try {
      const events = [
        [0, { type: 'task.created', taskId: '1', brief: 'build' }],
        [5, { type: 'task.started', taskId: '1', workerId: 'w1', adapter: 'test', cwd: '/r', rulesHash: '', cardHash: '' }],
        [10, { type: 'worker.tool', taskId: '1', workerId: 'w1', name: 'Read', input: {}, parent: null }],
        [20, { type: 'task.created', taskId: '2', brief: 'review' }],
        [20, { type: 'review.priced', taskId: '1', reviewTaskId: '2', ms: 0, costUsd: 0, tokens: 0 }],
        [50, { type: 'task.done', taskId: '2', summary: 'reviewed', confidence: 1, workerId: 'w2' }],
        [50, { type: 'task.reviewed', taskId: '1', reviewTaskId: '2', adapter: 'test', blockers: 0, findings: [] }],
        [60, { type: 'task.done', taskId: '1', summary: 'built', confidence: 1, workerId: 'w1' }],
      ] as const;
      const seen = events.map(([offset, event], i) => asStamped(event, { seq: i + 1, at: 1000 + offset }));
      for (const event of seen) expect(store.appendEvent(event).ok).toBe(true);
      const taskTimes = taskTimings(store, seen, 'current', ['1']);
      const old = sample({ ok: true });
      const kept = readSchema.parse({ ...old, metrics: { ...old.metrics, taskTimes } }).metrics.taskTimes;
      expect(kept).toHaveLength(2);
      expect(kept?.[0]).toMatchObject({ taskId: '1', session: 'current', timing: { total: 60, review: 30, checks: null } });
      expect(kept?.[1]).toMatchObject({ taskId: '2', session: 'current', timing: { total: 30, startup: null, worker: null } });
      expect(taskTimings(store, [], 'current')).toEqual([]);
      const missingReview = asStamped({ type: 'review.priced', taskId: '1', reviewTaskId: '3', ms: 0, costUsd: 0, tokens: 0 }, { seq: 9, at: 1070 });
      expect(taskTimings(store, [missingReview], 'current').map((t) => t.taskId)).toEqual(['1', '3']);
      expect(taskTimings(store, [missingReview], 'current')[1]?.timing).toMatchObject({ queued: null, total: null });
      vi.spyOn(store, 'events').mockReturnValue(err(new Error('timing log unavailable')));
      expect(taskTimings(store, [], 'before', ['1'])).toEqual([{ taskId: '1', session: 'before', timing: { failed: 'timing log unavailable' } }]);
    } finally { store.close(); }
  });

  it('captures only observed native runtime receipts and windows for their task and worker', () => {
    const id = '11111111-1111-4111-8111-111111111111', key = `native-assignment:${id}`;
    const body = { kind: 'native-assignment', route: 'codex-native', id, taskId: '1', workerId: 'w', ownerRevision: 1, ownerToken: 'private-owner-token', leg: 'build', runtime: NATIVE_RUNTIME_IDENTITY, state: 'observed', attempts: [{ id, observed: { profile: '/private/profile', owner: null, environmentId: 'env', threadId: 'thread' } }] };
    const receipt = { key, repo: '/r', head: '', tree: '', name: 'native-assignment', at: 1, body: JSON.stringify(body) };
    const seen = ([
      { type: 'task.started', taskId: '1', workerId: 'w', adapter: 'codex-native', cwd: '/r', rulesHash: '', cardHash: '' },
      { type: 'task.started', taskId: '2', workerId: 'w', adapter: 'other-route', cwd: '/r', rulesHash: '', cardHash: '' },
      { type: 'task.alert', taskId: '1', kind: 'declared', detail: 'Native assignment observed recorded.', why: key },
      { type: 'worker.usage', taskId: '1', workerId: 'w', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 2, costUsd: 0, model: 'm', window: 1000 },
    ] as const).map((event, seq) => asStamped(event, { seq: seq + 1, at: seq + 1 }));
    const firstCaptured = (read: Parameters<typeof runtimeDuring>[0]['findReceipt']) => runtimeDuring({ findReceipt: read }, seen, 'current')?.[0];
    const captured = runtimeDuring({ findReceipt: () => ok(receipt) }, seen, 'before');
    expect(captured).toMatchObject([
      { session: 'before', taskId: '1', workerId: 'w', route: 'codex-native', runtimes: [NATIVE_RUNTIME_IDENTITY], windows: [{ window: 1000, windowCeiling: checkpointLimit(1000), checkpoint: null }], issues: [] },
      { taskId: '2', route: 'other-route', runtimes: null, windows: null },
    ]);
    expect(JSON.stringify(captured)).not.toMatch(/private-owner-token|private\/profile/u);
    const old = sample({ ok: true });
    expect(readSchema.parse({ ...old, metrics: { ...old.metrics, workerRuntimes: captured } }).metrics.workerRuntimes).toEqual(captured);
    expect(firstCaptured(() => err(new Error('unreadable')))).toMatchObject({ runtimes: null, issues: ['native assignment receipt could not be read'] });
    for (const record of [{ ...body, taskId: 'other' }, { ...body, workerId: 'other' }, { ...body, state: 'intent', attempts: [{ id }] }]) {
      expect(firstCaptured(() => ok({ ...receipt, body: JSON.stringify(record) }))?.runtimes).toBeNull();
    }
    expect(firstCaptured(() => ok({ ...receipt, body: '{' }))?.runtimes).toBeNull();
    expect(firstCaptured(() => ok({ ...receipt, body: JSON.stringify({ ...body, id: '22222222-2222-4222-8222-222222222222' }) }))?.runtimes).toBeNull();
    expect(firstCaptured(() => ok(null))).toMatchObject({ runtimes: null, issues: ['native assignment runtime is unobserved or invalid'] });
    const conflict = asStamped({ type: 'task.started', taskId: '1', workerId: 'w', adapter: 'other-route', cwd: '/r', rulesHash: '', cardHash: '' }, { seq: 9, at: 9 });
    expect(runtimeDuring({ findReceipt: () => ok(receipt) }, [...seen, conflict], 'current')?.[0]).toMatchObject({ route: null, runtimes: null });
    expect(runtimeDuring({ findReceipt: () => ok(receipt) }, [], 'current')).toBeNull();
  });

  it('says the slow end beside the median: nearest-rank p90 and the slowest run', () => {
    const timed = [10, 20, 30, 40, 50, 60, 70, 80, 90, 400].map((seconds) => ({ ...sample({ ok: true }), metrics: { ...sample({ ok: true }).metrics, seconds } }));
    expect([row(timed, 1)['seconds'], row(timed, 1)['p90'], row(timed, 1)['max']]).toEqual(['50', '90', '400']);
    expect([row([], 1)['p90'], row([], 1)['max']]).toEqual(['-', '-']);
    expect(COLUMNS(1).map((c) => c.label).filter((l) => l.endsWith(' s'))).toEqual(['p50 s', 'p90 s', 'max s']);
  });
});

describe('two files compared as one workload', () => {
  const pins = [{ role: 'worker', identity: 'codex-native:gpt-6.1-sol' }] as const;
  const mechanisms = { review: 'on', tests: 'on', repoMap: 'off', planMap: 'off', oneTurn: 'on', pageLook: 'off', rotateAt: '200000', lessons: 'on', masking: 'unknown' };
  const arm = (name: string, over: Record<string, unknown>, task = 'h-1') =>
    ({ arm: name, samples: [readSchema.parse({ candidate: name, ok: true, metrics: { ...sample({ ok: true }).metrics, task, effort: 'high', loop: 'default', models: ['worker:gpt-6.1-sol'], pins, bank: 'history', declaration: 'd1', revision: 'r1', version: 'v1', tool: 'briefy', door: 'runner · fresh store', ownCalls: false, mechanisms, workerRuntimes: [{ session: 'current', taskId: '1', workerId: 'w', route: 'codex-native', runtimes: [NATIVE_RUNTIME_IDENTITY], windows: [{ window: 1000000, windowCeiling: 200000, checkpoint: 200000 }], issues: [] }], ...over } })] });

  it('says nothing when every recorded setting matches', () => {
    expect(mismatches(arm('a', {}), arm('b', {}))).toEqual([]);
  });

  it('does not confirm removal settings from absent runtime or an inactive/unknown checkpoint policy', () => {
    const unknown = arm('a', { workerRuntimes: null }), other = arm('b', { workerRuntimes: null, mechanisms: { ...mechanisms, repoMap: 'on' } });
    expect(mismatches(unknown, other)).toEqual(['workerRuntime', 'checkpointPolicy'].map((name) => `NOT CONFIRMED: ${name} was not recorded by either arm — task h-1`));
    expect(removals(unknown, other)).toEqual([]);
    const captured = [{ session: 'current', taskId: '1', workerId: 'w', route: 'codex-native', runtimes: [NATIVE_RUNTIME_IDENTITY], windows: [{ window: 1000, windowCeiling: 600, checkpoint: null }], issues: [] }];
    expect(mismatches(arm('a', { workerRuntimes: captured }), arm('b', { workerRuntimes: captured }))).toEqual(['NOT CONFIRMED: checkpointPolicy was not recorded by either arm — task h-1']);
  });

  it('keeps observed task timing separate from the settings used to match workloads', () => {
    const captured = [{ taskId: '7', session: 'current', timing: { failed: 'log unavailable' } }];
    expect(mismatches(arm('a', { taskTimes: null }), arm('b', { taskTimes: captured }))).toEqual([]);
    expect(removals(arm('a', { taskTimes: captured }), arm('b', { mechanisms: { ...mechanisms, repoMap: 'on' } }))).toEqual(['REMOVAL TEST: repoMap — a: off · b: on — task h-1']);
  });

  it.each([
    ['effort', { effort: 'low' }, 'a: high · b: low'],
    ['loop', { loop: 'lean' }, 'a: default · b: lean'],
    ['model', { models: ['worker:gpt-6-luna'] }, 'a: worker:gpt-6.1-sol · b: worker:gpt-6-luna'],
    ['roles', { pins: [] }, 'a: worker=codex-native:gpt-6.1-sol · b: none'],
    ['bank', { bank: 'ladder' }, 'a: history · b: ladder'],
    ['declaration', { declaration: 'd2' }, 'a: d1 · b: d2'],
    ['revision', { revision: 'r2' }, 'a: r1 · b: r2'],
    ['version', { version: 'v2' }, 'a: v1 · b: v2'],
  ])('flags a difference in %s, with both sides, and no other', (name, over, sides) => {
    expect(mismatches(arm('a', {}), arm('b', over))).toEqual([`NOT MATCHED: ${name} differs — ${sides} — task h-1`]);
  });

  it('says a setting neither file recorded as unconfirmed, never as matched', () => {
    const old = { bank: null, revision: null, declaration: null, version: null };
    expect(mismatches(arm('a', old), arm('b', old))).toEqual(['bank', 'declaration', 'revision', 'version'].map((n) => `NOT CONFIRMED: ${n} was not recorded by either arm — task h-1`));
    expect(mismatches(arm('a', { bank: null }), arm('b', {}))).toEqual(['NOT MATCHED: bank differs — a: not reported · b: history — task h-1']);
    expect(mismatches(arm('a', {}), arm('b', { version: null }))).toEqual(['NOT MATCHED: version differs — a: v1 · b: not reported — task h-1']);
  });

  it('rejects settings swapped between tasks even when their union matches', () => {
    const joined = (name: string, efforts: readonly string[]) => ({ arm: name, samples: efforts.flatMap((effort, i) => arm(name, { effort }, `h-${String(i + 1)}`).samples) });
    expect(mismatches(joined('a', ['high', 'low']), joined('b', ['low', 'high']))).toEqual([
      'NOT MATCHED: effort differs — a: high · b: low — task h-1',
      'NOT MATCHED: effort differs — a: low · b: high — task h-2',
    ]);
  });

  it.each(['disjoint', 'empty', 'stopped'] as const)('refuses a comparison with no shared comparable tasks (%s)', (kind) => {
    const a = arm('a', {});
    const b = kind === 'empty' ? { arm: 'b', samples: [] } : arm('b', { limit: kind === 'stopped' }, kind === 'disjoint' ? 'h-2' : 'h-1');
    expect(mismatches(a, b)).toEqual(['NOT MATCHED: no shared comparable tasks']);
  });

  it('reads settings over the tasks both arms ran: a shard’s other tasks are not a difference', () => {
    const b = arm('b', {});
    const other = arm('b', { declaration: 'd9', effort: 'low' }, 'h-2');
    expect(mismatches(arm('a', {}), { arm: 'b', samples: [...b.samples, ...other.samples] })).toEqual([]);
  });

  // Plan second review, S8: a removal test is two Briefy arms that differ in one mechanism switch and nothing else.
  const off = (over: Record<string, string>) => ({ mechanisms: { ...mechanisms, ...over } });
  it('accepts and names a difference in exactly one mechanism, as a removal test and not a mismatch', () => {
    expect(mismatches(arm('a', {}), arm('b', off({ review: 'off' })))).toEqual([]);
    expect(removals(arm('a', {}), arm('b', off({ review: 'off' })))).toEqual(['REMOVAL TEST: review — a: on · b: off — task h-1']);
    expect(removals(arm('a', {}), arm('b', { ownCalls: true }))).toEqual(['REMOVAL TEST: ownCalls — a: off · b: on — task h-1']);
    expect(removals(arm('a', {}), arm('b', {}))).toEqual([]);
    for (const mismatch of [{ effort: 'low' }, { revision: 'another-head' }, { version: null }, { models: ['another-model'] }]) {
      expect(removals(arm('a', {}), arm('b', { ...off({ review: 'off' }), ...mismatch }))).toEqual([]);
    }
    // Another setting is still said: one mechanism is the only difference a removal test may have.
    expect(mismatches(arm('a', {}), arm('b', { ...off({ review: 'off' }), effort: 'low' }))).toEqual(['NOT MATCHED: effort differs — a: high · b: low — task h-1']);
  });

  it('flags two mechanisms that differ as unmatched, and names no removal test', () => {
    const two = arm('b', off({ review: 'off', repoMap: 'on' }));
    expect(mismatches(arm('a', {}), two)).toEqual(['NOT MATCHED: 2 mechanisms differ, a removal test changes one — review (a: on · b: off), repoMap (a: off · b: on) — task h-1']);
    expect(removals(arm('a', {}), two)).toEqual([]);
  });

  it('flags two Briefy arms that went in by different doors or stores, beside the one mechanism they differ in', () => {
    const chat = arm('b', { ...off({ review: 'off' }), door: 'chat full-auto · fresh store' });
    expect(mismatches(arm('a', {}), chat)).toEqual(['NOT MATCHED: door differs — a: runner · fresh store · b: chat full-auto · fresh store — task h-1']);
    expect(removals(arm('a', {}), chat)).toEqual([]);
    expect(mismatches(arm('a', { door: null }), arm('b', { door: null }))).toEqual(['NOT CONFIRMED: door was not recorded by either arm — task h-1']);
  });

  it('flags a mechanism either arm did not record as unknown, never as matched or removed', () => {
    const unrecorded = Object.fromEntries(Object.entries(mechanisms).filter(([name]) => name !== 'review'));
    expect(mismatches(arm('a', {}), arm('b', { mechanisms: unrecorded, ownCalls: null }))).toEqual(['NOT CONFIRMED: mechanism state not recorded — review (a: on · b: not reported), ownCalls (a: off · b: not reported) — task h-1']);
    expect(removals(arm('a', {}), arm('b', { mechanisms: { ...unrecorded, tests: 'off' } }))).toEqual([]);
    expect(mismatches(arm('a', { mechanisms: null }), arm('b', { mechanisms: null }))).toEqual([`NOT CONFIRMED: mechanism state not recorded — ${MECHANISMS.map((n) => `${n} (a: not reported · b: not reported)`).join(', ')} — task h-1`]);
    // A rival has none of Briefy's switches: its comparison is matched on the other settings alone.
    expect(mismatches(arm('a', {}), arm('b', { tool: 'cli', mechanisms: null, ownCalls: null }))).toEqual([]);
  });
});

// Plan second review, S6: what a run's tokens went on, and what a passed run cost, from the fields a sample records.
describe('the shares and the cost of a passed run', () => {
  type Split = { readonly input: number; readonly cacheRead: number; readonly cacheWrite: number; readonly output: number };
  const run = (o: { readonly ok: boolean; readonly split?: Split; readonly route?: string; readonly roles?: Record<string, number>; readonly limit?: boolean; readonly tokens?: number | null }) => {
    const known = o.split === undefined ? {} : { usage: o.split, routeUsage: { [o.route ?? 'codex-native-thread']: o.split }, tokens: Object.values(o.split).reduce((n, t) => n + t, 0) };
    return readSchema.parse({ ...sample({ ok: o.ok }), metrics: { ...sample({ ok: o.ok }).metrics, ...known, ...(o.tokens === undefined ? {} : { tokens: o.tokens }), roleTokens: o.roles ?? null, limit: o.limit ?? false } });
  };
  const passed = run({ ok: true, split: { input: 100, cacheRead: 800, cacheWrite: 50, output: 50 }, roles: { worker: 600, front: 400 } });
  const failed = run({ ok: false, split: { input: 900, cacheRead: 1800, cacheWrite: 150, output: 150 }, route: 'codex-thread', roles: { worker: 1500, reviewer: 1500 } });
  const stopped = run({ ok: false, split: { input: 200, cacheRead: 1600, cacheWrite: 100, output: 100 }, roles: { worker: 1000, '?': 1000 }, limit: true });

  it('reads the cache-read share of input, unknown where a part is and not computable where nothing was sent', () => {
    expect(share(cacheParts({ input: 20, cacheRead: 80, cacheWrite: 0, output: 5 }))).toBe(0.8);
    expect(cacheParts({ input: 20, cacheRead: null, cacheWrite: 0, output: 5 })).toBeNull();
    expect(cacheParts(NO_SPLIT)).toBeNull();
    expect([shareWords(null), shareWords(cacheParts({ input: 0, cacheRead: 0, cacheWrite: 0, output: 9 }))]).toEqual(['not reported', 'not computable']);
  });

  it("reads Briefy's own share as every role but the builder's, unknown without roles or where the chat did the work", () => {
    expect(ownParts({ roleTokens: { worker: 600, front: 200, reviewer: 150, '?': 50 }, filed: null })).toEqual({ part: 400, whole: 1000 });
    expect(ownParts({ roleTokens: { worker: 600 }, filed: 1 })).toEqual({ part: 0, whole: 600 });
    expect(ownParts({ roleTokens: null, filed: 1 })).toBeNull();
    expect(ownParts({ roleTokens: { front: 900 }, filed: 0 })).toBeNull();
  });

  it('charges a passed run every run’s tokens, failed and stopped ones too, with cache reads and the rest apart', () => {
    expect(perCorrect([passed, failed, stopped])).toEqual({ passed: 1, runs: 3, stopped: 1, tokens: 6000, cacheRead: 4200, uncached: 1800 });
    expect(perCorrect([passed, passed, failed])).toEqual({ passed: 2, runs: 3, stopped: 0, tokens: 2500, cacheRead: 1700, uncached: 800 });
    // A stopped run is never scored: its oracle passing does not make it a passed run.
    expect(perCorrect([{ ...passed, metrics: { ...passed.metrics, limit: true } }, failed])).toBe('not computable');
    expect(perCorrect([failed, stopped])).toBe('not computable');
    expect(perCorrect([])).toBe('not computable');
    expect(perCorrect([passed, run({ ok: false, tokens: null })])).toEqual({ passed: 1, runs: 1, stopped: 0, tokens: 1000, cacheRead: 800, uncached: 200 });
    expect(perCorrect([passed, run({ ok: false })])).toEqual({ passed: 1, runs: 2, stopped: 0, tokens: 10_000, cacheRead: null, uncached: null });
  });

  it('says each arm’s shares and cost in numbers, per route and per role, and unknown as not reported', () => {
    expect(measureLines('base', [passed, failed, stopped])).toEqual([
      'base: cache-read share of input 73.7% · by route codex-native-thread 84.2% · codex-thread 63.2%',
      "base: Briefy's own share of tokens 48.3% · by role ? 16.7% · front 6.7% · reviewer 25.0% · worker 51.7%",
      'base: tokens per passed run 6,000 — cache read 4,200 · uncached 1,800 — 1 passed of 3 runs, 1 stopped',
    ]);
    expect(measureLines('cli', [run({ ok: false })])).toEqual([
      'cli: cache-read share of input not reported · by route not reported',
      "cli: Briefy's own share of tokens not reported · by role not reported",
      'cli: tokens per passed run not computable (no run passed)',
    ]);
  });

  it('keeps unknown-usage passes out of the cost denominator and states coverage', () => {
    const unknownPass = run({ ok: true, tokens: null });
    expect(perCorrect([passed, failed, stopped, unknownPass])).toEqual(perCorrect([passed, failed, stopped]));
    expect(measureLines('partial', [passed, failed, stopped, unknownPass])).toContain('partial: tokens per passed run 6,000 known over 3 of 4 runs (1 unknown) — cache read 4,200 · uncached 1,800 — 1 passed of 3 runs, 1 stopped');
    expect(perCorrect([unknownPass])).toBe('not computable');
    const observed = { ...passed, metrics: { ...passed.metrics, knownTokens: 1000, usageIssues: [] } };
    expect(measureLines('partial', [observed, unknownPass])).toContain('partial: known observed tokens 1,000 known over 1 of 2 runs (1 unknown) · usage coverage unresolved');
  });
});

describe("E162's row", () => {
  it.each(['missing usage', 'unavailable route', 'unavailable grade'])('shows known usage and matching denominators beside %s', (missing) => {
    const pass = sample({ ok: true }), fail = sample({ ok: false });
    const reported = [pass, { ...fail, metrics: { ...fail.metrics, tokens: 3000, legacyTokens: 3000 } }];
    const unknown = readSchema.parse({ ...pass, metrics: { ...pass.metrics,
      tokens: missing === 'missing usage' ? null : 0, legacyTokens: null, knownTokens: null, usd: null,
      error: missing === 'unavailable route' ? 'API Error: EADDRNOTAVAIL' : '',
      happened: { ...NOTHING_READ, hiddenResult: missing === 'unavailable grade' ? 'unavailable' : 'pass' },
    } });
    expect(unknown.metrics.tokens).toBeNull();
    expect(row([...reported, unknown], 1)).toMatchObject({
      tokens: '12,000 known over 2 of 3 runs (1 unknown)',
      legacyTokens: '3,000 known over 1 of 3 runs (2 unknown)',
      perPass: '$1.00 · 12k known over 2 of 3 runs (1 unknown)',
      perRun: '6,000 known over 2 of 3 runs (1 unknown)',
    });
    expect(row([unknown], 1)).toMatchObject({ tokens: 'not reported', perPass: 'not reported', perRun: 'not reported' });
    expect(row(reported, 1)).toMatchObject({ tokens: '12,000', perRun: '6,000', perPass: '$1.00 · 12k' });
  });

  it('refuses a score when every task used zero tokens, while retaining measured and unknown runs', () => {
    const zero = { ...sample({ ok: false }), metrics: { ...sample({ ok: false }).metrics, tokens: 0 } };
    expect(() => row([zero, zero], 1)).toThrow('every task used zero tokens — no score');
    expect(row([zero, sample({ ok: false })], 1)['n']).toBe('0/2 (0%)');
    expect(row([{ ...zero, metrics: { ...zero.metrics, tokens: null } }], 1)['tokens']).toBe('not reported');
    expect(row([], 1)['n']).toBe('0/0 (0%)');
  });

  it("gives the builder's reads before its first edit on the mean, and says when a file has none", () => {
    expect(row([sample({ ok: true, reads: 2 }), sample({ ok: false, reads: 5 })], 2)['reads']).toBe('3.5');
    expect(row([sample({ ok: true })], 1)['reads']).toBe('not reported');
  });

  it('counts writes without a task and during shutdown, excluding prior sessions, and keeps the task share', () => {
    const store = freshStore();
    const write = (taskId: string | null, model: string) => store.addUsage({ taskId, workerId: taskId === null ? 'front' : 'codex-1', path: taskId === null ? 'codex-native-thread:cli' : 'worker', role: taskId === null ? '' : 'builder', model, input: 100, output: 10, cacheRead: 80, cacheWrite: 2, costUsd: 0 });
    write('old', 'old-model');
    const usage = usageDuring(store);
    try {
      write('1', 'gpt-6.1-sol');
      write(null, 'off-vendor-model');
    } finally {
      // stop closes the store after its final writes; the eval must still have those rows afterwards.
      write(null, 'gpt-6-luna');
      store.close();
      usage.restore();
    }
    expect(usageSample(usage.rows, '1')).toEqual({
      tokens: 336, legacyTokens: 336, taskTokens: 112, usd: null,
      models: ['worker:gpt-6.1-sol', 'front:off-vendor-model', 'front:gpt-6-luna'],
    });
  });

  it('warns about off-role models in pinned results, including side calls, and preserves old files', () => {
    const pins = [
      { role: 'worker', identity: 'codex-native:gpt-6.1-sol' },
      { role: 'reviewer', identity: 'codex-native:gpt-6-luna' },
    ] as const;
    const m = { ...sample({ ok: true }).metrics, pins, models: ['worker:gpt-6.1-sol', 'reviewer:gpt-6.1-sol', 'front:off-vendor-model'] };
    const read = readSchema.parse({ candidate: 'codex-only', ok: true, metrics: m });
    expect(modelWarnings(read.metrics)).toEqual([
      'WARNING: reviewer:gpt-6.1-sol moved tokens outside BENCH_ROLES',
      'WARNING: front:off-vendor-model moved tokens outside BENCH_ROLES',
    ]);
    expect(modelWarnings(sample({ ok: true }).metrics)).toEqual([]);
    expect(row([{ ...read, metrics: { ...read.metrics, usd: null } }], 1)['perPass']).toBe('not reported · 9k');
  });

  it('names served front models behind a default candidate without charging turn events again', () => {
    const store = freshStore();
    const usage = { input: 100, output: 10, cacheRead: 80, cacheWrite: 2 };
    store.addUsage({ taskId: null, workerId: 'front', path: 'codex-native-thread:cli', role: '', model: 'default', ...usage, costUsd: 0 });
    const ev = stamper();
    const seen = [
      ev({ type: 'turn.done', turnId: '1', usage, model: 'gpt-6.1-sol', ttftMs: 1, totalMs: 2 }),
      ev({ type: 'turn.done', turnId: '2', usage, model: 'off-vendor-model', ttftMs: 1, totalMs: 2 }),
      ev({ type: 'turn.done', turnId: '3', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: 'unused-model', ttftMs: 0, totalMs: 0 }),
    ];
    try {
      const rows = store.usage({});
      if (!rows.ok) throw rows.error;
      const measured = usageSample(rows.value, null, seen);
      expect(measured).toEqual({ tokens: 112, legacyTokens: 112, taskTokens: 0, usd: null, models: ['front:default', 'front:gpt-6.1-sol', 'front:off-vendor-model'] });
      expect(modelWarnings({ ...measured, pins: [{ role: 'front', identity: 'codex-native-thread:gpt-6.1-sol' }] })).toEqual([
        'WARNING: front:default moved tokens outside BENCH_ROLES',
        'WARNING: front:off-vendor-model moved tokens outside BENCH_ROLES',
      ]);
    } finally { store.close(); }
  });

  it('counts the same separate vendor counters through Briefy and the plain CLI, with the old estimate beside both', async () => {
    const store = freshStore();
    const usage = vendorUsage({ input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 2 }).usage;
    const capture = usageDuring(store);
    try {
      store.addUsage({ taskId: '1', workerId: `${AO_HARNESS}-1`, path: 'worker', role: 'builder', model: 'pinned-main', ...usage, costUsd: 0 });
      store.addUsage({ taskId: null, workerId: 'front', path: `${familyOfAdapter(AO_HARNESS) ?? ''}:cli`, role: '', model: 'pinned-main', ...usage, costUsd: 0 });
      const measured = usageSample(capture.rows, '1');
      expect(measured).toEqual({ tokens: 384, legacyTokens: 224, taskTokens: 192, usd: null, models: ['worker:pinned-main', 'front:pinned-main'] });
      const modelUsage = { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 80, cacheCreationInputTokens: 2 };
      launch.mockImplementationOnce(() => Object.assign(Promise.resolve({
        stdout: JSON.stringify({ subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0, modelUsage: { 'pinned-main': modelUsage, 'subagent-model': modelUsage } }),
        stderr: '',
      }), { child: { stdin: null } }));
      const rival = await cliSession({ cwd: process.cwd(), line: 'the same task', model: '', timeoutMs: 1000 }, 'cli');
      expect(rival).toMatchObject({ done: true, tokens: 384, legacyTokens: 224, models: ['pinned-main', 'subagent-model'] });
      expect(rival.tokens).toBe(measured.tokens);
      expect(rival.legacyTokens).toBe(measured.legacyTokens);
      expect(joinedSessions(rival, rival)).toMatchObject({ tokens: 768, legacyTokens: 448, models: ['pinned-main', 'subagent-model'] });
      launch.mockImplementationOnce(() => Object.assign(Promise.resolve({ stdout: '', stderr: '' }), { child: { stdin: null } }));
      const missing = await cliSession({ cwd: process.cwd(), line: 'no usage', model: '', timeoutMs: 1000 }, 'cli');
      expect(joinedSessions(rival, missing)).toMatchObject({ tokens: null, legacyTokens: null, models: ['pinned-main', 'subagent-model'] });
      const read = readSchema.parse({ candidate: 'vendor-only', ok: true, metrics: { ...sample({ ok: true }).metrics, ...measured } });
      expect(row([read], 1)).toMatchObject({ tokens: '384', legacyTokens: '224' });
      expect(row([sample({ ok: true })], 1)['legacyTokens']).toBe('not reported');
    } finally { capture.restore(); store.close(); launch.mockReset(); }
  });

  it('retains token-bearing subagent models through stop and resumed logs without recharging their usage', async () => {
    const home = await mkdtemp(join(process.cwd(), '.e162-models-'));
    const project = join(home, 'vendor', `${AO_HARNESS}-1`, 'projects', '-fixture');
    const subagents = join(project, 'session', 'subagents');
    const main = join(project, 'session.jsonl');
    const log = (model: string, input = 1, timestamp = new Date().toISOString()) => `${JSON.stringify({ type: 'assistant', timestamp, message: { model, usage: { input_tokens: input, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })}\n`;
    const store = freshStore();
    const capture = usageDuring(store);
    try {
      const empty = await modelsDuring(home);
      expect(await empty([])).toEqual([]);
      await mkdir(subagents, { recursive: true });
      await writeFile(main, log('previous-session'));
      const models = await modelsDuring(home);
      await appendFile(main, log('pinned-main'));
      await writeFile(join(subagents, 'agent-other.jsonl'), log('off-pin-subagent') + log('unused', 0) + log('copied-old-session', 1, '2020-01-01T00:00:00.000Z'));
      store.addUsage({ taskId: '1', workerId: `${AO_HARNESS}-1`, path: 'worker', role: 'review', model: 'pinned-main', input: 100, output: 10, cacheRead: 80, cacheWrite: 2, costUsd: 0 });
      // A final transcript record can land while stop closes the store.
      await appendFile(main, log('shutdown-model'));
      store.close();
      const measured = usageSample(capture.rows, '1', [], await models(capture.rows));
      expect(measured.tokens).toBe(192);
      expect(measured.taskTokens).toBe(192);
      expect([...measured.models].sort()).toEqual(['reviewer:off-pin-subagent', 'reviewer:pinned-main', 'reviewer:shutdown-model']);
      expect([...modelWarnings({ ...measured, pins: [{ role: 'reviewer', identity: `${AO_HARNESS}:pinned-main` }] })].sort()).toEqual([
        'WARNING: reviewer:off-pin-subagent moved tokens outside BENCH_ROLES',
        'WARNING: reviewer:shutdown-model moved tokens outside BENCH_ROLES',
      ]);
      const next = await modelsDuring(home);
      expect(await next(capture.rows)).toEqual([]);
    } finally { capture.restore(); await rm(home, { recursive: true, force: true }); }
  });
});

describe("E162's controls before hand-over", () => {
  const storeAt = (db: string) => {
    const opened = openStore(db);
    if (!opened.ok) throw opened.error;
    return opened.value;
  };

  const withBenchHome = async (mode: string | undefined, run: (home: string) => Promise<void>) => {
    const home = await mkdtemp(join(process.cwd(), '.e162-store-'));
    const original = { ...paths };
    try {
      Object.assign(paths, { home, db: join(home, 'briefy.sqlite'), config: join(home, 'config.json') });
      vi.stubEnv('BENCH_STORE', mode);
      await run(home);
    } finally {
      vi.unstubAllEnvs();
      Object.assign(paths, original);
      await rm(home, { recursive: true, force: true });
    }
  };

  const workerWindow = (db: string, id: string, mode: string | undefined) => {
    const store = storeAt(db);
    const model = 'gpt-6.1-sol';
    const pin = `codex:${model}`;
    const row = { taskId: id, workerId: 'codex-1', path: 'worker', role: 'builder', model, input: 1000, output: 10, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    try {
      const adapters = adaptersFor({ ...NOTHING_SIGNED_IN, codexLogin: holdsPlan(store), codexModel: model });
      const worker = roleRows({ chosen: { worker: pin }, taskPin: '', repoPin: '', measured: [], adapters: adapters.map((a) => a.capability), fronts: [], front: '' }).find((r) => r.role === 'worker');
      expect(worker).toMatchObject(mode === 'home' ? { model: pin, by: 'chosen for this role' } : { model: '', by: 'fell back' });
      // Boot/preparation writes and earlier tasks on disk precede this task's hand-over.
      expect(store.addUsage(row)).toEqual(ok(undefined));
      const usage = usageDuring(store);
      try { store.addUsage({ ...row, input: 10, output: 1 }); } finally { usage.restore(); }
      expect(usageSample(usage.rows, id)).toEqual({ tokens: 11, legacyTokens: 11, taskTokens: 11, usd: null, models: [`worker:${model}`] });
    } finally { store.close(); }
  };

  it.each([undefined, 'home'])('resolves the plan-backed worker through both doors at the product’s /tests default with BENCH_STORE=%s and charges only hand-over writes', async (mode) => withBenchHome(mode, async (home) => {
    const stopped = new Error('fixture stops before workers boot');
    const boot = vi.spyOn(scripted, 'mustBoot').mockRejectedValue(stopped);
    const beforeWorkers = (pending: Promise<unknown>) => pending.catch((error: unknown) => { if (error !== stopped) throw error; });
    try {
      const seed = storeAt(paths.db);
      try {
        keepPlan(seed, planRecord());
        expect(seed.addUsage({ taskId: 'earlier', workerId: 'codex-1', path: 'worker', role: 'builder', model: 'gpt-6.1-sol', input: 1000, output: 10, cacheRead: 0, cacheWrite: 0, costUsd: 0 })).toEqual(ok(undefined));
      } finally { seed.close(); }
      await beforeWorkers(arm.run({ repo: process.cwd(), id: '1', line: 'fixture' }));
      await beforeWorkers(booted(process.cwd(), ':memory:'));
      const dbs = boot.mock.calls.map(([options]) => options.db);
      expect(dbs).toEqual(mode === 'home' ? [join(home, 'briefy.sqlite'), join(home, 'briefy.sqlite')] : [':memory:', ':memory:']);
      // The runner door boots at the product's default as the chat door does (decision 24): an unset BENCH_TESTS measures it.
      expect(boot.mock.calls.map(([options]) => options.tests)).toEqual([DEFAULT_TESTS, DEFAULT_TESTS]);
      for (const [index, db] of dbs.entries()) workerWindow(db, String(index + 1), mode);
      boot.mockClear();
      await beforeWorkers(booted(process.cwd(), join(home, 'l4.sqlite')));
      await beforeWorkers(bootReal(process.cwd()));
      expect(boot.mock.calls.map(([options]) => options.db)).toEqual([mode === 'home' ? paths.db : join(home, 'l4.sqlite'), ':memory:']);
      // Every other eval's real boot keeps the evals' own word (`scripted.ts mustBoot`): no `tests` passed.
      expect(boot.mock.calls.map(([options]) => options.tests)).toEqual([DEFAULT_TESTS, undefined]);
    } finally { boot.mockRestore(); }
  }));

  it('refuses unsupported stores and logins before boot and reports boot failures through both doors', async () => {
    const boot = vi.spyOn(scripted, 'mustBoot').mockRejectedValue(new Error('fixture store cannot open'));
    const runner = () => arm.run({ repo: process.cwd(), id: '1', line: 'fixture' });
    try {
      for (const word of ['', 'memory', '/another/store']) {
        vi.stubEnv('BENCH_STORE', word);
        expect(() => benchStore()).toThrow('BENCH_STORE must be home or unset');
        await expect(runner()).rejects.toThrow('BENCH_STORE must be home or unset');
        await expect(booted(process.cwd(), ':memory:')).rejects.toThrow('BENCH_STORE must be home or unset');
      }
      vi.stubEnv('BENCH_STORE', 'home');
      for (const word of ['', 'sharing', 'typo']) {
        vi.stubEnv('BENCH_CODEX_LOGIN', word);
        await expect(runner()).rejects.toThrow('BENCH_CODEX_LOGIN must be native or unset');
        await expect(booted(process.cwd(), ':memory:')).rejects.toThrow('BENCH_CODEX_LOGIN must be native or unset');
      }
      expect(boot).not.toHaveBeenCalled();
      vi.stubEnv('BENCH_CODEX_LOGIN', undefined);
      await expect(runner()).rejects.toThrow('fixture store cannot open');
      await expect(booted(process.cwd(), ':memory:')).rejects.toThrow('fixture store cannot open');
    } finally { boot.mockRestore(); vi.unstubAllEnvs(); }
  });

  it.each([undefined, 'home'])('keeps repeated runner samples fresh and their ownership intact with BENCH_STORE=%s', async (mode) => withBenchHome(mode, async (home) => {
    const sampleId = 'L3-task-1';
    const ids: string[] = [];
    const closed: string[] = [];
    let failAllocation = false;
    const unattended = vi.spyOn(scripted, 'unattended').mockResolvedValue();
    try {
      vi.stubEnv('BENCH_ROLES', undefined);
      vi.stubEnv('BENCH_OWN_CALLS', undefined);
      vi.stubEnv('BENCH_TESTS', undefined);
      vi.stubEnv('BENCH_EFFORT', undefined);
      const seed = storeAt(paths.db);
      seed.ensureTask(sampleId, 'previous invocation', 'implement');
      seed.updateTask(sampleId, { repo: 'previous-repo', branch: 'previous-branch', taskHash: 'previous-identity', tested: 'previous..tests' });
      const previous = seed.task(sampleId);
      seed.close();
      await runnerBoot.withImplementation((repo: string, db: string) => {
        const store = forRepo(storeAt(db), repo);
        const bus = createBus();
        const row = { workerId: 'codex-1', path: 'worker', role: 'builder', model: 'gpt-6.1-sol', input: 1000, output: 10, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
        store.addUsage({ ...row, taskId: sampleId });
        if (failAllocation) vi.spyOn(store, 'addTask').mockReturnValue(err(new Error('fixture allocation failed')));
        return Promise.resolve({
          store, bus, auth: NOTHING_SIGNED_IN,
          tasks: { setReviewMode: () => Promise.resolve(), reviewMode: () => 'off', ownCalls: () => false, roles: () => [], effort: () => 'medium', testsMode: () => 'on' },
          front: { candidate: '' },
          runner: {
            run: (id: string, line: string, kind: string) => {
              ids.push(id);
              store.ensureTask(id, line, kind);
              expect(store.task(id)).toEqual(ok(expect.objectContaining({ branch: null, taskHash: '', tested: null })));
              store.updateTask(id, { branch: `task/${id}`, taskHash: `identity:${repo}`, tested: 'base..tests' });
              store.addUsage({ ...row, taskId: id, input: 10, output: 1 });
              bus.emit({ type: 'task.started', taskId: id, workerId: row.workerId, adapter: 'codex', cwd: repo, rulesHash: '', cardHash: '', reason: '', light: false, model: row.model, base: '' });
              bus.emit({ type: 'worker.tool', taskId: id, workerId: row.workerId, name: 'Read', input: {}, parent: null, id: '' });
              return Promise.resolve(err('fixture stops after hand-over'));
            },
          },
          stop: () => { closed.push(repo); store.addUsage({ ...row, taskId: ids.at(-1) ?? null, input: 2, output: 1 }); store.close(); return Promise.resolve(); },
        });
      }, async () => {
        const first = await arm.run({ repo: join(home, 'first-repo'), id: sampleId, line: 'same sample' });
        const second = await arm.run({ repo: join(home, 'second-repo'), id: sampleId, line: 'same sample' });
        if (mode === 'home') {
          failAllocation = true;
          const repo = join(home, 'failed-repo');
          await expect(arm.run({ repo, id: sampleId, line: 'same sample' })).rejects.toThrow('fixture allocation failed');
          expect(closed).toContain(repo);
        }
        expect(ids).toEqual(mode === 'home' ? ['1', '2'] : [sampleId, sampleId]);
        expect([first.branch, second.branch]).toEqual(mode === 'home' ? ['task/1', 'task/2'] : [`task/${sampleId}`, `task/${sampleId}`]);
        expect([first.taskTimes?.map((t) => t.taskId), second.taskTimes?.map((t) => t.taskId)]).toEqual(ids.map((id) => [id]));
        expect(first.taskTimes?.[0]).toMatchObject({ session: 'current', timing: { queued: null, total: null } });
        for (const result of [first, second]) expect(result).toMatchObject({ tokens: 14, taskTokens: 14, reads: 1 });
      });
      const kept = storeAt(paths.db);
      try {
        expect(kept.task(sampleId)).toEqual(previous);
        if (mode === 'home') {
          expect(kept.task('1')).toEqual(ok(expect.objectContaining({ repo: join(home, 'first-repo'), branch: 'task/1', taskHash: `identity:${join(home, 'first-repo')}`, tested: 'base..tests' })));
          expect(kept.task('2')).toEqual(ok(expect.objectContaining({ repo: join(home, 'second-repo'), branch: 'task/2', taskHash: `identity:${join(home, 'second-repo')}`, tested: 'base..tests' })));
        }
      } finally { kept.close(); }
    } finally { unattended.mockRestore(); }
  }));

  const controls = () => {
    let ownCalls = false;
    // Where both doors boot (`arm-briefy.ts byRunner`, `door-chat.ts booted`): the product's default, off.
    let tests: TestsMode = DEFAULT_TESTS;
    let effort: Effort = 'medium';
    const roles: RoleRow[] = [];
    const order: string[] = [];
    const tasks = {
      reviewMode: () => 'on' as const,
      ownCalls: () => ownCalls,
      setOwnCalls: vi.fn((word: 'on' | 'off') => { ownCalls = word === 'on'; order.push(`own-calls:${word}`); return Promise.resolve(); }),
      roles: () => roles,
      testsMode: () => tests,
      setTestsMode: vi.fn((word: TestsMode) => { tests = word; order.push(`tests:${word}`); return Promise.resolve(); }),
      effort: () => effort,
      setEffort: vi.fn((word: Effort) => { effort = word; order.push(`effort:${word}`); return Promise.resolve(`effort ${word}`); }),
    };
    const front = {
      candidate: 'codex-native-thread:gpt-6.1-sol',
      settings: {
        line: vi.fn((line: string) => {
          order.push(line);
          roles.push({ role: 'worker', model: 'codex-native:gpt-6.1-sol', by: 'chosen for this role', why: 'pinned' });
          return Promise.resolve(ok('role chosen'));
        }),
      },
    };
    return { tasks, front, order, auth: NOTHING_SIGNED_IN, bus: createBus() };
  };

  it.each([undefined, 'native'])('offers the native worker before saved-catalog pins through both doors with BENCH_CODEX_LOGIN=%s', async (login) => withBenchHome(undefined, async (home) => {
    const previous = catalog();
    const pin = 'codex-native:gpt-6.1-sol';
    const stopped = new Error('fixture stops before workers boot');
    const read = vi.spyOn(config, 'readConfig').mockRejectedValue(new Error('eval must not read config.json'));
    const save = vi.spyOn(config, 'writeConfig').mockRejectedValue(new Error('eval must not write config.json'));
    const profileOf = loginHomes.briefyCodexProfile;
    const profile = vi.spyOn(loginHomes, 'briefyCodexProfile').mockImplementation(() => profileOf({ home, env: { BRIEFY_HOME: home, CODEX_HOME: join(home, 'ambient') } }));
    const signIn = vi.spyOn(nativeChat, 'nativeSignIn');
    const session = vi.spyOn(sessionStatusCache, 'sessionStatus').mockResolvedValue(null);
    const key = vi.spyOn(keys, 'keyNow').mockReturnValue(null);
    const keptKey = vi.spyOn(keys, 'keptKeyNow').mockReturnValue(null);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
    const load = vi.spyOn(discovery, 'loadDiscovered');
    const background = vi.spyOn(discover, 'discoverAll').mockRejectedValue(new Error('discovery must not run'));
    const masks = vi.spyOn(workers, 'loginMasksReady').mockResolvedValue();
    const boot = vi.spyOn(scripted, 'mustBoot').mockImplementation(async (options) => {
      expect((await choices(options)).config()).toBe(config.DEFAULT_CONFIG);
      const shared = await bootShared(options);
      if (!shared.ok) throw new Error(shared.error);
      const selected = shared.value;
      try {
        if (login === undefined) expect(selected.config()).toBe(config.DEFAULT_CONFIG);
        expect(selected.config().nativeCodex).toEqual({ ...config.DEFAULT_CONFIG.nativeCodex, enabled: login === 'native' });
        const auth = selected.auth;
        const adapters = adaptersFor(auth);
        if (login === 'native') {
          expect(adapters.map((a) => a.capability.id)).toContain('codex-native');
          expect(auth.nativeCodex).toEqual(ok({
            command: '/usr/bin/env',
            args: [expect.stringMatching(/^CODEX_HOME=.*\/\.local\/share\/briefy-native-profiles\/codex\/home-[a-f0-9]{12}$/u), 'codex', 'login', '-c', 'cli_auth_credentials_store="file"'],
          }));
        } else {
          expect(adapters.map((a) => a.capability.id)).not.toContain('codex-native');
          expect(auth).not.toHaveProperty('nativeCodex');
        }
        const b = { ...controls(), auth };
        let chosen = '';
        b.tasks.roles = () => [...roleRows({ chosen: { worker: chosen }, taskPin: '', repoPin: '', measured: [], adapters: adapters.map((a) => a.capability), fronts: [], front: '' })];
        b.front.settings.line.mockImplementation((line) => {
          chosen = line.split(' ')[2] ?? '';
          return Promise.resolve(ok('role chosen'));
        });
        setCatalog(EMPTY_CATALOG);
        const prepared = prepareBriefy(b, { BENCH_ROLES: `worker=${pin}` });
        if (login === 'native') {
          await prepared;
          expect(b.tasks.roles().find((r) => r.role === 'worker')).toMatchObject({ model: pin, by: 'chosen for this role' });
        } else await expect(prepared).rejects.toThrow(`BENCH_ROLES worker=${pin} resolved to nothing`);
        expect(b.front.settings.line).toHaveBeenCalledExactlyOnceWith(`/role worker ${pin}`);
        expect(load).toHaveBeenLastCalledWith(discovery.catalogPath(home), expect.objectContaining({ auth, bus: b.bus }));
        await selected.save({ pin: 'eval-only' });
        throw stopped;
      } finally { await selected.close(); }
    });
    try {
      vi.stubEnv('BENCH_CODEX_LOGIN', login);
      const developerConfig = JSON.stringify({ nativeCodex: { enabled: true }, front: 'never-read' });
      await writeFile(paths.config, developerConfig);
      // Asked just now, and carrying the pin: a list that fits is not asked again (`discovery.ts healDiscovered`).
      await keepCatalog(discovery.catalogPath(home), { at: new Date().toISOString(), families: { 'codex-native-thread': ['gpt-6.1-sol'] } });
      await expect(arm.run({ repo: process.cwd(), id: '1', line: 'fixture' })).rejects.toBe(stopped);
      await expect(booted(process.cwd(), ':memory:')).rejects.toBe(stopped);
      expect(boot).toHaveBeenCalledTimes(2);
      expect(signIn).toHaveBeenCalledTimes(login === 'native' ? 2 : 0);
      expect(profile).toHaveBeenCalledTimes(login === 'native' ? 2 : 0);
      expect(read).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(await readFile(paths.config, 'utf8')).toBe(developerConfig);
      expect((await choices({ cwd: process.cwd(), db: ':memory:', preferred: null })).config().nativeCodex.enabled).toBe(false);
      expect(background).not.toHaveBeenCalled();
    } finally {
      for (const spy of [boot, read, save, profile, signIn, session, key, keptKey, fetch, load, background, masks]) spy.mockRestore();
      setCatalog(previous);
    }
  }));

  it.each([
    ...EFFORTS.map((effort) => ({ effort, tests: undefined })),
    { effort: undefined, tests: 'off' },
    { effort: undefined, tests: 'on' },
    { effort: 'xhigh', tests: 'off' },
  ])('leaves unset knobs alone, and applies tests=$tests and effort=$effort once before roles and hand-over', async ({ tests, effort }) => {
    const b = controls();
    const defaults = await prepareBriefy(b, {});
    expect(b.tasks.setOwnCalls).not.toHaveBeenCalled();
    expect(b.tasks.setTestsMode).not.toHaveBeenCalled();
    expect(b.tasks.setEffort).not.toHaveBeenCalled();
    expect(b.front.settings.line).not.toHaveBeenCalled();
    expect(defaults.line).toContain('pinned=none · tests=off · effort=medium');
    const settings = await prepareBriefy(b, { BENCH_OWN_CALLS: 'on', BENCH_TESTS: tests, BENCH_EFFORT: effort, BENCH_ROLES: 'front=codex-native-thread:gpt-6.1-sol,worker=codex-native:gpt-6.1-sol' });
    b.order.push('task line');
    expect(b.tasks.setOwnCalls).toHaveBeenCalledExactlyOnceWith('on');
    if (tests === undefined) expect(b.tasks.setTestsMode).not.toHaveBeenCalled();
    else expect(b.tasks.setTestsMode).toHaveBeenCalledExactlyOnceWith(tests);
    if (effort === undefined) expect(b.tasks.setEffort).not.toHaveBeenCalled();
    else expect(b.tasks.setEffort).toHaveBeenCalledExactlyOnceWith(effort, { askFast: false });
    expect(b.order).toEqual(['own-calls:on', ...(tests === undefined ? [] : [`tests:${tests}`]), ...(effort === undefined ? [] : [`effort:${effort}`]), '/role front codex-native-thread:gpt-6.1-sol', '/role worker codex-native:gpt-6.1-sol', 'task line']);
    expect(settings.line).toContain(`own-calls=on · pinned=front=codex-native-thread:gpt-6.1-sol,worker=codex-native:gpt-6.1-sol · tests=${tests ?? 'off'} · effort=${effort ?? 'medium'}`);
    expect(settings.tests).toBe(tests ?? 'off');
  });

  it('records the mechanism switches as the product reads them, and hands them on before hand-over', async () => {
    const tasks = { reviewMode: () => 'off' as const, testsMode: () => 'on' as const };
    try {
      vi.stubEnv('BRIEFY_CHECKPOINT_TOKENS', undefined);
      expect(mechanismsOf(tasks, {})).toEqual({ review: 'off', tests: 'on', repoMap: 'off', planMap: 'off', oneTurn: 'off', pageLook: 'off', rotateAt: String(WORKER.checkpointTokens), lessons: 'on', masking: 'unknown' });
      vi.stubEnv('BRIEFY_CHECKPOINT_TOKENS', '100000');
      const arms = { BRIEFY_REPO_MAP: '1', BRIEFY_PLAN_MAP: '1', BRIEFY_ONE_TURN: '1', BRIEFY_BEHAVIOUR: '1' };
      expect(mechanismsOf(tasks, arms)).toEqual({ review: 'off', tests: 'on', repoMap: 'on', planMap: 'on', oneTurn: 'on', pageLook: 'on', rotateAt: '100000', lessons: 'on', masking: 'unknown' });
      expect(checkpointLimit(1_000_000)).toBe(100_000);
      vi.stubEnv('BRIEFY_CHECKPOINT_TOKENS', 'off');
      vi.stubEnv('BRIEFY_LESSONS', '0');
      vi.stubEnv('BRIEFY_MASK_OUTPUTS', '0');
      expect(mechanismsOf(tasks, {})).toMatchObject({ rotateAt: 'off', lessons: 'off', masking: 'off' });
    } finally { vi.unstubAllEnvs(); }
    // Unset BENCH_TESTS records the product's default the doors boot at; BENCH_TESTS=on records the tester on.
    expect((await prepareBriefy(controls(), {})).mechanisms).toMatchObject({ review: 'on', tests: 'off' });
    expect((await prepareBriefy(controls(), { BENCH_TESTS: 'on' })).mechanisms).toMatchObject({ review: 'on', tests: 'on' });
  });

  it('reports masking from the worker routes that actually ran, for both doors', async () => {
    const usage = (workerId: string, path = 'worker') => ({ at: 1, taskId: '1', workerId, path, role: 'builder', input: 10, output: 2, cacheRead: 0, cacheWrite: 0, costUsd: 0, model: 'm', toolCalls: 0 });
    const settings = await prepareBriefy(controls(), {});
    const cases = [
      { rows: [usage('codex-1'), usage('codex-native-2')], expected: 'not-applicable' },
      { rows: [usage('raw-openai-1'), usage('raw-ollama-2')], expected: 'on' },
      { rows: [usage('raw-openai-1'), usage('codex-2')], expected: 'mixed' },
      { rows: [usage('front', 'openai-api'), usage('codex-2')], expected: 'not-applicable' },
      { rows: [usage('unknown-1')], expected: 'unknown' },
      { rows: [usage('dry-run-1')], expected: 'unknown' },
      { rows: [], expected: 'unknown' },
      { rows: null, expected: 'unknown' },
    ];
    for (const { rows, expected } of cases) {
      expect(workerMasking(rows, { enabled: true })).toBe(expected);
      expect(workerMasking(rows, { enabled: false })).toBe('off');
      for (const door of ['runner', 'chat'] as const) expect(briefySaid(settings, door, { rows: rows ?? [], issues: rows === null ? ['unread ledger'] : [] }).mechanisms?.masking).toBe(expected);
    }
    expect(briefySaid({ ...settings, mechanisms: { ...settings.mechanisms, masking: 'off' } }, 'runner', { rows: [usage('raw-openai-1')], issues: [] }).mechanisms?.masking).toBe('off');
  });

  it('writes the same declaration for every arm, records the default loop, and refuses BENCH_LOOP before hand-over', async () => {
    const dir = await mkdtemp(join(process.cwd(), '.e162-loop-'));
    try {
      // A snapshot without the selector script declares no selector: the default loop refuses a selector it cannot run.
      writeBenchDeclaration(dir, {});
      expect(Object.keys(testCheck(await readFile(join(dir, '.briefy.json'), 'utf8')))).not.toContain('select');
      await mkdir(join(dir, 'scripts'));
      await writeFile(join(dir, 'scripts', 'near.mts'), '');
      writeBenchDeclaration(dir, {});
      const text = await readFile(join(dir, '.briefy.json'), 'utf8');
      const declaration: unknown = JSON.parse(text);
      const own = testCheck(await readFile('.briefy.json', 'utf8'));
      expect(declaration).toEqual({
        checks: [
          { name: 'typecheck', run: 'npx tsc --noEmit' },
          { name: 'test', run: 'bun --bun node_modules/vitest/vitest.mjs run --changed main', scoped: own.scoped, select: own.select, of: own.of },
        ],
      });
      const written = declarationOf(text);
      expect(testCheck(text).scoped).toBe('bun --bun node_modules/vitest/vitest.mjs run --configLoader runner {tests}');
      const declarationHash = benchDeclarationAt(dir);
      expect(declarationHash).toBe(hashOf(JSON.stringify({ checks: written?.checks })).slice(0, 12));
      expect(benchModes({})).toEqual({ tests: undefined, effort: undefined, review: 'on' });
      const recorded = readSchema.parse({ ...sample({ ok: true }), metrics: { ...sample({ ok: true }).metrics, loop: 'default', declaration: declarationHash } });
      expect(recorded.metrics.loop).toBe('default');
      expect(row([recorded], 1)).toMatchObject({ loop: 'default', declaration: declarationHash });
      expect(COLUMNS(1).slice(0, 2).map((c) => c.key)).toEqual(['loop', 'declaration']);
      const legacy = sample({ ok: true });
      expect(row([legacy, recorded], 1)).toMatchObject({
        loop: ['default', 'not reported'].sort().join(', '),
        declaration: [declarationHash, 'not reported'].sort().join(', '),
      });
      expect(sample({ ok: true }).metrics.loop).toBeNull();
      expect(sample({ ok: true }).metrics.declaration).toBeNull();
      const before = await readFile(join(dir, '.briefy.json'), 'utf8');
      for (const word of ['lean', '', 'default', 'sometimes']) {
        const env = { BENCH_LOOP: word };
        expect(() => { writeBenchDeclaration(dir, env); }).toThrow(new Error(BENCH_LOOP_REMOVED));
        await expect(prepareBriefy(controls(), env)).rejects.toThrow(new Error(BENCH_LOOP_REMOVED));
      }
      expect(await readFile(join(dir, '.briefy.json'), 'utf8')).toBe(before);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.each(EFFORTS)('lets the real controls replace boot defaults at %s effort without a boot-time question', async (effort) => withBenchHome(undefined, async (home) => {
    await launch.withImplementation(() => Promise.resolve({ stdout: '', stderr: '' }), async () => {
      const masks = vi.spyOn(workers, 'loginMasksReady').mockResolvedValue();
      const root = vi.spyOn(repo, 'repoRoot').mockResolvedValue(ok(''));
      try {
        // Booted as both bench doors boot, at the product's `/tests` default; BENCH_TESTS=on still gives the tester.
        const b = await scripted.mustBoot({ cwd: home, db: ':memory:', workers: 'none', adapters: [], auth: NOTHING_SIGNED_IN, preferred: null, tests: DEFAULT_TESTS });
        const questions = vi.spyOn(b.asker, 'ask').mockResolvedValue('no');
        try {
          const before = await prepareBriefy(b, {});
          expect(before.line).toContain('tests=off · effort=medium');
          expect(before.mechanisms.tests).toBe('off');
          const after = await prepareBriefy(b, { BENCH_TESTS: 'on', BENCH_EFFORT: effort });
          expect(b.tasks.testsMode()).toBe('on');
          expect(b.tasks.effort()).toBe(effort);
          expect(after.line).toContain(`tests=on · effort=${effort}`);
          expect(after.mechanisms.tests).toBe('on');
          expect(questions).not.toHaveBeenCalled();
          await b.front.run('/tests off');
          expect(b.tasks.testsMode()).toBe('off');
          await b.tasks.setEffort('low');
          expect(questions).toHaveBeenCalledTimes(1);
        } finally { questions.mockRestore(); await b.stop(); }
      } finally { masks.mockRestore(); root.mockRestore(); }
    });
  }));

  it.each([
    { BENCH_ROLES: 'worker=codex-native:gpt-other', error: 'resolved to codex-native:gpt-6.1-sol' },
    ...['', 'auto', 'sometimes'].map((word) => ({ BENCH_TESTS: word, BENCH_EFFORT: 'xhigh', error: 'BENCH_TESTS must be off|on or unset' })),
    ...['', 'ultra', 'fast'].map((word) => ({ BENCH_TESTS: 'off', BENCH_EFFORT: word, error: 'BENCH_EFFORT must be low|medium|high|xhigh|max or unset' })),
  ])('refuses invalid roles or knobs before hand-over: $error', async ({ error, ...env }) => {
    const b = controls();
    await expect(prepareBriefy(b, env)).rejects.toThrow(error);
    for (const setter of [b.tasks.setTestsMode, b.tasks.setEffort]) expect(setter).not.toHaveBeenCalled();
  });
});
