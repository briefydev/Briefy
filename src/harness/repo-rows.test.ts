import { fakeDone } from './completion-fixture.js';
// A folder that is gone is not a row (§P4), and a folder that comes back is one again. The rows the daemon
// answers `repos.list` with, the ones it keeps out of that answer, and what archiving does to both (E7).
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsewhere, goneSummary, knownSummary, reposSummary, withOrigin, type Known } from './repo-rows.js';
import { openStore } from '../memory/store.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import type { Store, TaskPatch } from '../memory/store.js';
import { err, type Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';

vi.mock('../workers/daemon-git.js', { spy: true });

const store = (): Store => {
  const s = openStore(':memory:');
  if (!s.ok) throw s.error;
  return s.value;
};

/** A task filed against a repo path — the one fact that used to make a row out of a folder nobody could open. */
const taskIn = (s: Store, repo: string, patch: TaskPatch = {}): void => {
  const id = s.addTask('work', 'implement');
  if (!id.ok) throw id.error;
  const patched = patch.state === 'done' ? fakeDone(s, id.value, { repo, ...patch }) : s.updateTask(id.value, { repo, ...patch });
  if (!patched.ok) throw patched.error;
};

const named = (rows: Result<readonly { readonly repo: string }[], string>): readonly string[] => {
  if (!rows.ok) throw new Error(rows.error);
  return rows.value.map((r) => r.repo);
};

const knows = (known: readonly string[], archived: readonly string[] = []): Known => ({ known, archived });

describe('reposSummary', () => {
  it('lists a repo the daemon knew before this boot, with nothing counted', () => {
    const here = mkdtempSync(join(tmpdir(), 'briefy-known-'));
    const rows = reposSummary(store(), knows([here, join(tmpdir(), 'briefy-never-made'), '']));
    expect(named(rows)).toEqual([here]);
    if (!rows.ok) return;
    expect([rows.value[0]?.attached, rows.value[0]?.tasks]).toEqual([false, 0]);
  });

  // The defect: `reposSummary` made a row out of every repo a task in the store named, so three folders the
  // owner had deleted were three sidebar rows saying `missing` — and a click on one is the only thing a row
  // promises you can do. Dropping it from the config was never enough; the task row alone brought it back.
  it('is not a row for a folder that is gone, however many tasks ran there', () => {
    const s = store();
    const gone = join(tmpdir(), 'briefy-gone-f2');
    taskIn(s, gone);
    taskIn(s, gone);
    expect(named(reposSummary(s, knows([gone])))).toEqual([]);
    expect(named(reposSummary(s, knows([])))).toEqual([]);
  });

  it('is a row again when the folder comes back, with no action taken', () => {
    const s = store();
    const back = join(mkdtempSync(join(tmpdir(), 'briefy-back-')), 'project');
    taskIn(s, back);
    expect(named(reposSummary(s, knows([back])))).toEqual([]);
    mkdirSync(back);
    expect(named(reposSummary(s, knows([back])))).toEqual([back]);
    rmSync(back, { recursive: true });
  });

  it('says whether an attached repo has an origin, and leaves the others unread', async () => {
    const made = (): string => {
      const at = mkdtempSync(join(tmpdir(), 'briefy-origin-'));
      execFileSync('git', ['init', '-q', at]);
      return at;
    };
    const local = made(), published = made(), other = made();
    for (const at of [published, other]) execFileSync('git', ['-C', at, 'remote', 'add', 'origin', 'https://github.com/o/r.git']);
    const rows = await withOrigin(reposSummary(store(), { ...knows([local, published, other]), attached: [local, published] }));
    if (!rows.ok) throw new Error(rows.error);
    expect(Object.fromEntries(rows.value.map((r) => [r.repo, r.origin]))).toEqual({ [local]: false, [published]: true, [other]: undefined });
  });

  it('asks git for the origin once, and again only when the repo’s config has changed', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'briefy-origin-once-'));
    execFileSync('git', ['init', '-q', repo]);
    const s = store();
    const asked = (): number => vi.mocked(daemonGit).mock.calls.filter(([at, args]) => at === repo && args.join(' ') === 'remote').length;
    const origin = async (): Promise<boolean | undefined> => {
      const rows = await withOrigin(reposSummary(s, { ...knows([repo]), attached: [repo] }));
      if (!rows.ok) throw new Error(rows.error);
      return rows.value[0]?.origin;
    };
    expect([await origin(), await origin(), await origin(), asked()]).toEqual([false, false, false, 1]);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']);
    expect([await origin(), await origin(), asked()]).toEqual([true, true, 2]);
    // A read git refused is no answer: the row says nothing, and the next one asks again.
    execFileSync('git', ['-C', repo, 'remote', 'remove', 'origin']);
    vi.mocked(daemonGit).mockResolvedValueOnce(err(new Error('git was not there')));
    expect([await origin(), await origin(), asked()]).toEqual([undefined, false, 4]);
  });

  // §4b: the row's second line says which of the three the folder is. It used to say `no git` to all of them,
  // including a repo briefy had just made.
  it('says what git makes of each folder, in its own words, and where the folder is', () => {
    const bare = mkdtempSync(join(tmpdir(), 'briefy-bare-'));
    const unborn = mkdtempSync(join(tmpdir(), 'briefy-unborn-'));
    execFileSync('git', ['init', '-q', unborn]);
    const rows = reposSummary(store(), knows([bare, unborn]), '/Users/dev');
    if (!rows.ok) throw new Error(rows.error);
    const said = Object.fromEntries(rows.value.map((r) => [r.repo, r.git]));
    expect(said[bare]).toBe('none');
    // `git init` names a branch from its first second, so the branch alone cannot say "no commits yet".
    expect(said[unborn]).toBe('unborn');
    expect(rows.value.find((r) => r.repo === unborn)?.branch).not.toBe('');
    // The parent is on every row; the sidebar decides which rows show it (§P4).
    expect(rows.value[0]?.parent).not.toBe('');
  });

  it('shortens a folder under the developer’s home to a tilde', () => {
    const home = mkdtempSync(join(tmpdir(), 'briefy-home-'));
    const inside = join(home, 'Desktop', 'f2');
    mkdirSync(inside, { recursive: true });
    const rows = reposSummary(store(), knows([inside]), home);
    if (!rows.ok) throw new Error(rows.error);
    expect(rows.value[0]?.parent).toBe('~/Desktop');
    rmSync(home, { recursive: true });
  });

  // g51 step 4b: `repos.list` read every whole task row to count them, and at 10,000 rows under eight drivers that
  // scan was one of the reads holding the daemon's loop. The columns come from the store's counts now.
  it('counts each column without reading a single task row', () => {
    const s = store();
    let reads = 0;
    const counted: Store = { ...s, tasks: () => ((reads += 1), s.tasks()) };
    const here = mkdtempSync(join(tmpdir(), 'briefy-counted-'));
    for (const state of ['queued', 'queued', 'running', 'failed', 'done', 'merged']) taskIn(s, here, { state });
    taskIn(s, here, { state: 'done', reviewOf: '1' });
    const rows = reposSummary(counted, knows([here]));
    if (!rows.ok) throw new Error(rows.error);
    expect(rows.value[0]?.counts).toEqual({ inbox: 2, running: 1, 'needs you': 0, ready: 1, done: 2, failed: 1 });
    expect(reads).toBe(0);
    rmSync(here, { recursive: true });
  });
});

