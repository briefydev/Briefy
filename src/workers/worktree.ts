// One worktree per task (§1): a fresh checkout on its own branch, carrying the compiled rules files at spawn.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { access, mkdir, readdir, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { folderState, repoIdOf } from '../core/repo.js';
import { sleep } from '../core/time.js';
import { gitSaid } from '../core/sentences.js';
import { BUFFER_BYTES, pushEnv } from '../core/git-output.js';
import { ensureBorn } from './born.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import type { Compiled } from '../memory/compile.js';
import { clearRulesFiles, keepRulesOut, rulesEditedIn, writeRulesFiles, type CommitRules } from './rules-files.js';
import { freshenInstalled, installedIn, installInto, linkedIn, linkedOf, type Ignored, type Installed } from './deps.js';
import { freshenedFor, providedFor } from './kept-install.js';
import { advanceBranch } from './head.js';
import { excludeOwnFiles, OWN_FILES } from './own-files.js';
import { daemonGit, pinCheckout, pinOf } from './daemon-git.js';
import type { JailSpec } from './jail.js';
import { cutHere, keep } from './branch-names.js';
import { uniqueBranch } from '../core/branch.js';
import { namer, slotAt } from './slots.js';
import { added, left, removed, takenBack } from './cut.js';
import { cancellationSignal, withAbort } from '../core/abort.js';
import { execOff } from './spawn-off.js';
import { rulesFor, withUnfaithfulEdits } from './unfaithful.js';
import { emptyCliTemp } from './cli-temp.js';
import { onDiskSoFar } from './jail-paths.js';
import { recordAtCut } from './ignored-aside.js';

/** base: the commit the branch started from, so "what did this task change" is one diff. */
export type Worktree = { readonly path: string; readonly branch: string; readonly repo: string; readonly base: string };

/** One git command at a time per repo: concurrent `worktree add`/`branch` calls fight over index.lock (seen in E6 at 100 tasks). */
const queues = new Map<string, Promise<unknown>>();

/** `work` in the repo's line at git: it starts once every command queued before it is done, and every command queued
 *  after it waits for it — the git a thread runs for the daemon (`diff-hub.ts stateOff`) waits in the same line. */
export const inGitTurn = <T>(repo: string, work: () => Promise<T>): Promise<T> => {
  const previous = queues.get(repo) ?? Promise.resolve();
  const next = previous.then(work);
  queues.set(repo, next.catch(() => undefined));
  return next;
};

/** One git command at a time per repo, shared by everything that touches a worktree (R7).
 *  `BUFFER_BYTES`, the bound every other git read here is given (`core/git-output.ts`, `harness/results.ts`): with
 *  none, `promisify(execFile)` allows a child 1 MiB of stdout and a larger answer comes back as the constant
 *  `maxBuffer length exceeded` — git's own words lost, and every caller handed the same refusal whatever the repo
 *  held. Review #2879 found that through the stalled-session bound, which hashed a `diff HEAD` and so read a busy
 *  checkout as standing still; that bound reads a tree now, and this is the read that was actually at fault. */
export const gitIn = (repo: string, args: readonly string[], o: { readonly closed?: readonly string[] } = {}): Promise<Result<string, Error>> =>
  withAbort(inGitTurn(repo, async () => {
    // The chat's own push too (`tools/git.ts`): what it starts is not this daemon's to sweep (`git-output.ts pushEnv`).
    // `closed`: git's own options put before the verb (`tools/git.ts SHUT`), so `pushEnv` still reads the verb first.
    const r = await tryCatch(() => execOff('git', ['-C', repo, ...(o.closed ?? []), ...args], { maxBuffer: BUFFER_BYTES, ...pushEnv(args) }));
    return r.ok ? ok(r.value.stdout.trim()) : err(r.error);
  }), cancellationSignal());

type CommitIdentity = { readonly name: string; readonly email: string };

const BRIEFY_IDENTITY: CommitIdentity = { name: 'briefy', email: 'briefy@localhost' };

/** `git config --get` says nothing with exit 1 when a key is absent; every other refusal is a real failure. */
const missingConfig = (error: Error): boolean => 'code' in error && error.code === 1;

const configValue = async (repo: string, args: readonly string[]): Promise<Result<string | null, Error>> => {
  const read = await gitIn(repo, ['config', ...args]);
  if (read.ok) return ok(read.value.trim() === '' ? null : read.value);
  return missingConfig(read.error) ? ok(null) : err(read.error);
};

/** Both halves have to come from the same effective Git config: a name with no email is not an author. */
const configuredIdentity = async (repo: string, scope: readonly string[] = []): Promise<Result<CommitIdentity | null, Error>> => {
  const name = await configValue(repo, [...scope, '--get', 'user.name']);
  if (!name.ok) return err(name.error);
  const email = await configValue(repo, [...scope, '--get', 'user.email']);
  if (!email.ok) return err(email.error);
  return name.value === null || email.value === null ? ok(null) : ok({ name: name.value, email: email.value });
};

/** What the row says in front of git's one line when the identity could not be set (`checks.ts`, `front.ts`). */
export const IDENTITY_FAILED = 'briefy could not set its name for commits in this project';

/** `git config --local` outside a repository exits 128 with a sentence about `--local`: git's way of saying there
 *  is no repo here, which `missingConfig` (exit 1, "no such key") does not read. The owner's recreated folder
 *  had no `.git` yet, and the task row printed the execFile dump (2026-09-15). Every other failure is git's own
 *  reason, one line — never the command echoed back (R17). `folderState` spawns twice, on the error path only. */
