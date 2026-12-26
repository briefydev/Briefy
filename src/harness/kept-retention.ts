// **How long Briefy's store keeps what a check kept.** A kept file is copied into the store under its fingerprint
// (`kept.ts`); this takes out the ones nothing needs.
//
// - **While a task needs a file, it stays**: every fingerprint its verdicts and saves name (`madePrints`), until the task
//   has ended by the store's own word (`LIFECYCLE.task.unfinished`).
// - **Thirty days after the last of them ended, its folder goes**, counted from the merge where a task was taken, else
//   from its row's last write. Never a file of a done or merged task whose record shows no copy in the person's folder
//   (`madeOwed`): Briefy's is then the only copy there is. A goal's landing takes its tasks with no take of their own, so
//   the row's state says a task was taken, never its record.
// - **A folder no task names goes thirty days after it was written**: the merge gate's throwaway runs and the progress
//   watch keep files too. A receipt naming one holds nothing: a pass whose files are gone runs its check again.
// - **Never a folder its own time puts inside the month**, whatever names it: a task that keeps a file again has no record
//   of it until its verdict is written, minutes later, and its folder must not go in between (`kept.ts placed`).
// - **The last look and the removal are one step**, under the lock a keep of the same bytes takes too (`kept.ts keptLock`,
//   whose comment says the lock order): the folder's time and each naming task's row are read again there.
// - **What went is written on each task whose record names it** (`task.unkept`), so every reading of the record says so.
//
// **It removes nothing it is unsure of**: only a folder of the store's own shape, `<2 hex>/<64 hex>` under the store's
// real path, never through a link; where any record cannot be read, nothing at all, and the log says why.
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventBus, Stamped } from '../core/events.js';
import { removeTree } from '../core/files.js';
import { lifecycleOwnership } from '../core/lifecycle.js';
import { KEPT_DAYS, madeBy, madeOwed, madePrints, MADE_TYPES } from '../core/made.js';
import { paths } from '../core/paths.js';
import { attempt, err, ok, orThrow, tryCatch, type Result } from '../core/result.js';
import { fileSize, plural } from '../core/words.js';
import type { Store, TaskRow } from '../memory/store.js';
import { keptLock } from './kept.js';
import { namesIn } from './copied-in.js';

const DAY_MS = 86_400_000;
/** How long a file stays once nothing needs it: a month to come back for it. */
const KEPT_MS = KEPT_DAYS * DAY_MS;
/** A fingerprint's first two letters, and the fingerprint: the folders `kept.ts placeOf` makes, and nothing else. */
const FAN = /^[\da-f]{2}$/u;
const PRINT = /^[\da-f]{64}$/u;
/** A task whose work is done and waits for its take, or was taken — by its own take, or by its goal's landing, which
 *  writes no `task.merged` of its own (`goal-tasks.ts markCarried`). The row says it: an undo moves it back to done. */
const WAITS_OR_TAKEN: ReadonlySet<string> = new Set(['done', 'merged']);

/** What a sweep reads of the store: the tasks, each one again just before its folder goes, and the events each one's
 *  record is read off. */
type Book = Pick<Store, 'tasks' | 'task' | 'events'>;
/** A task whose record names a kept file: its row, and the fingerprints it names. */
type Naming = { readonly row: TaskRow; readonly named: ReadonlySet<string> };
/** Every task naming a kept file, and the fingerprints Briefy's copy is the person's only one of. */
type Namings = { readonly namings: readonly Naming[]; readonly owed: ReadonlySet<string> };
/** A folder of the store's own shape: where it is, the fingerprint it is named by, and its own time. */
type Folder = { readonly path: string; readonly print: string; readonly at: number };
/** What one sweep removed: how many folders, and their bytes. */
type Trimmed = { readonly folders: number; readonly bytes: number };
const NONE: Trimmed = { folders: 0, bytes: 0 };

/** The events a task's own record is read off, every one of them; it throws where they cannot be read. */
const eventsOf = (book: Book, id: string): readonly Stamped[] => orThrow(book.events(id, Number.MAX_SAFE_INTEGER, MADE_TYPES));

/** **One task, read in one turn**: the fingerprints its record names, and — where it is done or taken — those it holds no
 *  copy of in the person's folder, off its own record as every surface reads it (`made-of.ts madeOf`: a fix carried onto
 *  its branch is written on it), but whole and never past a read that failed. Null where it names none; it throws where
 *  its record cannot be read. */
const namingOf = (book: Book, row: TaskRow): { readonly naming: Naming; readonly owed: readonly string[] } | null => {
  const own = eventsOf(book, row.id), named = madePrints(own, row.id);
  if (named.size === 0) return null;
  return { naming: { row, named }, owed: WAITS_OR_TAKEN.has(row.state) ? madeOwed(madeBy(own, row.id)) : [] };
};

