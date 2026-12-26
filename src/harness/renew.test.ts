// A path is not a repo. The owner deleted `~/Desktop/f_0`, made an empty folder there, and the folder inherited
// the old project's card, its done tasks and its conversation (2026-09-15). Every row here is one row of the
// table in `renew.ts`, driven on real repos in a temp dir.
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DEFAULT_CONFIG, readConfig, writeConfig, type Config } from '../core/config.js';
import { dialledHere } from '../core/profile.js';
import type { Stamped } from '../core/events.js';
import { previousKey, repoIdOf } from '../core/repo.js';
import { paths } from '../core/paths.js';
import { repoKey } from '../core/same-path.js';
import { settingIn, holdSettings, type Settings } from '../core/setting.js';
import { createCurator } from '../memory/curator.js';
import { compileMemory } from '../memory/compile.js';
import { forRepo } from '../memory/store-repo.js';
import { tempDir, tempRepo, until } from '../workers/fixture.js';
import { worktreeRoot } from '../workers/worktree.js';
import { briefsUnder, freshStore, recording } from './fixture.js';
import { sweepGone } from './gone.js';
import { renewRepo, renewUndo, type RenewDeps } from './renew.js';

vi.mock('../core/paths.js', async (real) => (await import('../core/paths-fixture.js')).ownConfig(real));

/** How long a card read again after a landing may take. */
const WAIT_MS = 5_000;

type Stand = RenewDeps & { readonly seen: readonly Stamped[]; readonly held: () => Config };

/** Everything `renewRepo` is handed, on one fresh store, with the events it says recorded. */
const stand = (repo: string): Stand => {
  const shared = freshStore();
  const { bus, seen } = recording();
  let config: Config = { ...DEFAULT_CONFIG, fullAuto: [repo], dials: { [repo]: 'full-auto', '/other': 'manual' }, dialsHere: { [repo]: 'full-auto', '/other': 'manual' } };
  return {
    shared,
    store: forRepo(shared, repo),
    curator: createCurator(shared, bus, repo),
    bus,
    config: () => config,
    save: (patch) => {
      config = { ...config, ...patch };
      return Promise.resolve();
    },
    seen,
    held: () => config,
  };
};

/** A fact and a task about the repo at `repo`, the way a session leaves them: the task's base is a real commit. */
const remembered = (d: Stand, repo: string): void => {
  expect(d.curator.propose({ text: 'a vanilla-JS todo app at repo root', kind: 'project', source: 'worker' }).ok).toBe(true);
  const id = d.store.addTask('build a todo app', 'implement');
  if (!id.ok) throw id.error;
  const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  expect(d.shared.updateTask(id.value, { base: head }).ok).toBe(true);
};

const renewed = (d: Stand): readonly Extract<Stamped, { type: 'repo.renewed' }>[] => d.seen.flatMap((e) => (e.type === 'repo.renewed' ? [e] : []));

const briefs = briefsUnder;

const renew = (d: Stand, repo: string, cwd = repo): ReturnType<typeof renewRepo> => renewRepo(d, { cwd, repo, scan: false });

/** A repo briefy has seen once and remembers something about: marked, with a fact and a task filed under it. */
const known = async (): Promise<{ readonly repo: string; readonly d: Stand; readonly old: string }> => {
  const repo = repoKey(await tempRepo());
  const d = stand(repo);
  const old = (await renew(d, repo)).mark;
  remembered(d, repo);
  return { repo, d, old };
};

/** Renew after the folder changed underneath: the id is a new one, whatever else happened. */
const remarked = async (d: Stand, repo: string, old: string): Promise<string> => {
  const next = await renew(d, repo);
  expect(next.mark).not.toBe('');
  expect(next.mark).not.toBe(old);
  return next.mark;
};

/** `rm -rf` the folder and make an empty one at its path — the owner's afternoon, before any `git init`. */
const emptied = (repo: string): void => {
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(repo);
};

/** …and `git init` in it. */
const rebuilt = (repo: string): void => {
  emptied(repo);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
};

