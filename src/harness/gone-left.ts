// **What a folder that is gone left under Briefy's home is said, and only your answer deletes it** (2026-11-25). The
// boot ended the work of a folder you took out of Briefy and deleted, and the folder left the list — but the checkouts
// its rows still name stayed under `worktrees/` for good, and so did its goals' folders under `goal-files/`: the sweeps
// that give those back run per attached repo (`reclaim.ts`), nothing ever attaches to a folder that is gone, and
// `/repo remove` cannot name a folder you archived. Nothing said so — 541 MB on the owner's Mac — and a stopped task's
// checkout may be the only copy of its work.
//
// So the boot names them. Where the folder is gone **by your own word** (`gone.ts`: you left it, and it is deleted),
// on the keep/delete card finished work's checkouts already get (`reclaim.ts`): `keep` stays in the answered cards and
// is never asked again, `delete` removes exactly the folders the card named — each read again just before it goes, each
// strictly inside the root of Briefy's it belongs to. **A folder is the path the disk resolves**, on the card, in the
// compare with every other row's checkout and in the removal: a middle folder swapped for a link resolved into another
// folder's live checkout, still inside the root, and the written path would have deleted through it. Where it only **looks** deleted — renamed, moved, in the Trash: the disk
// cannot tell these apart — nothing is offered: it is said once and kept (`gone-away.ts`). A folder on a drive that is
// not mounted, one with open work, a set-aside's key and a room's checkout are none of them listed at all.
import { realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { EventBus } from '../core/events.js';
import { realDirIn, within } from '../core/files.js';
import { megabytes, plural } from '../core/words.js';
import { underHome } from '../core/repo.js';
import { toError, tryCatch, type Result } from '../core/result.js';
import type { Asker } from './ask.js';
import { taskRows, type Store } from '../memory/store.js';
import { awayWork, openGoals, openTasks, setAsideKey } from './gone-away.js';
import { deleted } from './gone-checkouts.js';
import { saidDelete, settledIds } from './reclaim.js';
import { bytesUnder } from './repo-holdings.js';
import { rowSaved } from './task-row.js';
import { goneWhole } from '../workers/gone-whole.js';
import { toTask } from '../workers/ignored-aside.js';

/** One folder Briefy keeps: a task's or a goal's checkout, or a goal's files, at the path the disk resolves. `key`
 *  names it on the card's id. */
type Left = { readonly key: string; readonly kind: 'task' | 'goal' | 'files'; readonly id: string; readonly path: string };
/** What one folder left. `sure`: gone by your own word, so deleting is offered; otherwise it is only said. */
export type LeftBy = { readonly repo: string; readonly sure: boolean; readonly items: readonly Left[] };

type LeftDeps = {
  readonly store: Pick<Store, 'tasks' | 'goals' | 'markOf'>;
  /** Briefy's own two roots (`paths.worktrees`, `paths.goalFiles`): nothing outside them is ever listed. */
  readonly roots: { readonly worktrees: string; readonly goalFiles: string };
  readonly exists: (path: string) => boolean;
  /** Whether the folder is gone by your word (`gone.ts whyOf`). */
  readonly sure: (repo: string) => boolean;
  /** Briefy's retired notebook, which is no folder of yours; '' for none. */
  readonly retired: string;
};

type Named = { readonly id: string; readonly repo: string | null; readonly worktree: string | null };
type Rows = { readonly tasks: readonly (Named & { readonly room: string })[]; readonly goals: readonly Named[]; readonly open: { readonly tasks: ReadonlySet<string>; readonly goals: ReadonlySet<string> } };

const checkouts = (rows: readonly Named[], kind: 'task' | 'goal'): readonly Left[] =>
  rows.flatMap((r) => (r.worktree === null || r.worktree === '' ? [] : [{ key: `${kind}:${r.id}`, kind, id: r.id, path: r.worktree }]));

/** The path the disk resolves `path` to where that is strictly inside `root`; '' for the root itself, a path that is
 *  not there, or a link out. */
const realIn = async (root: string, path: string): Promise<string> => {
  const [top, at] = await Promise.all([realDirIn(root, root), realDirIn(root, path)]);
  return at === top ? '' : at;
};

/** Where another row's checkout really is; as written where nothing is there to resolve. */
const realOf = async (path: string): Promise<string> => {
  const real = await tryCatch(() => realpath(path));
  return real.ok ? real.value : resolve(path);
};


/** What the ended rows of `repo` still name: their checkouts — never a room's, nor a folder that holds, is, or sits in
 *  some other row's checkout once both are resolved — and their goals' files. */
const itemsOf = async (d: LeftDeps, all: Rows, repo: string): Promise<readonly Left[]> => {
  const goals = all.goals.filter((g) => g.repo === repo && !all.open.goals.has(g.id));
  const mine = [...checkouts(all.tasks.filter((t) => t.repo === repo && t.room === '' && !all.open.tasks.has(t.id)), 'task'), ...checkouts(goals, 'goal')];
  const others = await Promise.all([...checkouts(all.tasks, 'task'), ...checkouts(all.goals, 'goal')].filter((c) => !mine.some((m) => m.key === c.key)).map((c) => realOf(c.path)));
  const files = goals.map((g): Left => ({ key: `files:${g.id}`, kind: 'files', id: g.id, path: join(d.roots.goalFiles, g.id) }));
  const real = await Promise.all([...mine, ...files].map(async (i) => ({ ...i, path: await realIn(i.kind === 'files' ? d.roots.goalFiles : d.roots.worktrees, i.path) })));
  return real.filter((i) => i.path !== '' && !others.some((o) => within(o, i.path) || within(i.path, o)));
};

/** Looks deleted (`gone-checkouts.ts deleted`), with no open work waiting for it, and neither Briefy's own notebook nor
 *  a set-aside's key, which is no folder. */
const looksGone = (d: LeftDeps, busy: ReadonlySet<string>, repo: string): boolean =>
  deleted(repo, d.exists) && repo !== d.retired && !busy.has(repo) && !setAsideKey(d.store, repo);

/** Every folder that looks deleted and what Briefy still keeps of it; none where it keeps nothing. */
export const leftBehind = async (d: LeftDeps): Promise<readonly LeftBy[]> => {
  const goals = d.store.goals();
  const open = { tasks: new Set(openTasks(d.store).map((t) => t.id)), goals: new Set(openGoals(d.store).map((g) => g.id)) };
  const all: Rows = { tasks: taskRows(d.store), goals: goals.ok ? goals.value : [], open };
  const busy = new Set(awayWork(d.store, d.exists).map((a) => a.repo));
  const repos = [...new Set([...all.tasks, ...all.goals].map((r) => r.repo ?? ''))].filter((repo) => looksGone(d, busy, repo));
  const each = await Promise.all(repos.map(async (repo) => ({ repo, sure: d.sure(repo), items: await itemsOf(d, all, repo) })));
  return each.filter((l) => l.items.length > 0);
};

type LeftAsk = {
  readonly store: Pick<Store, 'recent' | 'updateTask' | 'updateGoal'>;
  readonly bus: Pick<EventBus, 'emit'>;
  readonly asker: Pick<Asker, 'ask' | 'pending'>;
  /** What is left now: read again before anything is deleted, so a folder that came back keeps all of it. */
  readonly again: () => Promise<readonly LeftBy[]>;
};

const NAMED: Readonly<Record<Left['kind'], string>> = { task: 'checkout of task #', goal: 'checkout of goal ', files: 'files of goal ' };
const named = (i: Left): string => `${NAMED[i.kind]}${i.id}`;
const COSTS = { keep: 'leaves these folders as they are; never asks about them again', delete: 'removes exactly these folders for good; nothing else is touched' };

const say = (o: Pick<LeftAsk, 'bus'>, detail: string): void => {
  o.bus.emit({ type: 'task.alert', taskId: '', kind: 'reclaim', detail });
};

/** The row stops naming a checkout that is gone; a goal's files have no row to tell. */
const forget = (o: LeftAsk, item: Left): void => {
  if (item.kind === 'task') rowSaved(o.bus, item.id, o.store.updateTask(item.id, { worktree: '' }));
  if (item.kind === 'goal') rowSaved(o.bus, item.id, o.store.updateGoal(item.id, { worktree: '' }));
};

/** A folder the card named, removed: a checkout by `goneWhole`, what its task made kept first; a goal's files whole. */
const removedItem = (o: LeftAsk, item: Left): Promise<Result<unknown, Error>> =>
  item.kind === 'files' ? tryCatch(() => rm(item.path, { recursive: true, force: true })) : goneWhole(item.path, item.kind === 'task' ? toTask(o.bus, item.id) : (detail) => { say(o, detail); });

/** Your `delete`, carried out: each folder the card named that is still left by a folder still gone by your word, and
 *  nothing else — each read again just before its own removal, and whatever changed since is kept and said. */
const remove = async (o: LeftAsk, repo: string, asked: readonly Left[]): Promise<void> => {
  for (const item of asked) {
    const now = (await o.again()).find((l) => l.sure && l.repo === repo)?.items ?? [];
    const same = now.some((i) => i.key === item.key && i.path === item.path);
    const gone = same ? await removedItem(o, item) : null;
    if (gone?.ok === true) forget(o, item);
    else say(o, `the ${named(item)} was kept: ${gone === null ? `${repo} or its row changed since the card` : gone.error.message} (${item.path})`);
  }
};

const askOne = async (o: LeftAsk, l: LeftBy): Promise<void> => {
  const prefix = `gone:${encodeURIComponent(l.repo)}:`;
  const settled = new Set(settledIds(o.store, o.asker, prefix));
  const items = l.items.filter((i) => !settled.has(i.key)).sort((a, b) => a.key.localeCompare(b.key));
  if (items.length === 0) return;
  const home = homedir();
  const lines = await Promise.all(items.map(async (i) => `${named(i)} — ${megabytes(await bytesUnder(i.path))} (${underHome(i.path, home)})`));
  const text = [`${underHome(l.repo, home)} is not at its path any more, and you took it out of Briefy. Briefy still keeps ${plural(items.length, 'folder')} of its work under its own home. They may be the only copy of that work.`, ...lines, 'Keep or delete them?'].join('\n');
  // Each boot's listing asks it again until it is answered.
  const answer = await o.asker.ask(text, Object.keys(COSTS), { kept: true, consequences: COSTS, id: `${prefix}${items.map((i) => encodeURIComponent(i.key)).join(',')}` });
  if (saidDelete(answer)) await remove(o, l.repo, items);
};

/** One card for each folder gone by your word, asked without the boot waiting on it; settled once every card is. */
export const askLeft = async (o: LeftAsk, left: readonly LeftBy[]): Promise<void> => {
  await Promise.all(left.filter((l) => l.sure).map((l) => askOne(o, l).catch((e: unknown) => { say(o, `cleanup for ${l.repo} failed: ${toError(e).message}`); })));
};