const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

/** **Every task that names a kept file**, and what only Briefy holds, read a task a turn so the loop answers everyone
 *  between them, as the transcript's upkeep seals a task a turn (`keep-log.ts`). An error where any record cannot be read. */
const namingsOf = async (book: Book): Promise<Result<Namings, string>> => {
  const rows = book.tasks();
  if (!rows.ok) return err(`the tasks could not be read: ${rows.error.message}`);
  const namings: Naming[] = [], owed = new Set<string>();
  for (const row of rows.value) {
    const one = attempt(() => namingOf(book, row));
    if (!one.ok) return err(`the record of #${row.id} could not be read: ${one.error.message}`);
    if (one.value !== null) {
      namings.push(one.value.naming);
      for (const print of one.value.owed) owed.add(print);
    }
    await turn();
  }
  return ok({ namings, owed });
};

/** The tasks naming each fingerprint. */
const byPrint = (namings: readonly Naming[]): ReadonlyMap<string, readonly Naming[]> => {
  const by = new Map<string, Naming[]>();
  for (const one of namings) for (const print of one.named) by.set(print, [...(by.get(print) ?? []), one]);
  return by;
};

/** A finished task, as the store reads one: no worker, card, queue or blocker owns it (`lifecycle.ts lifecycleOwnership`). */
const ended = (row: TaskRow): boolean => lifecycleOwnership('task', row.state, []).status === 'finished';
/** When a finished task ended: its merge where it was taken (`landings.ts mergedAt`), else its row's last write. */
const endedAt = (row: TaskRow): number => (row.state === 'merged' ? row.mergedAt : undefined) ?? row.updatedAt;

/** A moment at least the month back from `now`. */
const aged = (at: number, now: number): boolean => now - at >= KEPT_MS;

/** **Whether a folder's time is up at `now`**: never inside the month of its own time — bytes kept again make it new
 *  (`kept.ts placed`) — nor while it is Briefy's only copy of a done or taken task's file; then at once where no task
 *  names it, else the month after the last of its tasks ended, never while one of them is unfinished. */
const due = (folder: Folder, by: readonly Naming[] | undefined, owed: ReadonlySet<string>, now: number): boolean => {
  if (!aged(folder.at, now) || owed.has(folder.print)) return false;
  if (by === undefined) return true;
  if (by.some((one) => !ended(one.row))) return false;
  return aged(Math.max(...by.map((one) => endedAt(one.row))), now);
};

/** Whether every task naming a folder reads now as the records read it: ended, at the same end. One started again, or
 *  taken or undone meanwhile, keeps the folder until the next sweep reads it whole. */
const stillEnded = (book: Book, by: readonly Naming[]): boolean =>
  by.every(({ row }) => {
    const now = book.task(row.id);
    return now.ok && now.value !== null && ended(now.value) && endedAt(now.value) === endedAt(row);
  });

/** A folder itself and never a link to one, with its own time; null for anything else. */
const folderAt = async (path: string): Promise<{ readonly at: number } | null> => {
  const seen = await tryCatch(() => lstat(path));
  return seen.ok && seen.value.isDirectory() ? { at: seen.value.mtimeMs } : null;
};

/** The names in a folder that `shape` allows; none where it cannot be read. */
const namesLike = async (folder: string, shape: (name: string) => boolean): Promise<readonly string[]> => (await namesIn(folder)).filter(shape);

/** **The store's own folders**: `<2 hex>/<64 hex>` under its real path, the second beginning with the first, each a
 *  folder itself and never a link. Anything else there — `parts/`, a link, a file, another name — is left as it is. */
const foldersIn = async (root: string): Promise<readonly Folder[]> => {
  const found: Folder[] = [];
  for (const fan of await namesLike(root, (name) => FAN.test(name))) {
    if ((await folderAt(join(root, fan))) === null) continue;
    for (const print of await namesLike(join(root, fan), (name) => PRINT.test(name) && name.startsWith(fan))) {
      const seen = await folderAt(join(root, fan, print));
      if (seen !== null) found.push({ path: join(root, fan, print), print, at: seen.at });
    }
  }
  return found;
};

/** The bytes of a folder's own files, each read by `lstat`: never through a link. */
const bytesIn = async (folder: string): Promise<number> => {
  const sizes = await Promise.all((await namesLike(folder, () => true)).map(async (name) => {
    const seen = await tryCatch(() => lstat(join(folder, name)));
    return seen.ok && seen.value.isFile() ? seen.value.size : 0;
  }));
  return sizes.reduce((sum, size) => sum + size, 0);
};

