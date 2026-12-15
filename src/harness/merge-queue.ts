// **The merge queue** (the root-fix plan, step 1, 2026-10-23; the runner is `scripts/gate.sh --queue`). Main was red after
// 17 of 32 full runs on 10-22: a merge moved main before the whole suite had met it, and a repair task was filed on top.
// With the repo's queue on (`git config briefy.queue on`), a merge into origin's default branch is made and held to the
// repo's gate as ever (`merge-into.ts`) — and then, instead of moving the branch, its commit goes to the queue as
// `queue/<work>` on origin. Main moves to it only once the whole suite passed on main with it (GitHub's merge queue). The
// row stays `done` until then: the queue's own `/merge` finds the commit in main and lands the row, your checkout moved up
// to main, fast-forward — or finds it sent back, and says so, as a red gate leaves a task today.
import { sentBackWhy } from './queue-out.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { waitFor } from '../core/wait.js';
import type { Store } from '../memory/store.js';
import { defaultBranch } from '../workers/daemon-git.js';
import { hostChecks, landedLine, said } from './merge-after.js';
import { hostReview, type CarriedReview } from './merge-wait.js';
import { checkEvidence } from './hook-paths.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;
type Work = { readonly id: string; readonly kind: 'task' | 'goal'; readonly landed: string | null };

/** The briefs a merge's new evidence may be named in (`hook-paths.ts checkEvidence`): a task's own; for a goal, its line
 *  and every brief of its tasks, read where they live (`goalTasks`). A failed read leaves the goal's line alone, stricter.
 *  Only the evidence check reads this: the landing's message and a fix's brief keep the goal's line (`goalOf`). */
/** All a goal's evidence needs of its tasks is their briefs. */
type BriefsOf = { readonly goalTasks: (goalId: string) => Result<readonly { readonly brief: string }[], Error> };
export const evidenceBriefOf = (store: BriefsOf, row: { readonly id: string; readonly kind: 'task' | 'goal'; readonly brief: string }): string => {
  if (row.kind !== 'goal') return row.brief;
  const tasks = store.goalTasks(row.id);
  return [row.brief, ...(tasks.ok ? tasks.value.map((t) => t.brief) : [])].join('\n');
};

/** The queue's branch for this work: `queue/task-7`, `queue/g3` — the names the runner reads back (`gate.sh told`). */
export const queueRef = (row: Pick<Work, 'id' | 'kind'>): string => `queue/${row.kind === 'goal' ? row.id : `task-${row.id}`}`;

/** Whether the repo's queue is on (`git config briefy.queue on`): its default branch then moves only through the queue —
 *  never by a pull request GitHub merges (`pr-auto.ts`, `pr-watch.ts`). */
export const queueOn = async (git: Git, repo: string): Promise<boolean> => {
  const on = await git(repo, ['config', '--get', 'briefy.queue']);
  return on.ok && on.value.trim() === 'on';
};

/** Whether a merge onto `onto` goes through the queue: the repo's queue on, and `onto` origin's default branch. */
export const viaQueue = async (git: Git, repo: string, onto: string): Promise<boolean> => (await queueOn(git, repo)) && onto === (await defaultBranch(repo));

/** The merge's commit into the queue, in place of an older entry of the same work. The repo's own pre-push hook runs on
 *  it, and starts the runner. */
export const toQueue = async (git: Git, repo: string, o: { readonly label: string; readonly ref: string; readonly sha: string; readonly base: string; readonly brief: string | null }): Promise<Result<string, string>> => {
  const evidence = await checkEvidence(git, repo, { diff: { base: o.base, candidate: o.sha }, brief: o.brief });
  if (!evidence.ok) return err(`${o.label} did not reach the merge queue: ${evidence.error}; nothing landed`);
  const pushed = await git(repo, ['push', '--force', 'origin', `${o.sha}:refs/heads/${o.ref}`]);
  return pushed.ok ? ok('') : err(`${o.label} did not reach the merge queue: ${pushed.error.trim()}; nothing landed`);
};

/** Queued: the commit kept on the row, and said — the row's one fact, on every surface (R29). */
export const markQueued = (deps: { readonly store: Store; readonly bus: EventBus }, row: Work, o: { readonly sha: string; readonly ref: string }): void => {
  if (row.kind === 'goal') deps.store.updateGoal(row.id, { landed: o.sha });
  else deps.store.updateTask(row.id, { landed: o.sha });
  deps.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'queued', detail: `waits in the merge queue as ${o.ref}: main moves to it once the whole suite passes with it`, wait: waitFor.evidence(o.ref) });
};

