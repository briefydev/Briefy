import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCurator } from '../memory/curator.js';
import { openStore, type Store } from '../memory/store.js';
import { listMemories } from '../memory/view.js';
import { exportMemories, importMemories } from './portable.js';

const fresh = async (): Promise<Store> => {
  const opened = openStore(join(await mkdtemp(join(tmpdir(), 'briefy-portable-')), 'store.sqlite'));
  if (!opened.ok) throw opened.error;
  return opened.value;
};

describe('memory travels to a second machine', () => {
  it('exports every memory as JSONL and imports it through the curator, without doubling what is there', async () => {
    const here = await fresh();
    const bus = createBus();
    const curator = createCurator(here, bus, '/repos/a');
    expect(curator.propose({ text: 'never touch the legacy folder', kind: 'rule', tags: [], source: 'turn:1' }).ok).toBe(true);
    expect(curator.propose({ text: 'the api lives under src/routes', kind: 'project', tags: ['layout'], source: 'scan', provenance: 'scan', confidence: 0.8 }).ok).toBe(true);
    const file = exportMemories(here);
    expect(file.split('\n').filter((l) => l !== '')).toHaveLength(2);
    expect(file).toContain('"kind":"rule"');

    const there = await fresh();
    const first = importMemories(there, createBus(), file);
    expect(first).toEqual({ ok: true, value: { kept: 2, skipped: 0, bad: 0, refused: [] } });
    const again = importMemories(there, createBus(), `${file}not json\n`);
    expect(again).toEqual({ ok: true, value: { kept: 0, skipped: 2, bad: 1, refused: [] } });
    const texts = listMemories(there).map((m) => [m.kind, m.text, m.repo]);
    expect(texts).toEqual([
      // Said in /repos/a with no place, it stays there (task row 97) — and travels as that repo's.
      ['rule', 'never touch the legacy folder', '/repos/a'],
      ['project', 'the api lives under src/routes', '/repos/a'],
    ]);
    here.close();
    there.close();
  });

  // A line taught for one repo (row 53, `/import`) is that repo's alone whatever its kind, and so on the second machine.
  it('keeps a line kept for one repo that repo’s on the other side', async () => {
    const one = await fresh();
    expect(createCurator(one, createBus(), '/repos/a').propose({ text: 'answers stay short in this repo', kind: 'feedback', source: 'import:~/repos/a/AGENTS.md', here: true }).ok).toBe(true);
    const two = await fresh();
    expect(importMemories(two, createBus(), exportMemories(one)).ok).toBe(true);
    expect(listMemories(two).map((m) => [m.kind, m.text, m.repo])).toEqual([['feedback', 'answers stay short in this repo', '/repos/a']]);
    one.close();
    two.close();
  });
});

// R20 review of row 53: a row the second machine's curator turns away — a repo's own rule against one held everywhere
// there — stopped the import where it stood, the rows before it written and the rows after it never read.
describe('a row the curator turns away', () => {
  it('is said with why, and every row after it is still imported', async () => {
    const here = await fresh();
    const curator = createCurator(here, createBus(), '/repos/a');
    expect(curator.propose({ text: "don't merge to main without my permission", kind: 'rule', source: 'import:AGENTS.md', here: true }).ok).toBe(true);
    expect(curator.propose({ text: 'the api lives under src/routes', kind: 'project', source: 'scan', provenance: 'scan', confidence: 0.8 }).ok).toBe(true);
    const there = await fresh();
    expect(createCurator(there, createBus(), '').propose({ text: 'never merge to main', kind: 'rule', source: 'turn:1' }).ok).toBe(true);
    const done = importMemories(there, createBus(), exportMemories(here));
    expect(done.ok && done.value).toMatchObject({ kept: 1, skipped: 0, bad: 0 });
    expect(done.ok ? done.value.refused : []).toEqual([expect.stringContaining('holds everywhere and says the opposite')]);
    expect(listMemories(there).map((m) => m.text)).toContain('the api lives under src/routes');
    here.close();
    there.close();
  });
});
