// A line the user sent, read from the log by its key (`EventWindow.line`, filtered before the limit): never cut to a
// window of the newest events, so a line is found whole or not at all.
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { Store } from './store.js';

/** The events that name a line you sent: its tasks, its copies, the project made or set up for it, and its undo. */
const LINE_EVENTS: readonly string[] = ['task.created', 'files.copied', 'repo.initialised', 'line.undone'];

/** Every event of the line, however old. */
export const lineLog = (store: Pick<Store, 'recent'>, line: string): Result<readonly Stamped[], Error> =>
  store.recent(LINE_EVENTS, Number.MAX_SAFE_INTEGER, undefined, { line });

/** **What an undo of the line takes**: nothing found, or an undo already on it, is said, and nothing is to be written:
 *  a `line.undone` with nothing in it would spend the line for good and stop nothing. An undo that left a task running
 *  (`left`) did not spend the line. */
export const lineEvents = (store: Pick<Store, 'recent'>, line: string): Result<readonly Stamped[], string> => {
  const read = lineLog(store, line);
  if (!read.ok) return err(`nothing was taken back: the line could not be read (${read.error.message})`);
  if (read.value.some((e) => e.type === 'line.undone' && (e.left ?? []).length === 0)) return err('nothing more was taken back: that line was taken back already');
  return read.value.length === 0 ? err('nothing was taken back: no line with that key is on the log') : ok(read.value);
};

/** **A line you took back with `^Z`** (`line.undone`): nothing more is filed under it. */
export const lineUndone = (store: Pick<Store, 'recent'>, line: string): Result<boolean, string> => {
  const read = store.recent(['line.undone'], 1, undefined, { line });
  return read.ok ? ok(read.value.length > 0) : err(read.error.message);
};

/** What a filing under a line answers where it files nothing: the line taken back with `^Z`, or that could not be read. */
export const takenBack = (store: Pick<Store, 'recent'>, line: string | undefined): string | null => {
  if (line === undefined) return null;
  const undone = lineUndone(store, line);
  if (!undone.ok) return `nothing was filed: whether the person took this line back could not be read (${undone.error}). Say so; do not call delegate again for this line now`;
  return undone.value ? 'nothing was filed: the person took this line back with ^Z, so its work is stopped. Say so; do not call delegate again for this line' : null;
};