const QUEUE_KINDS: ReadonlySet<string> = new Set(['queued', 'queue-out']);
const TRAIL = 50;

/** The commit this work waits in the queue with: where its newest word on the queue — a queue alert, or its merge — is
 *  `queued`. Null for work the queue does not hold: never queued, landed, undone since, or sent back. */
const waitingSha = (store: Pick<Store, 'events'>, row: Work): string | null => {
  const trail = store.events(row.id, TRAIL, ['task.alert', 'task.merged']);
  const last = (trail.ok ? trail.value : []).filter((e) => e.type !== 'task.alert' || QUEUE_KINDS.has(e.kind)).at(-1);
  return last?.type === 'task.alert' && last.kind === 'queued' && row.landed !== null && row.landed !== '' ? row.landed : null;
};

/** **An entry the daemon pushed and never said** (E4 reconciliation; briefy-f2, 2026-10-27): `toQueue` force-pushes and only
 *  then is the row told (`markQueued`), so a daemon gone between the two left the entry on origin and no word on the row —
 *  and the next `/merge` merged again and pushed over it. The ref is this work's alone (`queueRef`), read off origin
 *  itself, never a stale copy; its commit is this branch's merge as it stands when merging the branch onto the entry's own
 *  first parent gives the entry's tree (a squash keeps no ancestry to ask). Such an entry is adopted, and said now. */
const leftInQueue = async (git: Git, repo: string, o: { readonly ref: string; readonly branch: string }): Promise<string | null> => {
  const listed = await git(repo, ['ls-remote', 'origin', `refs/heads/${o.ref}`]);
  const entry = listed.ok ? (listed.value.split('\t')[0] ?? '').trim() : '';
  if (entry === '') return null;
  const [again, tree] = await Promise.all([git(repo, ['merge-tree', '--write-tree', `${entry}^1`, o.branch]), git(repo, ['rev-parse', '--verify', '--quiet', `${entry}^{tree}`])]);
  return again.ok && tree.ok && (again.value.split('\n')[0] ?? '').trim() === tree.value.trim() ? entry : null;
};

/** What the queue asks of a merge onto `onto`: its entry where the repo's queue takes it (null: off, or another branch),
 *  and the commit it already waits there with (null: none). */
export const queueOf = async (deps: { readonly git: Git; readonly store: Pick<Store, 'events'> }, repo: string, row: Work, onto: string): Promise<{ readonly ref: string | null; readonly waiting: string | null }> =>
  (await viaQueue(deps.git, repo, onto)) ? { ref: queueRef(row), waiting: waitingSha(deps.store, row) } : { ref: null, waiting: null };

/** `queueOf` for a merge about to be made: the commit it waits with is the row's word, else an entry left on origin
 *  unsaid — said now, and never merged and pushed again. */
export const queueFor = async (deps: { readonly git: Git; readonly store: Store; readonly bus: EventBus }, repo: string, row: Work & { readonly branch: string }, onto: string): Promise<{ readonly ref: string | null; readonly waiting: string | null }> => {
  const queue = await queueOf(deps, repo, row, onto);
  if (queue.ref === null || queue.waiting !== null) return queue;
  const left = await leftInQueue(deps.git, repo, { ref: queue.ref, branch: row.branch });
  if (left !== null) markQueued(deps, row, { sha: left, ref: queue.ref });
  return { ...queue, waiting: left };
};

/** Where a queued commit stands, read off origin: in `onto` (landed), its entry still there (waiting), or neither (sent
 *  back — the runner says why in `scripts/gate.sh status`). */
