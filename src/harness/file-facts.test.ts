// Row 52, item a: a worker's fact about a file it changed lives until that file changes, read off git once per
// brief — not for a flat 14 days, and not one git call per fact.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY } from '../core/budgets.js';
import { bootScripted, reportEvent, SCRIPTED, scriptedWorker } from '../evals/scripted.js';
import { createCurator } from '../memory/curator.js';
import { landedTask } from '../memory/fixture.js';
import type { Memory, Store } from '../memory/store.js';
import { memoryLines } from '../memory/view.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { commitFiles, fixtureRepo, gitIn } from '../workers/fixture.js';
import { emptyReport } from '../workers/report.js';
import { freshStore, recording } from './fixture.js';
import { lapseChanged } from './file-facts.js';
import { git } from './results.js';

const A = 'when: src/a.ts is edited; cause: it exports the only parser; fix: keep parse() pure; check: npm test passes';
const B = 'when: src/b.ts is edited; cause: it holds the route table; fix: add a route at the end; check: the router test passes';
const READ = 'when: src/c.ts is read; cause: it is generated; fix: run npm run gen instead; check: git diff shows src/gen only';

const HOUR = 3_600_000;

/** A task that changed `src/a.ts` and `src/b.ts` and then kept a lesson about each, and one about a file it only read. */
const learnt = async (): Promise<{ readonly store: Store; readonly dir: string; readonly ids: readonly number[] }> => {
  const dir = await fixtureRepo({ 'src/a.ts': 'a\n', 'src/b.ts': 'b\n', 'src/c.ts': 'c\n' }, 'init');
  const store = freshStore();
  createCurator(store, recording().bus, dir).ingest('5', emptyReport({ lessons: [A, B, READ], changes: [{ path: 'src/a.ts', kind: 'modified', note: '' }, { path: 'src/b.ts', kind: 'modified', note: '' }] }));
  const rows = store.byKind('project', dir);
  return { store, dir, ids: [A, B, READ].map((t) => (rows.ok ? (rows.value.find((m) => m.text === t)?.id ?? 0) : 0)) };
};

/** A commit an hour from now: after every fact this test keeps, at git's one-second grain. */
const later = async (dir: string, files: Readonly<Record<string, string>>, message: string): Promise<void> => {
  const when = new Date(Date.now() + HOUR).toISOString();
  vi.stubEnv('GIT_AUTHOR_DATE', when);
  vi.stubEnv('GIT_COMMITTER_DATE', when);
  await commitFiles(dir, files, message);
  vi.unstubAllEnvs();
};

const live = (store: Store, dir: string): readonly string[] => {
  const rows = store.byKind('project', dir);
  return rows.ok ? rows.value.map((m) => m.text) : [];
};

afterEach(() => {
  vi.unstubAllEnvs();
});

const rows = (store: Store, ids: readonly number[]): readonly Memory[] =>
  ids.flatMap((id) => {
    const m = store.memoryById(id);
    return m.ok && m.value !== null ? [m.value] : [];
  });

