// Reuse the reserved repair commit after a crash, including when the remote already carries it.
import { err, ok, type Result } from '../core/result.js';
import { taskIn, type PrRow } from '../memory/store.js';
import { BY_CUT_PHONE } from '../memory/phone-cut.js';
import type { PrFixDeps, PrRepair } from './pr-fix.js';
import { mayBriefy, unattendedIf } from './own-delivery.js';
import { cutHolds } from './merge-wait.js';
import { unlessWhy, whyNot } from '../core/cut-off.js';
import { prSnapshot, sayPrState } from './pr-open.js';
import { WATCHED } from './pr-outside.js';
import { git } from './results.js';
import { pushChecked } from '../workers/landed-secrets.js';
import { ensureCommitIdentity } from '../workers/worktree.js';
import { landingMessage, worded } from './merge-way.js';
import { creditOf, withCredit } from './credit.js';
import { remoteErr } from './pr-offline.js';
import { RepairRefused } from './pr-repair-error.js';

const SHORT = 8;

const linkedHead = async (d: PrFixDeps, base: string, sha: string): Promise<string | null> => {
  if ((await git(d.cwd, ['merge-base', '--is-ancestor', base, sha])).ok) return sha;
  return (await git(d.cwd, ['merge-base', '--is-ancestor', sha, base])).ok ? base : null;
};

type RepairMerge = { readonly base: string; readonly sha: string; readonly fix: PrRepair };
const commitRepair = async (d: PrFixDeps, tree: string, merge: RepairMerge): Promise<Result<string, string>> => {
  const { base, sha, fix } = merge;
  const identity = await ensureCommitIdentity(d.cwd);
  if (!identity.ok) return err(identity.error.message);
  const message = withCredit(landingMessage(fix.id, fix.brief, fix.summary), await creditOf(d.cwd));
  const words = await worded(git, d.cwd, { message, from: base, branch: sha });
  if (!words.ok) return err(words.error.said);
  const made = await git(d.cwd, ['commit-tree', tree.trim().split('\n')[0] ?? '', '-p', base, '-p', sha, '-m', words.value.message]);
  return made.ok ? ok(made.value.trim()) : made;
};

