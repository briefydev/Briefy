// A repo that is gone takes its work with it (tasks 2026-09-17 rows 3 and 13).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { addAtCut, recordAtCut } from '../workers/ignored-aside.js';
import { previousKey, underHome } from '../core/repo.js';
import { openStore, taskIn, type Store } from '../memory/store.js';
import { forRepo } from '../memory/store-repo.js';
import { createAsker } from './ask.js';
import { keepAwake } from './awake.js';
import { saySwept, sweepGone, sweptLine } from './gone.js';
import { askLeft } from './gone-left.js';
import { afterRestart } from './restart.js';
import { fakeDone } from './completion-fixture.js';
import { filedTask, recording } from './fixture.js';
import { gitIn } from '../workers/fixture.js';

const HERE = '/repos/here';
const GONE = '/repos/gone';
const OPEN = 0o755;

const setUp = (): { store: Store; goal: string; ids: string[] } => {
  const opened = openStore(':memory:');
  if (!opened.ok) throw opened.error;
  const store = opened.value;
  const g = store.addGoal('finish the app');
  if (!g.ok) throw g.error;
  store.updateGoal(g.value, { state: 'running', repo: GONE });
  const ids = ['queued on gone', 'running here', 'done on gone'].map((brief) => {
    const t = store.addTask(brief, 'implement');
    if (!t.ok) throw t.error;
    return t.value;
  });
  store.updateTask(ids[0] ?? '', { state: 'queued', repo: GONE, goalId: g.value });
  store.updateTask(ids[1] ?? '', { state: 'running', repo: HERE });
  expect(fakeDone(store, ids[2] ?? '', { repo: GONE }).ok).toBe(true);
  return { store, goal: g.value, ids };
};

/** A bus, what it said — each drop and failure by its id — and what the sweep saved to the config. */
type Heard = { readonly bus: ReturnType<typeof createBus>; readonly said: string[]; readonly saved: () => readonly string[] | null; readonly save: (patch: { readonly repos: readonly string[] }) => Promise<void> };
const heard = (): Heard => {
  const bus = createBus();
  const said: string[] = [];
  let saved: readonly string[] | null = null;
  bus.subscribe((e) => said.push(e.type === 'goal.dropped' ? `goal.dropped:${e.goalId}` : e.type === 'task.failed' ? `task.failed:${e.taskId}` : e.type));
  return { bus, said, saved: () => saved, save: (patch) => { saved = patch.repos; return Promise.resolve(); } };
};

/** The config's two lists: the repos Briefy knows, and the ones you took out of it. */
const lists = (repos: string[], archived: string[] = []) => () => ({ repos, archived });

const rowsIn = (store: Store): string => JSON.stringify([store.goals(), store.tasks()]);

/** The boot's sweep with only `there` on this disk; what it answered, what it said, and the rows it left. */
const bootedWith = async (store: Store, there: readonly string[], config: ReturnType<typeof lists>) => {
  const h = heard();
  const swept = await sweepGone({ store, bus: h.bus, config, save: h.save, exists: (p) => there.includes(p) });
  return { swept, said: h.said, saved: h.saved(), rows: rowsIn(store) };
};