/** A folder git has never seen, asked for a branch: what every path says, and the one way in it names. */
export const NOT_A_PROJECT = 'this folder is not a git project yet — /init sets one up';
const noRepoOr = async (repo: string, e: Error): Promise<Error> => {
  const state = await folderState(repo);
  return new Error(state.ok && state.value === 'fresh' ? NOT_A_PROJECT : gitSaid(e.message));
};

const LOCK_RETRY_MS = 100;

/** The id a repo is known by across its paths (`repo_marks`): minted once into its own git config, beside the
 *  identity above, and read back so that what is on disk wins — two daemons (`~/.briefy-dev` and `~/.briefy`)
 *  share one `.git/config`, and each re-minting over the other would set the other's memory aside in turn. A
 *  `config.lock` left by a concurrent write is retried once; a checkout that cannot be written answers its error
 *  and is attached without a mark. */
export const ensureRepoId = async (repo: string): Promise<Result<string, Error>> => {
  const held = repoIdOf(repo);
  if (held.ok && held.value !== null) return ok(held.value);
  const minted = randomUUID();
  let wrote = await gitIn(repo, ['config', '--local', 'briefy.id', minted]);
  if (!wrote.ok && wrote.error.message.includes('.lock')) {
    await sleep(LOCK_RETRY_MS);
    wrote = await gitIn(repo, ['config', '--local', 'briefy.id', minted]);
  }
  if (!wrote.ok) return err(wrote.error);
  const read = repoIdOf(repo);
  return read.ok && read.value !== null ? ok(read.value) : ok(minted);
};

/** A worker's jail cannot rely on the developer's home configuration. Its repository-local config is shared by
 * every worktree, so put an existing effective identity there before work starts; where Git has none, give the
 * agent its own. This never changes the developer's global configuration or another repository. */
export const ensureCommitIdentity = async (repo: string): Promise<Result<'configured' | 'briefy', Error>> => {
  const local = await configuredIdentity(repo, ['--local']);
  if (!local.ok) return err(await noRepoOr(repo, local.error));
  if (local.value !== null) {
    const existing = await gitIn(repo, ['var', 'GIT_AUTHOR_IDENT']);
    return existing.ok ? ok('configured') : err(existing.error);
  }
  const effective = await configuredIdentity(repo);
  if (!effective.ok) return err(effective.error);
  const identity = effective.value ?? BRIEFY_IDENTITY;
  const named = await gitIn(repo, ['config', '--local', '--replace-all', 'user.name', identity.name]);
  if (!named.ok) return err(named.error);
  const emailed = await gitIn(repo, ['config', '--local', '--replace-all', 'user.email', identity.email]);
  if (!emailed.ok) return err(emailed.error);
  const ready = await gitIn(repo, ['var', 'GIT_AUTHOR_IDENT']);
  return ready.ok ? ok(effective.value === null ? 'briefy' : 'configured') : err(ready.error);
};

const ROOT_HASH_CHARS = 6;

/** Briefy's own namespace. It used to hold every branch Briefy made — a task's, a slot's, a goal's; it names only the
 *  **unclaimed warm slots'** folders now, which stand on no branch at all (task row 107, `slots.ts`), and a claim cuts
 *  the task's branch at a slot's HEAD before a worker touches it. A task's branch is the industry's shape instead (`core/branch.ts`), so
 *  `git branch` in the developer's repo reads as theirs rather than as a machine's scratch (§5). The corner of the
 *  ref store a worker may write moved with it: `workers/own-refs.ts` opens the directory its own branch is in. */
export const BRANCH_NS = 'briefy';

/** Two repos can share a name; they must never share a worktree directory, or one prunes the other's checkouts.
 *  Exported because leaving a project has to name the very directory it is about (E7), and a second spelling of
 *  this hash would name the wrong one the day either changes (R7). `root` is only ever passed by a test. */
export const worktreeRoot = (repo: string, root: string = paths.worktrees): string => join(root, `${basename(repo)}-${createHash('sha256').update(repo).digest('hex').slice(0, ROOT_HASH_CHARS)}`);

/** `from`: the ref the branch starts at. `commit`: what the worker is told to put in its commits (§5), absent
 *  for a warm slot, which has no task yet and therefore nothing true to say about one.
 *  `detach`: the checkout's HEAD is left **detached** at the branch's tip, so the commits made in it are written
 *  to this worktree's own gitdir and never to the shared ref store (1.40). Every checkout a *worker* runs in is
 *  cut this way; the goal's integration checkout is not, because Briefy merges into it from outside the jail and
 *  a detached HEAD there would leave the goal's own branch behind.
 *  `fresh`: this name must be **new**. A branch made of words can repeat — two developers ask for dark mode on
 *  the same day, a hundred tasks of E6's scale case all say `edit a file` — and taking up a branch that merely
 *  says the same thing would hand this task somebody else's work. Left off, an existing branch of that name is
 *  this task's own from an earlier run and is taken up, which is what `briefy/task-<id>` used to guarantee. */
/** `clone`: the checkout's installed folders are cloned rather than linked (`deps.ts`) — for a spare, made off the
 *  path of any task, where the seconds a clone takes are nobody's.
 *  `dir`: the checkout's folder under the repo's worktrees when it is not the branch's own name — a room's number (task
 *  row 92): its CLI shows that folder from the first second, and the branch is named only once your prompt says the work. */