const queueState = async (git: Git, repo: string, o: { readonly ref: string; readonly sha: string; readonly onto: string }): Promise<'landed' | 'waiting' | 'out'> => {
  await git(repo, ['fetch', '--quiet', '--prune', 'origin', `+refs/heads/${o.onto}:refs/remotes/origin/${o.onto}`, '+refs/heads/queue/*:refs/remotes/origin/queue/*']);
  if ((await git(repo, ['merge-base', '--is-ancestor', o.sha, `refs/remotes/origin/${o.onto}`])).ok) return 'landed';
  return (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${o.ref}`])).ok ? 'waiting' : 'out';
};

/** Sent back: the commit off the row, and said, so a later `/merge` queues the work again. */
const markOut = (deps: { readonly store: Store; readonly bus: EventBus }, row: Work, why: string, evidence?: string): void => {
  // '' and never null: a patch's null leaves the column as it was.
  if (row.kind === 'goal') deps.store.updateGoal(row.id, { landed: '' });
  else deps.store.updateTask(row.id, { landed: '' });
  // Full host failure evidence asks disposition to resume the task; the queue's ordinary send-back stays done.
  deps.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'queue-out', detail: why, ...(evidence === undefined ? {} : { why: evidence }) });
};

/** The task's host suites join the merge's quick checks. Their run is Briefy's own Vitest call, not the project's declared
 *  check (owner, 2026-12-05): a red is a note on the merge's line, never a send-back. */
export const hostBeforeQueue = async (deps: { readonly store: Store; readonly bus: EventBus; readonly git: Git }, repo: string, row: Work & { readonly branch: string }, o: { readonly base: () => Promise<string>; readonly still: () => Promise<string | null>; readonly reviews: () => Promise<readonly CarriedReview[]> }): Promise<Result<string, string>> => {
  if (row.kind !== 'task') return ok('');
  const label = `task #${row.id}`;
  const clear = (): Promise<string | null> => hostReview(deps.store, { id: row.id, label }, o);
  const ran = await hostChecks(deps.git, repo, { branch: row.branch, base: await o.base(), clear });
  // Work no clear review has read never runs on your Mac outside the sandbox: the run is left out, and the merge goes on.
  if (!ran.ok) return ok(`note: Briefy's host run was left out: ${ran.error}`);
  const red = ran.value.filter((c) => !c.ok);
  if (red.length === 0) return ok('');
  return ok(`note: Briefy's host run went red (${red.map((c) => c.name).join(', ')}); the project's declared checks decide`);
};

/** **Work the queue holds**, read off origin: still waiting; sent back — said, and off the queue, so the next `/merge`
 *  queues it again, as a red gate leaves work today; or in `onto` — the row merged as a merge marks it (`merged`, the
 *  results loop's own), and your checkout moved up to it. */
export const fromQueue = async (deps: { readonly store: Store; readonly bus: EventBus; readonly git: Git }, repo: string, w: { readonly row: Work; readonly label: string; readonly branch: string; readonly ref: string; readonly sha: string; readonly onto: string }, merged: (files: readonly string[], sha: string) => Promise<Result<void, string>>): Promise<Result<string, string>> => {
  const state = await queueState(deps.git, repo, w);
  if (state === 'waiting') return ok(`${w.label} waits in the merge queue as ${w.ref}: main moves to it once the whole suite passes with it`);
  if (state === 'out') {
    // With the runner's own words and red lines, the task goes back to work on them (`queue-out.ts`, front-door E5).
    const evidence = await sentBackWhy({ entry: w.ref.replace(/^queue\//u, ''), sha: w.sha });
    const why = `the merge queue sent ${w.label} back: the whole suite did not pass on ${w.onto} with it, so ${w.onto} never had it — ${evidence === null ? `it stays done; /merge ${w.row.id} queues it again` : 'Briefy resumes it with the queue\'s red lines, or asks you on a card first'}`;
    markOut(deps, w.row, why, evidence ?? undefined);
    return err(why);
  }
  const behind = await caughtUp(deps.git, repo, { onto: w.onto, queued: true });
  const changed = await deps.git(repo, ['diff', '--name-only', `${w.sha}^1`, w.sha]);
  const files = changed.ok ? changed.value.split('\n').filter((f) => f !== '') : [];
  const saved = await merged(files, w.sha);
  if (!saved.ok) return saved;
  return ok(`merged ${w.label} (${w.branch}) into ${w.onto} through the merge queue${landedLine(files)}${said(behind)}`);
};

/** **Your checkout follows origin's main**: up to it, fast-forward only — where it stands on `onto`, its working tree
 *  moves; elsewhere only the branch does. Never over your own changes or commits: '' where it moved or had nothing to
 *  move, else the way there. Only for queued work: a merge the queue does not take moves your checkout as it always did. */
export const caughtUp = async (git: Git, repo: string, o: { readonly onto: string; readonly queued: boolean }): Promise<string> => {
  if (!o.queued) return '';
  const { onto } = o;
  await git(repo, ['fetch', '--quiet', 'origin', `+refs/heads/${onto}:refs/remotes/origin/${onto}`]);
  const here = await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const moved = here.ok && here.value.trim() === onto ? await git(repo, ['merge', '--ff-only', '--quiet', `refs/remotes/origin/${onto}`]) : await git(repo, ['fetch', '--quiet', 'origin', `${onto}:${onto}`]);
  return moved.ok ? '' : `your ${onto} did not move up to origin's (${moved.error.trim().split('\n')[0] ?? ''}) — \`git merge origin/${onto}\` in your checkout`;
};
