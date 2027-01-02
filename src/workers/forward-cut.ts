// **A fast-forward a cut left half done in your checkout**: git wrote some of the landing's files, and neither the index
// nor the branch moved. Each path the landing changes is compared by git itself with what the branch holds and with
// what the landing brings, on throwaway copies of the index: so a file's mode, a link, line endings and clean filters
// count as a checkout writes them. A path proven to be the landing's is staged as it, and git's own fast-forward does
// the rest; anything else is said, and nothing is written.
import { copyFile, lstat, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tryCatch, type Result } from '../core/result.js';
import { quoted } from '../core/shell.js';
import { daemonGit } from './daemon-git.js';
import { ownTemp } from './own-temp.js';
import { standsUnfinished, unfinishedIn, unfinishedSaid, wayOutSaid } from './unfinished.js';

/** The landing: the branch `on` it moves, from the commit `from` up to `sha`, of the branch `branch` kept at `work`; and
 *  whether its work still waits for it. */
export type Forward = { readonly on: string; readonly sha: string; readonly from: string; readonly branch: string; readonly work: string; readonly waiting: boolean };
/** Nothing of it is in the checkout, or the checkout is no longer where it began; finished; what stands, said and kept for
 *  `/merge`; or said once and let go, the checkout left for `/merge` to read as any other. */
export type Cut = { readonly kind: 'none' | 'finished' | 'left' | 'let'; readonly said: string };

type Change = { readonly path: string; readonly was: string; readonly mode: string; readonly blob: string };
const GONE = /^0+$/u, LINK = '160000', PAIR = 2;
export const NONE: Cut = { kind: 'none', said: '' };

/** The paths `from..sha` changes, each with the mode it had and the mode and blob it gets; submodules left out. */
const changes = async (repo: string, f: Forward): Promise<readonly Change[] | null> => {
  const raw = await daemonGit(repo, ['diff-tree', '-r', '-z', '--raw', '--no-renames', f.from, f.sha]);
  if (!raw.ok) return null;
  const fields = raw.value.split('\0'), out: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += PAIR) {
    const [was = '', mode = '', , blob = ''] = (fields[i] ?? '').replace(/^:/u, '').split(' ');
    if (was !== LINK && mode !== LINK) out.push({ path: fields[i + 1] ?? '', was, mode, blob });
  }
  return out;
};

/** The paths git reads as changed against `index`, refreshed first, with `put` staged in it before. */
const differing = async (repo: string, index: string, put: string): Promise<ReadonlySet<string> | null> => {
  const staged = put === '' ? true : (await daemonGit(repo, ['update-index', '-z', '--index-info'], { index, input: put })).ok;
  await daemonGit(repo, ['update-index', '-q', '--refresh'], { index });
  const listed = staged ? await daemonGit(repo, ['diff-files', '--name-only', '-z'], { index }) : null;
  return listed?.ok === true ? new Set(listed.value.split('\0').filter((p) => p !== '')) : null;
};

/** `git update-index --index-info` records staging each change as the landing has it, or taking it out. */
const asLanded = (cs: readonly Change[]): string => cs.map((c) => (GONE.test(c.mode) ? `0 ${c.blob}\t${c.path}\0` : `${c.mode} ${c.blob}\t${c.path}\0`)).join('');

