// A task's change read off its branch (2026-09-24, #83): as text with how much of it the text holds — what `/diff`
// and the one-call review read — and as the diff pane opens on it, every file listed and the ones that fit. While the
// task is still being made, what you look at is read off its checkout as it stands instead (task row 112, `work-now.ts`).
// A hunk of it is taken back here too, read off the same view. Beside `results.ts`, which is at the 300-line rule; the
// branch, its range and git are that file's.
import { plural } from '../core/words.js';
import type { RowChange } from '../core/board-row.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { startsAt, type Hunk, type Taken, type WantedHunk } from '../core/hunks.js';
import { oneAtATime } from '../core/serialize.js';
import type { Store } from '../memory/store.js';
import { numstatOf, quietIn, quietSaid } from '../core/changes.js';
import { totalsOf } from '../ui/screens/diff.js';
import { hunksOff, takeOff } from '../workers/diff-hub.js';
import { advanceBranch } from '../workers/head.js';
import { uncommittedWork } from '../workers/worktree.js';
import { changedIn, pathsIn, pathsOf, within, type Changed } from './changes.js';
import { baseOf, DIFF_MAX_CHARS, git, inCheckout, label, rangeOf, STAT_LINES, uncommittedNote, withBranch, withWork } from './results.js';
import { liveTree } from './work-now.js';
import { LAND_MARKER } from './land-fix.js';

/** A task's change as text, and how much of it the text holds: every file git changed, and how many of them the
 *  text carries whole. The one-call review reads this, and hands a change it cannot hold to a reviewer that reads
 *  files itself (2026-09-24, #83: it said clean about a diff whose `src/` was cut away). */
export type DiffRead = { readonly text: string; readonly files: readonly Changed[]; readonly shown: number; readonly head: string; readonly base: string };

/** The body under the head: whole files up to the cut, one file past it on its own cut by characters and said
 *  so — and how many files it holds whole. A body too big to buffer leaves the stat, which says how big it is,
 *  and `/report` says where the checkout itself is (`/open` was cut). */
const bodyOf = (diff: Result<string, string>, id: string, at: { readonly incremental: boolean }): { readonly body: string; readonly shown: number } => {
  if (!diff.ok) return { body: `${diff.error} — /report ${id} says where its checkout is`, shown: 0 };
  const cut = within(diff.value, DIFF_MAX_CHARS);
  if (cut.text.length <= DIFF_MAX_CHARS) return { body: cut.text, shown: at.incremental && !cut.whole ? 0 : cut.files };
  return { body: `${cut.text.slice(0, DIFF_MAX_CHARS)}\n… diff cut`, shown: 0 };
};

type Branched = Parameters<Parameters<typeof withBranch>[2]>[0];

/** The range a task's work is **shown** over (task row 112): the checkout as it stands while the work is still being
 *  made (`work-now.ts`) — a room commits nothing until its `/done`, and its pane said `no changes yet` over five new
 *  files — and the branch once it is finished, which is what a merge and a review read. Every reader you look through
 *  reads this one: the diff pane, a file opened in it, the review pane, a hunk taken back, `/diff`. */
const shownRange = async (repo: string, row: Branched): Promise<Ranged> => {
  const now = await liveTree(row);
  return now === null ? { range: await rangeOf(repo, row), live: false } : { range: `${await baseOf(repo, row)}..${now}`, live: true };
};

/** A range, and whether it is the checkout as it stands rather than the branch. */
type Ranged = { readonly range: string; readonly live: boolean };

/** What you look at is `shown`, what lands is `branch`; a merge-main `review` reads only its resolutions. */
export type Read = 'shown' | 'branch' | 'review';

/** A review with no patch still says what was read. */
const emptyReview = (row: Branched, read: Read, files: readonly Changed[]): string => {
  if (read !== 'review' || files.length > 0) return '';
  return row.brief.startsWith(LAND_MARKER) ? '(no conflict resolution changes)' : '(no changes to review)';
};