// A folder missing at boot may be renamed, on a drive not mounted yet, or refused a look: none of it is the end of
// its work, and the boot ended it all — goals dropped, tasks failed, `^Z` and the folder's return bringing back dead rows.
describe('work of a folder that is not here right now', () => {
  it('stays as it was, listed, with nothing said of it on the bus', async () => {
    const { store, goal, ids } = setUp();
    const before = rowsIn(store);
    const b = await bootedWith(store, [HERE, '/repos'], lists([HERE, GONE]));
    expect(b.rows).toBe(before);
    expect([b.said, b.saved, b.swept.goals, b.swept.tasks, b.swept.repos]).toEqual([[], null, [], [], []]);
    expect(b.swept.away).toEqual([{ repo: GONE, goals: [goal], tasks: [ids[0]], aside: false }]);
    expect(sweptLine(b.swept)).toBeNull();
  });

  it('stays under a key Briefy set the rows aside at, even one hidden from /repo', async () => {
    const { store, goal, ids } = setUp();
    const aside = previousKey(GONE, 'a1b2c3d4e5');
    expect(store.rekeyRepo(GONE, aside).ok).toBe(true);
    store.setMark({ repo: aside, id: 'a1b2c3d4e5', roots: [] }, 1);
    const before = rowsIn(store);
    const b = await bootedWith(store, [HERE, GONE, '/repos'], lists([HERE, GONE], [aside]));
    expect([b.rows, b.said, b.saved]).toEqual([before, [], null]);
    expect(b.swept.away).toEqual([{ repo: aside, goals: [goal], tasks: [ids[0]], aside: true }]);
  });

  it('is read one folder at a time: a goal with a task in another repo keeps both, each under its own', async () => {
    const { store, goal, ids } = setUp();
    const other = filedTask({ store }, 'in a second repo', { repo: '/usb/lib', goalId: goal, state: 'paused', summary: 'paused by you' });
    const before = rowsIn(store);
    const b = await bootedWith(store, [HERE], lists([HERE, '/usb/lib', GONE]));
    expect([b.rows, b.saved]).toEqual([before, null]);
    expect(b.swept.away.map((a) => [a.repo, a.goals, a.tasks])).toEqual([[GONE, [goal], [ids[0]]], ['/usb/lib', [], [other]]]);
  });

  it('is told apart from a folder that is there and cannot be read, and from a link whose place is back', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gone-'));
    const [shut, disk, link] = [join(home, 'shut'), join(home, 'disk'), join(home, 'link')];
    mkdirSync(shut);
    onTestFinished(() => { chmodSync(shut, OPEN); });
    symlinkSync(disk, link);
    const { store } = setUp();
    for (const repo of [shut, link]) filedTask({ store }, 'work', { repo, state: 'queued' });
    const away = async (): Promise<readonly string[]> => (await sweepGone({ store, bus: createBus(), config: lists([HERE]), save: () => Promise.resolve() })).away.map((a) => a.repo);
    chmodSync(shut, 0);
    const before = rowsIn(store);
    expect(new Set(await away())).toEqual(new Set([GONE, link, HERE]));
    mkdirSync(disk);
    expect(new Set(await away())).toEqual(new Set([GONE, HERE]));
    expect(rowsIn(store)).toBe(before);
  });

  it('carries on at the attach once the folder is back: its slot wait is queued again, its cut run paused with its way on', async () => {
    const { store } = setUp();
    const waits = filedTask({ store }, 'waits for a slot', { repo: GONE, state: 'queued', base: 'abc' });
    const cut = filedTask({ store }, 'was running', { repo: GONE, state: 'running' });
    await bootedWith(store, [HERE], lists([GONE]));
    const { bus } = recording(store);
    const found = afterRestart(forRepo(store, GONE), bus, GONE, undefined);
    expect([found.queued.map((r) => r.id), found.cut]).toEqual([[waits], [cut]]);
    expect(taskIn(store, cut)?.summary).toContain(`/resume ${cut}`);
  });

  it('is off the list only where the folder was deleted with no work left, never on a drive that is not mounted', async () => {
    const b = await bootedWith(setUp().store, [HERE, '/repos'], lists([HERE, GONE, '/repos/old', '/Volumes/usb/app']));
    expect([b.saved, b.swept.repos]).toEqual([[HERE, GONE, '/Volumes/usb/app'], ['/repos/old']]);
  });

  it('is said once, in plain words with the way on, until the folder is back; a set-aside is not said again', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gone-'));
    const { bus, seen } = recording();
    const logged: string[] = [];
    const app = { repo: '/repos/app', goals: ['g1'], tasks: ['1', '2'], aside: false };
    const boot = (...away: Parameters<typeof saySwept>[0]['away'][number][]): Promise<void> => saySwept({ home, bus, log: (line) => logged.push(line), line: null, away });
    await boot(app, { ...app, repo: '/repos/old@a1b2c3d4', aside: true });
    await boot(app);
    expect(logged).toEqual([
      'app is not on this machine right now (/repos/app), so its open work waits, untouched: 2 tasks and 1 piece of planned work. Put the folder back, or find where it moved to, and open briefy in it: the work carries on from there. If you removed it on purpose, /repo archive app — the next start of Briefy then ends that work',
    ]);
    expect(seen.map((e) => e.type === 'task.alert' && e.detail)).toEqual(logged);
    await boot();
    expect(readdirSync(home)).toEqual([]);
    await boot(app);
    expect(logged).toHaveLength(2);
  });
});