/** The bare open of `cwd`, which is `repo` however it is spelled: what was there is set aside, said once as `bare`. */
const bareOpenSetsAside = async (d: Stand, repo: string, old: string, cwd: string): Promise<void> => {
  expect((await renew(d, '', cwd)).mark).toBe('');
  expect(briefs(d.shared, repo)).toEqual([]);
  expect(briefs(d.shared, previousKey(repo, old))).toEqual(['build a todo app']);
  expect(renewed(d).map((x) => x.how)).toEqual(['bare']);
};

/** A known repo, emptied, and opened bare: the owner's afternoon up to the sentence. */
const bareOpened = async (): Promise<Awaited<ReturnType<typeof known>>> => {
  const stood = await known();
  emptied(stood.repo);
  await bareOpenSetsAside(stood.d, stood.repo, stood.old, stood.repo);
  return stood;
};

/** The old rows are this folder's again — its board and its card — after these renewals, in this order. */
const rowsBack = (d: Stand, repo: string, hows: readonly string[]): void => {
  expect(briefs(d.shared, repo)).toEqual(['build a todo app']);
  expect(compileMemory(d.shared, repo).card).toContain('todo app');
  expect(renewed(d).map((x) => x.how)).toEqual(hows);
};

describe('which repo a folder holds now', () => {
  it('marks a repo the first time it is seen, and knows it again by its id', async () => {
    const repo = repoKey(await tempRepo());
    const d = stand(repo);
    const first = await renew(d, repo);
    expect(first.mark).not.toBe('');
    const onDisk = repoIdOf(repo);
    expect(onDisk.ok && onDisk.value).toBe(first.mark);
    const mark = d.shared.markOf(repo);
    expect(mark.ok && mark.value?.id).toBe(first.mark);
    const again = await renew(d, repo);
    expect(again.mark).toBe(first.mark);
    expect(renewed(d)).toEqual([]);
  });

  it('sets the old repo\'s rows aside when a different repo is at its path, says so once, and leaves the new one clean', async () => {
    const { repo, d, old } = await known();
    mkdirSync(worktreeRoot(repo), { recursive: true });
    rebuilt(repo);

    const next = await remarked(d, repo, old);
    expect(compileMemory(d.shared, repo).card).toBe('');
    expect(briefs(d.shared, repo)).toEqual([]);
    expect(next).not.toBe('');
    const aside = previousKey(repo, old);
    expect(briefs(d.shared, aside)).toEqual(['build a todo app']);
    expect(compileMemory(d.shared, aside).card).toContain('todo app');
    const kept = d.shared.markOf(aside);
    expect(kept.ok && kept.value?.id).toBe(old);
    expect([d.held().fullAuto, d.held().dialsHere]).toEqual([[], { '/other': 'manual', [repo]: '' }]);
    expect(existsSync(worktreeRoot(repo))).toBe(false);
    const said = renewed(d);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ path: repo, previous: aside, how: 'new', tasks: 1, facts: 1 });
    expect(said[0]?.label).toMatch(/\(until \d+ \w+\)$/u);
  });

  it('keeps everything for a fresh clone of the same repo, and mints the id again', async () => {
    const { repo, d, old } = await known();
    // The mark's roots are filled behind the attach; wait for them the way the daemon never has to.
    await new Promise((r) => setTimeout(r, 200));
    const origin = await tempDir();
    execFileSync('git', ['clone', '-q', repo, join(origin, 'clone')]);
    rmSync(repo, { recursive: true, force: true });
    renameSync(join(origin, 'clone'), repo);
    await remarked(d, repo, old);
    expect(briefs(d.shared, repo)).toEqual(['build a todo app']);
    expect(renewed(d)).toEqual([]);
  });

  it('sets rows from before marks existed aside when the folder was rebuilt, and keeps them when it was not', async () => {
    const repo = repoKey(await tempRepo());
    const d = stand(repo);
    remembered(d, repo);
    // Same repo, no mark yet: its task's base is still a commit here, so the rows are this repo's.
    const kept = await renew(d, repo);
    expect([kept.mark === '', briefs(d.shared, repo), renewed(d)]).toEqual([false, ['build a todo app'], []]);

    const other = repoKey(await tempRepo());
    const e = stand(other);
    remembered(e, other);
    rebuilt(other);
    const asideNow = await renew(e, other);
    expect(asideNow.mark).not.toBe('');
    expect(briefs(e.shared, other)).toEqual([]);
    expect(briefs(e.shared, previousKey(other, 'legacy'))).toEqual(['build a todo app']);
    expect(renewed(e).map((x) => x.how)).toEqual(['legacy']);
  });

  it('sets what was here aside at the bare open of an emptied folder, not at the first task', async () => {
    await bareOpened();
    // A folder that was never a repo has nothing to set aside, and nothing is said.
    const never = await tempDir();
    const f = stand(never);
    expect((await renew(f, '', never)).mark).toBe('');
    expect(renewed(f)).toEqual([]);
  });

  // The client says where it is as the shell spells it — `/private/tmp/x` for a `/tmp/x` on macOS (§23.4), a
  // symlink anywhere — and the store keys every row on the disk's spelling (`repoKey`). The bare open asked the
  // store about the shell's spelling, found nothing, and the empty folder inherited the old rows (R20 review, M2).
  it('sets aside at a bare open whose cwd spells the folder another way than the store does', async () => {
    const { repo, d, old } = await known();
    emptied(repo);
    const link = join(await tempDir(), 'here');
    symlinkSync(repo, link);
    await bareOpenSetsAside(d, repo, old, link);
  });

  // The boot sweeps before any attach can find a moved repo by its id: it ended the rows the attach then brought along.
  it('finds a moved repo\'s open work as it was left, after a boot that could not see its folder', async () => {
    const { repo, d } = await known();
    const moved = join(await tempDir(), 'todo');
    renameSync(repo, moved);
    const swept = await sweepGone({ store: d.shared, bus: d.bus, config: d.config, save: d.save });
    expect(swept.away.map((a) => a.repo)).toEqual([repo]);
    await renew(d, moved);
    const rows = forRepo(d.shared, moved).tasks();
    expect(rows.ok && rows.value.map((t) => [t.brief, t.state, t.summary])).toEqual([['build a todo app', 'queued', '']]);
  });

  it('takes its own setting for the user’s work along when its folder moved, and leaves none that opens it to another repo', async () => {
    const { repo, d } = await known(), moved = repoKey(join(await tempDir(), 'todo'));
    holdSettings({ [repo]: { ownWork: 'open' } });
    renameSync(repo, moved);
    await renew(d, moved);
    expect([settingIn('ownWork', moved), settingIn('ownWork', repo)]).toEqual([{ value: 'open', here: true }, null]);
    rebuilt(moved);
    await renew(d, moved);
    expect(settingIn('ownWork', moved)).toBeNull();
    await writeConfig(paths.config, { prefer: {} });
  });

  it('has no setting of its own that takes the sandbox off where it was not seen before, or its id cannot be read, and keeps its sandbox', async () => {
    const seen = await known(), unread = await known(), arrived = join(await tempDir(), 'copy');
    execFileSync('git', ['clone', '-q', seen.repo, arrived]);
    execFileSync('git', ['-C', arrived, 'config', 'briefy.id', seen.old]);
    rmSync(join(unread.repo, '.git', 'config'));
    mkdirSync(join(unread.repo, '.git', 'config'));
    const after = async (d: Stand, repo: string, value: 'open' | 'sandbox'): Promise<unknown> => { holdSettings({ [repo]: { ownWork: value } }); await renew(d, repo); return settingIn('ownWork', repo); };
    expect(await after(seen.d, repoKey(await tempRepo()), 'open'), 'first seen').toBeNull();
    expect(await after(seen.d, repoKey(arrived), 'open'), 'known id at a new path').toBeNull();
    expect(await after(unread.d, unread.repo, 'open'), 'unreadable').toBeNull();
    expect(await after(seen.d, repoKey(await tempRepo()), 'sandbox'), 'its sandbox').toEqual({ value: 'sandbox', here: true });
    await writeConfig(paths.config, { prefer: {} });
    holdSettings({});
  });

  it('leaves the next repo at its path nothing that takes the sandbox off in the file, though its config could not be read', async () => {
    const { repo, d } = await known(), kept = async (): Promise<Settings> => (await readConfig(paths.config)).prefer, config = join(repo, '.git', 'config');
    await writeConfig(paths.config, { prefer: { [repo]: { ownWork: 'open', into: 'dev' } } });
    holdSettings(await kept());
    renameSync(config, `${config}.away`);
    mkdirSync(config);
    await renew(d, repo);
    expect([settingIn('ownWork', repo), await kept()]).toEqual([null, { [repo]: { ownWork: 'open', into: 'dev' } }]);
    rmSync(repo, { recursive: true, force: true });
    renameSync(await tempRepo(), repo);
    execFileSync('git', ['-C', repo, 'config', 'briefy.id', 'another']);
    await renew(d, repo);
    expect(await kept()).toEqual({ [repo]: { into: 'dev' } });
    await writeConfig(paths.config, { prefer: {} });
    holdSettings({});
  });

  it('marks a repo new at its path only once the file keeps none that takes the sandbox off, and takes it out at a later open', async () => {
    const { repo: taken, d } = await known(), fresh = repoKey(await tempRepo()), away = `${paths.config}.away`;
    rebuilt(taken);
    await writeConfig(paths.config, { prefer: { [taken]: { ownWork: 'open' }, [fresh]: { ownWork: 'open' } } });
    renameSync(paths.config, away);
    mkdirSync(paths.config);
    for (const repo of [taken, fresh]) {
      expect((await renew(d, repo)).mark).not.toBe('');
      expect(d.shared.markOf(repo)).toEqual({ ok: true, value: null });
    }
    rmSync(paths.config, { recursive: true });
    renameSync(away, paths.config);
    for (const repo of [taken, fresh]) {
      const { mark } = await renew(d, repo);
      expect(d.shared.markOf(repo)).toMatchObject({ ok: true, value: { id: mark } });
    }
    expect((await readConfig(paths.config)).prefer).toEqual({});
    holdSettings({});
  });

  it('takes none from the path it moved to, which another project had set', async () => {
    const { repo, d } = await known(), moved = repoKey(join(await tempDir(), 'todo'));
    await writeConfig(paths.config, { prefer: { [moved]: { ownWork: 'open' } } });
    holdSettings((await readConfig(paths.config)).prefer);
    renameSync(repo, moved);
    await renew(d, moved);
    expect([settingIn('ownWork', moved), (await readConfig(paths.config)).prefer]).toEqual([null, {}]);
  });

  it('carries a repo\'s rows along when its folder moved, and brings them back when it is put back', async () => {
    const { repo, d, old: id } = await known();
    const moved = join(await tempDir(), 'todo');
    await d.save({ dials: { [repo]: 'manual' }, dialsHere: { [repo]: 'manual' } });
    renameSync(repo, moved);
    const there = await renew(d, moved);
    expect(there.mark).toBe(id);
    // The user's own work asked where the folder was, so it asks where it is now.
    expect(dialledHere(d.held(), moved, 'full-auto')).toBe(false);
    expect(briefs(d.shared, moved)).toEqual(['build a todo app']);
    expect(briefs(d.shared, repo)).toEqual([]);
    expect(renewed(d).map((x) => x.how)).toEqual(['moved']);

    // Put back: the old path is emptied and set aside, then the folder returns to it.
    mkdirSync(repo);
    await renew(d, '', repo);
    rmSync(repo, { recursive: true, force: true });
    renameSync(moved, repo);
    const back = await renew(d, repo);
    expect(back.mark).toBe(id);
    expect(briefs(d.shared, repo)).toEqual(['build a todo app']);
  });

  // The owner's next step after `^Z` on an emptied folder is a task, and a task births the folder: `git init` and
  // a first commit, no id in the config, a root the old repo never had. The re-attach read the mark `^Z` had
  // copied back as a repo the disk did not carry and set the rows aside a second time — undoing the person's undo
  // a minute later, and saying the opposite of what they had chosen. A re-open while still bare did the same
  // (R20 review, M1).
  it('keeps what ^Z brought back through a re-open while bare and through the git init that follows', async () => {
    const { repo, d, old } = await bareOpened();
    expect(renewUndo(d, { path: repo, previous: previousKey(repo, old) })).toContain('kept the old');
    expect((await renew(d, '', repo)).mark).toBe('');
    expect(briefs(d.shared, repo)).toEqual(['build a todo app']);
    await tempRepo(repo);
    const next = await renew(d, repo);
    expect(next.mark).not.toBe('');
    const onDisk = repoIdOf(repo);
    expect(onDisk.ok && onDisk.value).toBe(next.mark);
    rowsBack(d, repo, ['bare', 'back']);
    // The set-aside's key is gone whole: nothing filed under it, and no mark left standing at it.
    expect(d.shared.markOf(previousKey(repo, old))).toEqual({ ok: true, value: null });
  });

  // Trash f_0, open the empty folder, put f_0 back from the Trash: `back` said "its tasks are back with it", and
  // briefy's checkouts of it — a paused task's uncommitted edits among them — had been removed at the bare open,
  // where nothing yet said the repo was gone for good (R20 review, M11). They stay until a repo is at the path
  // again; one they are not of is what makes them pure disk, and a path its first task would want.
  it('keeps a bare folder\'s checkouts for the repo that may come back, and sweeps them once another is here', async () => {
    const { repo, d, old } = await known();
    const checkout = join(worktreeRoot(repo), 'feat', 'x');
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'feat/x', checkout]);
    const draft = join(checkout, 'draft.txt');
    writeFileSync(draft, 'unfinished');
    const trash = join(await tempDir(), 'f_0');
    renameSync(repo, trash);
    mkdirSync(repo);
    await bareOpenSetsAside(d, repo, old, repo);
    expect(existsSync(draft)).toBe(true);
    rmSync(repo, { recursive: true, force: true });
    renameSync(trash, repo);
    expect((await renew(d, repo)).mark).toBe(old);
    expect(renewed(d).map((x) => x.how)).toEqual(['bare', 'back']);
    expect(existsSync(draft)).toBe(true);
    // Emptied for good this time, and born as a new repo by the first task: the checkout is nobody's, and goes.
    emptied(repo);
    await renew(d, '', repo);
    expect(existsSync(draft)).toBe(true);
    await tempRepo(repo);
    expect((await renew(d, repo)).mark).not.toBe('');
    expect(existsSync(checkout)).toBe(false);
    expect(existsSync(worktreeRoot(repo))).toBe(false);
  });

  // `mv app app-old`, then a new repo at `app`: the old repo's rows are set aside, and its checkouts went with
  // no card — a stopped task's uncommitted edits among them, while that repo is alive one folder over and the
  // task's row still points at its checkout (tasks 2026-09-25 row 7). A checkout a row holds is not pure disk.
  it('keeps a checkout a row still points at when another repo takes the path, and sweeps the one nobody holds', async () => {
    const { repo, d } = await known();
    const checkout = join(worktreeRoot(repo), 'feat', 'x');
    const spare = join(worktreeRoot(repo), 'briefy', 'slot-1');
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'feat/x', checkout]);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', spare]);
    const draft = join(checkout, 'draft.txt');
    writeFileSync(draft, 'unfinished');
    const task = d.store.tasks();
    d.shared.updateTask((task.ok ? task.value[0]?.id : undefined) ?? '', { state: 'failed', worktree: checkout, branch: 'feat/x' });
    renameSync(repo, join(await tempDir(), 'app-old'));
    rebuilt(repo);
    await renew(d, repo);
    expect(renewed(d).map((x) => x.how)).toEqual(['new']);
    expect(existsSync(draft)).toBe(true);
    expect(existsSync(spare)).toBe(false);
  });

  // A repo moved out from under an npm scope's folder — `~/code/@acme/site` — was never found as moved: the mark
  // at a path with an `@` in it was read as a set-aside's and skipped, so the repo "arrived" at its new path
  // with nothing, and its rows stayed behind under the old one (R20 review, M10).
  it('carries the rows along from a path with an @ in it', async () => {
    const scoped = repoKey(await tempRepo(join(await tempDir(), '@acme', 'todo')));
    const d = stand(scoped);
    const id = (await renew(d, scoped)).mark;
    remembered(d, scoped);
    const moved = join(await tempDir(), 'todo');
    renameSync(scoped, moved);
    expect((await renew(d, moved)).mark).toBe(id);
    expect(briefs(d.shared, moved)).toEqual(['build a todo app']);
    expect(renewed(d).map((x) => [x.how, x.from])).toEqual([['moved', 'todo']]);
  });

  it('^Z after a set-aside brings the rows back to the folder', async () => {
    const { repo, d, old } = await known();
    rebuilt(repo);
    await renew(d, repo);
    const said = renewUndo(d, { path: repo, previous: previousKey(repo, old) });
    expect(said).toContain('kept the old');
    rowsBack(d, repo, ['new', 'back']);
  });

  it('^Z brings back only a set-aside of the folder it names, and moves no other repo\'s rows', async () => {
    const { repo, d, old } = await known();
    const other = repoKey(await tempRepo());
    await renew(d, other);
    expect(renewUndo(d, { path: other, previous: repo })).toContain('is not a set-aside of');
    rebuilt(repo);
    await renew(d, repo);
    const aside = previousKey(repo, old);
    expect(renewUndo(d, { path: other, previous: aside })).toContain('is not a set-aside of');
    expect([briefs(d.shared, other), briefs(d.shared, aside)]).toEqual([[], ['build a todo app']]);
    expect(renewed(d).map((x) => x.how)).toEqual(['new']);
  });
});

