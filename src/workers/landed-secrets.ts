// **What lands is read for secrets before it lands**, whoever made its commits: a worker's own `git commit` reaches its
// task's branch with no card (`head.ts advanceBranch`), so the commits are read where they would leave for the person's
// branch or a remote.
import { randomUUID } from 'node:crypto';
import { log } from '../core/log.js';
import { err, ok, type Result } from '../core/result.js';
import { holdingSecret } from '../core/secrets.js';
import { keysHeld, secretsKnown } from '../providers/keys.js';
import { saidYes, yesKey } from './secret-yes.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** git's own options for every read here, set so the person's config cannot narrow what is read: replace refs are not
 *  followed, so the commits read are the ones a push sends; a root commit shows its files; a path is a path. */
const PINNED = ['--no-replace-objects', '--literal-pathspecs', '-c', 'core.quotePath=false', '-c', 'log.showSignature=false', '-c', 'log.showRoot=true', '-c', 'log.follow=false'];
/** Each commit's patch with no context, so what it adds is its `+` lines, and each file's full blob id. No program the
 *  repo names runs: no external diff, no textconv, no signature check; the prefixes are set so the person's config
 *  cannot move them. A file git takes for binary is read as text too, so a NUL byte does not hide what follows it; one
 *  git still shows no lines of is a part that could not be read. */
