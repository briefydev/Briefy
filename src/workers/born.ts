// A task branch forks from HEAD, and a repo with no commits has none: `git worktree add -b` dies on the unborn
// HEAD and the retry asks for a branch that was never made — "fatal: invalid reference: briefy/task-5" on the
// owner's freshly `git init`ed repo (R27). Before any branch forks, the repo is born.
//
// What is born is the question. `git add -A` on an unborn repo takes *everything* sitting in the folder, and
// this used to run with no card and no line: a `.env` with live keys, a private key and a scratch file went
// into "first commit (briefy initialised this repo)" the moment a task started — measured 2026-09-04 (R27).
// The offer on the tty asks before it does that (`init-here.ts`), and only that offer may take the tree. Every
// other caller births an *empty* repo, which is free, and refuses a folder that has anything to lose — with the
// sentence that says what to do. Committing a developer's untracked files is not a side effect of starting work.
import { err, ok, type Result } from '../core/result.js';
import { gitSaid } from '../core/sentences.js';
import type { Decision, PermissionRequest } from './adapter.js';
import { CLOSED } from './daemon-git.js';
import { ensureCommitIdentity, gitIn } from './worktree.js';
import { headOf } from '../core/repo.js';

const FIRST_COMMIT = ['commit', '--allow-empty', '-m', 'first commit (briefy initialised this repo)'];

export type Born = 'already' | 'made';
/** `takeTree` is consent, and only the offer that asked for it passes it (R11: irreversible, so it is asked).
 *  `files`, when there are any, are the tree: the ones Briefy wrote for a phone's new project (`harness/start-files.ts`).
 *  They are added by name, past any ignore rule, and the commit runs no hook and no monitor (`CLOSED`): a hook of the
 *  developer's could run what the phone sent, and nobody at the desk saw it. */
export type Birth = { readonly takeTree: boolean; readonly files?: readonly string[] };

/** What is sitting in an unborn repo, tracked or not — the files a first commit would swallow. */
const waiting = async (repo: string): Promise<readonly string[]> => {
  const listed = await gitIn(repo, ['status', '--porcelain', '--untracked-files=all']);
  return listed.ok ? listed.value.split('\n').filter((l) => l.trim() !== '') : [];
};

const commit = async (repo: string, closed: readonly string[] = []): Promise<Result<Born, Error>> => {
  const identity = await ensureCommitIdentity(repo);
  if (!identity.ok) return err(identity.error);
  const committed = await gitIn(repo, [...closed, ...FIRST_COMMIT]);
  return committed.ok ? ok('made') : err(committed.error);
};

/** **A first commit takes what the card counted, or nothing** (the review of 2026-11-29): an `add -A` that failed — the
 *  disk full under 30 GB of clips, a file it may not read — was let through, and the commit made empty, which the birth
 *  then reported as "N files copied in and kept in its safety net". It fails in a sentence instead, with git's reason. */
const taken = async (repo: string): Promise<Result<string, Error>> => {
  const added = await gitIn(repo, ['add', '-A']);
  return added.ok ? added : err(new Error(`git could not take the files into the first commit — ${gitSaid(added.error.message)}`));
};

/** The files named and nothing else, in the first commit. One git would not add fails it: an empty commit is not them. */
const commitOf = async (repo: string, files: readonly string[]): Promise<Result<Born, Error>> => {
  const added = await gitIn(repo, [...CLOSED, 'add', '-f', '--', ...files]);
  return added.ok ? commit(repo, CLOSED) : err(added.error);
};

const birth = async (repo: string, o: Birth): Promise<Result<Born, Error>> => {
  if ((await gitIn(repo, ['rev-parse', '--verify', 'HEAD'])).ok) return ok('already');
  if (o.takeTree && o.files !== undefined && o.files.length > 0) return commitOf(repo, o.files);
  const held = await waiting(repo);
  if (!o.takeTree && held.length > 0) return err(new Error(`this repo has no commits yet and ${String(held.length)} uncommitted file${held.length === 1 ? '' : 's'} — a task's branch forks from HEAD, and briefy will not commit your files for you: commit what you want tracked (or ignore it) and start the task again`));
  const added = o.takeTree ? await taken(repo) : ok('');
  return added.ok ? commit(repo) : added;
};

/** One birth per repo at a time: the warm slots and the first task raced their rev-parse past each other and an
 *  empty repo got two first commits (seen when this was driven by hand). A born repo stays born, so the settled
 *  promise is the cache — a *refusal* is not, or committing the files it named would never unblock the task.
 *
 *  Born stays born **until its `.git` is not the one it was born in**. The owner deleted a repo and made a new
 *  folder at its path while the daemon ran; the memo said "born" of a HEAD that no longer existed, so `git init`
 *  there never got its first commit and `worktree add … HEAD` died on it (2026-09-15). A settled success is
 *  answered for only while HEAD still resolves — two file reads, no spawn — and a pending birth stays pending. */
const births = new Map<string, Promise<Result<Born, Error>>>();
const born = new Set<string>();

export const ensureBorn = async (repo: string, o: Birth = { takeTree: false }): Promise<Result<Born, Error>> => {
  if (born.has(repo) && !headOf(repo).born) {
    births.delete(repo);
    born.delete(repo);
  }
  const pending = births.get(repo) ?? birth(repo, o);
  births.set(repo, pending);
  // A birth that threw — its git refused by a stopped call — leaves the memo too, or the folder could never become a
  // repo again until the daemon restarted (the read of the drop build's third round).
  const settled = await pending.catch((error: unknown) => {
    births.delete(repo);
    throw error;
  });
  if (settled.ok) born.add(repo);
  else births.delete(repo);
  return settled;
};

/** The question the developer answers before their folder becomes a commit. It reads as reaching OUTSIDE every
 *  worktree because it does — this writes to the developer's own checkout, not a worker's copy — so it is a card
 *  on every dial, like any other act out there, and no profile turns it into silence (`harness/modes.ts`). */
const askToTake = (repo: string, files: readonly string[]): PermissionRequest => ({
  tool: 'command',
  input: { command: `git -C ${repo} add -A && git commit` },
  what: `make the first commit in ${repo}: ${String(files.length)} file${files.length === 1 ? '' : 's'}, untracked ones included`,
  blastRadius: 'the first commit on your own checkout, OUTSIDE every worktree',
  reversible: false,
});

/** A repo with no commits, born with the developer's word for it. Free when there is nothing there to lose; a
 *  card when the folder holds anything, because a first commit takes all of it and cannot be undone by `/merge`
 *  or `^Z`. Refused, the task says what to commit rather than starting on a tree nobody agreed to. */
export const bornWithConsent = async (repo: string, ask: (req: PermissionRequest) => Promise<Decision>): Promise<Result<Born, Error>> => {
  const free = await ensureBorn(repo);
  if (free.ok) return free;
  const files = await waiting(repo);
  if (files.length === 0) return free;
  const answer = await ask(askToTake(repo, files));
  return answer === 'allow' || answer === 'always' ? ensureBorn(repo, { takeTree: true }) : free;
};