/** Every file a merge-main task's resolutions changed, read off its remerge log. */
const resolvedIn = async (repo: string, command: readonly string[]): Promise<Result<readonly Changed[], string>> => {
  const r = await git(repo, [...command, '--numstat', '-z', ...pathsOf()]);
  if (!r.ok) return r;
  const files = new Map<string, Changed>();
  for (const f of numstatOf(r.value)) {
    const before = files.get(f.file);
    files.set(f.file, { ...f, added: f.added + (before?.added ?? 0), removed: f.removed + (before?.removed ?? 0) });
  }
  return ok([...files.values()]);
};

/** The commits a range names; empty when the read is not pinned. */
type Pin = { readonly base: string; readonly head: string };

/** A range as the commits it names when the read is pinned: its text, files and head are then one state, however
 *  the branch moves while it is read. */
const pinnedTo = async (repo: string, range: string, pin: boolean | undefined): Promise<Result<Pin & { readonly range: string }, string>> => {
  if (pin !== true) return ok({ range, base: '', head: '' });
  const refs = await git(repo, ['rev-parse', ...range.split('..')]);
  if (!refs.ok) return refs;
  const [base, head] = refs.value.trim().split('\n');
  return base === undefined || head === undefined ? err('the diff has no immutable range') : ok({ range: `${base}..${head}`, base, head });
};

type Ask = { readonly id: string; readonly read: Read; readonly pin?: true; readonly at?: Pin; readonly since?: string };
type Over = Ranged & Pin & { readonly command: readonly string[] };

const askedRange = async (repo: string, row: Branched, ask: Ask): Promise<Ranged> => {
  if (ask.at !== undefined) return { range: `${ask.at.base}..${ask.at.head}`, live: false };
  if (ask.since !== undefined) return { range: `${ask.since}..${row.branch}`, live: false };
  if (ask.read === 'review' && row.brief.startsWith(LAND_MARKER)) return { range: `${row.base ?? ''}..${row.branch}`, live: false };
  return ask.read === 'shown' ? shownRange(repo, row) : { range: await rangeOf(repo, row), live: false };
};

/** What a read is over: its range, pinned when asked, the git command that reads it, and whether it is a merge-main
 *  task's resolutions. */
const overOf = async (repo: string, row: Branched, ask: Ask): Promise<Result<Over & { readonly resolution: boolean }, string>> => {
  const resolution = ask.read === 'review' && row.brief.startsWith(LAND_MARKER);
  const log = resolution || ask.since !== undefined;
  const recorded = row.base ?? '';
  if (resolution && (recorded === '' || recorded.startsWith('-'))) return err(`${label(row)} has no usable base for its conflict resolution review`);
  const ranged = await askedRange(repo, row, ask);
  const pinned = await pinnedTo(repo, ranged.range, ask.pin);
  if (!pinned.ok) return pinned;
  const { range } = pinned.value;
  // The recorded base excludes earlier branch work; first-parent excludes incoming main commits. Git's
  // remerge diff shows only resolutions, while ordinary commits after the merge remain reviewable too.
  // --sparse keeps merges that resolve to our side: path filtering otherwise hides them as unchanged.
  const command = log ? ['log', '--first-parent', '--remerge-diff', '--sparse', '--format=', range] : ['diff', range];
  return ok({ ...ranged, ...pinned.value, command, resolution: log });
};

/** The range and every file it changed, off one read of the row, handed on with the row. */
const withListed = <T>(store: Store, repo: string, ask: Ask, then: (row: Branched, listed: Over & { readonly files: readonly Changed[] }) => Promise<Result<T, string>>): Promise<Result<T, string>> =>
  withBranch<T>(store, ask.id, async (row) => {
    const over = await overOf(repo, row, ask);
    if (!over.ok) return over;
    const { resolution, ...listed } = over.value;
    const files = resolution ? await resolvedIn(repo, listed.command) : await changedIn(git, repo, listed.range);
    return files.ok ? then(row, { ...listed, files: files.value }) : files;
  });

