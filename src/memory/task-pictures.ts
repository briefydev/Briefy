// The pictures a task's worker may be shown as pictures: only those the person attached to the line that filed it, as
// that line's own door says it was theirs (`sentLine.by`, set at filing). Another sender's line, a turn Briefy woke and
// a line kept before the field never count, whatever paths their words name. Where they live:
//  - in a project Briefy made, the copy committed for that line (`files.copied`), read from its commit;
//  - in the person's own repo, a file Briefy itself wrote into its drops (a phone's picture, a pasted screenshot),
//    mentioned in that line as `@<path>`. A file mentioned from anywhere else stays a path in the text.
// A review takes the pictures of the task it reviews, one step; a goal's part, those of its goal's line its own brief
// names exactly. A merge or queue fix takes none.
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { paths } from '../core/paths.js';
import { fromHome } from '../core/repo.js';
import type { Store } from './store.js';
import { goalIn } from './store-goals.js';
import { taskIn, type TaskRow } from './store-tasks.js';

type Line = { readonly id: string; readonly text: string; readonly by?: string | undefined };
/** One attached picture: the path the text names it by, and where its bytes are read. */
export type Attached = { readonly shown: string; readonly from: { readonly drop: string } | { readonly folder: string; readonly commit: string; readonly at: string } };
type Reading = Pick<Store, 'task' | 'goal' | 'events' | 'recent'>;

/** How far back a line's copies are looked for: one older than this is named by its path alone. */
const COPIES_READ = 500;
const MENTION = '@';

/** The line that filed a task, as `task.created` keeps it. */
const lineOf = (store: Reading, taskId: string): Line | undefined => {
  const read = store.events(taskId, 1, ['task.created']);
  const created = read.ok ? read.value[0] : undefined;
  return created?.type === 'task.created' ? created.line : undefined;
};

/** Briefy's own drops: the mentions of the line that name a file directly in that folder. */
const dropsIn = (line: Line, home: string): readonly Attached[] => {
  const drops = join(paths.home, 'drops');
  return line.text.split(/\s+/u).filter((word) => word.startsWith(MENTION)).flatMap((word): Attached[] => {
    const path = resolve(fromHome(word.slice(MENTION.length), home));
    return dirname(path) === drops ? [{ shown: word.slice(MENTION.length), from: { drop: path } }] : [];
  });
};

/** The copies a project Briefy made kept for this line. */
const copiesFor = (store: Reading, line: Line): readonly Attached[] => {
  const read = store.recent(['files.copied'], COPIES_READ);
  if (!read.ok) return [];
  return read.value.flatMap((e) => (e.type === 'files.copied' && e.line?.id === line.id ? e.files.map((f): Attached => ({ shown: f.at, from: { folder: e.folder, commit: e.commit, at: f.at } })) : []));
};

/** What the person attached to a line of theirs; nothing for a line their door did not send. */
const attachedTo = (store: Reading, line: Line | undefined, home: string): readonly Attached[] =>
  line?.by === 'typed' || line?.by === 'phone' ? [...copiesFor(store, line), ...dropsIn(line, home)] : [];

/** The task's own pictures: its line's, or, for a goal's part, its goal's that its brief names exactly. */
const ownOf = (store: Reading, row: TaskRow, home: string): readonly Attached[] => {
  const line = lineOf(store, row.id);
  if (line !== undefined) return attachedTo(store, line, home);
  if (row.origin?.kind !== 'goal' || row.goalId === null) return [];
  const goal = goalIn(store, row.goalId);
  return attachedTo(store, goal?.origin?.facts?.line, home).filter((a) => row.brief.includes(a.shown));
};

/** The pictures a worker of this task may be shown: its own, or for a review those of the task it reviews. */
export const taskPictures = (store: Reading, taskId: string, home: string = homedir()): readonly Attached[] => {
  const row = taskIn(store, taskId);
  if (row === undefined) return [];
  const of = row.reviewOf === null ? row : taskIn(store, row.reviewOf);
  return of === undefined ? [] : ownOf(store, of, home);
};

/** A goal's pictures that no part of its plan names: said on the goal, so nobody takes them for seen. */
export const unnamedPictures = (store: Reading, goalId: string, briefs: readonly string[], home: string = homedir()): readonly string[] =>
  attachedTo(store, goalIn(store, goalId)?.origin?.facts?.line, home).map((a) => a.shown).filter((shown) => !briefs.some((brief) => brief.includes(shown)));
