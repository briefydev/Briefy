// Which repo a path is in, as git names it: the one key everything else agrees on — the store's scope, the
// worktree root, the attachment a client gets. A client's `/tmp/x` and git's `/private/tmp/x` are one repo, and
// treating them as two would run two of everything (R7, A8).
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { lstat, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { pointerText } from './git-pointer.js';
import { attempt, err, ok, tryCatch, type Result } from './result.js';
import { gitSaid } from './sentences.js';
import { megabytes, plural } from './words.js';
import { localDay } from './time.js';
import { rawOf, type Unknown } from './schema.js';

const exec = promisify(execFile);

/** git speaks the machine's language — Homebrew's and every distro's git ship translations, and under
 *  `LC_ALL=de_DE.UTF-8` the one sentence `saidNoRepo` reads is `Kein Git-Repository …` — so every folder on such
 *  a machine would have read as "could not tell" for ever and the first-run journey with it (R20 review of this
 *  lane, 2026-09-16, verified on this Mac). Every git this file spawns is asked in the C locale, which is the
 *  sentence the readings below were measured on; `LC_ALL` outranks `LANG` and `LANGUAGE` both. */
export const GIT_ENV: Readonly<Record<string, string>> = { LC_ALL: 'C' };

/** **A git step a stop kills, waited out**: `execFile` with a signal answers the moment it sends the kill, and a `git add`
 *  still dying wrote into the `.git` a stop had just taken back (`init-repo.ts takenBack`). This settles once git has
 *  exited, killed or not — or at once, where it never started. Its exit, never its streams' close: one it started may hold
 *  those open after it. */
export const gitUntilExit = (folder: string, args: readonly string[], signal?: AbortSignal): Promise<Result<unknown, Error>> => new Promise((settle) => {
  let failed: Error | null = null;
  let exited = false;
  const git = execFile('git', ['-C', folder, ...args], signal === undefined ? {} : { signal }, (e) => {
    if (e === null || exited || git.pid === undefined) settle(e === null ? ok(undefined) : err(e));
    else failed = e;
  });
  git.once('exit', () => {
    exited = true;
    if (failed !== null) settle(err(failed));
  });
});
const run = (file: string, args: readonly string[]): Promise<{ readonly stdout: string; readonly stderr: string }> => exec(file, [...args], { encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });

/** macOS serves /tmp, /var and /etc through /private, so the same file has two spellings and only one of them
 *  comes back from git. Every comparison between a path someone typed and a path we resolved goes through this. */
export const canonicalPath = (path: string): string => path.replace(/^\/private(?=\/(tmp|var|etc)(\/|$))/u, '');

/** git's one answer that is about the **folder**: it is not in a repository. Every other failure is about the
 *  **moment** — a process that could not be spawned, a folder git could not enter, a timeout, a `commondir`
 *  naming nothing — and every one of them used to come back as the same `''` as "no repo". `''` is the reading
 *  with consequences: a live attachment is dropped for it and its pool with it, a folder that held a repo is set
 *  aside as "empty now" and its checkouts removed, and "set it up" is offered over a project that is there (R20
 *  review of repo-identity, row 4). Exit 128 carries both kinds, so the sentence is what tells them apart —
 *  measured on git 2.50.1, 2026-09-16: a folder git has never seen says `not a git repository (or any of the
 *  parent directories)`, a `.git` file naming a gitdir that is gone says `not a git repository: <path>`, a
 *  folder that is gone says `cannot change to`, a bad `commondir` says `Invalid path`; a git that never ran has
 *  no sentence at all (`spawn git ENOENT`, a `SIGTERM` on a timeout). */
const NOT_A_REPOSITORY = 'not a git repository';
const saidNoRepo = (e: Error): boolean => e.message.includes(NOT_A_REPOSITORY);

/** `--verify --quiet` exits 1 and says nothing where the ref does not resolve; a fatal error is still 128 and
 *  spoken. So an unborn HEAD is git's quiet no, and anything louder is not a folder with no commits. */
const saidNoRef = (e: Error): boolean => 'code' in e && e.code === 1;

const NOT_ON_PATH = 'git was not found on the PATH this daemon was started with';
const reasonOf = (e: Error): string => ('code' in e && e.code === 'ENOENT' ? NOT_ON_PATH : gitSaid(e.message));

/** What is said when git could not answer whether a folder is a project — not "no", and not "yes". Nothing is
 *  decided on it: the caller stops here, and the next attach asks again. */
const couldNotTell = (folder: string, e: Error): string => `briefy could not tell whether ${basename(folder) || folder} is a git project — ${reasonOf(e)}; nothing was changed, try again`;

/** The repo's toplevel; `''` when git says in so many words that this path is not in one; and the sentence
 *  above when git could not answer, which no caller may read as either. */
export const repoRoot = async (cwd: string): Promise<Result<string, string>> => {
  const r = await tryCatch(() => run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']));
  if (r.ok) return ok(r.value.stdout.trim());
  return saidNoRepo(r.error) ? ok('') : err(couldNotTell(cwd, r.error));
};

/** The three things a folder can be, and the only three the offer has to tell apart: one git has never seen,
 *  one git has but HEAD has not (`git init` and nothing committed — a task branch forks from HEAD, so it cannot
 *  run there either), and one that is ready. Both calls, because a single failure means two different things:
 *  a missing HEAD, and a directory git cannot read at all. Each answer is given only on git's own word for it;
 *  a failure that is neither is "could not tell", so a folder is never offered `git init` because git was slow. */
export type FolderState = 'fresh' | 'unborn' | 'repo';

/** What the first task does about a repo with no commit, on every dial: it needs one, and who is asked is the dial's. */
export const FIRST_COMMIT_NEXT = 'your first task needs a first commit: Briefy asks before it makes one, or on full-auto makes it and says so';

export const folderState = async (folder: string): Promise<Result<FolderState, string>> => {
  const isRepo = await tryCatch(() => run('git', ['-C', folder, 'rev-parse', '--git-dir']));
  if (!isRepo.ok) return saidNoRepo(isRepo.error) ? ok('fresh') : err(couldNotTell(folder, isRepo.error));
  const head = await tryCatch(() => run('git', ['-C', folder, 'rev-parse', '--verify', '--quiet', 'HEAD']));
  if (head.ok) return ok('repo');
  return saidNoRef(head.error) ? ok('unborn') : err(couldNotTell(folder, head.error));
};

/** The branch a checkout is on, read straight out of `HEAD`: two screens draw this on a row that redraws with
 *  the board, and a git process per row is a spawn too many. Empty when HEAD is detached — a sha is not a name —
 *  or when there is no readable HEAD at all.
 *
 *  It lives in `core` because both sides need it and neither may import the other: the daemon puts it on every
 *  `repos.list` row, and the client's own folder browser puts it beside a folder that is already a repo (§C11).
 *
 *  `.git` is a directory in a normal checkout and a *file* in a linked worktree, holding `gitdir: <path>`. Only
 *  the first was read once, so a repo opened at a worktree showed no branch at all. */
const HEAD_REF = /^ref:\s+refs\/heads\/(.+)$/u;
// The path starts past the blanks (row 41): from inside them, before a break, it cost the square of the run.
const GIT_DIR = /^gitdir:\s*(?!\s)(.+)$/u;

/** The git dir, and whether `.git` was a *file* pointing at it — a linked worktree — rather than the dir itself. */
type GitDir = { readonly dir: string; readonly linked: boolean };

const gitDirOf = (repo: string): GitDir => {
  const dot = join(repo, '.git');
  // A `.git` that is a directory is no pointer, and reads as none.
  const named = GIT_DIR.exec(pointerText(dot) ?? '')?.[1] ?? '';
  return named === '' ? { dir: dot, linked: false } : { dir: resolve(repo, named), linked: true };
};

/** What `.git/HEAD` says, and whether it has anything to point at.
 *
 *  A repo `git init` has just made **names a branch from its first second** — `.git/HEAD` reads
 *  `ref: refs/heads/main` before a single commit exists (verified by hand, 2026-09-08) — so the branch alone
 *  cannot tell `no commits yet` from `on main`, and a row that says one when it means the other is a row that
 *  lies. What tells them apart is whether the ref resolves: a loose file under `refs/heads`, or a line in
 *  `packed-refs`. Two file reads, no spawn — the rail redraws with the board, and a git process per row is a
 *  spawn too many. */
export const headOf = (repo: string): { readonly branch: string; readonly born: boolean } => {
  const { dir } = gitDirOf(repo);
  const head = pointerText(join(dir, 'HEAD'));
  if (head === null) return { branch: '', born: false };
  const branch = HEAD_REF.exec(head)?.[1] ?? '';
  // Detached: HEAD is a sha, which is a commit by definition. No name to show, and nothing unborn about it.
  if (branch === '') return { branch: '', born: true };
  // A linked worktree's branches are in the store it shares.
  const shared = commonDirOf(repo);
  const refs = shared.ok ? shared.value : dir;
  const loose = attempt(() => statSync(join(refs, 'refs', 'heads', branch)).isFile());
  if (loose.ok && loose.value) return { branch, born: true };
  const packed = attempt(() => readFileSync(join(refs, 'packed-refs'), 'utf8'));
  return { branch, born: packed.ok && packed.value.split('\n').some((line) => line.endsWith(` refs/heads/${branch}`)) };
};

export const branchOf = (repo: string): string => headOf(repo).branch;

/** `~/Desktop`, not `/Users/you/Desktop`. Home is the half of a path a person already knows, and every surface
 *  that names a folder to a reader says it the same way (R7): the offer's card, the sidebar's second line when
 *  two repos share a name, and the sentence a switch says when it could not open one.
 *
 *  **Both sides go through `canonicalPath` first** (§23.4). A repo's path comes back from git and home comes out
 *  of the environment, so on a checkout under `/tmp` or `/var` the two are the same place spelled two ways —
 *  driving it printed `main · /private/tmp/p4home/Desktop` on a row whose home was `/tmp/p4home` (R27). */
export const underHome = (path: string, home: string): string => {
  const at = canonicalPath(path);
  const mine = canonicalPath(home);
  return at === mine ? '~' : at.startsWith(`${mine}/`) ? `~${at.slice(mine.length)}` : at;
};

/** How a path under home begins when it is spelled from it (`underHome`). */
export const FROM_HOME = '~/';
/** …and back (Track 1, 2026-11-29): a drop under home is mentioned `~/Downloads/a.mov` (`ui/drop.ts`), and every reader
 *  of a mention reads it as the path it names under this home — never a folder named `~` where it is read. */
export const fromHome = (path: string, home: string): string => (path.startsWith(FROM_HOME) ? join(home, path.slice(FROM_HOME.length)) : path);

/** The git dir a checkout's config lives in: the `.git` directory, or for a linked worktree the common dir its
 *  `commondir` file names — `git config --local` writes there, so that is where the id is read from.
 *
 *  **`commondir` is read only behind a `.git` file.** git itself honours one inside a `.git` directory too
 *  (measured 2026-09-16, 2.50.1), and no checkout of its own ever writes one there — so a `commondir` in a main
 *  checkout's `.git` is a file somebody else put there, and once a worker could be that somebody: one file, and the
 *  id read here was whatever repo the worker named, on which the next attach dropped every worker, set the developer's
 *  memory aside and removed every sibling checkout (R20 review of repo-identity, row 5). The main checkout's
 *  own `.git` is what is read, and a linked worktree's `commondir` is followed only to a store that actually
 *  holds its git dir (`.git/worktrees/<name>` lies inside `.git`): a `commondir` pointed anywhere else is not
 *  followed — it is refused, and the caller reads "cannot tell". One naming a folder inside the git dir itself — the
 *  common folder of its own a checkout Briefy cut has (`checkout-common.ts`) — answers with the store that holds the
 *  git dir, whose links that folder is made of. */
export const commonDirOf = (repo: string): Result<string, Error> => {
  const { dir, linked } = gitDirOf(repo);
  if (!linked) return ok(dir);
  const common = pointerText(join(dir, 'commondir'));
  if (common === null) return ok(dir);
  const at = resolve(dir, common);
  const holder = dirname(dirname(dir));
  if (at.startsWith(`${dir}${sep}`) && basename(dirname(dir)) === 'worktrees') return ok(holder);
  return dir.startsWith(`${at}${sep}`) ? ok(at) : err(new Error(`${dir} names a commondir outside itself, ${at} — not followed`));
};

/** The checkout a linked worktree was cut from — the main one, whose `.git` holds the object store they share — read
 *  with no spawn; `repo` itself where it is the main one, or where its store is no main checkout's `.git`. */
export const mainCheckoutOf = (repo: string): string => {
  const common = commonDirOf(repo);
  return common.ok && basename(common.value) === '.git' ? dirname(common.value) : repo;
};

const SECTION = /^\s*\[([^\]]+)\]\s*$/u;
const ID_LINE = /^\s*id\s*=\s*"?([^"\s]+)"?\s*$/u;

