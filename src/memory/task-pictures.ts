// The pictures a task's worker may be shown as pictures: only those the person attached to the line that filed it, as
// that line's own door says it was theirs (`sentLine.by`, set at filing). Another sender's line, a turn Briefy woke and
// a line kept before the field never count, whatever paths their words name. Where they live:
//  - in a project Briefy made, the copy committed for that line (`files.copied`), read from its commit;
//  - in the person's own repo, a file Briefy itself wrote into its drops (a phone's picture, a pasted screenshot),
//    mentioned in that line as `@<path>`. A file mentioned from anywhere else stays a path in the text.
// A review takes the pictures of the task it reviews, one step; a goal's part, those of its goal's line its own brief
// names exactly. A merge or queue fix takes none.
import { dirname, isAbsolute, join } from 'node:path';
import { isPicture } from '../core/files.js';
import { mentionedFiles } from '../core/mentions.js';
import { FROM_HOME } from '../core/repo.js';
import { paths } from '../core/paths.js';
import type { Store } from './store.js';
import { goalIn } from './store-goals.js';
import { taskIn, type TaskRow } from './store-tasks.js';

type Line = { readonly id: string; readonly text: string; readonly by?: string | undefined };
/** One attached picture: the path the text names it by, and where its bytes are read. */
export type Attached = { /** As the line spells it, which the message and the row name it by. */ readonly shown: string; /** Its other spelling, where it has one: a drop's path from the root. */ readonly also?: string; readonly from: { readonly drop: string } | { readonly folder: string; readonly commit: string; readonly at: string } };
type Reading = Pick<Store, 'task' | 'goal' | 'events' | 'recent'>;

/** How far back a line's copies are looked for: one older than this is named by its path alone. */
const COPIES_READ = 500;

/** The line that filed a task, as `task.created` keeps it. */
const lineOf = (store: Reading, taskId: string): Line | undefined => {
  const read = store.events(taskId, 1, ['task.created']);
  const created = read.ok ? read.value[0] : undefined;
  return created?.type === 'task.created' ? created.line : undefined;
};

/** Briefy's own drops: the files the line mentions directly in that folder. Only a mention from the root or from home
 *  (`~/`, as the composer's drop spells one under home) can mean a drop; a relative one is a file of the repo. */
const dropsIn = async (line: Line): Promise<readonly Attached[]> => {
  const drops = join(paths.home, 'drops');
  return (await mentionedFiles(line.text, drops)).flatMap(({ path, spelled }): Attached[] =>
    (isAbsolute(spelled) || spelled.startsWith(FROM_HOME)) && dirname(path) === drops ? [{ shown: spelled, ...(spelled === path ? {} : { also: path }), from: { drop: path } }] : []);
};

/** Whether a brief names the file, by either spelling. */
const names = (brief: string, a: Attached): boolean => brief.includes(a.shown) || (a.also !== undefined && brief.includes(a.also));

/** The copies a project Briefy made kept for this line. */
const copiesFor = (store: Reading, line: Line): readonly Attached[] => {
  const read = store.recent(['files.copied'], COPIES_READ);
  if (!read.ok) return [];
  return read.value.flatMap((e) => (e.type === 'files.copied' && e.line?.id === line.id ? e.files.map((f): Attached => ({ shown: f.at, from: { folder: e.folder, commit: e.commit, at: f.at } })) : []));
};

/** What the person attached to a line of theirs; nothing for a line their door did not send. */
const attachedTo = async (store: Reading, line: Line | undefined): Promise<readonly Attached[]> =>
  line?.by === 'typed' || line?.by === 'phone' ? [...copiesFor(store, line), ...(await dropsIn(line))] : [];

/** The task's own: its line's, or, for a goal's part, its goal's that its brief names exactly. */
const ownOf = async (store: Reading, row: TaskRow): Promise<readonly Attached[]> => {
  const line = lineOf(store, row.id);
  if (line !== undefined) return attachedTo(store, line);
  if (row.origin?.kind !== 'goal' || row.goalId === null) return [];
  const goal = goalIn(store, row.goalId);
  return (await attachedTo(store, goal?.origin?.facts?.line)).filter((a) => names(row.brief, a));
};

/** The files a worker of this task may be shown: its own, or for a review those of the task it reviews. Which of them
 *  are pictures is read off their bytes (`workers/pictures.ts`). */
export const taskPictures = async (store: Reading, taskId: string): Promise<readonly Attached[]> => {
  const row = taskIn(store, taskId);
  const of = row === undefined || row.reviewOf === null ? row : taskIn(store, row.reviewOf);
  return of === undefined ? [] : ownOf(store, of);
};

/** A goal's pictures that no part of its plan names, by their names: said on the goal, so nobody takes them for seen. */
export const unnamedPictures = async (store: Reading, goalId: string, briefs: readonly string[]): Promise<readonly string[]> =>
  (await attachedTo(store, goalIn(store, goalId)?.origin?.facts?.line)).filter((a) => isPicture(a.shown) && !briefs.some((brief) => names(brief, a))).map((a) => a.shown);