/** A task's change as its board row says it (board data, 2026-10-24): the totals the diff pane heads its list with
 *  (`diff.ts totalsOf`), off the one numstat that list is — the quiet files left out, as `changedIn` leaves them. */
export const changeOf = (store: Store, repo: string, id: string): Promise<Result<RowChange, string>> =>
  withListed<RowChange>(store, repo, { id, read: 'shown' }, (_row, { files }) => Promise.resolve(ok(totalsOf(files))));

/** Actual reviewable paths, including zero-line renames and binary files; a commit or report is no evidence of a patch. */
export const reviewChanges = (store: Store, repo: string, id: string, at?: Pin): Promise<Result<readonly Changed[], string>> =>
  withListed<readonly Changed[]>(store, repo, { id, read: 'review', pin: true, ...(at === undefined ? {} : { at }) }, (_row, { files }) => Promise.resolve(ok(files)));

/** A task's diff as it is shown, as git wrote it. */
const shownDiff = async (repo: string, row: Branched, only?: string): Promise<Result<string, string>> => git(repo, ['diff', (await shownRange(repo, row)).range, ...pathsOf(only)]);

/** The hunks of a task's diff as it is shown, each with the findings a reviewer tied to it (§12 phase 4) — read off
 *  the daemon's loop (`diff-hub.ts`). */
export const hunksFor = (store: Store, repo: string, id: string, only?: string): Promise<Result<readonly Hunk[], string>> =>
  withBranch<readonly Hunk[]>(store, id, async (row) => {
    const diff = await shownDiff(repo, row, only);
    return diff.ok ? hunksOff(diff.value) : diff;
  });

/** **A review is told of the lock files a change holds** (`changes.ts quietIn`): their bodies stay out of every read,
 *  and a person's view names none (the owner, 2026-09-24), but whoever judges the change must know they are in it. Not
 *  on a merge's resolutions, which read a log and no range's files. */
const quietRead = async (repo: string, read: Read, over: { readonly command: readonly string[]; readonly range: string }): Promise<readonly Changed[]> =>
  read === 'review' && over.command[0] === 'diff' ? quietIn(git, repo, over.range) : [];

/** The head's line for them, and the body with them under it: a change of lock files alone is not "no changes". */
const quietHead = (quiet: readonly Changed[]): readonly string[] => (quiet.length === 0 ? [] : [`also changed, body not shown: ${quiet.map((f) => f.file).join(', ')}`]);
const bodyWith = (body: string, quiet: readonly Changed[], empty: () => string): string => `${body !== '' || quiet.length > 0 ? body : empty()}${quietSaid(quiet)}`;

/** What the head says of a read off the checkout: the branch has not got it all yet. */
const AS_IT_STANDS = ' · as its checkout stands, uncommitted work too';

export const diffRead = (store: Store, repo: string, id: string, at: Read | { readonly read: Read; readonly since?: string | undefined } = 'branch'): Promise<Result<DiffRead, string>> => {
  const { read, since } = typeof at === 'string' ? { read: at, since: undefined } : at;
  return withListed<DiffRead>(store, repo, { id, read, pin: true, ...(since === undefined ? {} : { since }) }, async (row, { command, range, files, live, base, head: tip }) => {
    const stat = await git(repo, [...command, '--stat', ...pathsOf()]);
    if (!stat.ok) return stat;
    const patch = await git(repo, [...command, '-p', ...pathsOf()]);
    if (read === 'review' && !patch.ok) return patch;
    const { body, shown } = bodyOf(patch, row.id, { incremental: since !== undefined });
    const all = files.length;
    const told = shown < all ? [`(diff cut: ${String(shown)} of ${plural(all, 'file')} shown)`] : [];
    const quiet = await quietRead(repo, read, { command, range });
    const head = [`${label(row)} · branch ${row.named ?? row.branch}${live ? AS_IT_STANDS : ''}`, ...stat.value.trim().split('\n').slice(-STAT_LINES), ...told, ...quietHead(quiet), ...(live ? [] : await uncommittedNote(row.worktree))];
    return ok({ text: `${head.join('\n')}\n\n${bodyWith(body, quiet, () => emptyReview(row, read, files))}`, files, shown, base, head: tip });
  });
};

