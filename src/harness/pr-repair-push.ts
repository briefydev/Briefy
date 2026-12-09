// Reuse the reserved repair commit after a crash, including when the remote already carries it.
import { err, ok, type Result } from '../core/result.js';
import type { PrRow } from '../memory/store.js';
import type { PrFixDeps, PrRepair } from './pr-fix.js';
import { mayBriefy, unattendedIf } from './judge.js';
import { prSnapshot, sayPrState } from './pr-open.js';
import { WATCHED } from './pr-outside.js';
import { rootRepairs } from './pr-escalate.js';
import { git } from './results.js';
import { ensureCommitIdentity } from '../workers/worktree.js';
import { landingMessage, worded } from './merge-way.js';
import { creditOf, withCredit } from './credit.js';
import { RepairRefused } from './pr-repair-error.js';

const SHORT = 8;

const linkedHead = async (d: PrFixDeps, base: string, sha: string): Promise<string | null> => {
  if ((await git(d.cwd, ['merge-base', '--is-ancestor', base, sha])).ok) return sha;
  return (await git(d.cwd, ['merge-base', '--is-ancestor', sha, base])).ok ? base : null;
};

type RepairMerge = { readonly base: string; readonly sha: string; readonly shared: boolean; readonly fix: PrRepair };
const commitRepair = async (d: PrFixDeps, tree: string, merge: RepairMerge): Promise<Result<string, string>> => {
  const { base, sha, shared, fix } = merge;
  const identity = await ensureCommitIdentity(d.cwd);
  if (!identity.ok) return err(identity.error.message);
  const message = withCredit(landingMessage(fix.id, fix.brief, fix.summary), await creditOf(d.store, d.cwd));
  const words = await worded(git, d.cwd, { message, from: base, branch: sha });
  if (!words.ok) return err(words.error.said);
  const made = await git(d.cwd, ['commit-tree', tree.trim().split('\n')[0] ?? '', '-p', base, ...(shared ? [] : ['-p', sha]), '-m', words.value.message]);
  return made.ok ? ok(made.value.trim()) : made;
};

const repairTree = async (d: PrFixDeps, merge: RepairMerge): Promise<Result<string, string>> => {
  const { base, sha, shared, fix } = merge;
  if (shared && fix.base === null) return err('the shared repair has no recorded base; cannot isolate its changes');
  return git(d.cwd, ['merge-tree', '--write-tree', ...(shared ? [`--merge-base=${fix.base ?? ''}`] : []), base, sha]);
};

const remoteHead = async (d: PrFixDeps, pr: PrRow): Promise<Result<string, string>> => {
  const remote = `refs/remotes/origin/${pr.branch}`;
  const fetched = await git(d.cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${pr.branch}:${remote}`]);
  if (!fetched.ok) return err(`remote read failed: ${fetched.error}`);
  const head = await git(d.cwd, ['rev-parse', '--verify', `${remote}^{commit}`]);
  return head.ok ? ok(head.value.trim()) : head;
};

/** Ordinary follow-ups retain their commits; incident repairs copy only the changes since their recorded base. */
const withPrHead = async (d: PrFixDeps, pr: PrRow, fix: PrRepair, sha: string): Promise<Result<{ readonly sha: string; readonly base: string }, string>> => {
  const head = await remoteHead(d, pr);
  if (!head.ok) return head;
  const base = head.value;
  const shared = rootRepairs(pr).includes(fix.id);
  const linked = shared ? null : await linkedHead(d, base, sha);
  if (linked !== null) return ok({ sha: linked, base });
  const merge = { base, sha, shared, fix };
  const tree = await repairTree(d, merge);
  if (!tree.ok) return err(`the fix conflicts with ${pr.branch}: ${tree.error}`);
  const made = await commitRepair(d, tree.value, merge);
  return made.ok ? ok({ sha: made.value, base }) : made;
};

/** Reserve the exact commit before any push: shared repairs must not be copied again after a crash. */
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

const mayPush = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<Result<void, string>> => {
  // On full-auto the fix was filed and pushed unasked (`pr-fix.ts`); on any other dial you said yes to it first.
  const allowed = await mayBriefy(unattendedIf({ store: d.store, asker: d.asker }, { auto: d.auto() }), 'push', `the fix #${fix.id} to ${pr.branch} on origin`);
  // …and a yes that comes after its PR was stopped or closed is a yes to nothing.
  const { state } = prSnapshot(d.store, pr.workId);
  if (allowed.ok && state !== pr.state && !WATCHED.has(state)) throw new RepairRefused(`the PR was ${state} before its repair was pushed`);
  return allowed;
};

/** The fix merged with the PR's head, pushed without force — judged like every push of Briefy's. */
export const pushFix = async (d: PrFixDeps, pr: PrRow, fix: PrRepair): Promise<Result<string, string>> => {
  const allowed = await mayPush(d, pr, fix);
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
  const pushed = await git(d.cwd, ['push', 'origin', `${sha}:refs/heads/${pr.branch}`]);
  return pushed.ok ? ok(sha) : err(`push failed: ${pushed.error}`);
};