/** **What goes, written first on each task whose record names it** (`task.unkept`): the fingerprint alone, never a path,
 *  on the task's own repo's stream — where a client standing in that repo reads it, live and on attach — so its record
 *  says Briefy's copy is gone wherever it is read (`core/made.ts`). Whether every word was kept: written after the whole
 *  sweep, a stop mid-sweep lost the word for each folder already gone, and its records named a place in the store for good
 *  (the read of the fix round). */
const saidUnkept = (bus: EventBus, print: string, by: readonly Naming[]): boolean =>
  by.every(({ row }) => {
    const said = attempt(() => bus.forRepo(row.repo ?? '').emit({ type: 'task.unkept', taskId: row.id, fingerprints: [print] }));
    return said.ok && said.value !== null;
  });

/** **One folder removed**, under its fingerprint's lock (`kept.ts keptLock`), where it is still at the very place it was
 *  found — no link anywhere on the way — and still a folder itself whose own time, read again as it goes, is the month
 *  old, and every task naming it still reads as it did (`stillEnded`): bytes kept again since the records were read made
 *  it new, or a task took it up again. Its going is written on those tasks first, and it goes only where every word was
 *  kept: a copy that then fails to go is said gone early, and the next sweep takes it. Its bytes; null where it stays. */
const removed = (bus: EventBus, book: Book, o: { readonly folder: Folder; readonly by: readonly Naming[]; readonly now: number }): Promise<number | null> =>
  keptLock(o.folder.print, async () => {
    const real = await tryCatch(() => realpath(o.folder.path));
    if (!real.ok || real.value !== o.folder.path) return null;
    const bytes = await bytesIn(o.folder.path);
    const seen = await folderAt(o.folder.path);
    if (seen === null || !aged(seen.at, o.now) || !stillEnded(book, o.by) || !saidUnkept(bus, o.folder.print, o.by)) return null;
    return (await tryCatch(() => removeTree(o.folder.path))).ok ? bytes : null;
  });

/** **One sweep of the store at `now`**: each of its folders whose time is up, removed, and how many with their bytes — and
 *  what went said on the tasks that name it. Nothing where there is no store or it holds no folder; nothing at all where
 *  a record cannot be read. */
export const trimKept = async (o: { readonly book: Book; readonly bus: EventBus; readonly root: string; readonly now: number }): Promise<Result<Trimmed, string>> => {
  const root = await tryCatch(() => realpath(o.root));
  if (!root.ok) return ok(NONE);
  const folders = await foldersIn(root.value);
  if (folders.length === 0) return ok(NONE);
  const read = await namingsOf(o.book);
  if (!read.ok) return read;
  const by = byPrint(read.value.namings), { owed } = read.value;
  const doomed = attempt(() => folders.filter((folder) => due(folder, by.get(folder.print), owed, o.now)));
  if (!doomed.ok) return err(`the tasks could not be read: ${doomed.error.message}`);
  let trimmed = NONE;
  for (const folder of doomed.value) {
    const bytes = await removed(o.bus, o.book, { folder, by: by.get(folder.print) ?? [], now: o.now });
    if (bytes !== null) trimmed = { folders: trimmed.folders + 1, bytes: trimmed.bytes + bytes };
  }
  return ok(trimmed);
};

/** The daemon's line for a sweep: what it removed, or why it removed nothing — said once until that reason changes, as
 *  the sweep of strays says a table it cannot read (`workers/owned.ts sweepEvery`). Null where there is nothing to say. */
const sweptLine = (swept: Result<Trimmed, string>, said: string): string | null => {
  if (!swept.ok) return swept.error === said ? null : `kept files: removed nothing from Briefy’s store, as ${swept.error}`;
  return swept.value.folders === 0 ? null : `kept files: removed ${plural(swept.value.folders, 'folder')} (${fileSize(swept.value.bytes)}) from Briefy’s store, none needed for ${String(KEPT_DAYS)} days`;
};

/** **A sweep now, then one a day**, behind the boot as the daemon's other sweeps run (`workers/owned.ts sweepEvery`):
 *  one line in `log` for each sweep that removed anything or could not read its records, and nothing in the chat. A
 *  sweep still going when the next is due is that one too. The answer stops the clock. */
export const keepTrimming = (o: { readonly book: Book; readonly bus: EventBus; readonly log: (line: string) => void; readonly root?: string; readonly clock?: () => number; readonly everyMs?: number }): (() => void) => {
  let going: Promise<void> | null = null, said = '';
  const sweep = (): void => {
    going ??= trimKept({ book: o.book, bus: o.bus, root: o.root ?? paths.artifacts, now: o.clock?.() ?? Date.now() })
      .then((swept) => {
        const line = sweptLine(swept, said);
        said = swept.ok ? '' : swept.error;
        if (line !== null) o.log(line);
      })
      .finally(() => { going = null; });
  };
  sweep();
  const daily = setInterval(sweep, o.everyMs ?? DAY_MS);
  daily.unref();
  return () => { clearInterval(daily); };
};