/** `slot`: a warm slot's checkout, detached at `from` with **no branch** (task row 107) — its `briefy/slot-…` name only
 *  names its folder, and the claim cuts the task's branch at its HEAD. A branch per slot stood in the developer's
 *  `git branch` for as long as a daemon ran. */
export type Cut = { readonly from?: string; readonly commit?: CommitRules | null; readonly fresh?: boolean; readonly detach?: boolean; readonly clone?: true; readonly dir?: string | undefined; readonly slot?: true };

/** How many names to try before giving up and answering with git's own refusal. */
const NAMES = 50;

/** Every branch this repo already has — asked only when a name was refused, never before one is tried. */
const branchesIn = async (repo: string): Promise<readonly string[]> => {
  const listed = await gitIn(repo, ['branch', '--format=%(refname:short)']);
  return listed.ok ? listed.value.split('\n').filter((b) => b !== '') : [];
};

/** A name nobody has, claimed by asking git for it. git is the allocator and nothing else can be: reading
 *  `git branch` first and picking a free name is two commands with a gap in the middle, and a hundred tasks
 *  filed at once all read the same list, all pick the same name and ninety-nine die on `already exists` — 34 of
 *  100 finished (E6's scale case, 2026-09-11). A pre-read is also a round trip on the one path a developer
 *  watches: with one in front of it a goal's card sat unanswered for the length of it and the goal was read as
 *  still carded (E47). So a name is tried straight away and a refusal *is* the allocation: only then is the list
 *  paid for, which is also what tells `uniqueBranch` about an existing `feat/x` that makes every `feat/x/y`
 *  impossible. `ask` is the one git command that differs — cutting a checkout, renaming a slot's branch, moving
 *  a slot onto another ref — and the allocation around it is one thing, in one place (R7). */
export const untilFree = async (repo: string, want: string, ask: (branch: string) => Promise<Result<string, Error>>): Promise<Result<string, Error>> => {
  let taken = [...cutHere(repo)];
  let last: Result<string, Error> = err(new Error(`no branch could be cut for ${want}`));
  for (let n = 0; n < NAMES; n += 1) {
    // Claimed before the first await, so two tasks filed in the same tick cannot pick the same name and each
    // lose a round trip finding out. What git says is still what decides; this only keeps them out of each
    // other's way.
    const branch = keep(repo, uniqueBranch(want, taken));
    const got = await ask(branch);
    if (got.ok) return ok(branch);
    last = got;
    taken = [...(await branchesIn(repo)), ...cutHere(repo)];
  }
  return last;
};

/** Where a checkout of `branch` goes: the folder mirrors the name, or is the `dir` it was cut with. */
export const folderOf = (repo: string, branch: string, dir: string | undefined): string => join(worktreeRoot(repo), dir ?? branch);

/** A fresh checkout on a fresh branch: the directory mirrors the name, so both are settled together — or is `dir`. */
const cutFresh = (repo: string, want: string, from: string, dir: string | undefined): Promise<Result<string, Error>> =>
  untilFree(repo, want, async (branch) => {
    const path = folderOf(repo, branch, dir);
    await mkdir(dirname(path), { recursive: true });
    return added(repo, path, from, { how: ['-b', branch] });
  });

/** The branch, checked out under ~/.briefy/worktrees/<repo>-<hash>/<branch>, rules files written in. The caller
 *  names the branch in full — `feat/add-dark-mode` for a task, `briefy/slot-…` for a warm slot, whose folder alone is
 *  named so — and the checkout path mirrors it, so a directory under `~/.briefy/worktrees` says which branch is in it.
 *  `o.from` is the ref the branch starts at: HEAD for a plain task, the goal's branch for a task that waited
 *  for another (A2 — a dependent inherits its predecessors' commits, not only their summary). */
/** Record where a checkout's git *actually* lives, now — before any worker runs, so its `.git` is still Briefy's
 *  own. Every daemon-git-in-a-checkout after this pins to what is recorded here rather than reading a pointer the
 *  worker can rewrite (§1.51, `daemon-git.ts`). A linked worktree's gitdir differs from the shared common dir; a
 *  standalone checkout shares its store with no one, and `common` falls back to the gitdir. */
const recordPin = (path: string, repo: string): void => {
  const [gitdir, common] = gitDirsOf(path);
  if (gitdir !== undefined) pinCheckout(path, gitdir, common ?? gitdir, repo);
};

export const createWorktree = async (repo: string, want: string, rules: Compiled, o: Cut = {}): Promise<Result<Worktree, Error>> => {
  const from = o.from ?? 'HEAD';
  // A repo with no commits yet has no HEAD to fork from: it is born first (R27, the owner's empty repo).
  const born = await ensureBorn(repo);
  if (!born.ok) return born;
  const cut = await cutFor(repo, want, { from, fresh: o.fresh === true, dir: o.dir, slot: o.slot === true });
  if (!cut.ok) return cut;
  const { branch, forked } = cut.value;
  // Resolve while the checkout is still trusted: rules.write checks the physical directory, so its pin
  // and the path handed to callers must use that same spelling (e.g. /tmp and /private/tmp on macOS).
  const physical = await tryCatch(() => realpath(folderOf(repo, branch, o.dir)));
  if (!physical.ok) return physical;
  const path = physical.value;
  recordPin(path, repo);
  const furnished = await furnish(repo, path, rules, o);
  if (!furnished.ok) return furnished;
  // The base is where this branch actually forked: a branch cut now starts at `from`; one taken up from an
  // earlier run of the same task forked at its merge base with `from`, or "what did this task change" would
  // show the work of everything since.
  const base = forked ? await gitIn(repo, ['rev-parse', from]) : await gitIn(repo, ['merge-base', branch, from]);
  const detached = await detachHead(path, o);
  return detached.ok ? ok({ path, branch, repo, base: base.ok ? base.value : '' }) : detached;
};