/** The whole diff of the task's branch, never cut, and the commits it was read at — for a review read in batches
 *  (`review-batches.ts`). */
export const wholeDiff = (store: Store, repo: string, id: string, since?: string): Promise<Result<Pin & { readonly text: string }, string>> =>
  withListed<Pin & { readonly text: string }>(store, repo, { id, read: 'review', pin: true, ...(since === undefined ? {} : { since }) }, async (_row, { command, range, base, head }) => {
    const diff = await git(repo, [...command, '-p', ...pathsOf()]);
    return diff.ok ? ok({ text: `${diff.value}${quietSaid(await quietRead(repo, 'review', { command, range }))}`, base, head }) : diff;
  });

/** The diff of the task's work against the commit it started from, plus a stat header: its branch, or as it is shown. */
export const diffOf = async (store: Store, repo: string, id: string, read: Read = 'branch'): Promise<Result<string, string>> => textOf(await diffRead(store, repo, id, read));

/** A read as the text it carries. */
const textOf = (read: Result<DiffRead, string>): Result<string, string> => (read.ok ? ok(read.value.text) : read);

type Pane = { readonly files?: readonly Changed[]; readonly hunks: readonly Hunk[]; /** The lock files it changed, left out of `files` (`changes.ts quietIn`). */ readonly quiet?: readonly Changed[] };
/** The most files a pane's first answer reads the bodies of; any other comes when it is opened (`hunksFor`). One
 *  leading agent CLI keeps fifty and the other diffs only the file on screen (notes: *-speed.md, 2026-10-23). */
const PANE_FILES = 50;

/** What the diff pane opens on: every file git changed, and the hunks of as many whole files as fit the budget.
 *  A file past it is on the list with its counts and its body comes when it is opened (`hunksFor` with the file),
 *  so a workspace of 1,500 files costs the pane one list, never one 5 MB answer on every poll. */
export const paneDiff = (store: Store, repo: string, id: string): Promise<Result<Pane, string>> =>
  withListed<Pane>(store, repo, { id, read: 'shown' }, async (_row, { range, files }) => {
    // The bodies of the first `PANE_FILES` alone where the change holds more: the budget is spent long before, and the
    // whole diff was read to keep its first pages — #1218's 1,015 files, 982 ms a first read (2026-10-23).
    const diff = await git(repo, ['diff', range, ...(files.length > PANE_FILES ? pathsIn(files.slice(0, PANE_FILES).map((f) => f.file)) : pathsOf())]);
    const quiet = await quietIn(git, repo, range);
    if (!diff.ok) return ok({ files, hunks: [], quiet });
    const hunks = await hunksOff(diff.value, DIFF_MAX_CHARS);
    return hunks.ok ? ok({ files, hunks: hunks.value, quiet }) : hunks;
  });

/** The lock files a task's change holds as it is shown, for the review pane's every-hunk answer (`hunksAnswer`). */
const quietShown = (store: Store, repo: string, id: string): Promise<Result<readonly Changed[], string>> =>
  withBranch<readonly Changed[]>(store, id, async (row) => ok(await quietIn(git, repo, (await shownRange(repo, row)).range)));

/** The hunk you want back in a task's diff as it is shown, found and its patch made off the daemon's loop: a diff of
 *  16 MB is read whole to find it (`diff-hub.ts`). */
const toTakeBack = async (repo: string, row: Branched, want: WantedHunk): Promise<Result<Taken, string>> => {
  const diff = await shownDiff(repo, row);
  if (!diff.ok) return diff;
  const taken = await takeOff(diff.value, want);
  if (!taken.ok) return taken;
  return taken.value === null ? err(`that hunk is not in ${label(row)}'s diff any more — the work has moved on`) : ok(taken.value);
};

