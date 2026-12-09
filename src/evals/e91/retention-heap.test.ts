import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { captureHeap } from './retention-heap.js';

const PAYLOAD = 4096;
// A worker thread writes its own heap: a small real snapshot, holding one owner per holder under the client's own names.
// Each holder captures in a scope of its own, as each client effect does; one shared scope would hold them all.
const HOLDERS = `
const { writeHeapSnapshot } = require('node:v8');
const { EventEmitter } = require('node:events');
const { parentPort, workerData } = require('node:worker_threads');
const tab = () => { const boardReads = { t1: 'r'.repeat(${String(PAYLOAD)}) }; return () => boardReads; };
const timed = () => { const peeks = { t2: 'p'.repeat(${String(PAYLOAD)}) }; return setTimeout(() => peeks, 600000); };
const listen = (emitter) => { const paged = ['l'.repeat(${String(PAYLOAD)})]; emitter.on('page', () => paged); return emitter; };
const board = () => { const readers = new Map([['t3', { folder: 'f'.repeat(${String(PAYLOAD)}) }]]); return () => readers; };
const asked = new Map([['t4', { extra: { diff: { taskId: 't4', hunks: ['d'.repeat(${String(PAYLOAD)})] } } }]]);
const timer = timed();
globalThis.heldForHeap = { tab: tab(), emitter: listen(new EventEmitter()), board: board(), asked };
writeHeapSnapshot(workerData.file);
clearTimeout(timer);
parentPort.postMessage('written');
`;
// A closed client: every owner opened in a scope of its own, then all released but the one this run keeps. A later turn
// writes the heap, so no frame of the closing turn still holds a released owner.
const CLOSED = `
const { writeHeapSnapshot } = require('node:v8');
const { parentPort, workerData } = require('node:worker_threads');
const tab = () => { const boardReads = { t1: 'r'.repeat(${String(PAYLOAD)}) }; return () => boardReads; };
const timed = () => { const peeks = { t2: 'p'.repeat(${String(PAYLOAD)}) }; return setTimeout(() => peeks, 600000); };
const asked = () => new Map([['t4', { extra: { diff: { taskId: 't4' } } }]]);
const board = () => { const readers = new Map(); return () => readers; };
const close = (keep) => {
  const open = { closure: tab(), timer: timed(), map: asked(), board: board() };
  if (keep !== 'timer') clearTimeout(open.timer);
  return keep === 'timer' ? null : open[keep] ?? null;
};
globalThis.kept = close(workerData.keep);
setTimeout(() => { writeHeapSnapshot(workerData.file); parentPort.postMessage('written'); }, 0);
`;

const temporary: string[] = [];
afterEach(async () => {
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true });
});

type Checkpoint = { readonly label: string; readonly source: string; readonly keep?: string };
const WARM: Checkpoint = { label: 'warm', source: HOLDERS };
/** A closed run's heap is its cleanup, holding only the owner it keeps. */
const cleanup = (keep: string): Checkpoint => ({ label: 'cleanup', source: CLOSED, keep });