const PATCH = ['log', '-p', '-U0', '--text', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/'];
/** How a kind of commit is read: `read` for its patch, `names` for the files it is read one at a time by, and whether
 *  `read` shows it once against each parent. A merge of two shows what it adds past the merge git would make itself
 *  (`remerge`): a resolution is read, its two sides are read in their own commits. git makes no such merge of three or
 *  more parents, and its combined view of one shows no lines of a file it takes for binary, whatever `--text` says, so
 *  such a merge is read against each parent (`separate`) and a line counts where every one of those reads adds it. Its
 *  files are named by the combined view: those that differ from every parent, the only ones that can gain a line. */
type Kind = { readonly read: string; readonly names: string; readonly perParent: boolean };
const MERGES = {
  two: { read: '--diff-merges=remerge', names: '--diff-merges=remerge', perParent: false },
  more: { read: '--diff-merges=separate', names: '--diff-merges=combined', perParent: true },
} as const satisfies Record<string, Kind>;
/** Commits read in one call. A read git cannot finish (past the output bound, say) is read again in halves, down to
 *  one file of one commit, so a large commit never hides the rest and the one part that cannot be read is named. */
const BATCH = 256;
const SHORT = 10;
/** Each commit as a mark, its short sha, the mark, its parents, the mark, its message, the mark, then its patch. The
 *  mark is new for each read, so no file or message can hold it. */
const markOf = (): { readonly format: string; readonly split: string } => { const id = randomUUID(); return { format: `--format=%x00${id}%x00%h%x00${id}%x00%p%x00${id}%x00%B%x00${id}%x00`, split: `\0${id}\0` }; };
const NEW_SIDE = 'b/';
/** The file a `+++` header names: past git's `b/`, or as git quoted it where the name holds a quote, a backslash or a
 *  control character. Every header names one, so no file's added lines go unread whatever it is called. */
const newSideOf = (header: string): string => { const name = header.slice('+++ '.length); return name.startsWith(NEW_SIDE) ? name.slice(NEW_SIDE.length) : name; };

/** Where a patch is read: the file whose new side the lines go to, its blob, and whether inside a hunk, where a line
 *  always starts with one sign per parent, so a header (`diff`, `index`, `+++`) is only ever read outside one. */
type Reading = { readonly path: string | null; readonly blob: string; readonly inHunk: boolean; readonly signs: number };
const OUTSIDE: Reading = { path: null, blob: '', inHunk: false, signs: 1 };
const nextOf = (at: Reading, line: string): Reading => {
  if (line.startsWith('diff ')) return OUTSIDE;
  if (!at.inHunk && line.startsWith('index ')) return { ...at, blob: line.slice(line.indexOf('..') + '..'.length).split(' ')[0] ?? '' };
  if (!at.inHunk && line.startsWith('+++ ')) return { ...at, path: newSideOf(line) };
  // A hunk's header opens with one `@` more than the parents its lines carry a sign for.
  return line.startsWith('@@') ? { ...at, inHunk: true, signs: line.length - line.replace(/^@+/u, '').length - 1 } : at;
};

type Gained = ReadonlyMap<string, { readonly blob: string; readonly text: string }>;
/** git's patch line for a file it shows no lines of. */
const BINARY = 'Binary files ';
/** What each file of one patch gains, by path and blob: its `+` lines in every parent's column; and whether git showed
 *  every file's lines. */
const gainedIn = (patch: string): { readonly gained: Gained; readonly whole: boolean } => {
  const gained = new Map<string, { readonly blob: string; readonly text: string }>();
  let at = OUTSIDE, whole = true;
  for (const line of patch.split('\n')) {
    if (at.inHunk && at.path !== null && line.slice(0, at.signs) === '+'.repeat(at.signs)) gained.set(at.path, { blob: at.blob, text: `${gained.get(at.path)?.text ?? ''}${line.slice(at.signs)}\n` });
    if (!at.inHunk && line.startsWith(BINARY)) whole = false;
    at = nextOf(at, line);
  }
  return { gained, whole };
};

/** The lines of `a` that `b` holds too, as many times as `b` holds them, in `a`'s order. */
const common = (a: string, b: string): string => {
  const left = new Map<string, number>();
  for (const line of b.split('\n')) left.set(line, (left.get(line) ?? 0) + 1);
  return a.split('\n').slice(0, -1).filter((line) => { const n = left.get(line) ?? 0; left.set(line, n - 1); return n > 0; }).map((l) => `${l}\n`).join('');
};
/** What a commit read against each of its `parents` gains: the lines every read adds. A parent git showed no read
 *  against differs in no file, so nothing is gained. */
const inEvery = (reads: readonly Gained[], parents: number): Gained => {
  const [first, ...rest] = reads;
  if (first === undefined || reads.length < parents) return new Map();
  return new Map([...first].flatMap(([path, g]) => {
    const text = rest.reduce<string | undefined>((kept, r) => { const other = r.get(path); return kept === undefined || other === undefined ? undefined : common(kept, other.text); }, g.text);
    return text === undefined || text === '' ? [] : [[path, { blob: g.blob, text }] as const];
  }));
};

/** Text a commit adds, where, and for a file the key the person's yes to commit it was kept by (`secret-yes.ts`). */
type Added = { readonly where: string; readonly text: string; readonly said?: string };
const FIELDS = 4;
/** Some commits to read, of one kind of merge; one commit's files alone, once the whole of it could not be read. */
type Part = { readonly kind: Kind; readonly shas: readonly string[]; readonly paths?: readonly string[] };
/** What a read adds, and why it is no read of all it asked for, if it is not. */
type Shown = { readonly added: readonly Added[]; readonly why: string | null };

/** Every commit's message, and what each file it touches gains, from the output of a read of `part`: one entry per
 *  commit, or per commit and parent where its kind reads it against each. A read that shows fewer commits than it
 *  asked for is no read of the rest, and one that shows a file as binary alone is no read of that file. */
const addedIn = (out: string, mark: string, part: Part): Shown => {
  const fields = out.split(mark).slice(1), commits = new Map<string, { readonly parents: number; readonly message: string; readonly patches: string[] }>();
  for (let i = 0; i + FIELDS <= fields.length; i += FIELDS) {
    const [sha = '', parents = '', message = '', patch = ''] = fields.slice(i, i + FIELDS);
    const seen = commits.get(sha) ?? { parents: parents.split(' ').filter((p) => p !== '').length, message, patches: [] };
    seen.patches.push(patch);
    commits.set(sha, seen);
  }
  const each = [...commits].map(([sha, c]) => {
    const reads = c.patches.map(gainedIn), gained = part.kind.perParent ? inEvery(reads.map((r) => r.gained), c.parents) : reads[0]?.gained ?? new Map<string, never>();
    return {
      added: [{ where: `the message of ${sha}`, text: c.message }, ...[...gained].map(([path, g]) => ({ where: `${path} in ${sha}`, text: g.text, said: yesKey(path, g.blob) }))],
      whole: reads.every((r) => r.whole),
    };
  });
  const why = commits.size !== part.shas.length ? `git showed ${String(commits.size)} of its ${String(part.shas.length)} commits`
    : each.every((c) => c.whole) ? null : 'git showed it as binary, with none of its lines';
  return { added: each.flatMap((c) => c.added), why };
};

const HALVES = 2;
const halves = <T>(all: readonly T[]): readonly (readonly T[])[] => { const at = Math.ceil(all.length / HALVES); return [all.slice(0, at), all.slice(at)]; };
type Read = { readonly added: readonly Added[]; readonly unread: readonly string[] };
/** Each part read in turn, never all at once: a long history is many reads. */
const inTurn = async (git: Git, repo: string, parts: readonly Part[]): Promise<Read> => {
  const added: Added[] = [], unread: string[] = [];
  for (const part of parts) {
    const read = await readOf(git, repo, part);
    added.push(...read.added);
    unread.push(...read.unread);
  }
  return { added, unread };
};

/** What a read of `part` git could not finish is read again as: its commits in halves, then one commit's files, then
 *  those in halves. None past one file of one commit. */
const smaller = async (git: Git, repo: string, part: Part): Promise<readonly Part[]> => {
  if (part.shas.length > 1) return halves(part.shas).map((shas) => ({ ...part, shas }));
  if (part.paths !== undefined) return part.paths.length > 1 ? halves(part.paths).map((paths) => ({ ...part, paths })) : [];
  const named = await git(repo, [...PINNED, 'log', '--format=', '--name-only', '-z', part.kind.names, '--no-walk', ...part.shas, '--']);
  const files = named.ok ? [...new Set(named.value.split('\0').filter((p) => p !== ''))] : [];
  return files.length === 0 ? [] : [{ ...part, paths: files }];
};

/** What `part` adds, and each part of it that could not be read, with git's words. */
async function readOf(git: Git, repo: string, part: Part): Promise<Read> {
  const mark = markOf(), out = await git(repo, [...PINNED, ...PATCH, part.kind.read, mark.format, '--no-walk=unsorted', ...part.shas, '--', ...(part.paths ?? [])]);
  const read = out.ok ? addedIn(out.value, mark.split, part) : { added: [], why: out.error.trim() };
  if (read.why === null) return { added: read.added, unread: [] };
  const parts = await smaller(git, repo, part);
  if (parts.length > 0) return inTurn(git, repo, parts);
  return { added: [], unread: [`${part.paths?.[0] === undefined ? '' : `${part.paths[0]} in `}${(part.shas[0] ?? '').slice(0, SHORT)}: ${read.why}`] };
}

/** Every commit `range` holds, in batches by kind of merge, `git log`'s order kept within each. */
const partsOf = (listed: string): readonly Part[] => {
  const commits = listed.split('\n').filter((l) => l !== '').map((l) => l.split(' '));
  const twoParents = 3;
  return ([[MERGES.two, commits.filter((c) => c.length <= twoParents)], [MERGES.more, commits.filter((c) => c.length > twoParents)]] as const).flatMap(([kind, of]) =>
    Array.from({ length: Math.ceil(of.length / BATCH) }, (_v, i) => ({ kind, shas: of.slice(i * BATCH, (i + 1) * BATCH).map((c) => c[0] ?? '') })));
};

const UNREAD = 'could not be read for secrets';

/** **Why `range` (revisions as `git log` takes them) must not land**: a commit's message, or the lines a commit adds to a
 *  file, hold a secret Briefy knows by where it came from (`keys.ts secretsKnown`) or a credential by its format; or a
 *  part of it could not be read. A line already there before the range is not read again. A file the person said to
 *  commit as it is (`secret-yes.ts`) is read only for a key Briefy holds. Null where nothing does. */
export const secretLanding = async (git: Git, repo: string, range: readonly string[]): Promise<string | null> => {
  const listed = await git(repo, [...PINNED, 'rev-list', '--parents', ...range, '--']);
  if (!listed.ok) return `what it would land ${UNREAD}: ${listed.error.trim()}`;
  const read = await inTurn(git, repo, partsOf(listed.value));
  const holds = holdingSecret(secretsKnown().map((k) => k.value)), holdsKey = holdingSecret(keysHeld(), { formats: false }), yes = await saidYes();
  const held = [...new Set(read.added.filter((a) => (a.said !== undefined && yes.has(a.said) ? holdsKey : holds)(a.text)).map((a) => a.where))];
  const said = held.length === 0 ? [] : [`${held.join(', ')} ${held.length === 1 ? 'holds' : 'hold'} a secret Briefy knows or a credential in its vendor’s format — take it out of the commits, or land them yourself`];
  const why = [...said, ...(read.unread.length === 0 ? [] : [`what it would land ${UNREAD}: ${read.unread.join('; ')}`])];
  return why.length === 0 ? null : why.join('; ');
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
