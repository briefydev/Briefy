import { expect, it, onTestFinished } from 'vitest';
import { join } from 'node:path';
import { freshStore } from '../harness/fixture.js';
import { usageOf, measuredSamples } from '../harness/spend.js';
import { usageLines } from '../harness/spend-usage.js';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import { ok, type Result } from '../core/result.js';
import type { NativeUsageObservation } from '../core/native-usage.js';
import { nativeTokens as tokens, nativeObservation as snapshot } from '../workers/native-usage-fixture.js';
import { claimNativeAssignment, withTaskOwner } from './task-owner.js';
import { createBus } from '../core/events.js';

const value = <T>(r: Result<T, Error>): T => { if (!r.ok) throw r.error; return r.value; };
const attribution = { taskId: '1', workerId: 'native-1', path: 'worker', role: 'builder' };
const setup = async () => {
  const path = join(await tempDir(), 'usage.sqlite'), store = freshStore(path);
  onTestFinished(() => { store.close(); });
  value(store.ensureTask('1', 'one task', 'implement'));
  return { path, store, write: (o: NativeUsageObservation) => store.recordNativeUsage({ observation: o, attribution }) };
};

it('indexes reconciliation by the original source turn and issue', async () => {
  const h = await setup(), raw = openDb(h.path);
  try {
    const plan = raw.prepare("EXPLAIN QUERY PLAN UPDATE native_usage_observations SET issue = ? WHERE source = ? AND thread_id = ? AND turn_id = ? AND issue = ?").all('', 'profile', 'thread', 'turn', 'missing');
    expect(plan.map((row) => String(row['detail']))).toEqual(['SEARCH native_usage_observations USING INDEX native_usage_source_turn_issue (source=? AND thread_id=? AND turn_id=? AND issue=?)']);
  } finally { raw.close(); }
});

it('commits one source-turn ledger row, deduplicates across stores/reopen and retains tool counts', async () => {
  const h = await setup();
  value(h.write(snapshot(100))); value(h.write(snapshot(200))); value(h.write(snapshot(200)));
  value(h.store.nativeUsageTools(snapshot(200), attribution, 3));
  value(h.store.nativeUsageTools(snapshot(200), attribution, 0));
  expect(value(h.store.usage({ taskId: '1' }))).toMatchObject([{ input: 200, output: 20, cacheRead: 100, toolCalls: 3 }]);
  const reopened = freshStore(h.path);
  try {
    value(reopened.recordNativeUsage({ observation: snapshot(200), attribution }));
    const used = value(usageOf(reopened, { taskId: '1' }));
    expect(used).toMatchObject({ turns: 1, tokens: { input: 200 }, toolCalls: { count: 3, measured: 1 } });
    expect(used.incomplete).toBeUndefined();
    value(reopened.recordNativeUsage({ observation: snapshot(300, { turnId: 'turn-2', before: tokens(200), fresh: false }), attribution }));
    expect(value(reopened.usage({ taskId: '1' }))).toMatchObject([{ input: 200 }, { input: 100 }]);
  } finally { reopened.close(); }
});

// A native turn names the leg it was booked in (v66), so that leg's claim is settled by it (`spend-reservations.ts`); a
// later observation of the same turn moves the row and keeps its leg.
it('books a native turn under the leg it ran in', async () => {
  const h = await setup();
  value(h.store.recordNativeUsage({ observation: snapshot(100), attribution, dispatchId: 'leg-1' }));
  value(h.store.recordNativeUsage({ observation: snapshot(200), attribution, dispatchId: 'leg-1' }));
  expect([value(h.store.dispatchUsage('leg-1')).map((row) => row.input), value(h.store.dispatchUsage('leg-2'))]).toEqual([[200], []]);
});

it('rolls back receipt, ledger and checkpoint on failure and retries the identical observation', async () => {
  const h = await setup(), raw = openDb(h.path);
  try {
    raw.exec("CREATE TRIGGER reject_usage BEFORE INSERT ON native_usage_checkpoints BEGIN SELECT RAISE(ABORT, 'checkpoint unavailable'); END");
    expect(h.write(snapshot(100)).ok).toBe(false);
    expect(value(h.store.usage({}))).toEqual([]);
    for (const table of ['native_usage_observations', 'native_usage_checkpoints', 'native_usage_turns']) expect(raw.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.['n']).toBe(0);
    expect(value(usageOf(h.store, {})).incomplete).toContain('could not be saved');
    raw.exec('DROP TRIGGER reject_usage');
    value(h.write(snapshot(100)));
    expect(value(h.store.usage({}))).toMatchObject([{ input: 100 }]);
    expect(value(usageOf(h.store, {})).incomplete).toBeUndefined();
  } finally { raw.close(); }
});

it.each(['baseline', 'reset', 'cache', 'unmapped'] as const)('keeps %s uncertainty visible without billing a last-request fallback', async (kind) => {
  const h = await setup();
  if (kind === 'reset') value(h.write(snapshot(200)));
  const observation = snapshot(100, {
    ...(kind === 'baseline' ? { before: null, fresh: false } : {}),
    ...(kind === 'cache' ? { total: { ...tokens(100), cachedInputTokens: 0, cacheKnown: false } } : {}),
    ...(kind === 'unmapped' ? { mapped: false } : {}),
  });
  value(h.write(observation));
  const used = value(usageOf(h.store, { taskId: '1' }));
  expect(used.incomplete).toBeTruthy();
  expect(used.tokens.input).toBe(kind === 'reset' ? 200 : kind === 'cache' ? 100 : 0);
  expect(usageLines(used).join('\n')).toContain('some usage is unknown');
  expect(measuredSamples(h.store, 0).codexCache).toHaveProperty('unavailable');
  if (kind === 'reset') { value(h.write(snapshot(300))); expect(value(usageOf(h.store, {})).tokens.input).toBe(200); }
});

it('does not charge conflicting or interleaved source identity to a replacement worker', async () => {
  const h = await setup(); value(h.write(snapshot(100)));
  value(h.store.recordNativeUsage({ observation: snapshot(200), attribution: { ...attribution, workerId: 'replacement', role: 'tester' } }));
  expect(value(h.store.usage({}))).toMatchObject([{ workerId: 'native-1', role: 'builder', input: 100 }]);
  expect(value(usageOf(h.store, {})).incomplete).toContain('conflicting attribution');
  value(h.write(snapshot(200, { profile: '/another/canonical/profile' })));
  expect(value(h.store.usage({}))).toHaveLength(2);
});

it('retains late billing from an obsolete action scope without changing successor task facts', async () => {
  const h = await setup(), gate = Promise.withResolvers<undefined>();
  let late: Promise<Result<void, Error>> = Promise.resolve(ok(undefined));
  await withTaskOwner(h.store, '1', () => {
    const claim = claimNativeAssignment({ store: h.store, bus: createBus() }, '1');
    if (!claim.ok) throw new Error(claim.error);
    late = gate.promise.then(() => h.write(snapshot(100)));
    claim.value.retired();
    return Promise.resolve(ok(undefined));
  });
  value(h.store.updateTask('1', { workerId: 'successor', lastAction: 'current progress' }));
  gate.resolve(undefined); value(await late);
  expect(value(h.store.usage({}))).toMatchObject([{ workerId: 'native-1', input: 100 }]);
  expect(h.store.task('1')).toMatchObject({ value: { workerId: 'successor', lastAction: 'current progress' } });
});
