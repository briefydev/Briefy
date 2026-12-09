// What a process really holds (scale step 5; the owner 2026-10-23: "System call"): macOS's physical footprint — what
// `footprint` and `vmmap` print — counts compressed pages that resident size drops, and the weigher books it.
import { spawn } from 'node:child_process';
import { describe, expect, vi } from 'vitest';
import { onHost } from './jail-fixture.js';
import { footprintReader } from './footprint.js';
import { treeBytes, weighBy } from './weigh.js';

const MB = 1_048_576;
const HELD_MB = 120;
const WAIT_MS = 10_000;

describe('a process weighed by its footprint', () => {
  onHost('reads what a process holds, nothing for one gone or not ours, and weighs a tree by it', async () => {
    // Random bytes, so macOS cannot compress or share them away; held until killed.
    const child = spawn(process.execPath, ['-e', `const b = require('node:crypto').randomFillSync(Buffer.alloc(${String(HELD_MB * MB)})); setInterval(() => b[0]++, 1000);`], { stdio: 'ignore' });
    try {
      const read = await footprintReader();
      const pid = child.pid;
      if (pid === undefined) throw new Error('the child did not start');
      await vi.waitFor(async () => { expect((await read(pid)) ?? 0).toBeGreaterThan(HELD_MB * MB); }, { timeout: WAIT_MS, interval: 100 });
      expect([await read(2 ** 22 + 1), await read(1)]).toEqual([null, null]);
      weighBy({ by: 'footprint' });
      expect(await treeBytes(pid)).toBeGreaterThan(HELD_MB * MB);
    } finally { child.kill('SIGKILL'); }
  });
});
