// What a task *is*, as a number a machine can compare (§5). The hash is `sha256(repoRoot · baseCommit · brief ·
// rulesHash · cardHash)` — everything that actually made the task, and nothing that did not — and it does three
// jobs and one it cannot do.
//
//  1. **Filing is idempotent.** The same line on the same base is the same task: a relay retry, a second client,
//     a re-sent phone message file it twice and the second one costs nothing. Before this it made two tasks, two
//     worktrees and two workers.
//  2. **Provenance in git, where the repo asks.** With `.briefy.json` `attribution` `briefy` (or `model`),
//     `Briefy-Brief: <hash8>` rides every commit a worker writes (`rules-files.ts`), so "which brief produced this
//     commit" is answerable from `git log` on any machine, without Briefy's store. Off by default (task row 107).
//  3. **Identity a report has to name.** The brief carries `<hash8>.<mac>`, signed with a key that never leaves
//     this install, and the verifier refuses a report that names a different one.
//
// **What it is not.** A hash identifies; it does not verify. A worker can write anything into its report, and
// the signature binds the report to a brief, not to the truth — every claim in it is still re-run by the
// verifier, which is where "done" comes from and always was.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { bindFiledParent } from './accounting-parent.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hashOf } from '../core/prefix.js';
import { paths } from '../core/paths.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { taskRows, type IssueRef, type Origin, type Store, type TaskRow } from '../memory/store.js';
import { compileMemory } from '../memory/compile.js';
import { branchOf, type BranchInput } from '../core/branch.js';
import { fixesWhat } from './fix-line.js';
import type { Mode } from '../core/intent.js';

/** How much of the hash a person ever sees or types: `#58 · a1b2c3d4`. Long enough that two tasks of one repo
 *  colliding is not a thing that happens; short enough to read off a terminal row. */
const HASH_CHARS = 8;
const MAC_CHARS = 16;
const KEY_BYTES = 32;

export type Made = { readonly parentRequest?: RequestIdentity; readonly repoRoot: string; readonly base: string; readonly brief: string; readonly rulesHash: string; readonly cardHash: string; /** The tracker issue it is filed for, kept with its row in one write (`memory/store-issues.ts`). */ readonly issue?: IssueRef };

/** The five things that made this task, joined by a separator none of them can contain. A newline can appear in
 *  a brief, so the joiner is a NUL: two different tuples must never hash the same because one of them happened
 *  to spell the boundary in its own text. */
const SEPARATOR = '\u0000';

export const taskHashOf = (m: Made): string => hashOf([m.repoRoot, m.base, m.brief, m.rulesHash, m.cardHash].join(SEPARATOR));

export const shortHash = (hash: string): string => hash.slice(0, HASH_CHARS);

/** The key is this install's and never leaves it: it lives beside the store, is made on first use, and is what
 *  makes the difference between "a worker copied the string it was given" and "a worker made a string up". Read
 *  through `attempt` at every step — a machine that cannot write one still files tasks, with an empty key and
 *  therefore an unsigned brief, rather than refusing to work. */
let cached: string | null = null;

