// The ledger's served column holds what a vendor named and nothing else; the model asked for is kept beside it.
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { nativeObservation } from '../workers/native-usage-fixture.js';
import { NATIVE_USAGE_MODEL } from '../core/native-usage.js';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import { openedAt as opened, valueOf as value } from './fixture.js';
import type { Store } from './store.js';

const booked = (taskId: string | null, model: string, askedModel = 'asked-model') => ({ taskId, workerId: 'w1', path: 'worker', role: 'worker', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0, model, askedModel });
const models = (store: Store): readonly (readonly [string, string | undefined])[] => value(store.usage({})).map((r) => [r.model, r.askedModel] as const);

it('keeps the asked model only for a row whose vendor named none', () => {
  const store = opened();
  value(store.addUsage(booked(null, 'served-model')));
  value(store.addUsage(booked(null, '')));
  value(store.addUsage(booked(null, '', '')));
  expect(models(store)).toEqual([['served-model', undefined], ['', 'asked-model'], ['', undefined]]);
  store.close();
});

it('books a native turn as served by no model, and drops the asked one once a reroute makes the row two models’', () => {
  const store = opened();
  const attribution = { taskId: null, workerId: 'w1', path: 'worker', role: 'worker' };
  value(store.recordNativeUsage({ observation: nativeObservation(100), attribution }));
  expect(models(store)).toEqual([['', 'model-1']]);
  value(store.recordNativeUsage({ observation: nativeObservation(100, { reason: NATIVE_USAGE_MODEL }), attribution }));
  expect(models(store)).toEqual([['', undefined]]);
  store.close();
});

it('says on a task’s row whether its last call named the model that served it', () => {
  const store = opened();
  const id = value(store.addTask('add a page', 'implement'));
  const unnamed = (): boolean | undefined => value(store.task(id))?.modelUnnamed;
  value(store.updateTask(id, { workerId: 'w1', model: 'asked-model' }));
  expect(unnamed()).toBeUndefined();
  value(store.addUsage(booked(id, '')));
  value(store.updateTask(id, { contextTokens: 1 }));
  expect(unnamed()).toBe(true);
  value(store.addUsage(booked(id, 'served-model')));
  value(store.updateTask(id, { contextTokens: 2 }));
  expect(unnamed()).toBeUndefined();
  store.close();
});

it('reads a store last written before the table was made, with no asked model on any row', async () => {
  const path = join(await tempDir(), 'briefy.db');
  const store = opened(path);
  value(store.addUsage(booked(null, '')));
  store.close();
  const db = openDb(path);
  db.exec('DROP TABLE usage_asked');
  db.close();
  const read = opened(path, true);
  expect(models(read)).toEqual([['', undefined]]);
  read.close();
});
