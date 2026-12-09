// A task's id is read and taken in one statement (`store-tasks.ts addTask`, scale step 1): processes adding tasks to
// one file at once — the daemon and its repo hosts — never hand out one id twice, and every task they add is kept.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { tempDir } from '../workers/fixture.js';
import { onHost, ranAlone } from '../workers/jail-fixture.js';
import { openStore } from './store.js';
import { sizedIn } from '../harness/estimate.js';

/** Tasks each process adds, one after another. */
const EACH = 40;
const WRITERS = ['daemon', 'host-a', 'host-b'];

/** One process's adds: the ids it was handed, printed. */
const ADDS = `
  import { openStore } from ${JSON.stringify(join(import.meta.dirname, 'store.ts'))};
  const opened = openStore(process.argv[1]);
  if (!opened.ok) throw opened.error;
  const ids = Array.from({ length: ${String(EACH)} }, (_, i) => {
    const added = opened.value.addTask('task ' + String(i), 'implement');
    if (!added.ok) throw added.error;
    return added.value;
  });
  opened.value.close();
  console.log(JSON.stringify(ids));
`;

describe('task ids', () => {
  it('sizes from full lazy briefs through the one row reader, following writes, moves and deletes', async () => {
    const path = join(await tempDir(), 'history.sqlite');
    const made = openStore(path);
    if (!made.ok) throw made.error;
    made.value.ensureTask('1', `Rework ${'the existing behaviour '.repeat(20)}in src/a.ts\nDone when: all its words survive`, 'implement');
    made.value.updateTask('1', { repo: '/r', summary: '13 legs: over the 12-leg cap' });
    made.value.close();
    const again = openStore(path);
    if (!again.ok) throw again.error;
    const store = again.value;
    try {
      const text = 'fix src/a.ts and src/b.ts';
      const options = { cap: 12, mode: 'implement' as const };
      // Past the fit mark or inside it, by the leg history the one row reader follows.
      const size = (repo: string): string => { const s = sizedIn(store, repo, text, options); return s.legs > s.mark ? 'large' : 'small'; };
      expect(size('/r')).toBe('large');
      expect(size('/other')).toBe('small');
      store.updateTask('1', { summary: '14 legs: over the 12-leg cap' });
      expect(sizedIn(store, '/r', text, options).legs).toBe(14);
      store.rekeyRepo('/r', '/moved');
      expect(size('/r')).toBe('small');
      expect(size('/moved')).toBe('large');
      store.updateTask('1', { summary: 'finished after resuming' });
      expect(size('/moved')).toBe('small');
      store.updateTask('1', { summary: '13 legs: over the 12-leg cap' });
      expect(size('/moved')).toBe('large');
      store.deleteTask('1');
      expect(size('/moved')).toBe('small');
    } finally { store.close(); }
  });

  onHost('are never handed out twice by processes adding tasks at once', async () => {
    const path = join(await tempDir(), 'store.sqlite');
    const made = openStore(path);
    if (!made.ok) throw made.error;
    made.value.close();
    const added = (await Promise.all(WRITERS.map(() => ranAlone(ADDS, [path], z.array(z.string()))))).flat();
    expect(new Set(added).size).toBe(added.length);
    const again = openStore(path);
    if (!again.ok) throw again.error;
    const kept = again.value.tasks();
    again.value.close();
    expect(kept.ok ? kept.value.map((t) => Number(t.id)).sort((a, b) => a - b) : []).toEqual(Array.from({ length: WRITERS.length * EACH }, (_, i) => i + 1));
  });
});
