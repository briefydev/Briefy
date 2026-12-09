// **A goal is cut from what origin has, not from a stale checkout** (plan step 2, 2026-10-13). A goal's branch was cut
// from the HEAD of the owner's checkout — a `dev` 162 commits behind `origin/dev` — and its workers hunted for code only
// origin had. Now, before it is cut, the branch the checkout is on is read against its upstream (`base-sync.ts
// freshness`): level with it, or with none, it is cut as before. Behind, a card asks where to cut it. Where nobody is
// asked — full-auto, a kept `never ask me` — it is decided and said (the owner's pick): behind only, from the upstream,
// which holds everything the checkout has; with commits of its own too, from the checkout, which keeps them.
import { plural } from '../core/words.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { Git } from '../workers/deps.js';
import { tracedId } from '../workers/coauthor.js';
import { withoutAnsi } from '../workers/filter.js';
import { freshness, type Freshness } from './base-sync.js';
import type { Dialled as Deps } from './ceiling.js';
import { loadedRunOf } from './check-words.js';
import { scopedFiles } from './light.js';
import { landedTaskOf } from './merge-way.js';
import { nobodyAskedFor } from './never.js';
import { dayHeld, pausedByOwner } from './park.js';
import { failedCasesOf } from './red-alone.js';
import { workNamed } from './review-name.js';
import { parseSpec, splitSpec } from './spec.js';
import { inside } from './spec-paths.js';
import type { Check } from './verify.js';

/** The second answer: the checkout's branch, as it stands. */
const yours = (f: Freshness): string => `${f.branch} as it is`;

const question = (f: Freshness, work: string): string =>
  `${f.branch} is ${plural(f.behind, 'commit')} behind ${f.upstream}${f.ahead === 0 ? '' : `, and has ${plural(f.ahead, 'commit')} of its own`}. Cut the branch for ${work} from:`;

const consequences = (f: Freshness, work: string): Readonly<Record<string, string>> => ({
  [f.upstream]: f.ahead === 0 ? `${work} starts where ${f.upstream} is; the ${plural(f.behind, 'commit')} ${f.branch} lacks land with it` : `${work} starts where ${f.upstream} is, without your ${plural(f.ahead, 'commit')}`,
  [yours(f)]: `${work} starts from your ${f.branch}, without the ${plural(f.behind, 'commit')} on ${f.upstream}`,
});

/** What full-auto takes, and says: the upstream where it holds all the checkout has, else the checkout. */
const decided = (d: Deps, goalId: string, f: Freshness, o: { readonly work: string; readonly rule: string; readonly when: string }): string | undefined => {
  const from = f.ahead === 0 ? f.at : undefined;
  const { work } = o;
  const what = from === undefined ? `cut the branch for ${work} from your ${f.branch}, ${plural(f.behind, 'commit')} behind ${f.upstream} — \`git pull\` brings them in` : `cut the branch for ${work} from ${f.upstream} — your ${f.branch} is ${plural(f.behind, 'commit')} behind it`;
  d.bus.emit({ type: 'supervisor.decided', taskId: goalId, what: `${what}${o.when}`, outcome: 'allowed', rule: o.rule, lift: '', until: 0, routine: false });
  return from;
};

/** Where goal `goalId`'s branch is cut: a commit, or undefined for the checkout's HEAD as before. */
export const goalBase = async (d: Deps, goalId: string): Promise<string | undefined> => {
  const f = await freshness(d.repo);
  if (f === null || f.behind === 0) return undefined;
  const work = workNamed(goalId, '', d.store);
  const nobody = nobodyAskedFor(d.store, d.repo, d.dial());
  if (nobody !== null) return decided(d, goalId, f, { work, rule: nobody.rule, when: '' });
  const answer = await d.asker.ask(question(f, work), [f.upstream, yours(f)], { kind: 'question', dialTakes: true, consequences: consequences(f, work) });
  if (answer === f.upstream) return f.at;
  if (answer === yours(f)) return undefined;
  // Nobody there to answer, or the dial moved to full-auto under the card: as full-auto would, and said so.
  return decided(d, goalId, f, { work, rule: '', when: ' — nobody answered the card' });
};