/** Take one hunk back, as a commit of yours on the task's own branch: the worker's work is not rewritten, and
 *  what you disagreed with is on the record where the next brief can carry it (§12 phase 4, R26).
 *
 *  One at a time per task (R7): two answers for the same hunk — a double key press, two panes — are taken in the
 *  order they came, so the second finds the hunk gone rather than applying it twice. The row is read when its turn
 *  comes, not when it was asked: a task removed meanwhile is refused, and the checkout is that row's own. */
export const rejectHunk = (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, id: string, want: WantedHunk): Promise<Result<string, string>> =>
  oneAtATime(`hunk:${repo}:${id}`, () => withWork(deps.store, id, async (row) => {
    const worktree = row.worktree;
    if (typeof worktree !== 'string' || worktree === '') return err(`${label(row)} has no checkout any more — /diff still reads its branch, but there is nothing to edit`);
    // Read before the hunk goes (task row 112): what is already uncommitted there is the worker's — a room's whole work
    // until its `/done` — and `commit -a` would have carried it onto the branch under your words.
    const left = await uncommittedWork(worktree);
    const taken = await toTakeBack(repo, row, want);
    if (!taken.ok) return taken;
    const hunk = taken.value;
    // Named by where it is in the file, not by where it sat in a list: a number that means something different
    // after every reject is the same trap in the message that it was in the call (R20 review).
    const where = `${hunk.file}:${String(hunk.at)}`;
    const applied = await inCheckout(worktree, ['apply', '--recount', '-'], hunk.patch);
    if (!applied.ok) return err(`that hunk no longer applies — the work has moved on: ${applied.error}`);
    if (!left.ok || left.value !== '') return ok(`took back ${where} in the checkout — left uncommitted, as the work around it is`);
    const committed = await inCheckout(worktree, ['commit', '-am', `Take back one hunk in ${hunk.file}\n\nRejected by you while reviewing ${label(row)}.`]);
    // That commit was made on the worktree's detached HEAD like any other (1.40): the branch is what the next
    // reader of this task looks at, so it follows immediately rather than at the next leg.
    await advanceBranch({ path: worktree, branch: row.branch, repo });
    // The commit runs no hook the checkout names (§1.51), but git itself may still refuse it — a signing key it
    // cannot reach. The reversal is applied either way, so say where it is rather than leaving it looking like
    // nothing happened (R17).
    return committed.ok
      ? ok(`took back ${where} — it is a commit of yours on that branch`)
      : err(`took ${where} back, but this repo refused the commit (${committed.error.split('\n')[0] ?? ''}) — it is uncommitted in ${worktree}, commit it yourself`);
  }));

/** `task.hunks`: the pane's first answer (the list and the files that fit), one file's hunks when it is opened,
 *  or every hunk for the review pane, which steps through the whole change. */
export const hunksAnswer = async (store: Store, repo: string, ask: { readonly taskId: string; readonly file?: string | undefined; readonly all?: boolean | undefined }): Promise<Result<{ readonly files?: readonly Changed[]; readonly quiet?: readonly Changed[]; readonly hunks: readonly WireHunk[] }, string>> => {
  const read = ask.file === undefined && ask.all !== true ? await paneDiff(store, repo, ask.taskId) : await hunksFor(store, repo, ask.taskId, ask.file);
  if (!read.ok) return read;
  const quiet = ask.all === true ? await quietShown(store, repo, ask.taskId) : null;
  const pane: Pane = 'hunks' in read.value ? read.value : { hunks: read.value, ...(quiet?.ok === true ? { quiet: quiet.value } : {}) };
  return ok({ ...(pane.files === undefined ? {} : { files: pane.files }), ...(pane.quiet === undefined ? {} : { quiet: pane.quiet }), hunks: pane.hunks.map((h) => ({ index: h.index, file: h.file, added: h.added, removed: h.removed, at: startsAt(h), lines: [...h.lines] })) });
};

/** A hunk as the wire carries it: where it starts in the file, not its `@@` header. */
type WireHunk = { readonly index: number; readonly file: string; readonly added: number; readonly removed: number; readonly at: number; readonly lines: readonly string[] };