describe('sweepGone', () => {
  it('drops open goals and fails open tasks of a gone folder you took out of Briefy, says so on the bus, and forgets the repo', async () => {
    const { store, goal, ids } = setUp();
    const { bus, said, saved, save } = heard();
    const swept = await sweepGone({ store, bus, config: lists([HERE, GONE, '/tmp/scratch-that-went'], [GONE]), save, exists: (p) => [HERE, '/tmp'].includes(p) });
    expect(swept).toEqual({ repos: [GONE, '/tmp/scratch-that-went'], goals: [goal], tasks: [ids[0]], checkouts: [], waiters: [], away: [], left: [] });
    expect(said).toEqual([`goal.dropped:${goal}`, `task.failed:${ids[0] ?? ''}`]);
    expect(saved()).toEqual([HERE]);
    const goals = store.goals();
    expect(goals.ok && goals.value[0]?.state).toBe('dropped');
    const rows = store.tasks();
    expect(rows.ok && rows.value.map((r) => r.state)).toEqual(['failed', 'running', 'done']);
    expect(rows.ok && rows.value[0]?.summary).toBe(`failed at boot — its repo folder is gone from this machine (${GONE})`);
    expect(sweptLine(swept)).toBe(`boot: dropped 1 goal (${goal}) · failed 1 task (#${ids[0] ?? ''}) · forgot 2 repos (${GONE}, /tmp/scratch-that-went) — its repo folder is gone from this machine`);
  });

  it('retires a repo of Briefy\'s own the same way — off the list, its open task failed with the reason given, the folder still there (T35)', async () => {
    const { store, ids } = setUp();
    const { bus, said, saved, save } = heard();
    const why = 'Briefy writes its own site modules now';
    const swept = await sweepGone({ store, bus, config: lists([HERE, GONE]), save, exists: () => true, retired: { path: GONE, why } });
    expect(swept.repos).toEqual([GONE]);
    expect(swept.tasks).toEqual([ids[0]]);
    expect(said).toContain(`task.failed:${ids[0] ?? ''}`);
    expect(saved()).toEqual([HERE]);
    const rows = store.tasks();
    expect(rows.ok && rows.value[0]?.summary).toBe(`failed at boot — ${why} (${GONE})`);
    expect(sweptLine(swept, GONE)).toContain(`forgot 1 repo (${GONE}) — ${GONE} is Briefy's notebook now`);
  });

  it('touches nothing when every folder is there, and saves nothing', async () => {
    const { store } = setUp();
    let saves = 0;
    const swept = await sweepGone({ store, bus: createBus(), config: lists([HERE, GONE]), save: () => { saves += 1; return Promise.resolve(); }, exists: () => true });
    expect(swept).toEqual({ repos: [], goals: [], tasks: [], checkouts: [], waiters: [], away: [], left: [] });
    expect(saves).toBe(0);
    expect(sweptLine(swept)).toBeNull();
  });

  it('says the tasks it let go that waited on a task you removed, without a gone folder as their reason', () => {
    expect(sweptLine({ repos: [], goals: [], tasks: [], checkouts: [], waiters: ['7', '8'], away: [], left: [] })).toBe('boot: let go 2 tasks (#7, #8) waiting on a task you removed');
  });

  // The machine was held awake for `g3` on every boot since the folder went (row 3): after the sweep, nothing is running.
  it('lets the machine sleep: no running goal is left for the power assertion to hold for', async () => {
    const { store } = setUp();
    const bus = createBus();
    await sweepGone({ store, bus, config: lists([], [GONE]), save: () => Promise.resolve(), exists: (p) => p === HERE });
    let held = 0;
    const awake = keepAwake({ bus, store, hold: () => { held += 1; return () => undefined; } });
    expect(held).toBe(0);
    expect(awake.holding()).toBe(false);
    awake.stop();
  });

  it('holds the machine for no goal whose folder is missing, until something of it moves', async () => {
    const { store, goal } = setUp();
    const b = await bootedWith(store, [HERE], lists([GONE]));
    const { bus } = recording();
    const awake = keepAwake({ bus, store, away: new Set(b.swept.away.flatMap((a) => a.goals)), hold: () => () => undefined });
    expect(awake.holding()).toBe(false);
    bus.emit({ type: 'goal.resumed', goalId: goal });
    expect(awake.holding()).toBe(true);
    awake.stop();
  });
});

