import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bootHarness } from '../harness/fixture.js';
import { fixtureRepo } from '../workers/fixture.js';
import { refreshCard } from './scan.js';
import { toolsOf } from './scan-facts.js';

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

  // Row 52, item 5: the tools a lesson may be about are read back off the facts the scan wrote, in its own words.
  it('reads back the tools its facts record: dependencies, dev tooling, npm and what each script runs', async () => {
    const deps = bootHarness();
    const many = Object.fromEntries(['react', 'vite', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11'].map((d) => [d, '1']));
    const pkg = { name: 'shop', scripts: { test: 'vitest run', build: 'tsc -b && vite build' }, dependencies: many, devDependencies: { '@testing-library/react': '1', jsdom: '1' } };
    const dir = await fixtureRepo({ 'package.json': JSON.stringify(pkg) }, 'init');
    await refreshCard(deps, dir, dir);
    const rows = deps.store.byKind('project');
    const tools = toolsOf(rows.ok ? rows.value.map((m) => m.text) : []);
    expect([...tools].sort()).toEqual(['@testing-library/react', 'a1', 'a10', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'jsdom', 'npm', 'react', 'tsc', 'vite', 'vitest']);
  });
});
