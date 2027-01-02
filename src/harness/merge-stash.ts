// **What the merge card sets aside, and puts back** (S20). Answered `stash`, the card used to set your checkout aside, merge,
// and leave it there: the merge line said nothing of it, and your edits and untracked files stayed in `git stash list`
// until you went looking. Like Git's MERGE_AUTOSTASH, a work's ref holds the stash commit until restoration finishes.
// Boot restores pending refs before any merge resumes. A claim prevents a second application after a cut during apply.
import { attempt, err, ok, valueOr, type Result } from '../core/result.js';
import { git } from '../core/git-output.js';
import { BYTE_DIGITS, HEX } from '../core/relay.js';
import { repoRoot } from '../core/repo.js';
import { repoKey } from '../core/same-path.js';
import { oneAtATime } from '../core/serialize.js';
import type { Git as GitOf } from '../workers/deps.js';
import type { Front } from './front.js';
import { EVENT_PREFIX } from './front-state.js';
import { said } from './merge-after.js';

type Git = GitOf<string>;

/** The stash's own words, so `git stash list` names the one a merge took. */
const ASIDE = 'briefy: set aside before a merge';
const ASIDES = 'refs/briefy/aside/';
const ATTEMPTED = 'refs/briefy/merge-stash-attempted/';
/** `landed.ts label`'s two shapes. A task id is any string the store holds (`e21-01` as much as `12`), so none is refused. */
const WORK = /^(task #|goal )(.+)$/su;
const ENTRY = /^refs\/briefy\/aside\/(task|goal)\/([\w%-]+)\t([a-f\d]+)$/u;
const PREFIX = { task: 'task #', goal: 'goal ' } as const;
type Aside = { readonly stash: string; readonly work: string; readonly ref: string };
/** Ids stay readable in `git for-each-ref`; every other byte is %-escaped, so any id is one valid ref component. */
const escaped = (id: string): string => [...new TextEncoder().encode(id)].map((b) => {
  const c = String.fromCharCode(b);
  return /^[\w-]$/u.test(c) ? c : `%${b.toString(HEX).toUpperCase().padStart(BYTE_DIGITS, '0')}`;
}).join('');
const refOf = (work: string): string | null => {
  const [, prefix, id] = WORK.exec(work) ?? [];
  if (prefix === undefined || id === undefined) return null;
  return `${ASIDES}${prefix === PREFIX.goal ? 'goal' : 'task'}/${escaped(id)}`;
};
const parsed = (line: string): Aside | null => {
  const [, kind, name, stash] = ENTRY.exec(line) ?? [];
  if ((kind !== 'task' && kind !== 'goal') || name === undefined || stash === undefined) return null;
  const id = attempt(() => decodeURIComponent(name));
  return id.ok ? { stash, work: `${PREFIX[kind]}${id.value}`, ref: `${ASIDES}${kind}/${name}` } : null;
};
const message = (aside: Aside): string => `${ASIDE} for ${aside.work}`;
const keptAt = (aside: Aside): string => `\`git stash list\` still holds them (${aside.stash})`;

type Asides = { readonly found: readonly Aside[]; readonly invalid: readonly string[] };

/** Only Briefy's work refs authorize recovery; a matching message in the user's stash list does not. A ref that names
 *  no work is kept and reported, never a reason to leave the valid ones beside it unrecovered. */
const asides = async (git: Git, repo: string): Promise<Result<Asides, string>> => {
  const owned = await git(repo, ['for-each-ref', '--format=%(refname)%09%(objectname)', ASIDES]);
  if (!owned.ok) return err(`could not read merge aside refs (${owned.error}) — your changes remain under ${ASIDES}`);
  const found: Aside[] = [];
  const invalid: string[] = [];
  for (const line of owned.value.trim().split('\n').filter((l) => l !== '')) {
    const aside = parsed(line);
    if (aside === null) invalid.push(`cannot recover an invalid merge aside ref: ${line} — your changes stay at that ref for the next boot`);
    else found.push(aside);
  }
  return ok({ found, invalid });
};

/** The newest stash's commit; '' where there is none. */
const newest = async (git: Git, repo: string): Promise<string> => valueOr(await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/stash']), '').trim();

/** Your checkout set aside, untracked files and all; what comes back is the stash's commit, which `putAsideBack` puts
 *  back by — never `stash@{0}`, which is whatever was stashed last. A push that stashed nothing is refused, so an older
 *  stash of yours is never taken for this one. */
export const stashCheckout = async (git: Git, repo: string, work: string, paths: readonly string[]): Promise<Result<string, string>> => {
  const ref = refOf(work);
  if (ref === null) return err('cannot set aside changes for an invalid merge work identity');
  const pending = await git(repo, ['rev-parse', '--verify', '--quiet', ref]);
  if (pending.ok) return err(`restore the changes already set aside for this merge at ${ref} before stashing again`);
  const before = await newest(git, repo);
  // Unstaged first, or a staged deletion or rename matches no path the stash can take. A stop between the two leaves
  // those files as they were, only no longer staged.
  const spec = paths.map((p) => `:(literal)${p}`), unstaged = await git(repo, ['reset', '-q', '--', ...spec]);
  if (!unstaged.ok) return err(unstaged.error);
  const stashed = await git(repo, ['stash', 'push', '--include-untracked', '-m', `${ASIDE} for ${work}`, '--', ...spec]);
  if (!stashed.ok) return err(stashed.error);
  const after = await newest(git, repo);
  if (after === '' || after === before) return err('nothing to stash — your checkout is clean');
  const recorded = await git(repo, ['update-ref', ref, after, '']);
  return recorded.ok ? ok(after) : err(`could not record ${ref} (${recorded.error}) — ${keptAt({ stash: after, work, ref })}`);
};

/** Git's --quit fallback: keep the commit in the stash list before consuming its recovery ref. */
const keep = async (git: Git, repo: string, aside: Aside): Promise<Result<string, string>> => {
  const listed = await git(repo, ['stash', 'list', '--format=%H']);
  if (!listed.ok) return err(`could not read the stash list (${listed.error}) — your changes remain at ${aside.ref} (${aside.stash})`);
  if (listed.value.split('\n').includes(aside.stash)) return ok('');
  const saved = await git(repo, ['stash', 'store', '-m', message(aside), aside.stash]);
  return saved.ok ? ok('') : err(`could not save your changes to the stash list (${saved.error}) — they remain at ${aside.ref} (${aside.stash})`);
};

const forget = async (git: Git, repo: string, aside: Aside, back: Result<string, string>): Promise<Result<string, string>> => {
  // Ownership goes first: a cut during cleanup cannot authorize a second application.
  const forgotten = await git(repo, ['update-ref', '-d', aside.ref, aside.stash]);
  const unclaimed = forgotten.ok ? await git(repo, ['update-ref', '-d', `${ATTEMPTED}${aside.stash}`, aside.stash]) : forgotten;
  return unclaimed.ok ? back : err(`${back.ok ? back.value : back.error}; could not clear restoration refs (${unclaimed.error}) — inspect ${aside.ref}`);
};

const restore = async (git: Git, repo: string, aside: Aside): Promise<Result<string, string>> => {
  const saved = await keep(git, repo, aside);
  if (!saved.ok) return saved;
  const kept = keptAt(aside);
  // Applying edits and dropping a reflog entry cannot be atomic. Claim first, so a conflict, failed drop or crash
  // after apply never causes another application. An interrupted claim keeps the stash for manual inspection.
  const claim = await git(repo, ['update-ref', `${ATTEMPTED}${aside.stash}`, aside.stash, '']);
  if (!claim.ok) return forget(git, repo, aside, err(`your changes set aside for the merge cannot be restored automatically; restoration may already have been attempted (${claim.error}) — inspect your checkout; ${kept}`));
  const applied = await git(repo, ['stash', 'apply', aside.stash]);
  if (!applied.ok) return forget(git, repo, aside, err(`your changes set aside for the merge did not go back cleanly (${applied.error.trim()}) — ${kept}`));
  const listed = await git(repo, ['stash', 'list', '--format=%H']);
  const back = 'your changes set aside for the merge are put back';
  if (!listed.ok) return err(`${back}, but could not read the stash list (${listed.error}) — ${kept}`);
  const at = listed.value.split('\n').indexOf(aside.stash);
  if (at >= 0) {
    const dropped = await git(repo, ['stash', 'drop', `stash@{${String(at)}}`]);
    if (!dropped.ok) return err(`${back}, but could not drop the stash (${dropped.error}) — ${kept}`);
  }
  return forget(git, repo, aside, ok(back));
};

/** Awaited at repo boot, before goals, kept commands or full-auto can merge. No refs means no news. */
const recoverMergeStashes = async (git: Git, repo: string): Promise<Result<readonly string[], string>> => {
  const found = await asides(git, repo);
  if (!found.ok) return found;
  const news = [...found.value.invalid];
  for (const aside of found.value.found) {
    const back = await restore(git, repo, aside);
    news.push(back.ok ? back.value : back.error);
  }
  return ok(news);
};

/** Resolve and recover before boot reads the checkout; announce once its front is ready, before work resumes. */
export const recoverMergeCheckout = async (cwd: string): Promise<Result<{ readonly repo: string; readonly announce: (front: Pick<Front, 'wake'>) => Promise<void> }, string>> => {
  const asked = await repoRoot(cwd);
  if (!asked.ok) return asked;
  const repo = repoKey(asked.value);
  const recovered = repo === '' ? ok([]) : await oneAtATime(repo, () => recoverMergeStashes(git, repo));
  const news = recovered.ok ? recovered.value : [recovered.error];
  return ok({ repo, announce: async (front) => {
    if (news.length > 0) await front.wake(`${EVENT_PREFIX}${news.join('\n')}`, { routine: true });
  } });
};

/** The stash `stashCheckout` took, put back: a line for the merge's own answer, '' where none was taken. */
export const putAsideBack = async (git: Git, repo: string, stash: string | null): Promise<string> => {
  if (stash === null) return '';
  const found = await asides(git, repo);
  if (!found.ok) return found.error;
  const aside = found.value.found.find((entry) => entry.stash === stash);
  if (aside === undefined) return 'refusing to apply a stash Briefy did not take or has already restored — inspect `git stash list`';
  const back = await restore(git, repo, aside);
  return back.ok ? back.value : back.error;
};

/** Every exit from a resumed merge says what was restored, including a refusal or work already landed elsewhere. */
export const withRecoveredCheckout = async (git: Git, repo: string, work: string, merge: () => Promise<Result<string, string>>): Promise<Result<string, string>> => {
  if (refOf(work) === null) return err('cannot recover changes for an invalid merge work identity');
  const found = await asides(git, repo);
  if (!found.ok) return found;
  const recovered: string[] = [];
  for (const aside of found.value.found.filter((entry) => entry.work === work).reverse()) {
    const back = await restore(git, repo, aside);
    if (!back.ok) return err(`${back.error}${recovered.map(said).join('')}`);
    recovered.push(back.value);
  }
  const reply = await merge();
  const tail = recovered.map(said).join('');
  return reply.ok ? ok(`${reply.value}${tail}`) : err(`${reply.error}${tail}`);
};