/** Whether the repo's git ignores a name: what may be linked or installed into a checkout without ever being committed. */
const ignoredIn = (repo: string): Ignored => (name) => gitIn(repo, ['check-ignore', '-q', '--', name]).then((r) => r.ok);
/** Where a repo's installs are kept, one per lockfile (`kept-install.ts`): under Briefy's home, named as its worktrees' root is. */
const keptInstalls = (repo: string): string => join(paths.home, 'installs', basename(worktreeRoot(repo)));

/** **A checkout's packages brought to its lockfile before its own checks** (`kept-install.ts freshenedFor`): the line
 *  the verdict says of it, '' where its lockfile is the one its packages were installed from. */
export const freshenInstalls = (w: { readonly repo: string; readonly path: string }, o: { readonly before: () => void }): Promise<string> =>
  freshenedFor({ repo: w.repo, worktree: w.path, kept: keptInstalls(w.repo), ignored: ignoredIn(w.repo) }, o);

/** A checkout's installed folders and its rules: a new one's, or a finished task's made a slot (`slots.ts slotFrom`).
 *  A checkout with no installed dependencies cannot run the project's own checks, and every worker paid to find that
 *  out for itself (R27 session). What the repo already has is linked in, and the rules say so — before they are
 *  written, so a worker never reads a rules file that contradicts its own checkout. */
export const furnish = async (repo: string, path: string, rules: Compiled, o: Pick<Cut, 'clone' | 'commit'>): Promise<Result<unknown, Error>> => {
  const ignored = ignoredIn(repo);
  const installed = await providedFor(gitIn, { repo, worktree: path, kept: keptInstalls(repo), ignored }, await installInto(repo, path, ignored, o));
  const written = await writeRulesFiles(await rulesFor(rules, path, installed), path, basename(repo), o.commit ?? null);
  // Briefy's files kept out of git, then what git ignores recorded as there from the cut, before any worker runs here.
  return written.ok ? excludeOwnFiles(path).then(() => recordAtCut(path)).then(() => written) : written;
};

/** The branch stays where it is; the checkout stops being *on* it. Everything a worker then commits is written
 *  into this worktree's own gitdir — `HEAD`, and a reflog beside it — and the shared `refs/heads` is not touched
 *  at all, which is the whole of 1.40. The daemon is what moves the branch afterwards (`head.ts`).
 *  A failure here is not silent: the branch would be checked out inside the jail and the worker's first commit
 *  would be refused by the boundary, so the caller is told and the checkout is not handed out.
 *  `update-ref --no-deref HEAD HEAD` writes the commit into `HEAD` and reads no file: `checkout --detach` moved the
 *  same `HEAD` and then looked at every file of the checkout, 8 s on 1,000,000 files for a checkout cut a moment
 *  before (2026-11-13, this machine; 1.47 s against 0.03 s on 300,000). */
const detachHead = (path: string, o: Cut): Promise<Result<string, Error>> => (o.detach === true ? daemonGit(path, ['update-ref', '--no-deref', 'HEAD', 'HEAD']) : Promise.resolve(ok('')));

/** A checkout's folder made ready: its parent there, and a checkout a dead process left behind in it dropped — the
 *  branch keeps whatever it had, and what git ignores that its task made is set aside first (`cut.ts removed`). */
export const clearedFor = async (repo: string, path: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  if ((await left(path), await tryCatch(() => access(path))).ok) await removed(repo, path, ['--force']);
};

/** The checkout itself: a fresh branch at `from`, or the branch an earlier run of the same task left behind.
 *  `fresh` says which, because it is what decides where the base is read from. */
const checkoutAt = async (repo: string, branch: string, path: string, from: string): Promise<Result<string, Error>> => {
  await clearedFor(repo, path);
  // A branch from an earlier run of the same task keeps its work; check it out instead of failing. A path git
  // still has on file but that no longer exists is pruned first, or the retry fails for the same reason.
  const created = await added(repo, path, from, { how: ['-b', branch] });
  if (created.ok || takenBack(created.error)) return created.ok ? ok(branch) : created;
  await gitIn(repo, ['worktree', 'prune']);
  const taken = await added(repo, path, branch, { how: [] });
  return taken.ok ? ok(ADOPTED) : taken;
};

/** The branch this checkout is on, and whether it was cut here. `forked` is false only where a branch from an
 *  earlier run of the same task was taken up, which is the one case whose fork point is a merge base. */
type Made = { readonly branch: string; readonly forked: boolean };

const cutFor = async (repo: string, want: string, o: { readonly from: string; readonly fresh: boolean; readonly dir: string | undefined; readonly slot: boolean }): Promise<Result<Made, Error>> => {
  const { from } = o;
  if (o.slot) return slotAt(repo, folderOf(repo, want, o.dir), from);
  if (o.fresh) {
    const cut = await cutFresh(repo, want, from, o.dir);
    return cut.ok ? ok({ branch: cut.value, forked: true }) : cut;
  }
  const taken = await checkoutAt(repo, want, folderOf(repo, want, o.dir), from);
  return taken.ok ? ok({ branch: want, forked: taken.value !== ADOPTED }) : taken;
};