describe('a fact about a file', () => {
  it('is kept with the file it is about, and once its task lands it lives until that file changes', async () => {
    const { store, dir, ids } = await learnt();
    const [a, , read] = rows(store, ids);
    // Until its task lands it is about a change the base does not hold, and keeps the 14 days.
    expect(a?.tags).toEqual(['file:src/a.ts']);
    expect(a?.expiresAt).toBeGreaterThan(Date.now() + MEMORY.workerTtlMs - HOUR);
    expect(read?.tags).toEqual([]);
    store.ensureTask('5', 'a task', 'implement');
    store.updateTask('5', { state: 'merged' });
    await lapseChanged(store, { repo: dir, cwd: dir, base: 'HEAD' });
    const [landed, , unread] = rows(store, ids);
    expect(landed?.expiresAt).toBeNull();
    expect(unread?.expiresAt).not.toBeNull();
    // `/memory` says how long it is kept, not "kept" as it says of a person's fact.
    expect(memoryLines(landed === undefined ? [] : [landed], Date.now())[0]).toContain('until src/a.ts changes');
  });

  it('lapses when its file changes after it, stays while the file does not — in one git call', async () => {
    const { store, dir } = await learnt();
    const calls: string[][] = [];
    const counted: typeof git = (cwd, args) => {
      calls.push([...args]);
      return git(cwd, args);
    };
    const at = { repo: dir, cwd: dir, base: 'HEAD' };
    await lapseChanged(store, at, counted);
    expect(live(store, dir)).toEqual(expect.arrayContaining([A, B, READ]));
    await later(dir, { 'src/a.ts': 'a, changed\n' }, 'change a');
    await lapseChanged(store, at, counted);
    expect(live(store, dir)).not.toContain(A);
    expect(live(store, dir)).toEqual(expect.arrayContaining([B, READ]));
    expect(calls).toHaveLength(2);
  });

  it('is not lapsed by its own task landing: the squash that put the change on the base is the change it is about', async () => {
    const { store, dir, ids } = await learnt();
    await later(dir, { 'src/a.ts': 'a, as the task left it\n' }, 'the task, squashed');
    store.ensureTask('5', 'a task', 'implement');
    store.updateTask('5', { state: 'merged', landed: gitIn(dir, ['rev-parse', 'HEAD']) });
    await lapseChanged(store, { repo: dir, cwd: dir, base: 'HEAD' });
    expect(live(store, dir)).toContain(A);
    expect(rows(store, ids)[0]?.expiresAt).toBeNull();
  });

  it('is held up by its file no longer once a task finds it wrong: it keeps the day a dispute leaves it', async () => {
    const { store, dir, ids } = await learnt();
    store.ensureTask('5', 'a task', 'implement');
    store.updateTask('5', { state: 'merged' });
    createCurator(store, recording().bus, dir).ingest('6', emptyReport({ facts_wrong: [{ id: ids[0] ?? 0, why: 'parse() caches now' }] }));
    await lapseChanged(store, { repo: dir, cwd: dir, base: 'HEAD' });
    const [disputed] = rows(store, ids);
    expect(disputed?.tags).toEqual([]);
    expect(disputed?.expiresAt).toBeLessThanOrEqual(Date.now() + 24 * HOUR);
  });

  it('asks git nothing where no fact is about a file', async () => {
    const store = freshStore();
    const calls: string[][] = [];
    await lapseChanged(store, { repo: '/r', cwd: '/r', base: 'HEAD' }, (cwd, args) => {
      calls.push([...args]);
      return git(cwd, args);
    });
    expect(calls).toEqual([]);
  });
});

describe('a brief', () => {
  it('withholds an inferred decision and still invalidates its file evidence when the file changes', async () => {
    const cwd = await fixtureRepo({ 'notes.txt': 'a\n' }, 'base');
    const sent: string[] = [];
    const adapter: WorkerAdapter = {
      capability: SCRIPTED,
      spawn: (o) =>
        scriptedWorker(o, async function* (input) {
          sent.push(input);
          yield await Promise.resolve(reportEvent('read it'));
        }),
    };
    const b = await bootScripted(adapter, cwd);
    landedTask(b.store, '3');
    createCurator(b.store, b.bus, b.repo).ingest('3', emptyReport({ decisions: ['notes.txt keeps one line over two because 3 of 3 readers split on the first newline'], changes: [{ path: 'notes.txt', kind: 'modified', note: '' }] }));
    const candidate = b.store.byKind('decision', b.repo);
    expect(candidate).toMatchObject({ value: [expect.objectContaining({ provenance: 'worker', tags: ['file:notes.txt'] })] });
    await b.runner?.run('7', 'say what notes.txt holds', 'investigate');
    await later(cwd, { 'notes.txt': 'a\nb\n' }, 'two lines');
    await b.runner?.run('8', 'say what notes.txt holds now', 'investigate');
    expect(b.store.byKind('decision', b.repo)).toMatchObject({ value: [] });
    await b.stop();
    expect(sent[0]).not.toContain('decided: notes.txt keeps one line over two');
    expect(sent.at(-1)).not.toContain('decided: notes.txt keeps one line over two');
  });
});