describe('goneSummary', () => {
  it('is where a gone repo went: its name, where it was, and what it still holds', () => {
    const s = store();
    const gone = join('/Users/dev', 'Desktop', 'f2');
    taskIn(s, gone);
    taskIn(s, gone);
    taskIn(s, gone);
    const rows = goneSummary(s, knows([gone]), '/Users/dev');
    if (!rows.ok) throw new Error(rows.error);
    expect(rows.value).toEqual([{ repo: gone, name: 'f2', parent: '~/Desktop', tasks: 3, aside: null }]);
  });

  // A set-aside (`renew.ts`) is listed here too — the earlier project at a path that holds a new one — under its
  // project's name and the day it lasted until, never its key (Part G, 2026-09-15).
  it('lists a set-aside under its project\'s name, with what it still holds and when it lasted until', () => {
    const s = store();
    const key = '/Users/dev/Desktop/f_0@3fa85f64';
    taskIn(s, key);
    expect(s.insertMemory({ text: 'a vanilla-JS todo app', kind: 'project', repo: key }).ok).toBe(true);
    expect(s.setMark({ repo: key, id: '3fa85f64-aaaa', roots: [] }, Date.UTC(2026, 8, 15)).ok).toBe(true);
    const rows = goneSummary(s, { known: [], archived: [] }, '/Users/dev');
    if (!rows.ok) throw new Error(rows.error);
    expect(rows.value).toHaveLength(1);
    expect(rows.value[0]).toMatchObject({ repo: key, name: 'f_0', parent: '~/Desktop', tasks: 1 });
    expect(rows.value[0]?.aside).toMatchObject({ facts: 1 });
    expect(rows.value[0]?.aside?.label).toMatch(/^f_0 \(until \d+ \w+\)$/u);
  });

  // `@` is in real paths — an npm scope's folder, `site@2024` — and every one of them was read as a set-aside:
  // named after the folder above the `@`, its rows an "earlier project", and `/repo archive tools` answering "no
  // repo named tools" while the sidebar said tools (R20 review, M10). A key is a set-aside only when its tail is
  // the id of the mark stored at that very key, which is how `previousKey` makes one and no folder can.
  it('reads a repo whose path has an @ in it as the folder it is, not as a set-aside', () => {
    const s = store();
    const scoped = '/Users/dev/code/@acme/tools';
    const dated = '/Users/dev/code/site@2024';
    taskIn(s, scoped);
    taskIn(s, dated);
    expect(s.setMark({ repo: scoped, id: 'c0ffee00-aaaa', roots: [] }, Date.UTC(2026, 8, 15)).ok).toBe(true);
    const rows = knownSummary(s, { known: [], archived: [] }, '/Users/dev');
    if (!rows.ok) throw new Error(rows.error);
    expect(rows.value.map((r) => [r.name, r.parent, r.aside])).toEqual([
      ['site@2024', '~/code', null],
      ['tools', '~/code/@acme', null],
    ]);
  });

  it('tells two gone repos of the same name apart by their paths', () => {
    const s = store();
    const desktop = '/Users/dev/Desktop/f2';
    const documents = '/Users/dev/Documents/f2';
    taskIn(s, desktop);
    taskIn(s, documents);
    const rows = goneSummary(s, knows([desktop, documents]), '/Users/dev');
    if (!rows.ok) throw new Error(rows.error);
    expect(rows.value.map((g) => g.parent)).toEqual(['~/Desktop', '~/Documents']);
  });
});