// A reached baseline red belongs to a goal only with evidence: the same failure on its first-parent line,
// immediately after a loaded green run. Ownership comes from the existing tasks and their filed scopes.
type Book = Pick<Store, 'goal' | 'goalTasks' | 'events' | 'recent'>;
const ENDED = new Set(['done', 'merged', 'failed', 'dropped']);
/** At most eight historical checkouts per file; a truncated line proves no cause. */
const HISTORY_READ = 8;
const LANDINGS_READ = 500;
const MERGE_PARENTS = 2;

export type GoalRed = {
  readonly kind: 'goal';
  readonly file: string;
  readonly goalId: string;
  readonly branch: string;
  readonly base: string;
  readonly introduced: string;
  readonly owner: string | null;
  readonly evidence: string;
  readonly run: string;
};

type Goal = {
  readonly id: string;
  readonly branch: string;
  readonly base: string;
  readonly ownerOf: (file: string) => string | null | undefined;
  readonly landed: () => readonly TaskRow[];
};

/** Each claim is read off an actual other open task on this goal, never the plan's old task indexes. */
const claims = (store: Book, task: TaskRow, file: string): boolean | undefined => {
  const read = store.events(task.id, 1, ['task.created']);
  if (!read.ok) return undefined;
  const filed = read.value.find((e) => e.type === 'task.created' && e.taskId === task.id);
  const files = filed?.type === 'task.created' ? filed.files : undefined;
  const scope = [files, parseSpec(task.brief)?.files].find((named) => named !== undefined && named.length > 0) ?? scopedFiles(splitSpec(task.brief).line);
  return scope.some((path) => inside(file, path));
};

const ownerOf = (store: Book, task: TaskRow, file: string): string | null | undefined => {
  if (task.goalId === null) return null;
  const rows = store.goalTasks(task.goalId);
  if (!rows.ok) return undefined;
  const open = rows.value.filter((r) => r.id !== task.id && r.goalId === task.goalId && r.mode !== 'review' && (!ENDED.has(r.state) || dayHeld(r)));
  let unread = false;
  for (const r of open) {
    const owns = claims(store, r, file);
    if (owns === true) return r.id;
    if (owns === undefined) unread = true;
  }
  return unread ? undefined : null;
};

const complete = (cases: readonly string[] | null, failed: number): cases is readonly string[] => cases !== null && cases.length >= failed;

/** A missing ownership read is unknown, not permission to assign work to a second task. */
export const goalRedContext = (store: Book, task: TaskRow): Goal | null => {
  if (task.goalId === null) return null;
  const read = store.goal(task.goalId), tasks = store.goalTasks(task.goalId);
  const goal = read.ok ? read.value : null;
  if (goal === null || !tasks.ok || pausedByOwner(goal) || goal.state === 'dropped' || goal.state === 'merged' || !goal.branch || !goal.base) return null;
  return {
    id: goal.id, branch: goal.branch, base: goal.base,
    ownerOf: (file) => ownerOf(store, task, file),
    landed: () => {
      const events = store.recent(['goal.landed'], LANDINGS_READ, task.repo ?? undefined);
      const ids = new Set(events.ok ? events.value.flatMap((e) => e.type === 'goal.landed' && e.goalId === goal.id && e.outcome === 'landed' ? [e.taskId] : []) : []);
      const current = store.goalTasks(goal.id);
      return current.ok ? current.value.filter((r) => r.goalId === goal.id && ids.has(r.id)) : [];
    },
  };
};

/** Missing case names need identical recorded output; named new head failures can never be set aside. */
const sameRed = (head: Check, base: Check): boolean => {
  const [h, b] = [loadedRunOf(head.evidence), loadedRunOf(base.evidence)];
  if (head.ok || base.ok || h === null || b === null || h.failed === 0 || b.failed === 0) return false;
  const [hc, bc] = [failedCasesOf(withoutAnsi(head.evidence)), failedCasesOf(withoutAnsi(base.evidence))];
  if (complete(hc, h.failed) && complete(bc, b.failed)) return hc.every((c) => bc.includes(c));
  return withoutAnsi(head.evidence).trim() === withoutAnsi(base.evidence).trim();
};