// Row 14: three checkouts of a deleted repo sat under `worktrees/` a week after it went.
/** A checkout under Briefy's worktrees whose `.git` names the repo it was cut from. */
const checkout = (worktrees: string, at: string, repo: string | null): void => {
  mkdirSync(join(worktrees, at), { recursive: true });
  writeFileSync(join(worktrees, at, '.git'), repo === null ? 'not a pointer\n' : `gitdir: ${repo}/.git/worktrees/${basename(at)}\n`);
};

describe('the checkouts of a repo that is gone', () => {
  /** The boot's sweep over these checkouts, with the rows `store` holds. */
  const booted = (store: Parameters<typeof sweepGone>[0]['store'], worktrees: string): ReturnType<typeof sweepGone> => {
    const h = heard();
    return sweepGone({ store, bus: h.bus, config: lists([]), save: h.save, worktrees });
  };

  it('are removed at boot with their root; a live repo’s, one that names no repo, and one on an unmounted drive stay', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gone-'));
    const live = join(home, 'live-repo');
    mkdirSync(live);
    const worktrees = join(home, 'worktrees');
    checkout(worktrees, 'ni-790b9b/briefy/slot-1', join(home, 'deleted'));
    checkout(worktrees, 'ni-790b9b/feat/deep/branch', join(home, 'deleted'));
    checkout(worktrees, 'live-1a2b3c/briefy/slot-1', live);
    checkout(worktrees, 'odd-000000/briefy/slot-1', null);
    // On a drive that is not mounted: the repo and its parent both absent — out of reach, not deleted.
    checkout(worktrees, 'usb-4d5e6f/briefy/slot-1', '/Volumes/not-mounted-here/usb');
    const swept = await booted(setUp().store, worktrees);
    expect(swept.checkouts).toEqual(['ni-790b9b']);
    expect(readdirSync(worktrees).sort()).toEqual(['live-1a2b3c', 'odd-000000', 'usb-4d5e6f']);
    expect(sweptLine(swept)).toContain('removed the checkouts of 1 repo (ni-790b9b)');
  });

  // Its repo is gone, so what the checkout ignores is read off its own `.gitignore`: a film a task made outlives it. An
  // install beside the lockfile the checkout holds is made again from it, and goes with the root.
  it('keep aside what git ignores that a task made there before their root goes', async () => {
    const worktrees = join(mkdtempSync(join(tmpdir(), 'gone-film-')), 'worktrees');
    const at = join(worktrees, 'film-790b9b', 'feat', 'deleted-repo-film');
    checkout(worktrees, 'film-790b9b/feat/deleted-repo-film', join(dirname(worktrees), 'deleted'));
    writeFileSync(join(at, '.gitignore'), 'out/\nnode_modules/\n.env\n');
    writeFileSync(join(at, 'package-lock.json'), '{}\n');
    mkdirSync(join(at, 'out'));
    writeFileSync(join(at, 'out', 'demo.mp4'), Buffer.alloc(2048));
    mkdirSync(join(at, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(at, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
    // With nothing tracked in the empty store, every source folder is untracked: what git ignores in one is kept too.
    mkdirSync(join(at, 'packages', 'api'), { recursive: true });
    writeFileSync(join(at, 'packages', 'api', 'index.ts'), 'export {};\n');
    writeFileSync(join(at, 'packages', 'api', '.env'), 'MADE=by the task\n');
    expect((await booted(setUp().store, worktrees)).checkouts).toEqual(['film-790b9b']);
    const [folder = ''] = readdirSync(paths.setAside).filter((f) => f.startsWith('deleted-repo-film-'));
    const kept = join(paths.setAside, folder);
    expect({ gone: !existsSync(at), kept: readdirSync(kept).toSorted(), film: readdirSync(join(kept, 'out')), api: readdirSync(join(kept, 'packages', 'api')), env: readFileSync(join(kept, 'packages', 'api', '.env'), 'utf8') })
      .toEqual({ gone: true, kept: ['out', 'packages'], film: ['demo.mp4'], api: ['.env'], env: 'MADE=by the task\n' });
  });

  // Its repo's own exclude list went with the repo: the checkout's record of its cut has it.
  it('keep aside what only the repo’s own exclude list ignored, and a repo of its own the task made', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gone-excluded-')), worktrees = join(home, 'worktrees');
    const at = join(worktrees, 'notes-790b9b', 'feat', 'excluded'), repo = join(home, 'deleted');
    mkdirSync(at, { recursive: true });
    gitIn(at, ['init', '-q']);
    mkdirSync(join(at, '.git', 'info'), { recursive: true });
    writeFileSync(join(at, '.git', 'info', 'exclude'), 'private.txt\n');
    await recordAtCut(at);
    rmSync(join(at, '.git'), { recursive: true });
    checkout(worktrees, 'notes-790b9b/feat/excluded', repo);
    writeFileSync(join(at, 'private.txt'), 'by the task\n');
    writeFileSync(join(at, 'index.ts'), 'export {};\n');
    mkdirSync(join(at, 'lib'));
    gitIn(join(at, 'lib'), ['init', '-q']);
    writeFileSync(join(at, 'lib', 'a.ts'), 'export {};\n');
    expect((await booted(setUp().store, worktrees)).checkouts).toEqual(['notes-790b9b']);
    const [folder = ''] = readdirSync(paths.setAside).filter((f) => f.startsWith('excluded-'));
    expect({ kept: readdirSync(join(paths.setAside, folder)).toSorted(), lib: readdirSync(join(paths.setAside, folder, 'lib')).toSorted() }).toEqual({ kept: ['lib', 'private.txt'], lib: ['.git', 'a.ts'] });
  });

  // A removal stopped partway — the daemon quit during a long `git worktree remove` — can take a checkout's `.git` and
  // leave its install of thousands of folders. Briefy's record of its cut still names it a checkout, so its root goes:
  // an empty record too, written where what it ignored could not be listed at the cut.
  it.each([
    ['its install there from the cut', (half: string) => addAtCut(half, ['node_modules/'])],
    ['what it ignored unlisted at the cut', recordAtCut],
  ])('remove a root holding a checkout whose removal stopped partway, %s', async (_, cut) => {
    const worktrees = join(mkdtempSync(join(tmpdir(), 'gone-half-')), 'worktrees');
    checkout(worktrees, 'half-790b9b/briefy/slot-1', join(dirname(worktrees), 'deleted'));
    const half = join(worktrees, 'half-790b9b', 'briefy', 'slot-2');
    for (let n = 0; n <= 10_000; n += 1) mkdirSync(join(half, 'node_modules', `pkg-${String(n)}`), { recursive: true });
    writeFileSync(join(half, '.gitignore'), 'node_modules/\n');
    await cut(half);
    expect((await booted(setUp().store, worktrees)).checkouts).toEqual(['half-790b9b']);
    expect(existsSync(join(worktrees, 'half-790b9b'))).toBe(false);
  });

  // A renamed repo reads as a deleted one — its folder is gone, the folder it lived in is not — and so does one in
  // the Trash, or one the daemon is refused a look at. A task stopped with edits nobody committed keeps its row
  // pointing at its checkout, and the boot took that checkout with the rest, before any attach could find the repo
  // by its id (tasks 2026-09-25 row 7).
  it('stay while a task or goal row still points into their root, whatever the disk says of the repo', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gone-'));
    const worktrees = join(home, 'worktrees');
    const renamed = join(home, 'app');
    checkout(worktrees, 'app-1a2b3c/feat/x', renamed);
    checkout(worktrees, 'app-1a2b3c/briefy/slot-1', renamed);
    writeFileSync(join(worktrees, 'app-1a2b3c/feat/x/draft.txt'), 'unfinished');
    checkout(worktrees, 'site-4d5e6f/feat/goal', join(home, 'site'));
    const { store, goal, ids } = setUp();
    store.updateTask(ids[0] ?? '', { worktree: join(worktrees, 'app-1a2b3c', 'feat', 'x'), branch: 'feat/x' });
    store.updateGoal(goal, { worktree: join(worktrees, 'site-4d5e6f', 'feat', 'goal'), branch: 'feat/goal' });
    expect((await booted(store, worktrees)).checkouts).toEqual([]);
    expect(readdirSync(worktrees).sort()).toEqual(['app-1a2b3c', 'site-4d5e6f']);
    expect(readFileSync(join(worktrees, 'app-1a2b3c/feat/x/draft.txt'), 'utf8')).toBe('unfinished');
  });
});

