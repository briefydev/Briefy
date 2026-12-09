import { expect, it, onTestFinished } from 'vitest';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import type { NativeUsageSink } from '../core/native-usage.js';
import type { Notice } from '../providers/codex-app.js';
import type { Store } from '../memory/store.js';
import { freshStore } from '../harness/fixture.js';
import { allowanceRows, usageOf } from '../harness/spend.js';
import { scriptedNativeServer } from './native-fixture.js';
import { nativeTokens } from './native-usage-fixture.js';
import { tempDir } from './fixture.js';
import { nativeMeter } from './native-meter.js';
import { openDb } from '../memory/db.js';

const sinkFor = (store: Store, workerId: string, role: 'builder' | 'tester'): NativeUsageSink => (observation) => {
  const saved = store.recordNativeUsage({ observation, attribution: { taskId: workerId, workerId, role, path: 'worker' } });
  return saved.ok ? ok(undefined) : err(saved.error.message);
};
const setup = async () => {
  const path = join(await tempDir(), 'native-meter.sqlite'), store = freshStore(path);
  const listeners = new Set<(notice: Notice) => void>();
  const server = scriptedNativeServer({ listen: (_id, read) => { listeners.add(read); return () => { listeners.delete(read); }; } });
  const sink = (workerId: string): NativeUsageSink => sinkFor(store, workerId, 'builder');
  const meter = nativeMeter({ id: 'thread-1', server }, '/canonical/native', sink('first'));
  const emit = (method: string, params: Readonly<Record<string, unknown>>): void => { for (const read of listeners) read({ method, params }); };
  const usage = (turnId: string, input: number): void => { emit('thread/tokenUsage/updated', { threadId: 'thread-1', turnId, tokenUsage: { total: nativeTokens(input), last: nativeTokens(100) } }); };
  onTestFinished(() => { meter.close(); store.close(); });
  return { path, store, sink, meter, emit, usage, listeners, server };
};
const rows = (h: Awaited<ReturnType<typeof setup>>) => { const r = h.store.usage({}); if (!r.ok) throw r.error; return r.value; };

type MeterFixture = Awaited<ReturnType<typeof setup>>;
const begin = (h: MeterFixture, failed: () => void = () => undefined) => h.meter.begin(h.sink('first'), { before: nativeTokens(0), fresh: true, model: 'model-1' }, failed);
const completed = (h: MeterFixture, status = 'completed'): void => { h.emit('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status } }); };
const observationRow = (h: MeterFixture) => {
  const raw = openDb(h.path);
  try { return raw.prepare('SELECT * FROM native_usage_observations').get(); } finally { raw.close(); }
};
const acceptedFirst = (h: MeterFixture, started: ReturnType<typeof begin>): void => {
  started('turn-1');
  expect(rows(h)).toMatchObject([{ taskId: 'first', input: 100 }]);
  expect(h.store.nativeUsageIssues({})).toEqual(ok([]));
};
const usageResult = (h: MeterFixture) => { const used = usageOf(h.store, {}); if (!used.ok) throw used.error; return used.value; };

const usedFirst = async (): Promise<MeterFixture> => {
  const h = await setup();
  begin(h)('turn-1');
  h.usage('turn-1', 100);
  return h;
};

it('durably records pre-reply unmapped usage, then binds only the confirmed source turn', async () => {
  const h = await setup();
  const started = begin(h);
  h.usage('turn-1', 100);
  expect(rows(h)).toEqual([]);
  expect(observationRow(h)).toMatchObject({ attribution: 'unmapped', task_id: null });
  acceptedFirst(h, started);
  h.usage('unknown-source', 200);
  expect(rows(h)).toHaveLength(1);
  expect(h.store.nativeUsageIssues({})).toMatchObject({ value: ['native usage source turn is not mapped'] });
});

it('preserves interrupted and late usage attribution after a later turn starts', async () => {
  const h = await usedFirst();
  completed(h, 'interrupted');
  h.meter.begin(h.sink('second'), { before: nativeTokens(100), fresh: false, model: 'model-1' }, () => undefined)('turn-2');
  h.usage('turn-1', 200);
  expect(rows(h)).toMatchObject([{ taskId: 'first', input: 200 }]);
  h.usage('turn-2', 300);
  expect(rows(h)).toMatchObject([{ taskId: 'first', input: 200 }, { taskId: 'second', input: 0 }]);
  const used = usageOf(h.store, { taskId: 'second' });
  expect(used).toMatchObject({ value: { incomplete: 'native usage crosses an unproven turn boundary; cache counts are unknown for some recorded usage' } });
  h.meter.close(); expect(h.listeners.size).toBe(0);
  h.usage('turn-1', 400); expect(rows(h)[0]?.input).toBe(200);
});

it('contains persistence failure and never suppresses an identical retry in memory', async () => {
  const h = await setup(), raw = openDb(h.path);
  let failures = 0;
  begin(h, () => { failures += 1; })('turn-1');
  try {
    raw.exec("CREATE TRIGGER reject_meter BEFORE INSERT ON native_usage_checkpoints BEGIN SELECT RAISE(ABORT, 'cannot save'); END");
    h.usage('turn-1', 100); expect(failures).toBe(1); expect(rows(h)).toEqual([]);
    raw.exec('DROP TRIGGER reject_meter');
    h.usage('turn-1', 100);
    expect(rows(h)).toMatchObject([{ input: 100 }]); expect(failures).toBe(1);
    h.usage('turn-1', 100); expect(rows(h)).toHaveLength(1);
    expect(h.store.nativeUsageIssues({})).toEqual(ok([]));
  } finally { raw.close(); }
});

it('keeps missing turns unknown across a new turn without freezing admission', async () => {
  const h = await setup();
  begin(h)('turn-1'); completed(h);
  const facts = { before: nativeTokens(0), fresh: false, model: 'model-1' };
  h.meter.begin(h.sink('second'), facts, () => undefined)('turn-2');
  h.emit('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-2', status: 'completed' } });
  h.meter.begin(h.sink('third'), facts, () => undefined)('turn-3');
  h.usage('turn-3', 300); h.usage('turn-3', 300);
  expect(rows(h).map((r) => [r.taskId, r.cacheKnown])).toEqual([['first', false], ['second', false], ['third', false]]);
  expect(usageResult(h).incomplete).toContain('native usage crosses an unproven turn boundary');
  expect(allowanceRows(h.store, {}).ok).toBe(true);
});

