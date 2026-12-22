// **Work of a folder that is not here right now is kept** (2026-11-25). The boot's sweep failed every open row of a repo
// folder it could not see, and the disk cannot tell a folder you deleted from one renamed, on a drive not mounted yet,
// refused a look by macOS, or set aside by Briefy itself under a key no folder can have (`renew.ts`). So a missing
// folder's rows stay as they are: nothing attaches there, so nothing of it runs and no slot, lease or hold is taken. The
// folder's return, or the attach that finds it somewhere else by its id, carries them on as any restart does.
//
// Only your own word ends them: a folder you took out of Briefy (`/repo archive`, `/repo remove`) that is gone too.
import { readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { asideFolder, underHome } from '../core/repo.js';
import { attempt, tryCatch } from '../core/result.js';
import { plural } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { GoalRow } from '../memory/store-goals.js';
import { TERMINAL } from './landing.js';
import { writeOwnerOnly } from '../core/paths.js';

/** A folder that is not on this disk, and the open work filed under it. `aside`: not a folder but the key of rows
 *  Briefy set aside, which were said when they were (`repo.renewed`). */
export type Away = { readonly repo: string; readonly goals: readonly string[]; readonly tasks: readonly string[]; readonly aside: boolean };

/** A goal still in play: anything a boot would resume or hold the machine awake for. */
const OPEN_GOAL: ReadonlySet<string> = new Set(['planning', 'awaiting', 'running']);
export const openGoals = (store: Pick<Store, 'goals'>): readonly GoalRow[] => {
  const goals = store.goals();
  return goals.ok ? goals.value.filter((g) => OPEN_GOAL.has(g.state)) : [];
};
export const openTasks = (store: Pick<Store, 'tasks'>): readonly TaskRow[] => taskRows(store).filter((t) => !TERMINAL.has(t.state) && t.state !== 'dropped');

/** Whether rows under this key were set aside by Briefy. A mark that cannot be read is not a folder known to be gone. */
export const setAsideKey = (store: Pick<Store, 'markOf'>, repo: string): boolean => {
  const mark = store.markOf(repo);
  return !mark.ok || (mark.value !== null && asideFolder(repo, mark.value.id) !== null);
};

/** Every folder with open work that is not on this disk. */
export const awayWork = (store: Pick<Store, 'goals' | 'tasks' | 'markOf'>, exists: (path: string) => boolean): readonly Away[] => {
  const goals = openGoals(store);
  const tasks = openTasks(store);
  const repos = new Set([...goals, ...tasks].flatMap((r) => (r.repo === null || r.repo === '' ? [] : [r.repo])));
  const under = (rows: readonly { readonly id: string; readonly repo: string | null }[], repo: string): readonly string[] => rows.filter((r) => r.repo === repo).map((r) => r.id);
  return [...repos].filter((repo) => !exists(repo)).map((repo) => ({ repo, goals: under(goals, repo), tasks: under(tasks, repo), aside: setAsideKey(store, repo) }));
};

/** What is kept, why none of it runs, and the two ways on. */
const awayLine = (a: Away, home: string): string => {
  const name = basename(a.repo) || a.repo;
  const kept = [a.tasks.length === 0 ? '' : plural(a.tasks.length, 'task'), a.goals.length === 0 ? '' : `${plural(a.goals.length, 'piece')} of planned work`].filter((s) => s !== '').join(' and ');
  return `${name} is not on this machine right now (${underHome(a.repo, home)}), so its open work waits, untouched: ${kept}. Put the folder back, or find where it moved to, and open briefy in it: the work carries on from there. If you removed it on purpose, /repo archive ${name} — the next start of Briefy then ends that work`;
};

/** A folder that looks deleted, and what Briefy still keeps of its finished work (`gone-left.ts`). `sure`: gone by your
 *  own word, so it is asked about on a card instead of said here. */
type Kept = { readonly repo: string; readonly sure: boolean; readonly items: readonly { readonly kind: string }[] };

/** Said and kept: the disk cannot tell a folder you deleted from one you renamed or moved, so nothing is offered. */
const keptLine = (k: Kept, home: string): string => {
  const name = basename(k.repo) || k.repo;
  const files = k.items.filter((i) => i.kind === 'files').length;
  const what = [k.items.length === files ? '' : plural(k.items.length - files, 'checkout'), files === 0 ? '' : plural(files, 'goal folder')].filter((s) => s !== '').join(' and ');
  return `${name} is no longer on this machine (${underHome(k.repo, home)}), and Briefy still keeps ${what} of its finished work under its own home, untouched: they may be the only copy. If the folder only moved, open briefy in it where it is now. If you deleted it on purpose, /repo archive ${name} — the next start of Briefy then asks whether to keep or delete them`;
};

/** The folders already said, so a later boot says none of them again while they are still away. */
const SAID = 'folders-away';
const saidBefore = async (file: string): Promise<readonly string[]> => {
  const read = await tryCatch(() => readFile(file, 'utf8'));
  const parsed = attempt(() => z.array(z.string()).parse(JSON.parse(read.ok ? read.value : '[]')));
  return parsed.ok ? parsed.value : [];
};

/** What the boot's sweep did, in the log; and each folder that is away, or looks deleted with finished work of its
 *  kept, said once — there and in the chat — until a boot finds it here again. */
export const saySwept = async (o: { readonly home: string; readonly bus: Pick<EventBus, 'emit'>; readonly log: (line: string) => void; readonly line: string | null; readonly away: readonly Away[]; /** What folders that look deleted left (`gone.ts Swept`). */ readonly left?: readonly Kept[] }): Promise<void> => {
  if (o.line !== null) o.log(o.line);
  const file = join(o.home, SAID);
  const before = await saidBefore(file);
  const away = o.away.filter((a) => !a.aside);
  const kept = (o.left ?? []).filter((k) => !k.sure);
  const now = [...away, ...kept].map((a) => a.repo);
  const news = <T extends { readonly repo: string }>(all: readonly T[]): readonly T[] => all.filter((x) => !before.includes(x.repo));
  for (const detail of [...news(away).map((a) => awayLine(a, homedir())), ...news(kept).map((k) => keptLine(k, homedir()))]) {
    o.log(detail);
    o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail });
  }
  if (JSON.stringify(now) === JSON.stringify(before)) return;
  await tryCatch(() => (now.length === 0 ? rm(file, { force: true }) : writeOwnerOnly(file, JSON.stringify(now))));
};