/** What `checkoutAt` answers when it took up a branch that was already there rather than cutting one. */
const ADOPTED = '';

/** What in a checkout is Briefy's and not the worker's: the rules files written at every spawn, a room's branch file, and the installed
 *  directories linked in from the main checkout (`deps.ts`) — `node_modules` named whether or not it is a link, as
 *  the verifier always has. git counts all of them as uncommitted, and none of them is work (found live, 17.2). */
export const ownPaths = async (path: string): Promise<readonly string[]> => [...new Set([...OWN_FILES, 'node_modules', ...(await linkedIn(path))])];

/** **The worker's uncommitted work in a checkout**: `git status --porcelain` without what Briefy put there. One
 *  reading for the verifier, which refuses "done" on it, and for a reclaim, which keeps a checkout on it (R7, R20
 *  pass 7 review: the reclaim read git's own refusal, which counts Briefy's files, and so gave nothing back).
 *  `daemonGit`, not `gitIn`: this reads a directory the worker has run in, so it is pinned to Briefy's git dir and
 *  runs no program the checkout names (§1.51, `daemon-git.ts`). A rules file the repo tracks is read, not left out
 *  (row 52): git leaves Briefy's block in it alone, and an edit the task made to the repo's text is staged first, so
 *  it is named here rather than hidden with the block. So is an edit to a file the checkout could not hold as its
 *  commit has it, which git is told to leave alone and never names (`unfaithful.ts`). */
export const uncommittedWork = async (path: string): Promise<Result<string, Error>> => {
  const tracked = await keepRulesOut(path);
  return withUnfaithfulEdits(path, await daemonGit(path, ['status', '--porcelain', '--', '.', ...(await ownPaths(path)).filter((p) => !tracked.includes(p)).map((p) => `:!${p}`)], { raw: true }));
};

/** Briefy's own files, handed back before a removal that may not use `--force`: each link is unlinked, never what
 *  it points at. A rules file the repo tracks needs nothing: git leaves it alone, so the removal reads it as clean
 *  (measured on git 2.50, 2026-10-03), and `checkout HEAD -- <file>` refuses a file git leaves alone. */
const giveBackOwn = async (path: string): Promise<void> => {
  for (const name of await linkedIn(path)) await tryCatch(() => unlink(join(path, name)));
};

/** Whether a checkout may go under `keep`: none of the worker's work is uncommitted in it — and when it may, Briefy's
 *  own files are handed back first. A directory already gone has nothing in it to keep. */
const clearedToGo = async (path: string): Promise<boolean> => {
  if (!existsSync(path)) return true;
  const work = await uncommittedWork(path);
  if (work.ok && (work.value !== '' || (await rulesEditedIn(path)).length > 0)) return false;
  if (work.ok) await giveBackOwn(path);
  return true;
};

/** What a removal does with work nobody committed. `discard` is for a checkout whose contents are the pool's own.
 *  `keep` is every reclaim's (R20 pass 7, B3): the branch carries only what was *committed*, so a checkout holding
 *  the worker's uncommitted work is left exactly as it is, and one holding only Briefy's own files has those given
 *  back and is then removed by git without `--force` — so anything that appears in between is still refused.
 *  `said`: where what git ignores that the task made is said to have been set aside (`cut.ts removed`). */
type Uncommitted = { readonly uncommitted: 'discard' | 'keep'; readonly said?: Parameters<typeof removed>[3] };

/** Refused, before git is asked: the checkout holds work nobody committed. */
const HOLDS_WORK = 'the checkout holds uncommitted work';

/** The branch survives (the work is on it); only the checkout goes — and with it the per-repo directory it was
 *  the last occupant of. Nothing removed those: three thousand two hundred and fifty-four empty directories had
 *  built up under `~/.briefy/worktrees`, one per repo Briefy had ever touched, most of them a temporary repo
 *  from a single eval run (R27 session). `rmdir` refuses a directory with anything in it, which is exactly the
 *  check wanted here: a root still holding a checkout is left alone. */
export const removeWorktree = async (w: Worktree, o: Uncommitted = { uncommitted: 'discard' }): Promise<Result<void, Error>> => {
  // **Advance first, remove second, and never the other way round** (1.40). `/diff` reads a finished task
  // through the *repo at its branch* precisely so it still answers once the checkout is gone (A14) — which makes
  // the branch the only surviving record of the work at this moment. A worker's HEAD is detached, so a checkout
  // reclaimed before its branch was advanced would take the task's last commits out of reach of everything the
  // product reads. This is the ordering that makes that impossible, and it is here rather than in each caller
  // because every path that spends a checkout — a merge, a `/drop`, the boot sweep, the pool's own release —
  // comes through this one function.
  await advanceBranch(w);
  if (o.uncommitted === 'keep' && !(await clearedToGo(w.path))) return err(new Error(HOLDS_WORK));
  // The worktree knows its own repo; a caller without it (the results loop) passes the path alone.
  const gone = await removed(w.repo === '' ? w.path : w.repo, w.path, o.uncommitted === 'discard' ? ['--force'] : [], o.said);
  if (gone.ok) await Promise.all([pruneUp(dirname(w.path)), emptyCliTemp(onDiskSoFar(w.path))]);
  return gone.ok ? ok(undefined) : gone;
};

