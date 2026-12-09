import { expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import type { WorkerRef } from './adapter.js';
import { sessionAuthorityOf } from './pool-room.js';

it('keeps old worker callbacks revoked after stop and resume, allowing only a fresh binding', () => {
  let revision = 0, stopped = false;
  const ref: WorkerRef = { workerId: 'kept-worker', taskId: '1', mode: 'implement' };
  const read = () => stopped ? err('stopped') : ok(revision);
  const old = sessionAuthorityOf(read, () => ref).sessionAuthority;
  const unread = sessionAuthorityOf(read, () => ref).sessionAuthority;
  expect(old?.().ok).toBe(true);
  stopped = true; revision = 1;
  expect(old?.().ok).toBe(false);
  stopped = false; revision = 2;
  expect(old?.().ok).toBe(false);
  expect(unread?.().ok).toBe(false);
  const resumed = sessionAuthorityOf(read, () => ref).sessionAuthority;
  expect(resumed?.().ok).toBe(true);
  expect(old?.().ok).toBe(false);
});

it('cannot rebind an existing worker connection when its task changes', () => {
  let taskId: string | null = null;
  const current = (): WorkerRef => ({ workerId: 'warm-worker', taskId, mode: 'implement' });
  const read = (ref: WorkerRef) => ref.taskId === null ? err('unassigned') : ok(0);
  const authority = sessionAuthorityOf(read, current).sessionAuthority;
  expect(authority?.().ok).toBe(false);
  taskId = '1';
  expect(authority?.().ok).toBe(true);
  taskId = null;
  expect(authority?.().ok).toBe(false);
  taskId = '2';
  expect(authority?.().ok).toBe(false);
  expect(sessionAuthorityOf(read, current).sessionAuthority?.().ok).toBe(true);
});
