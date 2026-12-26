// One spelling per repo, settled at boot. The owner's `~/Desktop/F_0` became `~/Desktop/f_0` between two days of
// use; until the daemon spelled them alike the store held two repos and the sidebar drew two rows (2026-09-15).
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, writeConfig, type Config } from '../core/config.js';
import { paths } from '../core/paths.js';
import { holdSettings, settingIn } from '../core/setting.js';
import { basename, dirname, join } from 'node:path';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { previousKey } from '../core/repo.js';
import { repoKey } from '../core/same-path.js';
import { tmpdir } from 'node:os';
import { briefsUnder, freshStore } from './fixture.js';
import { forRepo } from '../memory/store-repo.js';
import { reconcileRepoKeys, type ReconcileDeps } from './repo-reconcile.js';
import type { Store } from '../memory/store.js';

vi.mock('../core/paths.js', async (real) => (await import('../core/paths-fixture.js')).ownConfig(real));

const darwin = process.platform === 'darwin';
// The folder every case works in, under the spelling a repo is stored by (`repoKey`), as `repos.test.ts` and
// `serve.test.ts` make theirs. It was the disk's own (`realpathSync.native`), which is the stored one only where the
// temp dir is not under /tmp. A check inside a jail has its temp dir there (`vitest.config.ts testRoot`): macOS spells
// it `/private/tmp/…`, and a repo is stored without the `/private` (`core/repo.ts canonicalPath`). So each case
// expected `/private/tmp/…` of code that rightly answered `/tmp/…` — five red in a task's jailed check of an older
// tree, 2026-11-16 — and here they were kept out of the jail instead, where this file then ran no case at all.
const root = repoKey(mkdtempSync(join(tmpdir(), 'briefy-reconcile-')));

/** The same spelling with its last segment upper-cased. */
const upper = (path: string): string => join(dirname(path), basename(path).toUpperCase());

/** The config the daemon holds live: a patch merges, a reader sees what was saved, and the saves are counted. */
const held = (config: Partial<Config>): ReconcileDeps['config'] & { readonly saves: number[]; readonly lines: string[] } & Pick<ReconcileDeps, 'save' | 'log'> => {
  let now: Config = { ...DEFAULT_CONFIG, ...config };
  const saves: number[] = [];
  const lines: string[] = [];
  const config_ = (): Config => now;
  return Object.assign(config_, {
    saves,
    lines,
    save: (patch: Partial<Config>): Promise<void> => {
      now = { ...now, ...patch };
      saves.push(1);
      return Promise.resolve();
    },
    log: (line: string): void => {
      lines.push(line);
    },
  });
};

const deps = (store: Store, c: ReturnType<typeof held>): ReconcileDeps => ({ store, config: c, save: c.save, log: c.log });

const taskIn = (s: Store, repo: string, brief = 'work'): void => {
  const id = forRepo(s, repo).addTask(brief, 'implement');
  if (!id.ok) throw id.error;
};