// The boot ended the work of a folder you left and deleted, and what Briefy keeps of it under its own home was never
// said: the checkouts its rows still name and its goals' folders. No sweep reaches them — nothing attaches there —
// and they may be the only copy of that work.
describe('what a folder that is gone left under Briefy’s home', () => {
  const WAIT = { timeout: 15_000 } as const;
  const ROOT = 'gone-1a2b3c';

  /** Briefy's two roots in a temp folder: a stopped task's checkout of GONE with a draft nobody committed, a room's
   *  beside it, and the files of GONE's goal. `boot` is the daemon's: the sweep, then what it says. */
  const leftBy = () => {
    const home = mkdtempSync(join(tmpdir(), 'gone-'));
    const [worktrees, goalFiles] = [join(home, 'worktrees'), join(home, 'goal-files')];
    const { store, goal, ids } = setUp();
    const at = (name: string): string => join(worktrees, ROOT, 'feat', name);
    const stopped = (name: string, room = ''): string => {
      checkout(worktrees, join(ROOT, 'feat', name), GONE);
      writeFileSync(join(at(name), 'draft.txt'), 'unfinished');
      return filedTask({ store }, `stopped in ${name}`, { repo: GONE, state: 'failed', worktree: at(name), branch: `feat/${name}`, room });
    };
    const [task, room] = [stopped('x'), stopped('room', 'session')];
    const files = join(goalFiles, goal);
    mkdirSync(files, { recursive: true });
    writeFileSync(join(files, 'frames.txt'), 'frames');
    const { bus, seen } = recording(store);
    const there = [HERE, '/repos'];
    const boot = async (archived: string[]) => {
      const asker = createAsker(bus);
      const logged: string[] = [];
      const swept = await sweepGone({ store, bus, config: lists([HERE, GONE], archived), save: () => Promise.resolve(), exists: (p) => there.includes(p), worktrees, goalFiles, asker });
      await saySwept({ home, bus, log: (line) => logged.push(line), line: null, away: swept.away, left: swept.left });
      const card = async () => {
        await vi.waitFor(() => { expect(asker.pending()).toHaveLength(1); }, WAIT);
        const one = asker.pending()[0];
        if (one === undefined) throw new Error('no card');
        return one;
      };
      return { asker, logged, swept, card };
    };
    const alerts = (kind: string): readonly string[] => seen.flatMap((e) => (e.type === 'task.alert' && e.kind === kind ? [e.detail] : []));
    /** What must outlive every answer but your own `delete`. */
    const onDisk = (): readonly unknown[] => [readFileSync(join(at('x'), 'draft.txt'), 'utf8'), readFileSync(join(at('room'), 'draft.txt'), 'utf8'), readFileSync(join(files, 'frames.txt'), 'utf8'), taskIn(store, task)?.worktree, taskIn(store, room)?.worktree];
    const KEPT = ['unfinished', 'unfinished', 'frames', at('x'), at('room')];
    return { home, worktrees, files, store, bus, goal, ids, at, task, room, stopped, boot, there, alerts, onDisk, KEPT };
  };

  it('is put to you on one keep/delete card with its size, deletes nothing unasked, and is not asked again once you keep it', async () => {
    const k = leftBy();
    const first = await k.boot([GONE]);
    const card = await first.card();
    expect(card.options).toEqual(['keep', 'delete']);
    expect(card.text.split('\n')).toEqual([
      '/repos/gone is not at its path any more, and you took it out of Briefy. Briefy still keeps 2 folders of its work under its own home. They may be the only copy of that work.',
      `files of goal ${k.goal} — 0.0 MB (${underHome(realpathSync(k.files), homedir())})`,
      `checkout of task #${k.task} — 0.0 MB (${underHome(realpathSync(k.at('x')), homedir())})`,
      'Keep or delete them?',
    ]);
    expect(card.consequences).toEqual({ keep: 'leaves these folders as they are; never asks about them again', delete: 'removes exactly these folders for good; nothing else is touched' });
    // Nobody answered: a card closed without your word deletes nothing, and the next boot asks the same card again.
    expect(first.asker.denyAll()).toBe(1);
    const again = await k.boot([GONE]);
    expect((await again.card()).questionId).toBe(card.questionId);
    expect(again.asker.answer(card.questionId, 'keep', 'owner')).toBe(true);
    // Kept: a later boot asks only about what is new.
    const later = k.stopped('y');
    const third = await (await k.boot([GONE])).card();
    expect(third.text).toContain(`checkout of task #${later} —`);
    expect(third.text).not.toContain(`#${k.task} `);
    expect(third.text).not.toContain('files of goal');
    expect(k.onDisk()).toEqual(k.KEPT);
    expect(k.alerts('reclaim')).toEqual([]);
  });

  it('deletes on your word exactly the folders the card named: a room’s checkout and every path outside Briefy’s own roots stay', async () => {
    const k = leftBy();
    const outside = join(k.home, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'mine.txt'), 'yours');
    const link = join(k.worktrees, ROOT, 'feat', 'link');
    symlinkSync(outside, link);
    // Rows of the gone folder naming what is not Briefy's to give back: a folder of yours, a link out of the roots, a
    // path that climbs out, the worktrees folder itself, and a root a room's checkout sits in.
    const strays = [outside, link, `${k.at('x')}/../../../../outside`, k.worktrees, join(k.worktrees, ROOT)];
    const stray = strays.map((worktree, i) => filedTask({ store: k.store }, `stray ${String(i)}`, { repo: GONE, state: 'failed', worktree }));
    const b = await k.boot([GONE]);
    const card = await b.card();
    for (const id of [...stray, k.room]) expect(card.text).not.toContain(`#${id} `);
    expect(card.text.split('\n')).toHaveLength(4);
    expect(b.asker.answer(card.questionId, 'delete', 'owner')).toBe(true);
    await vi.waitFor(() => { expect(taskIn(k.store, k.task)?.worktree).toBe(''); }, WAIT);
    expect([existsSync(k.at('x')), existsSync(k.files)]).toEqual([false, false]);
    expect([readFileSync(join(k.at('room'), 'draft.txt'), 'utf8'), taskIn(k.store, k.room)?.worktree]).toEqual(['unfinished', k.at('room')]);
    expect([readFileSync(join(outside, 'mine.txt'), 'utf8'), existsSync(link), readdirSync(k.worktrees)]).toEqual(['yours', true, [ROOT]]);
    expect(stray.map((id) => taskIn(k.store, id)?.worktree)).toEqual(strays);
    expect(k.alerts('reclaim')).toEqual([]);
  });

  it('is only said, once, and kept where the folder looks deleted but you never took it out of Briefy; an unplugged one is not said', async () => {
    const k = leftBy();
    k.store.updateGoal(k.goal, { state: 'dropped' });
    k.store.updateTask(k.ids[0] ?? '', { state: 'failed' });
    const first = await k.boot([]);
    expect(first.swept.left).toEqual([{ repo: GONE, sure: false, items: [{ key: `task:${k.task}`, kind: 'task', id: k.task, path: realpathSync(k.at('x')) }, { key: `files:${k.goal}`, kind: 'files', id: k.goal, path: realpathSync(k.files) }] }]);
    expect(first.logged).toEqual([
      'gone is no longer on this machine (/repos/gone), and Briefy still keeps 1 checkout and 1 goal folder of its finished work under its own home, untouched: they may be the only copy. If the folder only moved, open briefy in it where it is now. If you deleted it on purpose, /repo archive gone — the next start of Briefy then asks whether to keep or delete them',
    ]);
    expect(k.alerts('declared')).toEqual(first.logged);
    // Nobody is asked: asking about what it found settles at once, where a card would wait on an answer.
    await askLeft({ store: k.store, bus: k.bus, asker: first.asker, again: () => Promise.resolve(first.swept.left) }, first.swept.left);
    expect((await k.boot([])).logged).toEqual([]);
    // On a drive that is not mounted: the folder it lived in is absent too — out of reach, not deleted.
    k.there.pop();
    const unplugged = await k.boot([GONE]);
    expect([unplugged.swept.left, unplugged.logged]).toEqual([[], []]);
    expect([first.asker.pending(), unplugged.asker.pending()]).toEqual([[], []]);
    expect(k.onDisk()).toEqual(k.KEPT);
  });

  // A middle folder inside the roots swapped for a link: the same written path then resolves into another folder's
  // live checkout, still strictly inside the root, and a delete that followed the written path went through the link.
  it('deletes nothing through a link planted inside the roots: another folder’s live checkout stays, and the answer says it was kept', async () => {
    const k = leftBy();
    const under = join(k.worktrees, ROOT, 'mid');
    checkout(k.worktrees, join(ROOT, 'mid', 'task'), GONE);
    const mine = filedTask({ store: k.store }, 'stopped under mid', { repo: GONE, state: 'failed', worktree: join(under, 'task') });
    const live = join(k.worktrees, 'here-4d5e6f', 'feat');
    checkout(k.worktrees, join('here-4d5e6f', 'feat', 'task'), HERE);
    writeFileSync(join(live, 'task', 'work.txt'), 'live work');
    k.store.updateTask(k.ids[1] ?? '', { worktree: join(live, 'task') });
    const b = await k.boot([GONE]);
    const card = await b.card();
    expect(card.text).toContain(`checkout of task #${mine} —`);
    renameSync(under, join(k.home, 'moved'));
    symlinkSync(live, under);
    expect(b.asker.answer(card.questionId, 'delete', 'owner')).toBe(true);
    await vi.waitFor(() => { expect([taskIn(k.store, k.task)?.worktree, k.alerts('reclaim').length]).toEqual(['', 1]); }, WAIT);
    expect(k.alerts('reclaim')[0]).toContain(`checkout of task #${mine} was kept`);
    expect([readFileSync(join(live, 'task', 'work.txt'), 'utf8'), taskIn(k.store, mine)?.worktree, taskIn(k.store, k.ids[1] ?? '')?.worktree]).toEqual(['live work', join(under, 'task'), join(live, 'task')]);
    // And a later start lists nothing that resolves into a checkout another row still uses.
    expect((await k.boot([GONE])).swept.left).toEqual([]);
  });

  // What git ignores is in no branch, and its repo is gone: a film the task made went with the folder you deleted.
  it('keeps aside what git ignores that the task made as your delete removes its checkout, and names it in the task’s note', async () => {
    const k = leftBy();
    writeFileSync(join(k.at('x'), '.gitignore'), 'out/\n');
    mkdirSync(join(k.at('x'), 'out'));
    writeFileSync(join(k.at('x'), 'out', 'demo.mp4'), Buffer.alloc(2048));
    const b = await k.boot([GONE]);
    expect(b.asker.answer((await b.card()).questionId, 'delete', 'owner')).toBe(true);
    await vi.waitFor(() => { expect(taskIn(k.store, k.task)?.worktree).toBe(''); }, WAIT);
    const [line = ''] = k.alerts('kept');
    const folder = /^kept 1 file git ignores \(2 KB\) in (.+): out$/u.exec(line)?.[1] ?? '';
    expect([existsSync(k.at('x')), k.alerts('kept').length, readdirSync(join(folder, 'out'))]).toEqual([false, 1, ['demo.mp4']]);
  });

  it('deletes nothing when the folder is back before you answer', async () => {
    const k = leftBy();
    const b = await k.boot([GONE]);
    const card = await b.card();
    k.there.push(GONE);
    expect(b.asker.answer(card.questionId, 'delete', 'owner')).toBe(true);
    await vi.waitFor(() => { expect(k.alerts('reclaim')).toHaveLength(2); }, WAIT);
    expect(k.alerts('reclaim')[0]).toContain('was kept');
    expect(k.onDisk()).toEqual(k.KEPT);
  });
});