/** Up the empty directories a nested branch name left behind, stopping at the worktrees root itself. A checkout
 *  of `feat/goal-slug/add-the-button` is three directories deep now, and `rmdir` on the immediate parent alone
 *  left `<repo>-<hash>/feat/goal-slug` and `<repo>-<hash>/feat` behind for ever — the same leak, one level up,
 *  that `pruneWorktreeRoots` exists to heal. `rmdir` refuses a directory with anything in it, which is the check
 *  wanted at every level: a directory still holding a sibling's checkout stops the walk. */
export const pruneUp = async (dir: string): Promise<void> => {
  // A checkout somewhere else entirely (a test's own root) gets what it always got: its immediate parent, once.
  if (!dir.startsWith(`${paths.worktrees}${sep}`)) {
    await tryCatch(() => rmdir(dir));
    return;
  }
  for (let at = dir; at !== paths.worktrees; at = dirname(at)) {
    if (!(await tryCatch(() => rmdir(at))).ok) return;
  }
};

/** Empty roots left by every earlier run, swept at boot so the leak heals itself on the machines that already
 *  have it. Only ever removes a directory with nothing in it. */
export const pruneWorktreeRoots = async (root: string = paths.worktrees): Promise<number> => {
  const found = await tryCatch(() => readdir(root, { withFileTypes: true }));
  if (!found.ok) return 0;
  const gone = await Promise.all(found.value.filter((e) => e.isDirectory()).map(async (e) => (await tryCatch(() => rmdir(join(root, e.name)))).ok));
  return gone.filter(Boolean).length;
};

/** A task branch that already exists holds an earlier run's work, so the slot takes it *up* rather than over:
 *  its checkout moves onto that branch and the slot's own empty branch goes. The rules files are removed first
 *  or git refuses a checkout that would overwrite them where the target ref tracks a file of the same name.
 *
 *  **And then it lets the branch go again** (1.40, R20 review §25.73 row 2). `git checkout <branch>` is the one move
 *  in this file that *attaches* a HEAD, and a worker on a branch writes `refs/heads/<branch>` in the shared ref
 *  store — which `gitWritableOf` does not open, so every commit it made came back as git's own
 *  `cannot lock ref … Permission denied`. `createWorktree` re-detaches after its own adopt (`detachHead`); this
 *  path did not, and it is the path a task takes when it is re-run onto a warm slot, which is exactly when it has
 *  work to lose. The same `o.detach` decides it here as there, rather than an unconditional detach: the goal's
 *  integration checkout is deliberately on its branch, because Briefy merges into that one from outside the jail
 *  (§25.67 row 6). */
const adoptBranch = async (w: Worktree, branch: string, o: Cut): Promise<Result<string, Error>> => {
  await clearRulesFiles(w.path);
  const moved = await daemonGit(w.path, ['checkout', branch]);
  if (!moved.ok) return moved;
  const detached = await detachHead(w.path, o);
  if (!detached.ok) return detached;
  if (w.branch !== '') await gitIn(w.repo, ['branch', '-D', w.branch]);
  return ok(branch);
};

/** A warm slot becomes a task's worktree by renaming its branch; the checkout stays where it is.
 *  `-m`, never `-M`: the force flag *replaced* a branch of the same name that an earlier run had left behind,
 *  and the commits on it were then reachable from nothing — measured 2026-09-04, `briefy/task-1` holding
 *  unmerged work, no branch containing its tip afterwards and not a word said (R27). Worse, the outcome
 *  depended on nothing the developer could see: a cold `createWorktree` kept that work and a warm slot
 *  destroyed it, for the same task and the same line. Both keep it now.
 *  The rules files are rewritten from the rules as they are now: the slot's copies were compiled when the slot
 *  was made, and since the brief no longer carries the rules, a rule filed since then would otherwise never
 *  reach this task (E2c). */
export const renameBranch = async (w: Worktree, want: string, rules: Compiled, o: Cut = {}): Promise<Result<Worktree, Error>> => {
  const name = await namer(w);
  const named = o.fresh === true ? await untilFree(w.repo, want, name) : await renameOnto(w, want, o, name);
  if (!named.ok) return named;
  const written = await writeRulesFiles(await rulesFor(rules, w.path, await claimedInstalled(w)), w.path, basename(w.repo), o.commit ?? null);
  return written.ok ? ok({ ...w, branch: named.value }) : written;
};

/** A spare's installed folders as a claim hands them over: a clone the developer has installed past since is traded
 *  for a link first (`deps.ts freshenInstalled`), and the rules say what is there now. */
const claimedInstalled = async (w: Worktree): Promise<Installed> => {
  await freshenInstalled(w.repo, w.path);
  return providedFor(gitIn, { repo: w.repo, worktree: w.path, kept: keptInstalls(w.repo), ignored: ignoredIn(w.repo) }, await installedIn(w.path));
};

/** This task's own branch from an earlier run: name the slot onto it, or take it up where it already exists. */
const renameOnto = async (w: Worktree, branch: string, o: Cut, name: (branch: string) => Promise<Result<string, Error>>): Promise<Result<string, Error>> => {
  const moved = await name(branch);
  return moved.ok ? ok(branch) : adoptBranch(w, branch, o);
};

