// **Green alone is not green together** (the owner's run, 2026-09-26): five PRs, each green on its own branch, were
// merged one after another into a main that no longer type-checked — twelve errors — and each merge said "CI green"
// in a repo that has no CI. Before Briefy merges a PR, the repo's own declared checks run on what the merge would
// make: the base as GitHub has it now with the PR's head merged in, built as git objects alone (`merge-tree`, no
// checkout touched) and checked in a throwaway checkout, jailed, as the local re-gate does (`merge-after.ts`). A red
// one is a failed check, fixed like any other — the PR does not merge until it is green together.
import { declaredChecks } from './checks.js';
import { ranIn } from './merge-after.js';
import { withRefused, type Check } from './verify.js';
import { lacking } from '../workers/check-packages.js';
import type { PrCheck } from './pr-read.js';
import type { PrRow } from '../memory/store.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { BUFFER_BYTES, saidBy } from '../core/git-output.js';
import { execOff } from '../workers/spawn-off.js'; import { barredHere } from '../workers/check-door.js';

type Git = Parameters<typeof ranIn>[0];

const EVIDENCE_CHARS = 2000;

/** The commit the merge would make; only a conflict is null, on the watch's own road (`pr-decide.ts`).
 *  --stdin carries a machine-readable merge status: exit 1 alone can also mean an invalid revision. */
const wouldMake = async (git: Git, repo: string, base: string, head: string): Promise<Result<string | null, string>> => {
  if (/\s/u.test(base) || /\s/u.test(head)) return err('Invalid merge revision: whitespace is not allowed');
  const tree = await tryCatch(() => execOff('git', ['-C', repo, 'merge-tree', '--write-tree', '--stdin'], { input: `${base} ${head}\n`, maxBuffer: BUFFER_BYTES }));
  if (!tree.ok) return err(saidBy(tree.error));
  const [status, oid = ''] = tree.value.stdout.split('\0');
  if ((status !== '0' && status !== '1') || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(oid)) return err('git merge-tree returned an invalid merge result');
  if (status === '0') return ok(null);
  const made = await git(repo, ['commit-tree', oid, '-p', base, '-p', head, '-m', 'the merge a PR would make']);
  return made.ok ? ok(made.value.trim()) : made;
};

const failed = (name: string, base: string, evidence: string): PrCheck =>
  ({ name: `${name} (merged with ${base})`, state: 'fail', url: '', tail: evidence.slice(-EVIDENCE_CHARS).trim() });
/** A check's row for the watch, with what its packages were; none for a pass with nothing to say. */
const rowOf = (c: Check, base: string): readonly PrCheck[] => {
  const row = failed(c.name, base, withRefused(c)), has = c.packages ?? '';
  if (c.ok || lacking(c)) return has === '' ? [] : [{ ...row, state: c.ok ? 'pass' : 'pending', tail: has }];
  return [has === '' ? row : { ...row, tail: `${row.tail ?? ''}\n${has}` }];
};

const isIn = async (git: Git, repo: string, commit: string, branch: string): Promise<boolean> => (await git(repo, ['merge-base', '--is-ancestor', commit, `refs/heads/${branch}`])).ok;

/** Red checks on base + PR, including failure to build the merge or run its declared checks. One with no packages to run
 *  on is `pending`, nothing in the PR for a repair to mend; a pass is here only for what it says of its packages. */
export const gateMerge = async (git: Git, repo: string, pr: Pick<PrRow, 'base' | 'pushed' | 'branch'>, own?: string | null): Promise<readonly PrCheck[]> => {
  let stage = 'merge';
  const checked = await tryCatch(async (): Promise<readonly PrCheck[]> => {
    const fetched = await git(repo, ['fetch', '--quiet', 'origin', pr.base]);
    if (!fetched.ok) return [failed(stage, pr.base, fetched.error)];
    const base = `origin/${pr.base}`;
    const made = await wouldMake(git, repo, base, pr.pushed);
    if (!made.ok) return [failed(stage, pr.base, made.error)];
    if (made.value === null) return [];
    stage = 'checks';
    const contract = await declaredChecks(repo, base);
    if (contract.source === 'malformed') return [failed(stage, pr.base, contract.note)];
    if (contract.checks.length === 0) return [];
    // What only the remote has may be another's: those checks stay in the sandbox.
    if (!(await isIn(git, repo, base, pr.base) && await isIn(git, repo, pr.pushed, pr.branch))) barredHere(`commits of the pull request or of ${pr.base} are not in your local branches`);
    const ran = await ranIn(git, repo, { sha: made.value, from: base, checks: contract.checks, own });
    if (ran.length === 0) return [failed(stage, pr.base, 'No declared checks ran')];
    return ran.flatMap((c) => rowOf(c, pr.base));
  });
  return checked.ok ? checked.value : [failed(stage, pr.base, checked.error.message)];
};
