// S251: a merge proves only the difference from its nearest checked tip. A missing or unusable proof falls back
// to the whole gate; ancestry alone never makes a tree green.
import type { Result } from '../core/result.js';
import type { DeclaredCheck } from './checks.js';
import { greenGateAt, greenGateHeads, type GateProof } from './receipts.js';
import type { Stood } from '../workers/check-packages.js';
import type { Jail } from '../workers/jail.js';
import type { Check } from './verify.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;
export type MergeScope = {
  readonly sha: string;
  readonly tree: string;
  readonly proof: GateProof;
  readonly files: readonly string[];
};
type Where = { readonly cwd: string; readonly boundary: Pick<Jail, 'backend' | 'net' | 'opened'>; readonly tidy: () => Promise<Check>; readonly packages?: Stood; readonly checks: readonly DeclaredCheck[] };

/** Squashes have no source parent. Only a live tip whose merge reproduces this exact tree can supply its line. */
const sourcesOf = async (git: Git, o: { readonly cwd: string; readonly sha: string; readonly tree: string; readonly parents: readonly string[] }, known: ReadonlySet<string>): Promise<readonly string[]> => {
  if (o.parents.length > 1) return o.parents.slice(1);
  const refs = await git(o.cwd, ['for-each-ref', '--format=%(objectname)', 'refs/heads/']);
  if (!refs.ok) return [];
  const sources: string[] = [];
  for (const tip of new Set(refs.value.trim().split('\n').filter((s) => known.has(s)))) {
    const merged = await git(o.cwd, ['merge-tree', '--write-tree', o.parents[0] ?? o.sha, tip]);
    if (merged.ok && merged.value.trim().split('\n')[0] === o.tree) sources.push(tip);
  }
  return sources;
};

const scopeAt = async (git: Git, o: Where, sha: string, merge: string): Promise<MergeScope | null> => {
  const checked = await greenGateAt({ ...o, head: sha });
  if (checked?.proof === undefined) return null;
  const [tree, diff] = await Promise.all([
    git(o.cwd, ['rev-parse', `${sha}^{tree}`]),
    git(o.cwd, ['diff', '--name-only', '--no-renames', '-z', sha, merge]),
  ]);
  return tree.ok && diff.ok ? { sha, tree: tree.value.trim(), proof: checked.proof, files: diff.value.split('\0').filter((s) => s !== '') } : null;
};

const LINE_LIMIT = 2000;
/** Closest first on the source's first-parent line, bounded even with stale receipts and long histories.
 *  A squash considers only indexed tips; an unrecorded tip or an older baseline falls back to the whole gate.
 *  Failed git reads and invalid receipts cannot narrow a gate. */
export const mergeScope = async (git: Git, o: Where & { readonly sha: string }): Promise<MergeScope | null> => {
  const exact = await scopeAt(git, o, o.sha, o.sha);
  if (exact !== null) return exact;
  const known = new Set(await greenGateHeads(o.cwd));
  if (known.size === 0) return null;
  const read = await git(o.cwd, ['rev-list', '--parents', '-n', '1', o.sha]);
  const tree = await git(o.cwd, ['rev-parse', `${o.sha}^{tree}`]);
  if (!read.ok || !tree.ok) return null;
  const parents = read.value.trim().split(' ').slice(1);
  const sources = await sourcesOf(git, { ...o, tree: tree.value.trim(), parents }, known);
  for (const source of sources) {
    const line = await git(o.cwd, ['log', '--first-parent', `--max-count=${String(LINE_LIMIT)}`, '--format=%H', source]);
    if (!line.ok) continue;
    for (const sha of line.value.trim().split('\n')) {
      if (!known.has(sha)) continue;
      const scope = await scopeAt(git, o, sha, o.sha);
      if (scope !== null) return scope;
    }
  }
  return null;
};
