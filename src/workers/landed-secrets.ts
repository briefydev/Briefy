// **What lands is read for secrets before it lands**, whoever made its commits: a worker's own `git commit` reaches its
// task's branch with no card (`head.ts advanceBranch`), so the commits are read where they would leave for the person's
// branch or a remote.
import { randomUUID } from 'node:crypto';
import { log } from '../core/log.js';
import { err, ok, type Result } from '../core/result.js';
import { holdingSecret } from '../core/secrets.js';
import { secretsKnown } from '../providers/keys.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** Each commit as a mark, its short sha, the mark, its message, the mark, then its patch with no context, so what it
 *  adds is its `+` lines. The mark is new for each read, so no file or message can hold it. A merge shows only what it adds past the merge git would make itself (`remerge`): a resolution is read, its two
 *  sides are read in their own commits. No program the repo names runs: no external diff, no textconv, no signature
 *  check; the prefixes are set so the person's config cannot move them. A file git takes for binary is read as text too,
 *  so a NUL byte does not hide what follows it. */
const LOG = [
  '-c', 'core.quotePath=false', '-c', 'log.showSignature=false', 'log', '-p', '-U0', '--text', '--no-color', '--no-ext-diff', '--no-textconv',
  '--src-prefix=a/', '--dst-prefix=b/', '--diff-merges=remerge',
];
const markOf = (): { readonly format: string; readonly split: string } => { const id = randomUUID(); return { format: `--format=%x00${id}%x00%h%x00${id}%x00%B%x00${id}%x00`, split: `\0${id}\0` }; };
const NEW_SIDE = 'b/';
/** The file a `+++` header names: past git's `b/`, or as git quoted it where the name holds a quote, a backslash or a
 *  control character. Every header names one, so no file's added lines go unread whatever it is called. */
const newSideOf = (header: string): string => { const name = header.slice('+++ '.length); return name.startsWith(NEW_SIDE) ? name.slice(NEW_SIDE.length) : name; };

/** Where a patch is read: the file whose new side the lines go to, and whether inside a hunk, where a line always starts
 *  with its sign, so a header (`diff`, `+++`) is only ever read outside one. */
type Reading = { readonly path: string | null; readonly inHunk: boolean };
const OUTSIDE: Reading = { path: null, inHunk: false };
const nextOf = (at: Reading, line: string): Reading => {
  if (line.startsWith('diff ')) return OUTSIDE;
  if (!at.inHunk && line.startsWith('+++ ')) return { path: newSideOf(line), inHunk: false };
  return line.startsWith('@@') ? { ...at, inHunk: true } : at;
};

/** What each file of one commit's patch gains, by path. */
const gainedIn = (patch: string): ReadonlyMap<string, string> => {
  const gained = new Map<string, string>();
  let at = OUTSIDE;
  for (const line of patch.split('\n')) {
    if (at.inHunk && at.path !== null && line.startsWith('+')) gained.set(at.path, `${gained.get(at.path) ?? ''}${line.slice(1)}\n`);
    at = nextOf(at, line);
  }
  return gained;
};

type Added = { readonly where: string; readonly text: string };
const FIELDS = 3;

/** Every commit's message, and what each file it touches gains, from `LOG`'s output. */
const addedIn = (log: string, mark: string): readonly Added[] => {
  const fields = log.split(mark).slice(1);
  return Array.from({ length: Math.floor(fields.length / FIELDS) }, (_v, i) => fields.slice(i * FIELDS, (i + 1) * FIELDS)).flatMap(([sha = '', message = '', patch = '']) => [
    { where: `the message of ${sha}`, text: message },
    ...[...gainedIn(patch)].map(([path, text]) => ({ where: `${path} in ${sha}`, text })),
  ]);
};

/** **Why `range` (revisions as `git log` takes them) must not land**: a commit's message, or the lines a commit adds to a
 *  file, hold a secret Briefy knows by where it came from (`keys.ts secretsKnown`) or a credential by its format. A line
 *  already there before the range is not read again. Null where nothing does; where git cannot show the range, why. */
export const secretLanding = async (git: Git, repo: string, range: readonly string[]): Promise<string | null> => {
  const mark = markOf(), log = await git(repo, [...LOG, mark.format, ...range, '--']);
  if (!log.ok) return `what it would land could not be read for secrets: ${log.error.trim()}`;
  const holds = holdingSecret(secretsKnown().map((k) => k.value));
  const held = addedIn(log.value, mark.split).filter((a) => holds(a.text)).map((a) => a.where);
  return held.length === 0 ? null : `${held.join(', ')} ${held.length === 1 ? 'holds' : 'hold'} a secret Briefy knows or a credential in its vendor’s format — take it out of the commits, or land them yourself`;
};

/** The commits each branch of `remote` is at, as the remote says itself. `refs/remotes` is no record of that: any fetch
 *  writes it, a worker's own included. */
const remoteHeads = async (git: Git, cwd: string, remote: string): Promise<Result<readonly string[], string>> => {
  const listed = await git(cwd, ['ls-remote', '--heads', '--', remote]);
  return listed.ok ? ok([...new Set(listed.value.split('\n').map((l) => l.split('\t')[0] ?? '').filter((sha) => sha !== ''))]) : listed;
};

/** Those of `heads` this repo lacks, fetched as objects alone: a fetch by commit writes no ref. Where the fetch fails,
 *  the history under them is read as new, which can only read more. */
const fetchedMissing = async (git: Git, cwd: string, remote: string, heads: readonly string[]): Promise<void> => {
  const here = await git(cwd, ['rev-list', '--no-walk', '--ignore-missing', ...heads]);
  const present = new Set(here.ok ? here.value.split('\n') : []), missing = heads.filter((h) => !present.has(h));
  if (missing.length === 0) return;
  const fetched = await git(cwd, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', remote, ...missing]);
  if (!fetched.ok) log(`${String(missing.length)} branch tips of ${remote} could not be fetched, so the history under them is read for secrets as new: ${fetched.error}`);
};

/** **Why pushing `tips` to `remote` must not go**: what they hold past every branch the remote has now holds a secret
 *  (`secretLanding`). Null where nothing does. */
export const secretPushing = async (git: Git, cwd: string, remote: string, tips: readonly string[]): Promise<string | null> => {
  const heads = await remoteHeads(git, cwd, remote);
  if (!heads.ok) return `what it would publish could not be read for secrets: ${remote} did not list its branches: ${heads.error.trim()}`;
  await fetchedMissing(git, cwd, remote, heads.value);
  return secretLanding(git, cwd, ['--ignore-missing', ...tips, '--not', ...heads.value]);
};

/** Pushes `sha` to `branch` on `remote`, over what is there where `force`, once what it would publish holds no secret
 *  (`secretPushing`); else why not. */
export const pushChecked = async (git: Git, cwd: string, o: { readonly remote: string; readonly sha: string; readonly branch: string; readonly force?: boolean }): Promise<Result<string, string>> => {
  const secret = await secretPushing(git, cwd, o.remote, [o.sha]);
  return secret === null ? git(cwd, ['push', ...(o.force === true ? ['--force'] : []), o.remote, `${o.sha}:refs/heads/${o.branch}`]) : err(secret);
};