/** The branch this claim is to run on, and whether it was cut here — the same two facts `cutFor` answers with,
 *  because they settle the same two questions: where the checkout detaches, and where its base is read from.
 *
 *  **A task's own branch from an earlier run is taken up where it is, never moved onto `from`** (R20 review,
 *  §25.73 row 1). It used to be `git branch -f want from`, four lines under a comment forbidding exactly that flag:
 *  `fresh: false` *means* "this branch holds an earlier run of this task", so the reset threw that run away and
 *  `git branch --contains` named nothing afterwards — the 2026-09-04 loss (`renameBranch`'s own note, "Both keep
 *  it now") reopened on the other path. `renameBranch` kept the work and this did not, for the same task and the
 *  same line, decided by whether a spare happened to need its base moved.
 *
 *  **What that gives up, said plainly: a resumed task does not start at its goal's tip.** `from` is the goal's
 *  branch, and A2 wants a dependent to inherit its predecessors' commits rather than their summary — a task
 *  resumed after a sibling landed will not have that sibling's work in its tree until it rebases, which is a
 *  thing the rules file already tells workers to do and which `advanceBranch` deliberately carries (it is not
 *  fast-forward-only). That is the trade, and it is the right way round: a stale base costs a rebase, and a reset
 *  ref costs the work. **A ref reset is not a rebase**, and calling it one is how this was lost the first time.
 *  It is also what the cold path has always done — `checkoutAt` takes up an existing branch at its own tip and
 *  reads the base from the merge base — so the warm claim now answers the question the same way (R7). */
