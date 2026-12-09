// Making the folder a repo, once the developer has said so on the card.
//
// The order is the whole point: the ignore file is written **before** the first commit, so what the card
// counted is what lands. A first commit is `git add -A` and it cannot be undone by `/merge` or `^Z` — the one
// act in Briefy that reaches outside every worktree and stays there.
import { execFile } from 'node:child_process';
import { lstat, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { cancellationSignal, withoutCancellation } from '../core/abort.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { fileSize } from '../core/words.js';
import { ensureBorn } from '../workers/born.js';
import { DISKS, type Disks } from './copied-in.js';
import { CANCELLED } from './dispatch.js';
import type { Inspection } from './inspect.js';
import type { FolderState } from '../core/repo.js';

const run = promisify(execFile);

/** `git init -b main` would be the obvious line, and it needs git ≥ 2.28. v1 targets Linux and WSL2, where a
 *  distro git can be older, and nothing else in the repo sets a floor that high — so the branch is named the
 *  long way rather than raising the requirement for one flag. */
const nameTheBranch = async (folder: string): Promise<void> => {
  await tryCatch(() => run('git', ['-C', folder, 'symbolic-ref', 'HEAD', 'refs/heads/main']));
};

export type Initialised = { readonly files: number; readonly ignored: boolean };

/** The nearest folder that is there, at or above `path`: Briefy's checkouts folder before its first task. */
const nearest = async (path: string): Promise<string> => {
  for (let at = path; ; at = dirname(at)) {
    if ((await tryCatch(() => stat(at))).ok || dirname(at) === at) return at;
  }
};

/** **Room for the safety net and the task's own copy, asked before anything is written** (the owner, 2026-11-30): git
 *  keeps a whole copy of every file in the first commit, on the folder's disk, and the task's checkout writes each file
 *  once more on the disk Briefy keeps its work on — the same disk, most often, where both count. Null where it fits. */
export const roomForSetup = async (folder: string, bytes: number, disks: Disks = DISKS, work: string = paths.worktrees): Promise<string | null> => {
  if (bytes === 0) return null;
  const checkouts = await nearest(work);
  const apart = (await disks.disk(checkouts)) !== (await disks.disk(folder));
  const free = await disks.free(folder);
  const takes = apart ? bytes : bytes + bytes;
  const why = apart ? `${fileSize(bytes)} for its safety net (git)` : `${fileSize(bytes)} for its safety net (git) and ${fileSize(bytes)} for the task’s own copy`;
  if (takes > free) return `there is not room on this disk: the folder needs ${fileSize(takes)} — ${why} — and the disk has ${fileSize(free)} free. free some space; nothing was written`;
  const elsewhere = apart ? await disks.free(checkouts) : free;
  return !apart || bytes <= elsewhere ? null : `there is not room for the task’s own copy: it needs ${fileSize(bytes)} on the disk Briefy keeps its work on, which has ${fileSize(elsewhere)} free. free some space; nothing was written`;
};

/** The person's index as it was before this birth staged anything, where it was read: its place (git's own answer —
 *  `.git` can be a file, in a linked worktree or a submodule), its bytes or none, and whether a lock was there already. */
type Index = { readonly path: string; readonly bytes: Buffer | null; readonly locked: boolean };
/** What this birth wrote, as it goes: what a stop before the first commit takes back. `index` null: not read, so
 *  nothing of it is put back. */
type Made = { git: boolean; ignore: boolean; index: Index | null };

/** The index git keeps for `folder`, read before anything is staged; null where git cannot name it. */
const indexOf = async (folder: string): Promise<Index | null> => {
  const named = await tryCatch(() => run('git', ['-C', folder, 'rev-parse', '--git-path', 'index']));
  if (!named.ok) return null;
  const path = resolve(folder, named.value.stdout.trim());
  const [bytes, lock] = await Promise.all([tryCatch(() => readFile(path)), tryCatch(() => stat(`${path}.lock`))]);
  return { path, bytes: bytes.ok ? bytes.value : null, locked: lock.ok };
};

/** **A stop before the first commit takes back what Briefy made** (the owner, 2026-11-30): the `.git` it made, the
 *  `.gitignore` it wrote, and — in a repo you made yourself — your index as it was, with the lock a killed `git add` of
 *  Briefy's left (never one that was there before). Then the stop goes on up. */
const takenBack = async (folder: string, made: Made, stop: AbortSignal): Promise<never> => {
  if (made.git) await rm(join(folder, '.git'), { recursive: true, force: true });
  else if (made.index !== null) {
    const { path, bytes, locked } = made.index;
    if (!locked) await tryCatch(() => rm(`${path}.lock`, { force: true }));
    await tryCatch(() => (bytes === null ? rm(path, { force: true }) : writeFile(path, bytes)));
  }
  if (made.ignore) await rm(join(folder, '.gitignore'), { force: true });
  throw stop.reason instanceof Error ? stop.reason : new Error(CANCELLED);
};

/** A git step the stop kills where it is: `git add` over gigabytes of clips is the long one. */
const step = (folder: string, args: readonly string[], stop: AbortSignal | undefined): Promise<Result<unknown, Error>> =>
  tryCatch(() => run('git', ['-C', folder, ...args], stop === undefined ? {} : { signal: stop }));

/** `git init` where there is no repo, the ignore file where there is none, then the first commit of what is
 *  there. Safe to call on a repo that already exists with no commits — that is the unborn case, and it wants
 *  the commit without the init. `drops`: the files Briefy copied into a project it made for them (`offer-init.ts`).
 *  The room it needs is asked first (`roomForSetup`); the call's stop is heard up to the first commit, never in it.
 *  `files`: the ones Briefy wrote for a phone's new project — the commit holds exactly those, and runs no hook
 *  (`born.ts Birth`). */
export const initRepo = async (folder: string, what: Inspection, state: FolderState, o: { readonly drops?: readonly string[] | undefined; readonly files?: readonly string[]; readonly disks?: Disks; readonly work?: string } = {}): Promise<Result<Initialised, string>> => {
  const short = await roomForSetup(folder, what.bytes ?? 0, o.disks, o.work);
  if (short !== null) return err(short);
  const stop = cancellationSignal();
  // Out of the call's scope, so no git step is cut off half-written: the stop is heard between steps, and kills `git add`.
  return withoutCancellation(() => initialised(folder, what, { state, drops: o.drops ?? [], files: o.files ?? [], stop }));
};

/** `git init`, said in `made`: **`fresh` covers a leftover `.git` too** (the read of #552), so only one this birth made is
 *  ever removed, and a leftover's index is put back. Null where it worked, else why not. */
const initHere = async (folder: string, made: Made): Promise<string | null> => {
  const before = await tryCatch(() => lstat(join(folder, '.git')));
  const init = await tryCatch(() => run('git', ['init', '-q', folder]));
  if (!init.ok) return `git init failed: ${init.error.message}`;
  made.git = !before.ok;
  if (before.ok) made.index = await indexOf(folder);
  await nameTheBranch(folder);
  return null;
};

/** `add -A`, unless the first commit holds only the files a phone sent, which it adds by name itself. */
const stagedAll = async (folder: string, files: readonly string[], stop: AbortSignal | undefined): Promise<void> => {
  if (files.length === 0) await step(folder, ['add', '-A'], stop);
};

const initialised = async (folder: string, what: Inspection, { state, drops, files, stop }: { readonly state: FolderState; readonly drops: readonly string[]; readonly files: readonly string[]; readonly stop: AbortSignal | undefined }): Promise<Result<Initialised, string>> => {
  // A repo you made yourself: your index is read before anything can be taken back, so a stop never loses it.
  const made: Made = { git: false, ignore: false, index: state === 'fresh' ? null : await indexOf(folder) };
  const heard = async (): Promise<void> => { if (stop?.aborted === true) await takenBack(folder, made, stop); };
  // git's answer, not `existsSync('.git')`. A `.git` directory can be there and not be a repository — an old
  // worktree teardown leaves one holding `objects` and `refs` with no `HEAD` and no `config`, and git says
  // "not a git repository" to it. Trusting the directory meant skipping `git init` and then failing the first
  // commit against a folder that was never initialised (found in the owner's own rail, 2026-09-06).
  await heard();
  if (state === 'fresh') {
    const init = await initHere(folder, made);
    if (init !== null) return err(init);
  }
  // Asked again here, not only at inspect time: the card can sit open for minutes, and a developer who writes
  // their own `.gitignore` in that gap must keep it — briefy proposes one only where there is none, and that
  // promise has to hold at the moment of writing, not at the moment of counting (R20 review).
  const ignored = what.ignore !== '' && !existsSync(join(folder, '.gitignore'));
  if (ignored) {
    const written = await tryCatch(() => writeFile(join(folder, '.gitignore'), what.ignore, 'utf8'));
    if (!written.ok) return err(`could not write .gitignore: ${written.error.message}`);
    made.ignore = true;
  }
  // **A dropped file is in the first commit whatever the ignore file says** (the owner, 2026-11-29): it was dropped to be
  // worked on, and a task's checkout is cut from this commit — a crash's `app.log` under `*.log` was left out of it. By
  // name and literally (`checks.ts commitOnly`'s way): `Wedding [4K].mp4` is that file, never a pattern.
  await heard();
  if (drops.length > 0) {
    const kept = await step(folder, ['--literal-pathspecs', 'add', '-f', '--', ...drops], stop);
    await heard();
    if (!kept.ok) return err(`could not keep the dropped files: ${kept.error.message}`);
  }
  // Everything staged here, where the stop kills it: the first commit's own `add -A` then has nothing left to take.
  // A phone's files are not: the first commit adds them by name, with no hook and no monitor (`born.ts`).
  await stagedAll(folder, files, stop);
  await heard();
  // `takeTree` is the consent the card just collected, and this is the only place besides it that passes it.
  const born = await ensureBorn(folder, { takeTree: true, files });
  return born.ok ? ok({ files: what.takes, ignored }) : err(born.error.message);
};
