// What a merge would meet, read for a card before anyone merges: `git merge-tree --write-tree` on the two tips, no
// checkout touched. It can take seconds on a large repository, so it runs one at a time per repository, asks for the
// same two tips share one run, and an answer is kept until either tip moves. Only a conflict or a clean merge is kept:
// an answer git could not give (an older git, a time limit, a missing branch) is asked again next time.
import { oneAtATime } from '../core/serialize.js';
import type { Result } from '../core/result.js';
import { seenText } from '../core/seen-text.js';
import { daemonGit } from './daemon-git.js';
import { isQuiet } from '../core/changes.js';

export type Preview = { readonly kind: 'conflicts'; readonly files: readonly string[]; /** The landing's tip it was read on. */ readonly onto: string } | { readonly kind: 'clean' | 'unknown' };
export type PreviewGit = (repo: string, args: readonly string[], io: { readonly raw: true; readonly timeout?: number }) => Promise<Result<string, Error>>;

/** How long one merge-tree may take before its answer is unknown. */
const PREVIEW_MS = 10_000;
const UNKNOWN: Preview = { kind: 'unknown' };
const HEX = 16;

/** A path as a card writes it: every character seen, a line's end and a tab included, so a name stays one name. */
const nameSeen = (path: string): string => seenText(path).replace(/[\t\r\n]/gu, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(HEX)}}`);

/** git's own exit: 1 is a conflict with its paths, 0 a clean merge, and anything else says nothing. */
const exitOf = (e: Error): { readonly code: unknown; readonly stdout: unknown } => ({ code: Object.entries(e).find(([k]) => k === 'code')?.[1], stdout: Object.entries(e).find(([k]) => k === 'stdout')?.[1] });

/** `limit`: the card's guess gives up at it; the read after a real refusal has none, as its answer decides the fix. */
const treeOf = async (git: PreviewGit, at: { readonly repo: string; readonly limit?: number }, onto: string, from: string): Promise<Preview> => {
  const r = await git(at.repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', onto, from], { raw: true, ...(at.limit === undefined ? {} : { timeout: at.limit }) });
  if (r.ok) return { kind: 'clean' };
  const { code, stdout } = exitOf(r.error);
  // `-z`: the tree, then each path, NUL-ended — a name with a space, a quote or a line's end comes whole.
  const files = [...new Set((typeof stdout === 'string' ? stdout : '').split('\0').slice(1).filter((f) => f !== ''))];
  return code === 1 && files.length > 0 ? { kind: 'conflicts', files, onto } : UNKNOWN;
};

/** A merge on a line of commits, and its two parents. */
const MERGE = 3;
/** **What the merges on `range`'s first-parent line met**, as git says each would have met it: no conflict (`clean`),
 *  one only in files no diff reads (`quiet`), the paths of one in files it does (`kept`), or no merge on the line
 *  (`unmerged`). Null where git cannot say, or a merge has more than two parents. */
export const resolvedOn = async (repo: string, range: string, git: PreviewGit = daemonGit): Promise<'clean' | 'quiet' | 'unmerged' | { readonly kept: readonly string[] } | null> => {
  const line = await git(repo, ['rev-list', '--first-parent', '--merges', '--parents', range], { raw: true });
  const merges = line.ok ? line.value.trim().split('\n').filter((l) => l !== '').map((l) => l.split(' ')) : [];
  if (!line.ok || merges.some((m) => m.length !== MERGE)) return null;
  if (merges.length === 0) return 'unmerged';
  const met = await Promise.all(merges.map(([, onto = '', from = '']) => treeOf(git, { repo }, onto, from)));
  const files = met.flatMap((m) => (m.kind === 'conflicts' ? m.files : [])), kept = files.filter((f) => !isQuiet(f));
  if (met.some((m) => m.kind === 'unknown')) return null;
  return kept.length > 0 ? { kept } : files.length > 0 ? 'quiet' : 'clean';
};

/** **Every path `branch` conflicts in against `onto`**, as git names them: the refusal of a merge names them all, and a
 *  fix is briefed on them, so it is read with no time limit. [] for a clean merge and for one git could not read. */
export const conflictsIn = async (repo: string, onto: string, branch: string, git: PreviewGit = daemonGit): Promise<readonly string[]> => {
  const p = await treeOf(git, { repo }, onto, branch);
  return p.kind === 'conflicts' ? p.files : [];
};

const tipAt = async (git: PreviewGit, repo: string, branch: string): Promise<string> => {
  const r = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { raw: true, timeout: PREVIEW_MS });
  return r.ok ? r.value.trim() : '';
};

/** **What merging `branch` into `into` would meet**, kept per pair of branches until either tip moves. */
export const mergePreview = (git: PreviewGit = daemonGit): ((repo: string, into: string, branch: string) => Promise<Preview>) => {
  const kept = new Map<string, { readonly tips: string; readonly answer: Preview }>();
  const going = new Map<string, Promise<Preview>>();
  return async (repo, into, branch) => {
    const [onto, from] = await Promise.all([tipAt(git, repo, into), tipAt(git, repo, branch)]);
    if (onto === '' || from === '') return UNKNOWN;
    const key = `${repo}\0${into}\0${branch}`, tips = `${onto} ${from}`, run = `${key}\0${tips}`;
    const hit = kept.get(key);
    if (hit?.tips === tips) return hit.answer;
    const shared = going.get(run) ?? oneAtATime(`merge-preview ${repo}`, () => treeOf(git, { repo, limit: PREVIEW_MS }, onto, from)).finally(() => going.delete(run));
    going.set(run, shared);
    const read = await shared, answer = read.kind === 'conflicts' ? { ...read, files: read.files.map(nameSeen) } : read;
    if (answer.kind !== 'unknown') kept.set(key, { tips, answer });
    return answer;
  };
};