const remoteHead = async (d: PrFixDeps, pr: PrRow): Promise<Result<string, string>> => {
  const remote = `refs/remotes/origin/${pr.branch}`;
  const fetched = await git(d.cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${pr.branch}:${remote}`]);
  if (!fetched.ok) return remoteErr(`remote read failed: ${fetched.error}`);
  const head = await git(d.cwd, ['rev-parse', '--verify', `${remote}^{commit}`]);
  return head.ok ? ok(head.value.trim()) : head;
};

/** The fix merged onto the PR's head where the two have parted, keeping its commits. */
const withPrHead = async (d: PrFixDeps, pr: PrRow, fix: PrRepair, sha: string): Promise<Result<{ readonly sha: string; readonly base: string }, string>> => {
  const head = await remoteHead(d, pr);
  if (!head.ok) return head;
  const base = head.value;
  const linked = await linkedHead(d, base, sha);
  if (linked !== null) return ok({ sha: linked, base });
  const merge = { base, sha, fix };
  const tree = await git(d.cwd, ['merge-tree', '--write-tree', base, sha]);
  if (!tree.ok) return err(`the fix conflicts with ${pr.branch}: ${tree.error}`);
  const made = await commitRepair(d, tree.value, merge);
  return made.ok ? ok({ sha: made.value, base }) : made;
};

/** Reserve the exact commit before any push: a fix must not be merged again after a crash. */
const planFix = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<Result<string, string>> => {
  const tip = fix.branch === null || fix.branch === '' ? err('the fix has no branch') : await git(d.cwd, ['rev-parse', '--verify', `${fix.branch}^{commit}`]);
  if (!tip.ok) return tip;
  const merged = await withPrHead(d, pr, fix, tip.value.trim());
  if (!merged.ok) return merged;
  const { sha, base } = merged.value;
  const current = prSnapshot(d.store, pr.workId);
  if (current.pushed !== pr.pushed || current.branch !== pr.branch) throw new RepairRefused('PR changed before repair publication');
  const seen = current.seen.filter((mark) => !mark.startsWith(`publishing:${fix.id}:`));
  const saved = sayPrState(d, current, { seen: [...seen, `publishing:${fix.id}:${base}:${sha}`] }, `PR #${String(pr.number)}: publishing repair #${fix.id} (${sha.slice(0, SHORT)}) · ${pr.url}`);
  if (!saved.ok) throw saved.error;
  return ok(sha);
};

type Publication = { readonly sha: string; readonly published: boolean };
/** Reuse an unpushed reservation only while it still advances the remote. A diverged remote needs a new plan. */
const resumeFix = async (d: PrFixDeps, pr: PrRow, fix: PrRepair, sha: string): Promise<Result<Publication, string>> => {
  const head = await remoteHead(d, pr);
  if (!head.ok) return head;
  const pending = await git(d.cwd, ['rev-list', '--max-count=1', `${head.value}..${sha}`]);
  if (!pending.ok) return pending;
  if (pending.value.trim() === '') return ok({ sha, published: true });
  const moved = await git(d.cwd, ['rev-list', '--max-count=1', `${sha}..${head.value}`]);
  if (!moved.ok) return moved;
  if (moved.value.trim() === '') return ok({ sha, published: false });
  const planned = await planFix(d, pr, fix);
  return planned.ok ? ok({ sha: planned.value, published: false }) : planned;
};

/** Why a cut-off phone holds this push: on full-auto the pull request's work decides, and on every dial a repair that
 *  phone set going (`pr-fix.ts wanted`). One the user said yes to is held on full-auto alone, as part of a phone's work. */
const cutOf = (d: PrFixDeps, pr: PrRow, fix: PrRepair): string | null => {
  const held = d.auto() ? cutHolds(d.store, pr.workId) : null;
  if (held !== null || taskIn(d.store, fix.id)?.origin?.facts?.phone !== true) return held;
  return cutHolds(d.store, fix.id) === null ? null : BY_CUT_PHONE;
};
const mayPush = (d: PrFixDeps, pr: PrRow, fix: PrRepair): Result<void, string> => {
  // On full-auto the fix was filed and pushed unasked (`pr-fix.ts`); on any other dial you said yes to it first.
  const allowed = unlessWhy(cutOf(d, pr, fix), () => mayBriefy(unattendedIf({}, { auto: d.auto() }), 'push'));
  // …and a yes that comes after its PR was stopped or closed is a yes to nothing.
  const { state } = prSnapshot(d.store, pr.workId);
  if (allowed.ok && state !== pr.state && !WATCHED.has(state)) throw new RepairRefused(`the PR was ${state} before its repair was pushed`);
  return allowed;
};

/** The repair pushed, asked once more whether it may be when its commits are read. */
const sent = async (d: PrFixDeps, pr: PrRow, fix: PrRepair, sha: string): Promise<Result<string, string>> => {
  const still = (): string | null => whyNot(mayPush(d, pr, fix));
  const pushed = await pushChecked(git, d.cwd, { remote: 'origin', sha, branch: pr.branch, still });
  if (pushed.ok) return ok(sha);
  // What holds it back here is no failure of the host's, which would be tried again.
  const held = still();
  return held === null ? remoteErr(`push failed: ${pushed.error}`) : err(held);
};

/** The fix merged with the PR's head, pushed without force — judged like every push of Briefy's. */
export const pushFix = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<Result<string, string>> => {
  const allowed = mayPush(d, pr, fix);
  if (!allowed.ok) return allowed;
  const pending = pr.seen.find((key) => key.startsWith(`publishing:${fix.id}:`));
  const planned = pending === undefined ? await planFix(d, pr, fix) : ok(pending.split(':')[3] ?? '');
  if (!planned.ok) return planned;
  let sha = planned.value;
  if (!/^[0-9a-f]{40}$/u.test(sha)) return err('invalid saved repair publication');
  if (pending !== undefined) {
    const resumed = await resumeFix(d, pr, fix, sha);
    if (!resumed.ok) return resumed;
    if (resumed.value.published) return ok(resumed.value.sha);
    sha = resumed.value.sha;
  }
  return sent(d, pr, fix, sha);
};
