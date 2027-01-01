// **A reviewer is shown what Briefy kept.** A change whose result is a film or a deck is not reviewed by reading its
// diff: the diff of a slide is markup, and whether the slide reads is seen, not read. Briefy already builds the result
// itself, measures it and draws it on one sheet (`kept.ts`, `kept-facts.ts`). So the reviewer's brief says what the
// reviewed task made and where the sheet is, and the reviewer's jail may read that one folder of the store.
//
// What the task made is the record's (`core/made.ts`), read off the stored events as the reviewer's other facts are
// (`review-session.ts verifiedTests`), so a review filed after a restart still has them; its words are the record's too.
import { dirname, resolve, sep } from 'node:path';
import { looksSaid, madeForReview, madeLooks, type MadeFile } from '../core/made.js';
import { madeOf } from '../memory/made-of.js';
import { paths } from '../core/paths.js';
import { taskIn, type Store } from '../memory/store.js';

/** **What a reviewer's brief says of what the task made** (`made.ts madeForReview`), '' where it made nothing. The picture
 *  is named by its path on this machine, which is where the reviewer reads it. */
export const keptForReview = (store: Pick<Store, 'events' | 'tasks'>, taskId: string, dir: string = paths.artifacts): string => madeForReview(madeOf(store, taskId), dir);

/** A sheet's folder, where it lies inside the store: a record is Briefy's own writing, and a folder is still never
 *  opened to a jail on a record's word alone. */
const folderIn = (dir: string, sheet: string): readonly string[] => {
  const folder = resolve(dir, dirname(sheet));
  return folder.startsWith(`${resolve(dir)}${sep}`) ? [folder] : [];
};

/** **The store folders a review's worker may read**: those of the sheets the reviewed task made, and nothing else of the
 *  store — another task's, another repo's kept files stay unread. None for any other task. */
export const keptFoldersFor = (store: Pick<Store, 'events' | 'task' | 'tasks'>, dir: string = paths.artifacts) => (taskId: string | null): readonly string[] => {
  const row = taskId === null ? undefined : taskIn(store, taskId);
  if (row?.mode !== 'review' || row.reviewOf === null) return [];
  return madeOf(store, row.reviewOf).files.flatMap((file) => (file.sheet === null ? [] : folderIn(dir, file.sheet)));
};

/** **What a task made that a person looks at**, off its record: the files Briefy drew a sheet of — a film, a deck. */
export const looksOf = (store: Pick<Store, 'events' | 'tasks'>, taskId: string): readonly MadeFile[] => madeLooks(madeOf(store, taskId).files);

/** One result of a race, as the card you pick from says it: who made it, what it made with its measures, and where
 *  the sheet is under Briefy's home (`made.ts looksSaid`). `note` is what else the race knows of it — its review's must-fix. */
export type Look = { readonly taskId: string; readonly by: string; readonly looks: readonly MadeFile[]; readonly note?: string };
const lookSaid = (one: Look): string => `#${one.taskId} (${one.by}) — ${looksSaid(one.looks)}${one.note === undefined ? '' : ` · ${one.note}`}`;

/** **Two results to look at, and you pick** (`race.ts`, `room-race.ts`). Which of two films is the better one is not
 *  in the evidence a race ranks by: on one finished video, model judges and human editors agree at 0.10 to 0.15, where
 *  0 is chance, and two humans agree no better. So a race whose every result passed its checks and was drawn asks you:
 *  the card's words, its answers, and the result an answer names — null for any other answer. */
export const pickCard = (race: string, each: readonly Look[]): { readonly text: string; readonly options: readonly string[]; readonly picked: (answer: string) => string | null } => {
  const options = each.map((one) => `#${one.taskId}`);
  return {
    text: [`race ${race}: each result passed its checks, and each is drawn on a sheet. Which is the better one is yours to say: open each sheet, then pick.`, ...each.map(lookSaid)].join('\n'),
    options,
    picked: (answer) => (options.includes(answer) ? answer.slice(1) : null),
  };
};