describe('createElsewhere', () => {
  /** The config the daemon holds live, as `boot.ts` holds it: a patch merges, and a reader sees what was saved. */
  const held = (config: Config): { readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void> } => {
    let now = config;
    return { config: () => now, save: (patch) => { now = { ...now, ...patch }; return Promise.resolve(); } };
  };

  it('archives a repo by dropping the config entry and keeping its tasks — and touches no disk', async () => {
    const s = store();
    const gone = '/Users/dev/Desktop/f2';
    taskIn(s, gone);
    const c = held({ ...DEFAULT_CONFIG, repos: [gone] });
    const elsewhere = createElsewhere({ store: s, ...c });
    expect(named(elsewhere.gone())).toEqual([gone]);
    await elsewhere.archive(gone);
    // The config after: the entry is gone and the path is on the archived list, which is what stops a task row
    // from making it a repo again.
    expect([c.config().repos, c.config().archived]).toEqual([[], [gone]]);
    // …and it is in neither answer any more, while the task itself is exactly where it was.
    expect(named(elsewhere.gone())).toEqual([]);
    expect(named(reposSummary(s, { known: c.config().repos, archived: c.config().archived }))).toEqual([]);
    const tasks = s.tasks();
    expect(tasks.ok && tasks.value.map((t) => t.repo)).toEqual([gone]);
  });

  // `^Z` (E7). Archiving wrote two fields of one file; restoring writes them the other way round, and the row is
  // back in the same answer it left — nothing else moved in between.
  it('puts an archived repo back, exactly where it was', async () => {
    const s = store();
    const here = mkdtempSync(join(tmpdir(), 'briefy-back-row-'));
    const c = held({ ...DEFAULT_CONFIG, repos: [here] });
    const elsewhere = createElsewhere({ store: s, ...c });
    await elsewhere.archive(here);
    expect(named(reposSummary(s, { known: c.config().repos, archived: c.config().archived }))).toEqual([]);
    await elsewhere.restore(here);
    expect([c.config().repos, c.config().archived]).toEqual([[here], []]);
    expect(named(reposSummary(s, { known: c.config().repos, archived: c.config().archived }))).toEqual([here]);
    rmSync(here, { recursive: true });
  });

  // Task row 99: the owner's growth notes sat in a folder with no git, which no config remembered.
  it('names the folders chatted in, newest first, with no git or none, but not one archived or gone', () => {
    const s = store();
    const folder = (n: string): string => mkdtempSync(join(tmpdir(), `briefy-chatted-${n}-`));
    const [cv, linkedin, left] = [folder('cv'), folder('linkedin'), folder('left')];
    let seq = 0;
    const said = (repo: string, kind: 'chat' | 'event' = 'chat'): void => {
      seq += 1;
      const r = s.appendEvent({ type: 'turn.started', turnId: 't1', kind, input: 'hi', seq, at: seq, repo });
      if (!r.ok) throw r.error;
    };
    said(linkedin);
    said(left);
    said('/nowhere/gone');
    said(cv);
    said(linkedin, 'event');
    const elsewhere = createElsewhere({ store: s, ...held({ ...DEFAULT_CONFIG, archived: [left] }) });
    expect(elsewhere.chatted()).toEqual([cv, linkedin]);
  });
});