/** The `briefy.id` in a repo's own git config — what a re-attach compares before trusting a cached attachment —
 *  read with no spawn: a `git config` here queued behind the pool's `worktree add` on every reconnect. `null` is a
 *  config with no id; an error is a config that could not be read at all, which the caller treats as "cannot
 *  tell" rather than as a different repo. */
export const repoIdOf = (repo: string): Result<string | null, Error> => {
  const common = commonDirOf(repo);
  if (!common.ok) return common;
  return attempt(() => {
    let section = '';
    for (const line of readFileSync(join(common.value, 'config'), 'utf8').split('\n')) {
      const head = SECTION.exec(line);
      if (head) section = (head[1] ?? '').trim().toLowerCase();
      else if (section === 'briefy') {
        const id = ID_LINE.exec(line)?.[1];
        if (id !== undefined) return id;
      }
    }
    return null;
  });
};

/** The root commits of every branch, sorted — `[]` when nothing is committed yet. Walks the whole history, so it
 *  is read once per repo when its mark is made, never on the attach path. */
export const rootsOf = async (repo: string): Promise<readonly string[]> => {
  const r = await tryCatch(() => run('git', ['-C', repo, 'rev-list', '--max-parents=0', '--all']));
  return r.ok ? r.value.stdout.split('\n').map((s) => s.trim()).filter((s) => s !== '').sort() : [];
};

