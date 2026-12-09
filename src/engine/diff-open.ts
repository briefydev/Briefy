// **A change opens unfolded** (task row 107): `d` is "read the diff", and it drew a list of folded files whose lines took
// a click each — the keyboard had no way to them at all. A change that fits a screen opens whole the first time its
// diff lands; a bigger one opens its first file, the rest a click away. Once you fold or open a file of the task, its
// files are yours and are never opened for you again.
import type { DiffFolds } from '../ui/screens/diff.js';
import { foldKey } from '../ui/screens/diff.js';

/** At most this many files and changed lines open whole: about a screen of the pane. */
const SMALL_FILES = 6;
const SMALL_LINES = 120;

type Counted = { readonly file: string; readonly added: number; readonly removed: number };

/** The folds a task's change first opens with, or null where nothing is to change: no files, or folds of yours. */
export const openedFolds = (folds: DiffFolds, taskId: string, files: readonly Counted[]): DiffFolds | null => {
  if (taskId === '' || files.length === 0 || Object.keys(folds).some((key) => key.startsWith(`${taskId}:`))) return null;
  const lines = files.reduce((n, f) => n + f.added + f.removed, 0);
  const open = files.length <= SMALL_FILES && lines <= SMALL_LINES ? files : files.slice(0, 1);
  return { ...folds, ...Object.fromEntries(open.map((f) => [foldKey(taskId, f.file), true])) };
};