/** One finalized capture: each checkpoint's worker heap and the manifest entry for its bytes. */
const capture = async (...checkpoints: readonly Checkpoint[]): Promise<string> => {
  const directory = await mkdtemp(join(process.cwd(), 'retention-heap-test-'));
  temporary.push(directory);
  const files = [];
  for (const { label, source, keep } of checkpoints) {
    const file = `${label}.heapsnapshot`;
    const worker = new Worker(source, { eval: true, workerData: { file: join(directory, file), keep } });
    await once(worker, 'message');
    await worker.terminate();
    const bytes = await readFile(join(directory, file));
    files.push({ file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({ version: 1, finalized: true,
    checkpoints: checkpoints.map(({ label }) => ({ label })), files }));
  return directory;
};

/** The cleanup check's refusal of a closed run: one line for each closed owner its cleanup heap still holds. */
const refused = async (keep: string): Promise<{ readonly directory: string; readonly lines: readonly string[] }> => {
  const directory = await capture(cleanup(keep));
  const failure = await captureHeap(directory).then(() => null, (e: unknown) => e);
  const [head, ...lines] = failure instanceof Error ? failure.message.split('\n') : [];
  expect(head).toBe('retention: closed owners not proven collected by the cleanup heap:');
  return { directory, lines };
};

describe('client retention heap owners', () => {
  it('attributes closure, timer and listener holders and marks Map-held owners unattributable', async () => {
    const [warm, ...rest] = await captureHeap(await capture(WARM, cleanup('none')));
    expect(rest.map(({ label }) => label)).toEqual(['cleanup']);
    const owners = (kind: string) => warm?.owners.find((k) => k.kind === kind)?.owners ?? [];
    const held = [
      { kind: 'tab-read', holder: 'closure', step: 'Object --property:tab-->', captured: 'boardReads' },
      { kind: 'peek', holder: 'timer', step: 'Timeout --property:callback-->', captured: 'peeks' },
      { kind: 'transcript', holder: 'listener', step: 'EventEmitter --property:_events-->', captured: 'paged' },
    ];
    for (const { kind, holder, step, captured } of held) {
      const [owner, ...others] = owners(kind);
      expect({ kind, others }).toEqual({ kind, others: [] });
      expect(owner).toMatchObject({ holder });
      expect(owner?.path).toContain(step);
      expect(owner?.path).toContain(`system / JSLexicalEnvironment --context:${captured}-->`);
      // Each retains its payload, not only its own object.
      expect(Number(owner?.retainedBytes)).toBeGreaterThan(PAYLOAD);
    }
    const [board, ...boards] = owners('board');
    expect(boards).toEqual([]);
    expect(board).toMatchObject({ node: 'Map', retainedBytes: 'unattributable', why: 'Map entries carry no snapshot edges' });
    expect(board?.path?.at(-1)).toBe('system / JSLexicalEnvironment --context:readers-->');
    expect(owners('diff')).toEqual([{ node: 'Object', path: null, retainedBytes: 'unattributable', why: 'no recorded edge reaches it from a GC root' }]);
    expect(JSON.parse(await readFile(join(temporary[0] ?? '', 'heap.json'), 'utf8'))).toEqual([warm, ...rest]);
  });

  it('refuses a heap whose bytes differ from its manifest before reading it', async () => {
    const directory = await capture(WARM);
    // Still a whole heap: only the manifest's digest can tell it changed.
    await appendFile(join(directory, 'warm.heapsnapshot'), ' ');
    await expect(captureHeap(directory)).rejects.toThrow('retention: warm.heapsnapshot differs from its manifest');
    await expect(readFile(join(directory, 'heap.json'), 'utf8')).rejects.toThrow('ENOENT');
  });
});

describe('client retention cleanup check', () => {
  it.each([
    { keep: 'closure', named: 'tab-read survived, held by closure: ', step: 'system / JSLexicalEnvironment --context:boardReads-->' },
    { keep: 'timer', named: 'peek survived, held by timer: ', step: 'system / JSLexicalEnvironment --context:peeks-->' },
    // The board owner is the readers Map itself: empty here, but no entry records an edge to show it, so never survived.
    { keep: 'board', named: 'board unprovable: Map is still reachable, but Map entries carry no snapshot edges, so an empty one cannot be told from a full one: ',
      step: 'system / JSLexicalEnvironment --context:readers-->' },
  ])('fails a closed $keep owner still reachable, after saving its retaining path', async ({ keep, named, step }) => {
    const { directory, lines } = await refused(keep);
    expect(lines.map((line) => line.slice(0, named.length))).toEqual([named]);
    expect(lines[0]?.slice(-step.length)).toBe(step);
    expect(await readFile(join(directory, 'heap.json'), 'utf8')).toContain(JSON.stringify(step));
  });

  it('names a Map-held closed owner unprovable, never collected', async () => {
    expect((await refused('map')).lines).toEqual([
      'diff unprovable: Object is still in the heap, but no recorded edge reaches it (Map and Set entries record none)',
    ]);
  });

  it('refuses a capture without a cleanup heap before reading any heap', async () => {
    const directory = await capture(WARM);
    await expect(captureHeap(directory)).rejects.toThrow('retention: capture has no cleanup heap to prove its owners collected');
    await expect(readFile(join(directory, 'heap.json'), 'utf8')).rejects.toThrow('ENOENT');
  });

  it('passes a closed run whose owners were all released', async () => {
    // Bun's built-in Iterator.prototype.windows shares the timeline owner's name and is in every heap: never an owner.
    expect(await captureHeap(await capture(cleanup('none')))).toEqual([{ label: 'cleanup',
      owners: ['board', 'tab-read', 'timeline', 'transcript', 'peek', 'diff'].map((kind) => ({ kind, owners: [] })) }]);
  });
});
