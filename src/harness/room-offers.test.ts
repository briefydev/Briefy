// The `+` form's CLI checks (`rooms.ts clis`): asked at the first offer, never at a boot — every boot, a test's too,
// ran each CLI on the PATH (Gemini's node with an 8 GB heap, 84 runs in 12 test files, 2026-10-15).
import { expect, it } from 'vitest';
import { err } from '../core/result.js';
import { capabilityNamed } from '../evals/kit.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { tempDir, until } from '../workers/fixture.js';
import { standInDoor } from '../workers/room-fixture.js';
import { roomsOn, WAIT_MS } from './rooms-fixture.js';

it('runs no CLI check until the first offer, then each once, and offers only what its check passed', async () => {
  let asked = 0;
  const capability = capabilityNamed('gemini', 'plan');
  const door = standInDoor(await tempDir(), capability);
  const old: WorkerAdapter = { capability, spawn: () => { throw new Error('a room spawns no worker'); }, room: { ...door, ready: () => { asked += 1; return Promise.resolve(err('gemini 0.1.0 is older than Briefy needs')); } } };
  const h = await roomsOn('yes', { also: [old] });
  expect(asked).toBe(0);
  // Not asked yet is offered: its open says why if it cannot.
  expect(h.rooms.clis().some((c) => c.id === 'gemini')).toBe(true);
  expect(await until(() => !h.rooms.clis().some((c) => c.id === 'gemini'), WAIT_MS)).toBe(true);
  expect(asked).toBe(1);
  await h.close();
});