/** A merge importing main's red is not a goal task's break. A goal merge needs its recorded landing and branch. */
const goalCommit = async (git: Git<string>, repo: string, goal: Goal, sha: string): Promise<boolean> => {
  const read = await git(repo, ['rev-list', '--parents', '-n', '1', sha]);
  if (!read.ok) return false;
  const parents = read.value.trim().split(' ').slice(1);
  if (parents.length === 1) return true;
  if (parents.length !== MERGE_PARENTS) return false;
  const message = await git(repo, ['log', '-1', '--format=%B', sha]);
  if (!message.ok) return false;
  for (const task of goal.landed()) {
    if (!task.branch || landedTaskOf(message.value, tracedId(message.value)) !== task.id) continue;
    if ((await git(repo, ['merge-base', '--is-ancestor', parents[1] ?? '', task.branch])).ok) return true;
  }
  return false;
};

/** Reuse the probe's isolated runner and recorded base run, walking only this goal's first-parent history.
 *  A different red, unreadable run, imported break or history beyond the bound leaves attribution unknown. */
const firstParent = async (git: Git<string>, repo: string, goal: Goal, sha: string): Promise<readonly string[] | null> => {
  const read = await git(repo, ['log', '--first-parent', `--max-count=${String(HISTORY_READ)}`, '--format=%H', `${goal.base}..${goal.branch}`]);
  if (!read.ok) return null;
  const line = read.value.trim().split('\n').filter((s) => s !== '');
  const start = line.indexOf(sha);
  if (start < 0) return null;
  // Prove the boundary really follows this line; a truncated log must not jump to a distant green commit.
  const last = line.at(-1);
  if (last === undefined) return null;
  const boundary = await git(repo, ['rev-parse', `${last}^1`]);
  if (!boundary.ok || boundary.value.trim() !== goal.base) return null;
  return [sha, ...line.slice(start + 1), goal.base];
};

const introducedOn = async (line: readonly string[], base: Check, runAt: (sha: string) => Promise<Check | null>): Promise<string | null> => {
  let introduced = line[0] ?? '';
  for (const sha of line.slice(1)) {
    const ran = await runAt(sha);
    if (ran === null || loadedRunOf(ran.evidence) === null) return null;
    if (ran.ok) return introduced;
    if (!sameRed(base, ran)) return null;
    introduced = sha;
  }
  return null;
};

export const goalRed = async (git: Git<string>, repo: string, at: { readonly goal: Goal | null; readonly file: string; readonly sha: string; readonly head: Check; readonly base: Check; readonly run: string; readonly runAt: (sha: string) => Promise<Check | null> }): Promise<GoalRed | null> => {
  const { goal } = at;
  if (goal === null || !sameRed(at.head, at.base)) return null;
  const line = await firstParent(git, repo, goal, at.sha);
  const introduced = line === null ? null : await introducedOn(line, at.base, at.runAt);
  if (introduced === null || !(await goalCommit(git, repo, goal, introduced))) return null;
  const owner = goal.ownerOf(at.file);
  return owner === undefined ? null : { kind: 'goal', file: at.file, goalId: goal.id, branch: goal.branch, base: at.sha, introduced, owner, evidence: `with the change:\n${at.head.evidence}\non the base ${at.sha}:\n${at.base.evidence}`, run: at.run };
};

/** The same words reach a retry, a resumed worker, the row and the recorded decision. */
export const goalRedLine = (e: GoalRed): string =>
  `goal ${e.goalId} (${e.branch}): ${e.file} red on the base ${e.base}, introduced by ${e.introduced}. ${e.owner === null ? `No other open task owns it. Repair ${e.file} as your own responsibility; commit the repair before reporting.` : `#${e.owner} owns the remaining red in ${e.file}; report and land only your own scope through the existing verification and landing flow.`}\n${e.evidence}`;