// The third walk, 2026-11-28: after a merge converted the project to TypeScript, `/memory` still listed "files by type:
// js 3, md 1, json 1" and "npm scripts: test=`node --test`" — the card was scanned once, at attach.
describe('the project card after a landing', () => {
  it('is read again from the checkout when a merge lands, the stale facts replaced', async () => {
    const repo = repoKey(await tempRepo());
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'linkbox', scripts: { test: 'node --test' } }));
    const d = stand(repo);
    await renewRepo(d, { cwd: repo, repo, scan: true });
    const facts = (): readonly string[] => { const kept = d.store.byKind('project', repo); return kept.ok ? kept.value.map((m) => m.text).filter((t) => t.startsWith('npm scripts: ')) : []; };
    expect(facts()).toEqual(['npm scripts: test=`node --test`']);
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'linkbox', scripts: { test: 'node --test', typecheck: 'tsc --noEmit' } }));
    d.bus.emit({ type: 'task.merged', taskId: '16', branch: 'feat/ts', files: ['package.json'], auto: false });
    await until(() => facts().includes('npm scripts: test=`node --test` typecheck=`tsc --noEmit`'), WAIT_MS);
    expect(facts()).toEqual(['npm scripts: test=`node --test` typecheck=`tsc --noEmit`']);
  });

  it('is read from the repo’s top when Briefy was opened in a folder below it, and after a landing too', async () => {
    const repo = repoKey(await tempRepo()), below = join(repo, 'packages', 'app');
    mkdirSync(below, { recursive: true });
    writeFileSync(join(below, 'notes.txt'), 'notes');
    const d = stand(repo);
    const facts = (): readonly string[] => { const kept = d.store.byKind('project', repo); return kept.ok ? kept.value.map((m) => m.text) : []; };
    await renewRepo(d, { cwd: below, repo, scan: true });
    expect(facts()).toEqual(expect.arrayContaining([`repo: ${basename(repo)}`, 'top-level dirs: packages']));
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'linkbox', scripts: { test: 'node --test' } }));
    d.bus.emit({ type: 'task.merged', taskId: '16', branch: 'feat/ts', files: ['package.json'], auto: false });
    await until(() => facts().includes('npm scripts: test=`node --test`'), WAIT_MS);
    expect(facts()).toContain(`repo: ${basename(repo)}`);
  });
});
