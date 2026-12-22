// The daemon's half of the diff reader (`diff-thread.ts`): a diff git wrote is handed to the thread, which reads it
// into hunks, and the daemon's loop goes on answering everyone else meanwhile — as it does while the thread lists a
// checkout's files or reads its state. Each question takes a seat of its own and lets go once answered, so the thread
// runs only while it is asked something (`thread-hub.ts`); should it stop first, the question is answered with why,
// and the next one starts another.
import { join } from 'node:path';
import type { Hunk, Taken, WantedHunk } from '../core/hunks.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { wholeWritten } from './jail-written.js';
import type { RepoState } from '../core/repo-state.js';
import { stampNow } from '../providers/file-stamp.js';
import type { FromThread, ToThread } from './diff-thread.js';
import { shelf } from './kept-answers.js';
import { askThread, threadHub, type Ear } from './thread-hub.js';
import { gitDirsNow, inGitTurn } from './worktree.js';

const hub = threadHub<ToThread, FromThread, Ear<FromThread>>({ path: 'workers/diff-thread', named: 'the diff reader', closed: 'the diff reader closed before it answered' });

/** What a thread answering some other question than the one asked is told as: never taken for the answer. */
const ASKED_ELSE = 'the diff reader answered another question';

/** One question for the thread (`askThread`). A read the thread says failed is thrown, as the same read on the loop
 *  threw it, so the caller's handler says it as it always did (`serve.ts settled`). */
const ask = async (question: (k: number) => ToThread): Promise<Result<FromThread, string>> => {
  const read = await askThread(hub, question);
  if (read.ok && read.value.t === 'failed') throw new Error(read.value.why);
  return read;
};

/** The hunks of a diff — of only the whole files that fit `cut` characters, when there is one. */
export const hunksOff = async (diff: string, cut: number | null = null): Promise<Result<readonly Hunk[], string>> => {
  const read = await ask((k) => ({ k, t: 'hunks', diff, cut }));
  if (!read.ok) return read;
  return read.value.t === 'hunks' ? ok(read.value.hunks) : err(ASKED_ELSE);
};

/** The wanted hunk in a diff, ready to take back: null once it is not in it any more. */
export const takeOff = async (diff: string, want: WantedHunk): Promise<Result<Taken | null, string>> => {
  const read = await ask((k) => ({ k, t: 'take', diff, want }));
  if (!read.ok) return read;
  return read.value.t === 'take' ? ok(read.value.taken) : err(ASKED_ELSE);
};

const HEAD_REF = 'ref: ';

/** What git last wrote in a checkout: HEAD and the branch it names, the index, HEAD's log, the packed refs and the
 *  last fetch. git writes each by a lock it renames into place, so a commit, a merge, a checkout, an add or a fetch
 *  moves at least one of them — and a kept answer read before it is not given again (`kept-answers.ts`). Read without
 *  holding the loop (scale step 1): `repo.state`, `repo.files` and the diff pane ask it on every refresh. */
export const checkoutStamp = async (repo: string): Promise<string> => {
  const [gitdir = join(repo, '.git'), common = gitdir] = await gitDirsNow(repo);
  const head = await tryCatch(async () => String(await wholeWritten(join(gitdir, 'HEAD'))));
  const ref = head.ok && head.value.startsWith(HEAD_REF) ? head.value.slice(HEAD_REF.length).trim() : '';
  const files = [join(gitdir, 'HEAD'), join(gitdir, 'index'), join(gitdir, 'logs', 'HEAD'), join(common, 'packed-refs'), join(common, 'FETCH_HEAD'), ...(ref === '' ? [] : [join(common, ref)])];
  const stamps = await Promise.all(files.map(async (f) => (await stampNow(f))?.stamp ?? null));
  return JSON.stringify([head.ok ? head.value : '', ...stamps]);
};

/** How long a checkout's files and state are kept while git's own files have not moved: an edit git has not been told
 *  of — a new file, a line changed — moves none of them, so this is how stale the uncommitted part of an answer may be. */
const KEPT = { freshMs: 2_000 } as const;
const files = shelf<readonly string[]>(KEPT);
const states = shelf<RepoState>(KEPT);

/** Every answer kept for `repo` let go: what a change to it Briefy made itself says (`handlers.ts`). */
export const forgetRepo = (repo: string): void => {
  files.forget(repo);
  states.forget(repo);
};

/** The files of a checkout, at most `limit`, in path order (`core/files.ts listFiles`). Kept for a moment per repo and
 *  limit, while git's own files have not moved (`kept-answers.ts`): a file committed since is in the next answer. */
export const filesOff = async (root: string, limit: number): Promise<Result<readonly string[], string>> =>
  files.kept(root, `files:${String(limit)}`, await checkoutStamp(root), async () => {
    const read = await ask((k) => ({ k, t: 'files', root, limit }));
    if (!read.ok) return read;
    return read.value.t === 'files' ? ok(read.value.files) : err(ASKED_ELSE);
  });

/** A checkout's state (`harness/repo-state.ts`), read on the thread while the daemon holds the repo's turn at git
 *  (`worktree.ts gitIn`): its four reads run in the line every other git command of the repo waits in, as they did.
 *  The kept one is looked for in that line too, so a commit queued before the ask is always in its answer. */
export const stateOff = (repo: string): Promise<Result<RepoState, string>> =>
  inGitTurn(repo, async () =>
    states.kept(repo, 'state', await checkoutStamp(repo), async () => {
      const read = await ask((k) => ({ k, t: 'state', repo }));
      if (!read.ok) return read;
      return read.value.t === 'state' ? read.value.state : err(ASKED_ELSE);
    }),
  );