/** Against the index as it is and as the landing would have it: which paths differ from each. */
const compared = async (repo: string, cs: readonly Change[]): Promise<{ readonly fromWas: ReadonlySet<string>; readonly fromLanded: ReadonlySet<string> } | null> => {
  const real = await daemonGit(repo, ['rev-parse', '--git-path', 'index']);
  if (!real.ok) return null;
  const dir = await ownTemp('forward');
  try {
    const was = join(dir, 'was'), landed = join(dir, 'landed'), from = resolve(repo, real.value.trim());
    const copied = await tryCatch(async () => { await copyFile(from, was); await copyFile(from, landed); });
    if (!copied.ok) return null;
    const [fromWas, fromLanded] = await Promise.all([differing(repo, was, ''), differing(repo, landed, asLanded(cs))]);
    return fromWas === null || fromLanded === null ? null : { fromWas, fromLanded };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** Whether a path is as one side has it: absent where that side has none, else present and not read as differing. */
const standsAs = (mode: string, o: { readonly present: boolean; readonly differs: boolean }): boolean => (GONE.test(mode) ? !o.present : o.present && !o.differs);

type Where = 'landed' | 'was' | 'missing' | 'empty' | 'other' | 'staged';
/** What the index holds against where the landing began and against the landing itself. */
type Staged = { readonly fromWas: ReadonlySet<string>; readonly fromLanded: ReadonlySet<string> };

/** Where one path stands: as the landing has it, as the branch has it, or neither and how. A staged path is the landing's
 *  only where its entry and its file both are, as a cut after git wrote the index leaves it. */
const whereOf = async (repo: string, c: Change, d: NonNullable<Awaited<ReturnType<typeof compared>>>, staged: Staged): Promise<Where> => {
  const on = await tryCatch(() => lstat(join(repo, c.path))), landed = standsAs(c.mode, { present: on.ok, differs: d.fromLanded.has(c.path) });
  if (staged.fromWas.has(c.path)) return landed && !staged.fromLanded.has(c.path) ? 'landed' : 'staged';
  if (landed) return 'landed';
  if (standsAs(c.was, { present: on.ok, differs: d.fromWas.has(c.path) })) return 'was';
  if (!on.ok) return 'missing';
  return on.value.isFile() && on.value.size === 0 ? 'empty' : 'other';
};

const WORDS: Readonly<Record<Exclude<Where, 'landed' | 'was'>, readonly [string, string]>> = {
  missing: ['is missing', 'are missing'], empty: ['is empty', 'are empty'], other: ['holds other text', 'hold other text'], staged: ['is staged', 'are staged'],
};
const NAMED = ['missing', 'empty', 'other', 'staged'] as const;
type Sorted = { readonly cs: readonly Change[]; readonly by: ReadonlyMap<Where, readonly string[]> };
const pathsOf = (by: Sorted['by'], kinds: readonly Where[]): readonly string[] => kinds.flatMap((w) => by.get(w) ?? []);
/** The named paths by how they stand. */
const groupsSaid = (by: Sorted['by']): string => NAMED.flatMap((w) => {
  const paths = by.get(w) ?? [];
  return paths.length === 0 ? [] : [`${paths.join(', ')} ${WORDS[w][paths.length === 1 ? 0 : 1]}`];
}).join(', ');
/** git's way to put `paths` back as `on` holds them, which keeps what is in them: each name quoted, and read literally. */
const stashSaid = (on: string, paths: readonly string[]): string => `\`git --literal-pathspecs stash push --include-untracked -- ${paths.map(quoted).join(' ')}\` puts them back as ${on} holds them and keeps what is in them in your stash`;

/** Whether the checkout stands on the landing's branch at the commit it began from; and the work's branch's tip. */
const asBegun = async (repo: string, f: Forward): Promise<{ readonly there: boolean; readonly work: string }> => {
  const read = await Promise.all([['symbolic-ref', '--quiet', '--short', 'HEAD'], ['rev-parse', '--verify', '--quiet', `refs/heads/${f.on}`], ['rev-parse', '--verify', '--quiet', `refs/heads/${f.branch}`]].map((args) => daemonGit(repo, args)));
  const [on, tip, work] = read.map((r) => (r.ok ? r.value.trim() : ''));
  return { there: on === f.on && tip === f.from, work: work ?? '' };
};

/** Each path the landing changes, by where it stands; null where that could not be read. */
const sorted = async (repo: string, f: Forward): Promise<Sorted | null> => {
  const cs = await changes(repo, f), d = cs === null ? null : await compared(repo, cs);
  const [fromWas, fromLanded] = await Promise.all([f.from, f.sha].map((at) => daemonGit(repo, ['diff-index', '--cached', '--name-only', '-z', at])));
  if (cs === null || d === null || fromWas?.ok !== true || fromLanded?.ok !== true) return null;
  const staged = { fromWas: new Set(fromWas.value.split('\0')), fromLanded: new Set(fromLanded.value.split('\0')) }, by = new Map<Where, string[]>();
  for (const c of cs) { const w = await whereOf(repo, c, d, staged); by.set(w, [...(by.get(w) ?? []), c.path]); }
  return { cs, by };
};

/** The checkout at `repo` as the landing left it: untouched, or standing elsewhere, is none of this; a path proven the
 *  landing's is the only proof a cut wrote there, and without one what differs may be the user's own change, said once. */
export const finishForward = async (repo: string, f: Forward): Promise<Cut> => {
  const begun = await asBegun(repo, f);
  if (!begun.there) return NONE;
  const read = await sorted(repo, f);
  if (read === null) return { kind: 'left', said: 'what your checkout holds of it could not be read' };
  const landed = pathsOf(read.by, ['landed']), named = pathsOf(read.by, NAMED);
  if (landed.length === 0) return named.length === 0 ? NONE : { kind: 'let', said: `${named.join(', ')} ${named.length === 1 ? 'holds' : 'hold'} neither what ${f.on} has nor what the landing brings: ${named.length === 1 ? 'it' : 'they'} may be what git was writing, or your own change` };
  if (!f.waiting || begun.work !== f.work) return { kind: 'let', said: `your checkout holds part of it, but it is no longer what /merge would land, so it is not finished: ${stashSaid(f.on, [...landed, ...named])}` };
  return named.length > 0 ? held(repo, `your checkout holds part of it, and ${groupsSaid(read.by)}: ${stashSaid(f.on, named)}`) : forward(repo, f, read.cs.filter((c) => landed.includes(c.path)));
};

/** What stands unfinished in the checkout said first, else `said`: kept for `/merge`. */
const held = async (repo: string, said: string): Promise<Cut> => {
  const now = await unfinishedIn(repo), way = wayOutSaid(now);
  return { kind: 'left', said: standsUnfinished(now) ? `in your checkout ${unfinishedSaid(now)}${way === '' ? '' : `: ${way}`}` : said };
};

/** The proven paths staged as the landing has them, then git's own fast-forward. */
const forward = async (repo: string, f: Forward, proven: readonly Change[]): Promise<Cut> => {
  const now = await held(repo, '');
  if (now.said !== '') return now;
  const staged = await daemonGit(repo, ['update-index', '-z', '--index-info'], { input: asLanded(proven) });
  await daemonGit(repo, ['update-index', '-q', '--refresh']);
  const moved = staged.ok ? await daemonGit(repo, ['merge', '--ff-only', '--no-overwrite-ignore', f.sha]) : staged;
  return moved.ok ? { kind: 'finished', said: '' } : { kind: 'left', said: `git did not finish its fast-forward (${moved.error.message.trim()})` };
};

/** The start's line for a landing a cut left, `of` the work `id`, in `on`: what the finish did, and what was saved of its
 *  row where its commit is in `on` (`saved`: marked merged, or not, or why not). Kept where `/merge` has more to do. */
export const landingSaid = (w: { readonly of: string; readonly on: string; readonly id: string }, cut: Cut, saved: Result<boolean, Error>): { readonly line: string; readonly kept?: true } => {
  const was = `${w.of} was landing in ${w.on} when the last stop cut it`, finished = cut.kind === 'finished';
  if (cut.kind === 'left') return { line: `${was}, and ${cut.said} — then /merge ${w.id} finishes it`, kept: true };
  if (cut.kind === 'let') return { line: `${was}; ${cut.said}` };
  const lead = finished ? `${was}; its fast-forward is finished` : `${w.of} landed in ${w.on} before the last stop`;
  if (!saved.ok) return { line: `${lead}, but its merged state could not be saved: ${saved.error.message}`, kept: true };
  if (saved.value) return { line: `${lead}; it is marked merged now` };
  return { line: finished ? `${lead}, but it is not marked merged: /merge ${w.id} reads it again` : '' };
};