// Leaving a project is not about whether the folder survived, so the list both words read is both halves at
// once — with the two facts that decide what may happen to a row (E7).
describe('knownSummary', () => {
  it('carries every repo, gone or not, and says which are which', () => {
    const s = store();
    const here = mkdtempSync(join(tmpdir(), 'briefy-known-both-'));
    const gone = join(tmpdir(), 'briefy-known-never-made');
    taskIn(s, gone);
    const rows = knownSummary(s, knows([here, gone]), '/Users/dev');
    if (!rows.ok) throw new Error(rows.error);
    expect(rows.value.map((r) => [r.repo, r.gone])).toEqual(expect.arrayContaining([[here, false], [gone, true]]));
    rmSync(here, { recursive: true });
  });

  it('counts the tasks that still hold a worker, and only those', () => {
    const s = store();
    const here = mkdtempSync(join(tmpdir(), 'briefy-known-live-'));
    for (const state of ['running', 'done', 'merged']) taskIn(s, here, { state });
    const rows = knownSummary(s, knows([here]));
    if (!rows.ok) throw new Error(rows.error);
    expect([rows.value[0]?.live, rows.value[0]?.tasks]).toEqual([1, 3]);
    rmSync(here, { recursive: true });
  });

  it('counts no worker in a gone folder nothing is attached to, so its kept work can be archived', () => {
    const s = store();
    const gone = join(tmpdir(), 'briefy-known-unplugged');
    taskIn(s, gone, { state: 'running' });
    const live = (attached: readonly string[]): readonly number[] => {
      const rows = knownSummary(s, { ...knows([gone]), attached });
      if (!rows.ok) throw new Error(rows.error);
      return rows.value.map((r) => r.live);
    };
    expect([live([]), live([gone])]).toEqual([[0], [1]]);
  });
});
