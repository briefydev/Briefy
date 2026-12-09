import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statSync } from 'node:fs';
import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { cpus, hostname, totalmem } from 'node:os';
import { join } from 'node:path';
import { writeHeapSnapshot } from 'node:v8';
import { z } from 'zod';
import { footprintReader } from '../../workers/footprint.js';
import { stand } from '../../engine/loop-fixture.js';
import { boardRow } from '../board-fixture.js';
import { turnEvents } from '../frame-fixture.js';
import { machineLoad } from '../../harness/pressure.js';
import { recordRetention, retentionOwnership } from './retention.js';

vi.mock('node:fs/promises', async (original) => ({
  ...await original<typeof import('node:fs/promises')>(),
  appendFile: vi.fn(), mkdir: vi.fn(), stat: vi.fn(), writeFile: vi.fn(),
}));
vi.mock('node:v8', () => ({ writeHeapSnapshot: vi.fn() }));
vi.mock('../../workers/footprint.js', () => ({ footprintReader: vi.fn() }));
vi.mock('../../harness/pressure.js', async (original) => ({
  ...await original<typeof import('../../harness/pressure.js')>(), machineLoad: vi.fn(),
}));

const directory = join(process.cwd(), 'evals/results/retention-test');
const options = { directory, revision: 'measured-tree', workload: { kind: 'test-stream', seed: 42 } };
const readFootprint = vi.fn<() => Promise<number | null>>();
const output = (): string => vi.mocked(appendFile).mock.calls.map(([, text]) => typeof text === 'string' ? text : '').join('');
const snapshots = (): string[] => vi.mocked(writeHeapSnapshot).mock.calls.map(([file]) => String(file));
const observationSchema = z.object({
  type: z.string(), phase: z.string().optional(), label: z.string().optional(),
  completedInput: z.object({ turns: z.number(), events: z.number(), through: z.number() }),
  ownership: z.object({ owners: z.record(z.string(), z.number().nullable()),
    payloadObjects: z.number(), payloadStrings: z.number(), payloadUtf8Bytes: z.number() }).nullable().optional(),
});
const observations = () => output().trim().split('\n').map((line) => observationSchema.parse(JSON.parse(line)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.mocked(stat).mockResolvedValue(Object.assign(statSync(import.meta.filename), { size: 1234 }));
  readFootprint.mockResolvedValue(5000);
  vi.mocked(footprintReader).mockResolvedValue(readFootprint);
  vi.spyOn(process, 'memoryUsage').mockReturnValue({ heapUsed: 2000, heapTotal: 3000, rss: 4000, external: 0, arrayBuffers: 0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('client retention evidence', () => {
  it('completes every capture checkpoint even when a historical owner count is unavailable', async () => {
    const { s } = stand({ props: { board: Array.from({ length: 200 }, (_, n) => boardRow(n, 'running')) } });
    const events = turnEvents({ taskId: '1', workerId: 'w0', at: 1 });
    for (let n = 0; n < 100; n += 1) for (const event of events.tool(String(n), 'Read', { path: 'retained.ts' }, ['result'])) s.event({ ...event, repo: s.state().attached.folder });
    let live: typeof s | null = s;
    const observe = vi.fn(() => retentionOwnership(live?.state() ?? null, { orderingFolders: null }));
    vi.mocked(machineLoad).mockReturnValueOnce({ avg: 3, cores: 10 }).mockReturnValueOnce({ avg: 5, cores: 10 });
    const recorder = await recordRetention({ ...options, observe });
    for (let turn = 0; turn < 1000; turn += 1) await recorder.complete({ turn, emitted: 4, through: (turn + 1) * 4 });
    await vi.advanceTimersByTimeAsync(180 * 60_000);
    live = null;
    await recorder.stop();
    await recorder.stop();
    expect(snapshots()).toEqual(['warm', '30m', '90m', '180m', 'cleanup'].map((label) => join(directory, `${label}.heapsnapshot`)));
    const samples = output().split('\n').filter((s) => s.includes('"type":"sample"'));
    expect(samples).toHaveLength(362);
    expect(readFootprint.mock.calls).toEqual(Array.from({ length: samples.length }, () => [process.pid]));
    expect(samples[0]).toContain(`"pid":${String(process.pid)},"heapBytes":2000,"rssBytes":4000,"footprintBytes":5000`);
    expect(output()).toContain('"checkpointsMinutes":[30,90,180],"fullBaseline":true,"endLoad":{"avg":5,"cores":10}');
    expect(vi.getTimerCount()).toBe(0);
    const manifest = vi.mocked(writeFile).mock.calls[0]?.[1];
    expect(manifest).toContain('"revision": "measured-tree"');
    expect(manifest).toContain('"seed": 42');
    expect(manifest).toContain(`"bun": "${process.versions['bun'] ?? ''}"`);
    expect(JSON.parse(z.string().parse(manifest))).toMatchObject({
      host: { hostname: hostname(), cpuModel: cpus()[0]?.model, totalMemoryBytes: totalmem() }, startLoad: { avg: 3, cores: 10 } });
    const recorded = observations();
    expect(recorded[0]).toMatchObject({ completedInput: { turns: 0, events: 0, through: 0 },
      ownership: { owners: { tasks: 200, timelineSubjects: 1, timelineRows: 100, orderingFolders: null } } });
    expect(recorded.filter((row) => row.type === 'snapshot' && row.label !== 'warm').map((row) => row.completedInput))
      .toEqual(Array.from({ length: 4 }, () => ({ turns: 1000, events: 4000, through: 4000 })));
    expect(recorded.find((row) => row.phase === 'cleanup')?.ownership).toEqual({
      owners: { sessions: 0, savedProjects: 0, tasks: 0, boardReads: 0, peeks: 0, timelineSubjects: 0, timelineRows: 0, transcriptRows: 0,
        orderingFolders: null },
      payloadObjects: 0, payloadStrings: 0, payloadUtf8Bytes: 0,
    });
    expect(recorded.find((row) => row.label === 'cleanup')?.ownership).toEqual(recorded.find((row) => row.phase === 'cleanup')?.ownership);
    expect(observe).toHaveBeenCalledTimes(367);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(observe).toHaveBeenCalledTimes(367);
    expect(() => { void recorder.complete({ turn: 1000, emitted: 4, through: 4004 }); }).toThrow('after cleanup');
  });

  it('captures each boundary before asynchronous reads and never advances an unfinished input', async () => {
    let ownership = { ...retentionOwnership(null), owners: { live: 1 } };
    const recorder = await recordRetention({ ...options, completedInput: { turns: 8, events: 32, through: 1032 },
      observe: () => ownership });
    await recorder.complete({ turn: 8, emitted: 4, through: 1036 });
    // The in-flight sample keeps the earlier prefix while the snapshot observes the next completed turn.
    const deferred = Promise.withResolvers<number>();
    readFootprint.mockReturnValueOnce(deferred.promise);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await recorder.complete({ turn: 9, emitted: 4, through: 1040 });
    ownership = { ...ownership, owners: { live: 2 } };
    deferred.resolve(5000);
    await vi.advanceTimersByTimeAsync(0);
    await recorder.stop();
    const recorded = observations();
    expect(recorded.find((row) => row.phase === 'stream')).toMatchObject({
      completedInput: { turns: 9, events: 36, through: 1036 }, ownership: { owners: { live: 1 } },
    });
    expect(recorded.find((row) => row.label === '30m')).toMatchObject({
      completedInput: { turns: 10, events: 40, through: 1040 }, ownership: { owners: { live: 2 } },
    });
  });

  it.each([1, 3].flatMap((count) => [false, true].map((legacy) => ({ count, legacy }))))(
    'holds completed turns until $count matching baseline checkpoints are captured (legacy: $legacy)', async ({ count, legacy }) => {
    const checkpoints = [30, 90, 180].slice(0, count).map((minute, i) => ({ minute, completedInput: { turns: i + 1, events: (i + 1) * 4, through: 1000 + (i + 1) * 4 } }));
    const recorder = await recordRetention({ ...options, inputCheckpoints: legacy ? checkpoints.map(({ minute, completedInput }) => ({
      minute, completedInput: { turns: completedInput.turns, events: completedInput.events },
    })) : checkpoints });
    let previous = 0;
    for (const [turn, checkpoint] of checkpoints.entries()) {
      const landed = vi.fn();
      recorder.begin?.();
      const completion = Promise.resolve(recorder.complete({ turn, emitted: 4, through: checkpoint.completedInput.through })).then(landed);
      await Promise.resolve();
      expect(landed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync((checkpoint.minute - previous) * 60_000);
      await completion;
      expect(landed).toHaveBeenCalledOnce();
      expect(observations().filter((row) => row.type === 'snapshot').at(-1)?.completedInput)
        .toEqual(checkpoint.completedInput);
      previous = checkpoint.minute;
    }
    await recorder.stop();
    expect(observations().at(-1)?.completedInput).toEqual({ turns: count, events: count * 4, through: 1000 + count * 4 });
    expect(output()).toContain(`"fullBaseline":${String(count === 3)}`);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['complete', 'abort'])('defers an elapsed baseline snapshot until the active turn can %s', async (ending) => {
    const recorder = await recordRetention(options);
    recorder.begin?.();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(snapshots()).toEqual([join(directory, 'warm.heapsnapshot')]);
    if (ending === 'complete') {
      await recorder.complete({ turn: 0, emitted: 6, through: 1006 });
      await vi.advanceTimersByTimeAsync(0);
      expect(observations().find((row) => row.label === '30m')?.completedInput).toEqual({ turns: 1, events: 6, through: 1006 });
    }
    await recorder.stop();
    expect(observations().at(-1)?.completedInput).toEqual(ending === 'complete'
      ? { turns: 1, events: 6, through: 1006 } : { turns: 0, events: 0, through: 0 });
    expect(snapshots().at(-1)).toBe(join(directory, 'cleanup.heapsnapshot'));
    expect(observations().filter((row) => row.label === '30m')).toHaveLength(ending === 'complete' ? 1 : 0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports a missed baseline input checkpoint instead of certifying elapsed time alone', async () => {
    const error = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const recorder = await recordRetention({ ...options, inputCheckpoints: [30, 90, 180].map((minute, i) =>
      ({ minute, completedInput: { turns: i + 1, events: (i + 1) * 4, through: 1000 + (i + 1) * 4 } })) });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(() => { recorder.check(); }).toThrow('missed matching input checkpoint');
    await expect(recorder.stop()).rejects.toThrow('missed matching input checkpoint');
    expect(error).toHaveBeenCalledWith('retention: retention: missed matching input checkpoint\n');
    expect(output()).not.toContain('"fullBaseline":true');
  });

  it('rejects a wrong event count or bus sequence and wakes a drive waiting on a failed snapshot', async () => {
    const checkpoints = [30, 90, 180].map((minute, i) => ({ minute, completedInput: { turns: i + 1, events: (i + 1) * 4, through: 1000 + (i + 1) * 4 } }));
    for (const turn of [{ turn: 0, emitted: 5, through: 1004 }, { turn: 0, emitted: 4, through: 1005 }]) {
      const wrong = await recordRetention({ ...options, inputCheckpoints: checkpoints });
      expect(() => { void wrong.complete(turn); }).toThrow('differs from baseline checkpoint');
      await wrong.stop();
    }
    const error = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const waiting = await recordRetention({ ...options, inputCheckpoints: checkpoints });
    const completion = expect(waiting.complete({ turn: 0, emitted: 4, through: 1004 })).rejects.toThrow('heap unavailable');
    vi.mocked(writeHeapSnapshot).mockImplementation(() => { throw new Error('heap unavailable'); });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await completion;
    await expect(waiting.stop()).rejects.toThrow('heap unavailable');
    expect(error).toHaveBeenCalledWith('retention: heap unavailable\n');
  });

  it('deduplicates shared objects and equal UTF-8 content and remeasures after release', () => {
    const { s } = stand();
    const before = retentionOwnership(s.state());
    const peek = { file: '🦊', files: 1, lines: ['🦊'] };
    s.setExtra((extra) => ({ ...extra, peeks: { a: peek, b: peek } }));
    const shared = retentionOwnership(s.state());
    expect(shared.owners['peeks']).toBe(2);
    expect(shared.payloadUtf8Bytes - before.payloadUtf8Bytes).toBe(4);
    expect(shared.payloadStrings - before.payloadStrings).toBe(1);
    s.setExtra((extra) => ({ ...extra, peeks: { a: peek, b: { ...peek, lines: ['🦊'] } } }));
    const separate = retentionOwnership(s.state());
    expect(separate.payloadObjects - shared.payloadObjects).toBe(2);
    expect(separate.payloadUtf8Bytes).toBe(shared.payloadUtf8Bytes);
    s.setExtra((extra) => ({ ...extra, peeks: {} }));
    expect(retentionOwnership(s.state())).toEqual(before);
  });

  it('includes saved project owners without counting a shared payload twice', () => {
    const { s } = stand({ props: { board: [boardRow(0, 'running')] } });
    const peek = { file: 'unique-saved-payload', files: 1, lines: ['saved content'] };
    s.reattach({ repo: '/second', candidate: 'fake:model', pending: [], fronts: null,
      board: [boardRow(1, 'running')], profile: 'auto-edits', adapters: [], tail: [] });
    const place = s.state().places['/demo'];
    if (place === undefined) throw new Error('the previous project was not saved');
    s.set({ places: { '/demo': { ...place, cache: { ...place.cache, peeks: { '1': peek } } } } });
    const saved = retentionOwnership(s.state());
    expect(saved.owners).toMatchObject({ sessions: 1, savedProjects: 1, tasks: 2, peeks: 1 });
    s.setExtra((extra) => ({ ...extra, peeks: { '1': peek } }));
    expect(retentionOwnership(s.state())).toMatchObject({
      owners: { peeks: 2 }, payloadObjects: saved.payloadObjects, payloadUtf8Bytes: saved.payloadUtf8Bytes,
    });
  });

  it.each(['active', 'saved'])('measures %s questions and editor payloads until their owners release them', (where) => {
    const { s } = stand();
    s.reattach({ repo: '/second', candidate: 'fake:model', pending: [], fronts: null,
      board: [], profile: 'auto-edits', adapters: [], tail: [] });
    const baseline = s.state();
    const place = baseline.places['/demo'];
    if (place === undefined) throw new Error('the previous project was not saved');
    const room = where === 'active' ? baseline : place.room;
    const editor = where === 'active' ? baseline.editor : place.editor;
    const before = retentionOwnership(baseline);
    const question = { questionId: '', text: '🦊', options: ['🦊'] };
    const changed = {
      screen: { ...room.screen, questions: [question], closing: [question] },
      editor: { ...editor, text: '🦊', history: ['🦊'], stash: '🦊', killed: '🦊', ring: ['🦊'],
        undo: [{ text: '🦊', cursor: 0, anchor: null, pastes: { '1': '🦊' } }], stashed: '🦊', pastes: { '1': '🦊' } },
    };
    s.set(where === 'active' ? changed : {
      places: { '/demo': { ...place, room: { ...place.room, screen: changed.screen }, editor: changed.editor } },
    });
    const shared = retentionOwnership(s.state());
    expect(shared.owners).toEqual(before.owners);
    expect(shared.payloadObjects - before.payloadObjects).toBe(4);
    expect(shared.payloadStrings - before.payloadStrings).toBe(1);
    expect(shared.payloadUtf8Bytes - before.payloadUtf8Bytes).toBe(4);
    const distinct = {
      screen: { ...changed.screen, questions: [{ ...question, text: '问' }], closing: [{ ...question, text: '关' }] },
      editor: { ...changed.editor, text: '草', history: ['史'], stash: '藏', killed: '剪', ring: ['环'],
        undo: [{ text: '撤', cursor: 0, anchor: null, pastes: { '1': '旧' } }], stashed: '存', pastes: { '1': '贴' } },
    };
    s.set(where === 'active' ? distinct : {
      places: { '/demo': { ...place, room: { ...place.room, screen: distinct.screen }, editor: distinct.editor } },
    });
    const unique = retentionOwnership(s.state());
    expect(unique.payloadObjects - shared.payloadObjects).toBe(1);
    expect(unique.payloadStrings - before.payloadStrings).toBe(12);
    expect(unique.payloadUtf8Bytes - before.payloadUtf8Bytes).toBe(37);
    s.set(baseline);
    expect(retentionOwnership(s.state())).toEqual(before);
  });

  it('refuses invalid or oversized scalar observations and noncontiguous input prefixes', async () => {
    const empty = retentionOwnership(null);
    for (const ownership of [
      { ...empty, payloadUtf8Bytes: -1 },
      { ...empty, payloadObjects: Number.NaN },
      { ...empty, owners: { boardReaders: Number.NaN } },
      { ...empty, owners: { orderingFolders: -1 } },
      { ...empty, owners: Object.fromEntries(Array.from({ length: 33 }, (_, n) => [String(n), 1])) },
      { ...empty, history: ['payloads must not cross the boundary'] },
    ]) await expect(recordRetention({ ...options, observe: () => ownership })).rejects.toThrow();
    const recorder = await recordRetention(options);
    expect(() => { void recorder.complete({ turn: 1, emitted: 4, through: 1004 }); }).toThrow('contiguous input prefix');
    expect(() => { void recorder.complete({ turn: 0, emitted: -1, through: 1004 }); }).toThrow();
    expect(() => { void recorder.complete({ turn: 0, emitted: 4, through: -1 }); }).toThrow();
    await recorder.complete({ turn: 0, emitted: 4, through: 1004 });
    expect(() => { void recorder.complete({ turn: 0, emitted: 4, through: 1004 }); }).toThrow('contiguous input prefix');
    await recorder.stop();
    expect(observations().at(-1)?.completedInput).toEqual({ turns: 1, events: 4, through: 1004 });
  });

  it('marks a shorter run incomplete rather than inventing missing checkpoints', async () => {
    const recorder = await recordRetention(options);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await recorder.stop();
    expect(snapshots()).toEqual(['warm', '30m', 'cleanup'].map((label) => join(directory, `${label}.heapsnapshot`)));
    expect(output()).toContain('"checkpointsMinutes":[30],"fullBaseline":false');
    expect(output().split('\n').filter((s) => s.includes('"type":"sample"'))).toHaveLength(62);
  });

  it.each(['', '.', '../outside', '/tmp/outside'])('refuses destination %j before writing evidence', async (path) => {
    await expect(recordRetention({ ...options, directory: path })).rejects.toThrow('inside the current checkout');
    expect(mkdir).not.toHaveBeenCalled();
    expect(writeHeapSnapshot).not.toHaveBeenCalled();
  });

  it('refuses an unspecified revision and never overwrites an existing run', async () => {
    await expect(recordRetention({ ...options, revision: '' })).rejects.toThrow('measured revision');
    vi.mocked(mkdir).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('EEXIST'));
    await expect(recordRetention(options)).rejects.toThrow('EEXIST');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('reports a missing client footprint rather than substituting RSS', async () => {
    vi.mocked(footprintReader).mockResolvedValue(() => Promise.resolve(null));
    await expect(recordRetention(options)).rejects.toThrow('client footprint unavailable');
    expect(writeHeapSnapshot).not.toHaveBeenCalled();
  });

  it.each(['snapshot', 'observation', 'append'])('surfaces asynchronous %s failure and cancels collection', async (failure) => {
    const error = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const observe = vi.fn(() => retentionOwnership(null));
    const recorder = await recordRetention({ ...options, observe });
    const refuse = () => { throw new Error('collection unavailable'); };
    if (failure === 'snapshot') vi.mocked(writeHeapSnapshot).mockImplementation(refuse);
    if (failure === 'observation') observe.mockImplementation(refuse);
    if (failure === 'append') vi.mocked(appendFile).mockRejectedValue(new Error('collection unavailable'));
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(() => { recorder.check(); }).toThrow('collection unavailable');
    await expect(recorder.stop()).rejects.toThrow('collection unavailable');
    expect(error).toHaveBeenCalledWith('retention: collection unavailable\n');
    expect(vi.getTimerCount()).toBe(0);
    expect(output()).not.toContain('"type":"complete"');
  });
});