const claimOnto = async (repo: string, want: string, o: { readonly from: string; readonly fresh: boolean }): Promise<Result<Made, Error>> => {
  // `-b` for a name that must be new, never `-B`: the force flag *resets* a branch of that name to `from`, and a
  // name made of words can be another task's (§5). Its refusal is the allocation, as everywhere else here.
  if (o.fresh) {
    const cut = await untilFree(repo, want, (branch) => gitIn(repo, ['branch', branch, o.from]));
    return cut.ok ? ok({ branch: cut.value, forked: true }) : cut;
  }
  const made = await gitIn(repo, ['branch', want, o.from]);
  if (made.ok) return ok({ branch: want, forked: true });
  // The name was refused. If that is because this task's own branch is already there, it is taken up untouched;
  // if it is refused for any other reason — a `feat/x` in the way of every `feat/x/y` — that is git's answer and
  // it stands. Asking after the refusal rather than before it is the allocation order the rest of this file uses.
  const has = await gitIn(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${want}`]);
  return has.ok ? ok({ branch: want, forked: false }) : made;
};

/** The repo's HEAD where it has moved past the commit this checkout was cut at; nothing while it is current. A
 *  spare is HEAD as it was when it booted, and a merge since leaves it behind (`pool.ts fromSpare`). */
export const movedHead = async (w: Worktree): Promise<string | undefined> => {
  const head = await gitIn(w.repo, ['rev-parse', 'HEAD']);
  return head.ok && head.value !== w.base ? head.value : undefined;
};

/** A warm slot for a task that must start somewhere else (its goal's branch): the checkout is moved onto the
 *  task's branch — cut at `from`, or the one an earlier run of this task left behind — and the slot's own branch
 *  goes. The worker keeps its boot; only the tree changes.
 *  The compiled rules files are removed first: git refuses a checkout that would overwrite them where the target
 *  ref tracks a file of the same name, and they are rewritten from the current rules straight after. */
export const rebaseWorktree = async (w: Worktree, want: string, rules: Compiled, o: Cut & { readonly from: string }): Promise<Result<Worktree, Error>> => {
  const { from } = o;
  await clearRulesFiles(w.path);
  const moved = await claimOnto(w.repo, want, { from, fresh: o.fresh === true });
  if (!moved.ok) return moved;
  const { branch, forked } = moved.value;
  // The branch is *made*, never checked out: a worker's HEAD stays detached and the daemon moves the branch
  // afterwards (1.40, `head.ts`). `checkout -b` would put the jail back on the wrong side of the ref store.
  // **The branch, not `from`**: a branch taken up is at its own tip, and detaching at `from` would hand the task
  // a tree without the work the branch was kept for.
  const onto = await daemonGit(w.path, ['checkout', '--detach', branch]);
  if (!onto.ok) return onto;
  const written = await writeRulesFiles(await rulesFor(rules, w.path, await claimedInstalled(w)), w.path, basename(w.repo), o.commit ?? null);
  if (!written.ok) return written;
  // The slot's own branch is noise once the task owns the checkout; a failure here leaves a stale branch, nothing more.
  if (w.branch !== '' && w.branch !== branch) await gitIn(w.repo, ['branch', '-D', w.branch]);
  // Where this branch actually forked, read the way `createWorktree` reads it: `from` for one cut now, the merge
  // base for one taken up, or "what did this task change" would show everything that landed on the goal since.
  const base = forked ? await gitIn(w.repo, ['rev-parse', from]) : await gitIn(w.repo, ['merge-base', branch, from]);
  return ok({ ...w, branch, base: base.ok ? base.value : w.base });
};

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
};

/** A worker's own corner of the shared ref store, and the developer's half of it that no jail may open.
 *  `refs` and `logs` used to be handed over whole, and the store a linked worktree shares is the *developer's*:
 *  inside the jail `git branch -f production HEAD` repointed a branch that was not even checked out, `git tag -f
 *  v1.0` moved a tag, a raw write left `refs/heads/main` at all zeros so `git branch` warned "ignoring broken
 *  ref", `git branch -D release-2.0` deleted a branch and `: > .git/logs/HEAD` erased the reflog that is the
 *  recovery trail for every one of those (bugs ledger 1, reproduced 2026-09-05 on a repo outside the jail's tmp
 *  roots — inside them every process may write anyway, which is why that measurement has to be made elsewhere). */
const GUARDED: readonly string[] = ['hooks', 'config', 'info', 'HEAD', 'index', 'description', 'packed-refs', 'refs/tags', 'logs/HEAD'];
/** What a task owns and therefore writes in the shared store: its own branch namespace and those branches'
 *  reflogs, and the remote-tracking refs a `git fetch` refreshes, which belong to the remote rather than to the
 *  developer and are restored by the next fetch (a task that cannot fetch cannot rebase on origin, and refusing
 *  them bought nothing back). Every other branch, every tag, `packed-refs` and the
 *  repo's own reflog are left to the default, which is refusal: seatbelt denies a write nothing allows and
 *  bubblewrap binds the root read-only. `packed-refs.lock` is the exception that proves it — every `git commit`
 *  locks it to drop its sequencer refs, and an `error:` line on every commit reads to a worker as a commit that
 *  failed; the roll-up it guards can never land, because `packed-refs` itself is denied last of all (R20 review,
 *  B2 · R27 · 2026-09-05). */
const OWN_REFS: readonly string[] = [`refs/heads/${BRANCH_NS}`, `logs/refs/heads/${BRANCH_NS}`, 'refs/remotes', 'logs/refs/remotes'];
const OWN: readonly string[] = [...OWN_REFS, 'packed-refs.lock'];

/** **Read from the pin, never from the checkout** (§1.51). A respawn on the same checkout — the tester handing to
 *  the builder, a rotation, a resume — rebuilt this from the `.git` the last worker could rewrite, and the path
 *  that pointer named came back as a writable root of the next jail (and, with no common dir, a guard-free one).
 *  The pin is what Briefy recorded when it cut the checkout, or vouched for from the repo after a restart; a gate's
 *  throwaway (`closed`) writes none of it. One with neither gets no git dir at all: its worker cannot commit. */
export const gitWritableOf = (worktree: string): Pick<JailSpec, 'writable' | 'guarded' | 'store' | 'linked'> => {
  const pin = pinOf(worktree);
  if (pin === undefined || pin.closed === true) return { writable: [], guarded: [], ...(pin === undefined ? {} : { linked: linkedOf(pin) }) };
  // One dir for both means no store is shared with anyone: the gitdir is the whole of it, and the worktree's own.
  if (pin.common === pin.gitdir) return { writable: [pin.gitdir], guarded: [], linked: linkedOf({ from: pin.from }) };
  // Bubblewrap aborts a spawn on a bind whose source is missing and cannot open a path that is not there yet, so
  // every directory a worker must have is made here rather than by its first commit (`jail.ts`, the binds). An
  // empty ref directory is nothing to git, and a repo with no remote yet has no `refs/remotes` for a `fetch` to
  // land in — which leaves `packed-refs.lock` as the one writable path that can still be missing, and the one
  // the Linux backend has to open a directory for.
  // The shared object store is read-only to workers: their git writes to the checkout's own store, inside its gitdir,
  // and the daemon brings those objects in re-hashed (`store-import.ts`). It is made only in a gitdir still there.
  for (const [dir, recursive] of [...OWN_REFS.map((d) => [join(pin.common, d), true] as const), ...['objects', 'objects/pack'].map((d) => [join(pin.gitdir, d), false] as const)]) attempt(() => mkdirSync(dir, { recursive }));
  return { writable: [pin.gitdir, ...OWN.map((p) => join(pin.common, p))], guarded: GUARDED.map((p) => join(pin.common, p)), store: { own: join(pin.gitdir, 'objects'), shared: join(pin.common, 'objects') }, linked: linkedOf(pin) };
};

/** The gitdir a worktree's `.git` file points at, or null for a checkout whose `.git` is the directory itself. */
const gitdirIn = (worktree: string, pointer: string | null): string | null => (pointer?.startsWith('gitdir: ') === true ? resolve(worktree, pointer.slice('gitdir: '.length)) : null);
const dirsOf = (gitdir: string, common: string | null): string[] => [gitdir, ...(common === null ? [] : [resolve(gitdir, common)])].map((d) => (basename(d) === 'worktrees' ? dirname(d) : d));

/** The git directories a linked worktree writes to: its own gitdir and the main repo's common dir. */
export const gitDirsOf = (worktree: string): string[] => {
  const gitdir = gitdirIn(worktree, readText(join(worktree, '.git')));
  return gitdir === null ? [] : dirsOf(gitdir, readText(join(gitdir, 'commondir')));
};

const readTextNow = async (path: string): Promise<string | null> => {
  const read = await tryCatch(() => readFile(path, 'utf8'));
  return read.ok ? read.value.trim() : null;
};

/** `gitDirsOf`, read without holding the loop (scale step 1): what a checkout's stamp reads on every refresh. */
export const gitDirsNow = async (worktree: string): Promise<string[]> => {
  const gitdir = gitdirIn(worktree, await readTextNow(join(worktree, '.git')));
  return gitdir === null ? [] : dirsOf(gitdir, await readTextNow(join(gitdir, 'commondir')));
};