const BASES_TRIED = 5;

/** Whether any of these commits is in this repo's history: the newest few task bases, one `cat-file -e` each, and
 *  the first hit ends it. What tells "this store's rows were written about the repo here" from "about the one
 *  that used to be here" when no mark was ever made. */
export const basesPresent = async (repo: string, shas: readonly string[]): Promise<boolean> => {
  for (const sha of shas.filter((s) => s !== '').slice(-BASES_TRIED).reverse()) {
    if ((await tryCatch(() => run('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`]))).ok) return true;
  }
  return false;
};

/** Where a repo's rows go when its path turns out to hold a different repo: a spelling no folder can have, so it
 *  is never a sidebar row, while `/repo` still lists it and `^Z` still brings it back. The id is the mark's
 *  `briefy.id` (or `legacy`, for rows written before marks existed); eight characters tell two set-asides apart.
 *
 *  The `@` alone names nothing: it is in real paths — an npm scope's folder, `site@2024` — and every one of them
 *  was read as a set-aside, named after the folder above the `@`, its rows an "earlier project", `/repo archive
 *  tools` answering "no repo named tools" while the sidebar said tools (R20 review, M10). What no folder can have
 *  is a tail that is the id of the mark stored at that very key, which is what `setAside` writes there and what
 *  `asideFolder` asks for. */
const ID_SHOWN = 8;
const asideTail = (id: string): string => `@${id.slice(0, ID_SHOWN)}`;
export const previousKey = (repo: string, id: string): string => `${repo}${asideTail(id)}`;

/** The folder a set-aside key was made from, given the id its mark carries; `null` for a key that is a folder of
 *  its own, `@` or no `@`. */
export const asideFolder = (key: string, id: string): string | null => {
  const tail = asideTail(id);
  return key.length > tail.length && key.endsWith(tail) ? key.slice(0, -tail.length) : null;
};

/** What a set-aside is called on every screen: its folder's name and when it was last seen, never the key. */
export const asideLabel = (folder: string, until: number): string => `${basename(folder) || folder} (until ${localDay(until)})`;

/** How a path came to hold what it holds, said once (R7) by the daemon that found out and every client that hears
 *  it. `new`: a different repo at a path briefy knew; `legacy`: rows from before marks existed, on a folder that
 *  was rebuilt; `bare`: the folder holds no git project now and what was here is set aside; `moved`: a repo's id
 *  turned up at a new path, its rows came along; `back`: a repo put back where its set-aside rows were. */
export type Renewed = { readonly name: string; readonly label: string; readonly tasks: number; readonly facts: number; readonly how: 'new' | 'legacy' | 'bare' | 'moved' | 'back' | Unknown; readonly from?: string | undefined };

export const renewedLine = (e: Renewed): string => {
  const kept = `${plural(e.tasks, 'task')} and ${plural(e.facts, 'note')}`;
  switch (e.how) {
    case 'new':
      return `${e.name} is a new project in a folder briefy already knew. The old ${e.name}'s ${kept} are set aside, not deleted — /repo lists them as "${e.label}"; ^Z keeps them for this folder instead`;
    case 'legacy':
      return `${e.name} was rebuilt since briefy last saw it. The earlier ${e.name}'s ${kept} are set aside — /repo lists them as "${e.label}"; ^Z keeps them for this folder`;
    // What the attach knows is that git has no project here — not that the folder is empty. `rm -rf .git` in a
    // full project lands here too, and "this folder is empty now" told that person their files were gone (M8).
    case 'bare':
      return `this folder has no git project in it now; the ${e.name} that used to be here is set aside — /repo lists it as "${e.label}", ^Z keeps it for this folder`;
    case 'moved':
      return `${e.name} is ${e.from ?? e.name}, moved — its ${kept} came along`;
    case 'back':
      return `${e.name} is back — its ${kept} are back with it`;
    default:
      return `${e.name} changed where it stands (${rawOf(e.how)}) — /repo lists what briefy keeps for it, as "${e.label}"`;
  }
};

/** Whether a path is no longer on disk, as the OS says so to `look`; a path that cannot be looked at, such as one on a
 *  drive that does not answer, counts as there. Asked off the daemon's thread, which a look at a dead drive would stop. */
export const goneFromDisk = async (path: string, look: (path: string) => Promise<unknown> = stat): Promise<boolean> => {
  const seen = await tryCatch(() => look(path));
  return !seen.ok && isGone(seen.error);
};
/** The OS saying a path is not there: no entry, or a parent that is no longer a folder. Any other error is no answer. */
const isGone = (error: Error): boolean => 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
/** Which of `paths` under `root` are there, by `lstat`, so a dangling link is; an error for any the OS gave no answer on. */
export const onDisk = async (root: string, paths: readonly string[]): Promise<Result<readonly string[], string>> => {
  const looks = await Promise.all(paths.map((p) => tryCatch(() => lstat(join(root, p)))));
  const unseen = looks.flatMap((l, i) => (l.ok || isGone(l.error) ? [] : [`${paths[i] ?? ''}: ${l.error.message}`]));
  return unseen.length > 0 ? err(unseen.join('; ')) : ok(paths.filter((_, i) => looks[i]?.ok === true));
};

/** What is said about a folder that is no longer on disk — the one failure a person can act on, so the sentence
 *  names the act. One owner, because both ends say it (R7): the daemon's pick, which is what the relay and the
 *  phone hear, and the client's own switch. Never an errno and never the path a syscall printed at it (R17). */
export const goneFrom = (path: string, home: string): string => {
  const name = basename(path) || path;
  return `${name} is gone from ${underHome(dirname(path), home)} — /repo archive ${name} removes the row`;
};

/** What is said when a project has left briefy (E7) — the short form, for the corner card and for any client
 *  that hears the event without having typed the line. One owner beside `goneFrom` and for the same reason: the
 *  daemon that did it and every client watching say the one sentence, so a toast and the transcript's record can
 *  never come to disagree about what was given back. */
/** `1 working copy`, `3 working copies`: what briefy's own checkouts of a repo are called to a person. */
export const workingCopies = (n: number): string => (n === 1 ? '1 working copy' : `${String(n)} working copies`);

export const leftBriefy = (e: { readonly name: string; readonly removed: boolean; readonly worktrees: number; readonly bytes: number; readonly label?: string | undefined }): string =>
  e.label !== undefined
    ? hiddenAside(e.label)
    : e.removed
      ? `${e.name} is out of briefy — ${e.worktrees === 0 ? '' : `${workingCopies(e.worktrees)} (${megabytes(e.bytes)}) cleaned up; `}your folder is untouched; ^Z puts it back`
      : `${e.name} is out of the sidebar — everything about it is kept; /repo add puts it back`;

/** A set-aside taken off `/repo`'s list, and put back on it (E7 on a set-aside, M7). Neither sentence names the
 *  sidebar or `/repo add`: a set-aside was never a row, and its key is no folder to add. The line is the whole of
 *  what leaving touches — nothing on disk is briefy's under a set-aside's key. */
export const hiddenAside = (label: string): string => `${label} is hidden from /repo — nothing is deleted; ^Z lists it again`;
export const listedAgain = (label: string): string => `${label} is listed by /repo again`;

/** What `briefy` started in a folder you removed says first: why the row is not there, why the room is empty — leaving
 *  started its chat again (task row 104) — and the two ways back. */
export const removedNote = (repo: string, home: string): string => {
  const name = basename(repo) || repo;
  return `${name} is not in the sidebar — you removed it earlier, and its earlier chat is put away. /repo add ${underHome(repo, home)}, or a task, puts the folder back`;
};

/** **The chat follows the sidebar**: `briefy` started in a folder you removed opens the chat on a folder that is
 *  listed, and says which, and how the removed one comes back. With the sidebar on one project and the chat on another,
 *  a conversation searches the wrong one. */
export const openedInstead = (removed: string, opened: string, home: string): string => {
  const name = basename(removed) || removed;
  return `${name} is not in the sidebar — you removed it — so this chat is ${basename(opened) || opened}'s. /repo add ${underHome(removed, home)} puts ${name} back`;
};

/** The same, as it happens: the folder this chat stood in left the sidebar, or a folder joined while it was out of it. */
export const chatFollowed = (left: string, now: string): string => `${left} is out of the sidebar — this chat is ${now}'s now`;

/** A task line typed in a repo you archived put its row back (repos.ts). */
export const backForWork = (name: string): string => `${name} is back in the sidebar — you asked for work here`;
