import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bootHarness } from '../harness/fixture.js';
import { fixtureRepo } from '../workers/fixture.js';
import { createCurator, forOwner } from './curator.js';
import { refreshCard } from './scan.js';
import { keptHere } from './store-repo.js';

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

  it('tells open work a fact the repo shows, whoever kept it first, and once the repo no longer does leaves theirs to them', async () => {
    const h = bootHarness(), dir = await fixtureRepo({ 'a.md': 'a' }, 'init'), text = 'files by type: md 1', deps = { store: h.store, curator: createCurator(h.store, h.bus, dir) };
    const kept = deps.store.insertMemory({ text, kind: 'project', source: 'turn:t1', repo: dir });
    const told = (store: typeof deps.store): boolean => { const rows = store.byKind('project', dir); return rows.ok && rows.value.some((m) => m.text === text); };
    const shown = (): readonly boolean[] => [told(keptHere(deps.store, dir)), told(deps.store)];
    expect([kept.ok, shown()]).toEqual([true, [false, true]]);
    await refreshCard(deps, dir, dir);
    expect(shown()).toEqual([true, true]);
    await writeFile(join(dir, 'b.mp4'), 'b');
    await refreshCard(deps, dir, dir);
    expect(shown()).toEqual([false, true]);
  });

  it('leaves the person a fact the repo showed first and they then said too, and forgets one they had before that was asked', async () => {
    for (const since of [true, false]) {
      const deps = bootHarness(), dir = await fixtureRepo({ 'a.md': 'a' }, 'init'), text = 'files by type: md 1', curator = createCurator(deps.store, deps.bus, dir);
      const here = { store: deps.store, curator };
      await refreshCard(here, dir, dir);
      const first = deps.store.byKind('project', dir), id = first.ok ? first.value.find((m) => m.text === text)?.id ?? 0 : 0;
      if (since) forOwner(curator, deps.store).propose({ text, kind: 'project', source: 'turn:t1', theirs: true });
      else deps.store.ownMemory(id, 'before');
      await writeFile(join(dir, 'b.mp4'), 'b');
      await refreshCard(here, dir, dir);
      const left = deps.store.memoryById(id);
      expect([id > 0, left.ok && left.value !== null]).toEqual([true, since]);
      if (left.ok && left.value !== null) expect([left.value.text, left.value.owner, left.value.declaredIn]).toEqual([text, true, undefined]);
    }
  });
});