it('keeps a resumed worker’s unproven counter unknown after reopening the store', async () => {
  const h = await usedFirst(); completed(h); h.meter.close();
  const reopened = freshStore(h.path), sink = sinkFor(reopened, 'codex-native-resumed', 'builder');
  const meter = nativeMeter({ id: 'thread-1', server: h.server }, '/canonical/native', sink);
  try {
    meter.begin(sink, { before: null, fresh: false, model: 'model-1' }, () => undefined)('turn-2');
    h.usage('turn-2', 300); h.usage('turn-2', 300);
    expect(reopened.usage({})).toMatchObject({ value: [{ input: 100 }, { input: 0, cacheKnown: false }] });
    const used = usageOf(reopened, {});
    if (!used.ok) throw used.error;
    expect(used.value.turns).toBe(2); expect(used.value.incomplete).toContain('unproven turn boundary');
    expect(allowanceRows(reopened, {}).ok).toBe(true);
  } finally { meter.close(); reopened.close(); }
});

it('keeps absent telemetry and model reroutes explicitly unreconciled', async () => {
  const h = await setup();
  const started = begin(h);
  completed(h);
  started('turn-1');
  expect(h.store.nativeUsageIssues({})).toMatchObject({ value: ['native turn ended without a usage observation'] });
  h.emit('model/rerouted', { threadId: 'thread-1', turnId: 'turn-1', fromModel: 'model-1', toModel: 'model-2' });
  h.usage('turn-1', 100);
  expect(rows(h)).toMatchObject([{ input: 0 }]);
  const used = usageResult(h);
  expect(used.tokens.input).toBe(0);
  expect(used.incomplete).toContain('per-model attribution is unresolved');
});

it.each(['completed', 'interrupted'])('reconciles exact missing-usage markers after late %s turn usage', async (status) => {
  const h = await setup();
  begin(h)('turn-1');
  completed(h, status);
  expect(rows(h)).toMatchObject([{ input: 0 }]);
  h.usage('turn-1', 100);
  expect(rows(h)).toMatchObject([{ input: 100, output: 10, cacheRead: 50 }]);
  expect(usageOf(h.store, {})).toMatchObject({ value: { turns: 1, tokens: { input: 100 } } });
  expect(h.store.nativeUsageIssues({})).toEqual(ok([]));
  expect(rows(h)[0]?.cacheKnown).toBeUndefined();
});

it.each(['observer lost', 'late reroute'])('preserves known counts and records %s without waiting for more usage', async (loss) => {
  const h = await usedFirst();
  if (loss === 'late reroute') h.emit('model/rerouted', { threadId: 'thread-1', turnId: 'turn-1', toModel: 'model-2' });
  else h.meter.finish('turn-1');
  expect(rows(h)).toMatchObject([{ input: 100 }]);
  const used = usageResult(h);
  expect(used.tokens.input).toBe(100);
  expect(used.incomplete).toContain(loss === 'late reroute' ? 'per-model attribution' : 'confirmed remote turn completion');
  if (loss === 'late reroute') expect(rows(h)[0]?.model).toBe('');
});

it('recovers only durable original attribution for a late source turn after reopening', async () => {
  const h = await usedFirst(); h.meter.close();
  const reopened = freshStore(h.path);
  const sink = sinkFor(reopened, 'replacement', 'tester');
  const meter = nativeMeter({ id: 'thread-1', server: h.server }, '/canonical/native', sink);
  try {
    h.usage('turn-1', 200);
    expect(reopened.usage({})).toMatchObject({ value: [{ taskId: 'first', workerId: 'first', role: 'builder', input: 200 }] });
    expect(reopened.usage({ taskId: 'replacement' })).toEqual(ok([]));
  } finally { meter.close(); reopened.close(); }
});

it('persists a terminal-before-reply gap without assigning it to the pending worker', async () => {
  const h = await setup();
  const started = begin(h);
  completed(h);
  expect(rows(h)).toEqual([]);
  expect(observationRow(h)).toMatchObject({ task_id: null, attribution: 'unmapped', issue: 'native turn ended without a usage observation' });
  h.usage('turn-1', 100);
  acceptedFirst(h, started);
});

it('holds a soft cut until the running turn has a usage notice or has ended, and never when no turn runs', async () => {
  const h = await setup();
  let settled = 0;
  const waited = (): void => { void h.meter.metered().then(() => { settled += 1; }); };
  const tick = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
  waited();
  await tick();
  expect(settled).toBe(1);
  begin(h)('turn-1');
  waited();
  await tick();
  expect(settled).toBe(1);
  h.usage('turn-1', 100);
  await tick();
  expect(settled).toBe(2);
  completed(h);
  h.meter.begin(h.sink('first'), { before: nativeTokens(100), fresh: false, model: 'model-1' }, () => undefined)('turn-2');
  waited();
  await tick();
  expect(settled).toBe(2);
  h.emit('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-2', status: 'interrupted' } });
  await tick();
  expect(settled).toBe(3);
});