const installKey = (file: string = paths.installKey): string => {
  if (cached !== null) return cached;
  const read = attempt(() => readFileSync(file, 'utf8').trim());
  if (read.ok && read.value !== '') {
    cached = read.value;
    return cached;
  }
  const made = randomBytes(KEY_BYTES).toString('hex');
  const written = attempt(() => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${made}\n`, { mode: 0o600, flag: 'wx' });
  });
  // Two processes racing to make it: whoever lost re-reads the winner's, so both sign the same way.
  if (!written.ok) {
    const again = attempt(() => readFileSync(file, 'utf8').trim());
    cached = again.ok ? again.value : '';
    return cached;
  }
  cached = made;
  return cached;
};

/** `a1b2c3d4.6f1e…` — what the brief carries, what a report has to name back, and what a commit trailer holds
 *  the first half of. One spelling, so the writer and the reader cannot drift (R7). */
export const briefId = (hash: string, key: string = installKey()): string => (hash === '' ? '' : `${shortHash(hash)}.${createHmac('sha256', key).update(hash).digest('hex').slice(0, MAC_CHARS)}`);

/** Constant time, because the comparison is between a secret-derived string and one a worker chose. */
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Does this report answer the brief it was sent? `''` is not a claim: an adapter that never learned the field —
 *  and every worker on a terminal, which is handed no schema at all — must not fail a task for staying silent.
 *  A report that *does* name one and names another is the case this exists for. */
export const answersBrief = (claimed: string, id: string): boolean => !namesABrief(claimed) || same(claimed.trim(), id);

/** **What a claim is spelled with** (`briefId`): hex and its one dot. A `brief` field that holds words names no brief,
 *  as an empty one does: a worker can copy the mark it was handed or leave it out, and words copy nothing. A goal's
 *  judge wrote its verdict's headline there (the fourth walk, 2026-11-29: `Goal verdict: met`), the gate read it as
 *  another brief's mark, and a goal whose every task was done and reviewed waited on "the report answers Goal verdict:
 *  met, not this brief". A mark that is cut, or another task's, is still a claim, and still refused. */
const CLAIM = /^[0-9a-f.]+$/iu;
export const namesABrief = (claimed: string): boolean => CLAIM.test(claimed.trim());

export type Filed = { readonly id: string; readonly hash: string; /** True when this line had already been filed on this base and nothing new was made. */ readonly existing: boolean };

/** The row this hash already belongs to, if any. Only this repo's rows are asked — the store view is already
 *  bound to one (`store-repo.ts`) — and a row filed before v19 carries no hash and can never match, which is the
 *  honest answer: nothing recorded what made it. */
const filedAs = (store: Store, hash: string): TaskRow | undefined => {
  const rows = store.tasks();
  return rows.ok ? rows.value.find((r) => r.taskHash === hash) : undefined;
};

/** File this line, or hand back the task that already is it. The one door: everything that files a task for a
 *  repo comes through here, so "the same line on the same base spends nothing" cannot be true on one path and
 *  false on another.
 *
 *  Deliberately re-running a task is a different sentence, not a different hash: the base moves the moment
 *  anything lands, and a line the developer changed by a word is a new task on its own. To run the *same* line
 *  on the *same* base again — which is what a person means by "try that again" — they say so with `/resume <id>`
 *  on the task this returns. The answer says which task it is, so nothing is silently swallowed. */
export const fileTask = (store: Store, made: Made & { readonly origin: Origin }, mode: string): Result<Filed, Error> => {
  const hash = taskHashOf(made);
  const already = filedAs(store, hash);
  // The same line on the same base is the task its issue was filed as: the issue is kept on that row, never filed again.
  const forIssue = (id: string): Result<void, Error> => (made.issue === undefined ? ok(undefined) : store.fileIssue(id, made.issue));
  if (already !== undefined) { const kept = forIssue(already.id); return kept.ok ? ok({ id: already.id, hash, existing: true }) : kept; }
  return store.transaction((): Result<Filed, Error> => {
    const filed = store.addTaskFrom(made.origin, made.brief, mode);
    if (!filed.ok) return filed;
    const parent = bindFiledParent(store, { kind: 'task', id: filed.value }, made.parentRequest), kept = parent.ok ? forIssue(filed.value) : parent;
    if (!kept.ok) return kept;
    const stamped = store.updateTask(filed.value, { taskHash: hash, base: made.base });
    return stamped.ok ? ok({ id: filed.value, hash, existing: false }) : err(stamped.error);
  });
};

/** What the front says instead of an ack when the line was already filed. It names the task and what to do about
 *  it, because "nothing happened" is the one answer a developer cannot act on. */
export const alreadyFiled = (id: string, hash: string): string => `→ already filed as #${id} · ${shortHash(hash)} — same line, same base, so nothing new was started; /resume ${id} to run it again, or say it differently to file a new one`;

/** The line the brief carries so a worker can name its own brief back (§5). Takes the id rather than the hash:
 *  the runner computes that once a task and hands the same string to the brief, the rules file and the verifier. */
export const briefLabel = (id: string): string => `This brief is ${id}. Put that string in your report's \`brief\` field, exactly as it is.`;

export type Starting = { readonly taskId: string; readonly line: string; readonly mode: Mode; /** The ref this task's branch starts at — its goal's branch, when it waited for one. */ readonly from?: string | undefined };

/** What the row already knows: the branch an earlier leg cut, where it forked, and the identity it was stamped
 *  with. Undefined for a task the store has not caught up with. */
export type Had = { readonly branch: string | null; readonly base: string | null; readonly taskHash: string } | undefined;

/** The branch, the signed brief id, and the two memory hashes — one compile of this repo's memory, read by
 *  everything that starts a task, because compiling it twice a task is both a cost and a second answer (R7). */
export type Identity = { readonly branch: string; readonly brief: string; readonly rulesHash: string; readonly cardHash: string };

/** What a task is called and what it is, answered once at the moment a worker is about to start on it: the branch
 *  a person reads in `git branch`, and the signed identity a worker names back (§5).
 *
 *  A task that already has a branch keeps it, and that branch is taken up rather than cut again: a resume, a
 *  re-placement and a second leg are the same work on the same branch, and renaming one would strand its
 *  commits. A task with none gets the name it *wants*; git says whether it can have it, and hands back a `-2`
 *  where it cannot (`workers/worktree.ts`) — asking first would be a round trip on the one path a developer
 *  watches, and a hundred tasks asking at once would all get the same answer. A goal's task is named like any other:
 *  a person reads `feat/orders-page`, not the goal's line nested above it (the owner, 2026-09-26). */
export const identify = (of: { readonly store: Store; readonly repo: string }, s: Starting, had: Had): Identity => {
  const compiled = compileMemory(of.store, of.repo);
  const hashes = { rulesHash: hashOf(compiled.rules), cardHash: hashOf(compiled.card) };
  const hash = stampIdentity(of.store, s.taskId, { repoRoot: of.repo, base: had?.base ?? '', brief: s.line, ...hashes }, had?.taskHash ?? '');
  const brief = briefId(hash);
  const branch = had?.branch ?? '';
  if (branch !== '') return { branch, brief, ...hashes };
  return { branch: branchOf({ mode: s.mode, line: s.line, ...namedFor(of.store, s.taskId) }), brief, ...hashes };
};

/** What a fix's branch is named for: the task it fixes (S27), and a fix by that relation, never by its words. Its own
 *  line opens on Briefy's words, the same for every fix. **And what a review or a plan Briefy filed is named for: the
 *  work it reads** (the first-run walk, 2026-11-28). Their lines are Briefy's own prompts, so seven reviews were cut
 *  `chore/are-reviewing-change…` — "You are reviewing a change" — and a plan `chore/split-goal-into-most`. Nothing for
 *  any other task, whose own line names its work. */
const namedFor = (store: Pick<Store, 'tasks' | 'goal'>, taskId: string): Pick<BranchInput, 'subject' | 'type'> => {
  const rows = taskRows(store);
  const row = rows.find((r) => r.id === taskId);
  const fixed = row === undefined ? null : fixesWhat(rows, row);
  if (row === undefined || fixed !== null) return fixed === null ? {} : { subject: fixed.brief, type: 'fix' };
  return { subject: readsWhat(store, rows, row) };
};
const READS: Readonly<Record<string, string>> = { review: 'review', investigate: 'plan' };
/** `review <the task it reads>`, `plan <the goal it plans>`: for a row that reads another's work, never one you typed. */
const readsWhat = (store: Pick<Store, 'goal'>, rows: readonly TaskRow[], row: TaskRow): string | undefined => {
  const kind = READS[row.mode];
  const what = kind === undefined ? undefined : rows.find((r) => r.id === row.reviewOf)?.brief ?? goalLine(store, row.goalId);
  return what === undefined ? undefined : `${kind ?? ''} ${what}`;
};
const goalLine = (store: Pick<Store, 'goal'>, goalId: string | null): string | undefined => {
  const goal = goalId === null ? null : store.goal(goalId);
  return goal?.ok === true ? goal.value?.line : undefined;
};

/** The identity of a task that reaches the runner without one — a goal's task, a fix task, an adopted session, a
 *  row filed before the column existed. Computed from the same five things and stamped once, so the brief a
 *  worker is handed, the trailer its commits carry and the claim the verifier checks are one string on every leg
 *  of the task. A task that already has one keeps it: the identity is what *made* the task, and nothing later
 *  remakes it. */
export const stampIdentity = (store: Store, taskId: string, made: Made, had: string): string => {
  if (had !== '') return had;
  const hash = taskHashOf(made);
  const saved = store.updateTask(taskId, { taskHash: hash });
  if (!saved.ok) throw saved.error;
  return hash;
};