describe('reconciling repo spellings at boot', () => {
  it.runIf(darwin)('spells a case twin the way the disk does, in the store and in every config list', async () => {
    const dir = join(root, 'twin');
    mkdirSync(dir);
    const stale = upper(dir);
    const s = freshStore();
    taskIn(s, stale, 'old');
    taskIn(s, dir, 'new');
    expect(s.insertMemory({ text: 'a fact', kind: 'project', repo: stale }).ok).toBe(true);
    const c = held({ repos: [stale, dir], roles: { [stale]: { reviewer: 'a', worker: 'b' }, [dir]: { worker: 'c' } }, pins: { [stale]: 'x' }, fullAuto: [stale] });
    const moves = await reconcileRepoKeys(deps(s, c));
    expect(moves.ok && moves.value).toEqual([{ from: stale, to: dir }]);
    expect([...briefsUnder(s, dir)].sort()).toEqual(['new', 'old']);
    expect(briefsUnder(s, stale)).toEqual([]);
    const facts = s.byKind('project', dir);
    expect(facts.ok && facts.value.map((m) => m.text)).toEqual(['a fact']);
    // The canonical spelling's own choices win where both had one; the stale spelling's fill the rest.
    expect(c()).toMatchObject({ repos: [dir], roles: { [dir]: { reviewer: 'a', worker: 'c' } }, pins: { [dir]: 'x' }, fullAuto: [dir] });
    expect(c.lines.some((l) => l.includes('is spelled'))).toBe(true);
    // A second boot has nothing to do, and writes nothing.
    const again = await reconcileRepoKeys(deps(s, c));
    expect(again.ok && again.value).toEqual([]);
    expect(c.saves).toHaveLength(1);
  });

  it.runIf(darwin)('sets a twin aside instead of merging it when the two spellings carried different marks', async () => {
    const dir = join(root, 'reborn');
    mkdirSync(dir);
    const stale = upper(dir);
    const s = freshStore();
    taskIn(s, stale, 'from the old repo');
    expect(s.setMark({ repo: stale, id: 'old-id-1234', roots: ['r1'] }, 1).ok).toBe(true);
    expect(s.setMark({ repo: dir, id: 'new-id-5678', roots: ['r2'] }, 2).ok).toBe(true);
    const c = held({ repos: [dir] });
    expect((await reconcileRepoKeys(deps(s, c))).ok).toBe(true);
    expect(briefsUnder(s, dir)).toEqual([]);
    expect(briefsUnder(s, previousKey(dir, 'old-id-1234'))).toEqual(['from the old repo']);
    const mark = s.markOf(dir);
    expect(mark.ok && mark.value?.id).toBe('new-id-5678');
    expect(c.lines.some((l) => l.includes('set aside'))).toBe(true);
  });

  it.runIf(darwin)('spells a project’s own setting for the user’s work the way the disk does', async () => {
    const dir = join(root, 'own-work'), s = freshStore();
    mkdirSync(dir);
    taskIn(s, upper(dir));
    holdSettings({ [upper(dir)]: { ownWork: 'sandbox' } });
    await reconcileRepoKeys(deps(s, held({})));
    expect(settingIn('ownWork', dir)).toEqual({ value: 'sandbox', here: true });
    holdSettings({});
    await writeConfig(paths.config, { prefer: {} });
  });

  it('follows a symlink onto the folder it points at, and leaves spellings that are gone as they are', async () => {
    const dir = join(root, 'target');
    const link = join(root, 'link');
    mkdirSync(dir);
    symlinkSync(dir, link);
    const s = freshStore();
    taskIn(s, link, 'via link');
    taskIn(s, '/nowhere/F_0', 'gone one');
    taskIn(s, '/nowhere/f_0', 'gone two');
    const c = held({ repos: [link], archived: ['/nowhere/F_0'] });
    const moves = await reconcileRepoKeys(deps(s, c));
    expect(moves.ok && moves.value).toEqual([{ from: link, to: dir }]);
    expect(briefsUnder(s, dir)).toEqual(['via link']);
    expect(briefsUnder(s, '/nowhere/F_0')).toEqual(['gone one']);
    expect(c()).toMatchObject({ repos: [dir], archived: ['/nowhere/F_0'] });
  });

  it('lets archived win over repos where the two lists meet on one spelling, and says so', async () => {
    const dir = join(root, 'left');
    mkdirSync(dir);
    const s = freshStore();
    const c = held({ repos: [`${dir}/`], archived: [dir] });
    expect((await reconcileRepoKeys(deps(s, c))).ok).toBe(true);
    expect(c()).toMatchObject({ repos: [], archived: [dir] });
    expect(c.lines.some((l) => l.includes('stays out of the sidebar'))).toBe(true);
  });

  it.runIf(!darwin)('keeps two real folders that differ only in case apart on a case-sensitive filesystem', async () => {
    const lower = join(root, 'case');
    mkdirSync(lower);
    mkdirSync(upper(lower));
    const s = freshStore();
    taskIn(s, lower);
    taskIn(s, upper(lower));
    const c = held({ repos: [lower, upper(lower)] });
    const moves = await reconcileRepoKeys(deps(s, c));
    expect(moves.ok && moves.value).toEqual([]);
    expect(c.saves).toHaveLength(0);
  });
});
