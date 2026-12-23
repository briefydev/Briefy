// What each model of one call used, beside the call's one ledger row.
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Usage } from '../providers/types.js';
import { openedAt as opened, valueOf as value } from './fixture.js';
import type { InvocationObservation } from './invocation-usage.js';
import { openDb } from './db.js';
import type { Store } from './store.js';
import { tempDir } from '../workers/fixture.js';

const used = (input: number, output: number): Usage => ({ input, output, cacheRead: input * 2, cacheWrite: output * 3 });
const call = (store: Store, id: string, observations: readonly Partial<InvocationObservation>[], model = 'chat'): void => {
  const at = value(store.takeRequest('/repo', id, 'words')).request.at;
  value(store.beginInvocation({ id, parent: { repo: '/repo', ref: id, at }, dispatchId: null, requestHash: id, taskId: null, goalId: null, workerId: 'front', path: 'front', role: 'front', model }));
  observations.forEach((o, i) => { value(store.observeInvocation(id, { usage: null, completeness: i === observations.length - 1 ? 'complete' : 'partial', terminal: i === observations.length - 1, model: 'chat-served', ...o })); });
};
const read = (path: string) => {
  const db = openDb(path);
  const parts = db.prepare('SELECT model, input, output, cache_read, cache_write, cost_usd FROM usage_models ORDER BY usage_id, rowid').all().map((r) => Object.values(r));
  const sums = db.prepare('SELECT SUM(input) i, SUM(output) o, SUM(cache_read) r, SUM(cache_write) w, SUM(cost_usd) c FROM usage_models').get();
  const rows = db.prepare('SELECT input i, output o, cache_read r, cache_write w, cost_usd c FROM usage').all();
  db.close();
  return { parts, sums, rows };
};
const part = (model: string, input: number, output: number, costUsd = 0) => ({ model, usage: used(input, output), costUsd });
/** A store on disk, so what it holds is read after it closed. */
const onDisk = async (): Promise<{ readonly path: string; readonly store: Store }> => {
  const path = join(await tempDir(), 'briefy.db');
  return { path, store: opened(path) };
};

it('keeps one row for a call, and beside it a part for each model that sums to it, as the call grows', async () => {
  const { path, store } = await onDisk();
  call(store, 'one', [
    { usage: used(100, 10), costUsd: 1, others: [part('small', 40, 4, 0.25)] },
    { usage: used(300, 30), costUsd: 3, others: [part('small', 90, 9, 0.5), part('tiny', 10, 1, 0.5)] },
  ]);
  store.close();
  const { parts, sums, rows } = read(path);
  expect(parts).toEqual([['chat', 200, 20, 400, 60, 2], ['small', 90, 9, 180, 27, 0.5], ['tiny', 10, 1, 20, 3, 0.5]]);
  expect(rows).toEqual([sums]);
});

it('keeps no parts for a call on one model, whichever of its names an agent of it is said to run on', async () => {
  const at = await onDisk(), store = at.store;
  call(store, 'one', [{ usage: used(100, 10) }]);
  call(store, 'two', [{ usage: used(100, 10), others: [part('chat', 5, 1), part('chat-served', 5, 1)] }]);
  // A part of more than the whole is no part of it: the row alone is kept.
  call(store, 'three', [{ usage: used(100, 10), others: [part('small', 200, 1)] }]);
  store.close();
  expect(read(at.path)).toMatchObject({ parts: [], rows: [{ i: 100 }, { i: 100 }, { i: 100 }] });
});

it('names the call’s own part by what answered where the call asked for no model by name', async () => {
  const { path, store } = await onDisk();
  call(store, 'own', [{ usage: used(100, 10), others: [part('small', 40, 4)] }], 'default');
  call(store, 'silent', [{ usage: used(100, 10), others: [part('small', 40, 4)], model: '' }], 'default');
  store.close();
  expect(read(path).parts.map(([model, input]) => [model, input])).toEqual([['chat-served', 60], ['small', 40], ['default', 60], ['small', 40]]);
});

it('opens a store from before the table was made, and a row forgotten by any Briefy takes its parts with it', async () => {
  const { path, store: first } = await onDisk();
  call(first, 'old', [{ usage: used(100, 10) }]);
  first.close();
  const older = openDb(path);
  older.exec('DROP TRIGGER usage_models_gone; DROP TABLE usage_models');
  older.close();
  const store = opened(path);
  call(store, 'new', [{ usage: used(100, 10), others: [part('small', 40, 4)] }]);
  store.close();
  expect(read(path)).toMatchObject({ parts: [['chat', 60, 6, 120, 18, 0], ['small', 40, 4, 80, 12, 0]], rows: [{ i: 100 }, { i: 100 }] });
  const forgetting = openDb(path);
  forgetting.exec('DELETE FROM usage');
  forgetting.close();
  expect(read(path)).toMatchObject({ parts: [], rows: [] });
});
