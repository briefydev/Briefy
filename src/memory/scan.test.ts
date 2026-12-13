import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bootHarness } from '../harness/fixture.js';
import { fixtureRepo } from '../workers/fixture.js';
import { refreshCard } from './scan.js';

describe('project card scan', () => {
  it('writes facts about this repo and replaces them on the next scan', async () => {
    const deps = bootHarness();
    const store = { value: deps.store };
    const n = await refreshCard(deps, process.cwd(), process.cwd());
    expect(n).toBeGreaterThanOrEqual(3);
    const rows = store.value.byKind('project');
    expect(rows.ok && rows.value.every((m) => m.provenance === 'scan')).toBe(true);
    expect(rows.ok && rows.value.some((m) => m.text.startsWith('npm scripts: test='))).toBe(true);
    await refreshCard(deps, process.cwd(), process.cwd());
    const again = store.value.byKind('project');
    expect(again.ok && again.value.length).toBe(n);
  });

  // The Reel rehearsal, 2026-11-29: a merge changed the folder, the rescan dropped its old "files by type" fact, and
  // the chat printed "# forgot: files by type: mp4 6, mp3 3, md 1" at a new user. A scan's fact leaves quietly.
  it('forgets a fact the folder no longer shows, with no line in the chat', async () => {
    const deps = bootHarness();
    const dir = await fixtureRepo({ 'a.md': 'a' }, 'init');
    await refreshCard(deps, dir, dir);
    await writeFile(join(dir, 'b.mp4'), 'b');
    await refreshCard(deps, dir, dir);
    const forgotten = deps.seen.flatMap((e) => (e.type === 'memory.forgotten' ? [e] : []));
    expect(forgotten.map((e) => [e.text, e.quiet])).toEqual([['files by type: md 1', true]]);
  });
});
