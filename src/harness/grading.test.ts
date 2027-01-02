// The supervisor never grades its own workers' work: "done" is the verifier's word, and this is the check
// that notices the day that stops being true.
//
// A supervisor may plan, build, review and test, but never grade: one that plans a task, briefs it, answers its
// questions and then marks it done has graded its own work through four layers of indirection. So a task is done where
// a report came back through `verifyWorktree`, and nowhere else.
//
// The rule is already how the code is built: `task.done` is emitted in one place, on the branch where the verifier
// passed. Nothing noticed if that stopped being true — one `bus.emit({ type: 'task.done' })` added to the answerer
// or the goal runner would let it grade its own work again, and every other test would still pass. So the shape is
// asserted as a fact about the source, the way the product-export gate is, and the supervisor's surfaces are named
// where the next person to add one will find the list.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(import.meta.dirname, '..');

/** The runner that ran the verifier — `tasks.ts` sequences the legs and `legs.ts` holds `announce`, the one place
 *  the verifier's outcome becomes the row and the event (moved there on the 300-line trade, 2026-09-16) — and
 *  the merge commands that record what the developer did with a task the verifier already passed: `/merge`
 *  marks it merged and `/undo` puts it back to the done it already was. The PR watch is the same record for a
 *  merge made on GitHub (row 1, 2026-09-24): it writes `merged` only when GitHub says the PR merged. A room's
 *  `/done` (rooms task row 4) is a verifier's outcome too: the repo's checks run through `verifyWorktree` in the
 *  room's jail, and it says done only where they passed. A goal's merge, by either of those two, takes its landed
 *  tasks with it (`goal-tasks.ts`, the 5-of-66 study): `merged` only where git shows the task's branch in the goal's; and
 *  its undo puts them back to the done they already were, with it.
 *  `landed.ts` holds the merge's own record since task row 102, and says `merged` of work git shows landed. */
const MAY_FINISH: readonly string[] = [
  'harness/tasks.ts', 'harness/legs.ts', 'harness/task-completion.ts', 'harness/results.ts', 'harness/pr-watch.ts', 'harness/room-done.ts', 'harness/goal-tasks.ts', 'harness/landed.ts',
  'harness/pr-merge-landed.ts', // The PR watch's transactional recording of an observed GitHub merge.
  'core/worker-plan.ts', // These are a worker's plan steps, never a task's row.
  'browser/job.ts', // These are the steps of a browser goal, never a task's row.
  'memory/reversal.ts', 'memory/goal-completion.ts', // These check an undo before it is written, and write no row.
];

/** The supervisor's own surfaces: the calls it makes and the loops it runs. None of them may say a task is done —
 *  not by the event, and not by writing the row. Named rather than inferred: "the supervisor" is a role several
 *  files play, and a check that guessed which would be one nobody could argue with when it fired. */
const SUPERVISOR: readonly string[] = ['answerer', 'answers', 'ceiling', 'digest', 'front', 'goals', 'never', 'own-delivery', 'park', 'permissions', 'plan-card', 'reversal', 'shadow', 'spec-expand'].map((f) => `harness/${f}.ts`);

/** The two ways a task is told it is done: the event every client reads, and the row every board draws. Both,
 *  because writing the row without the event is the older half of the same mistake (R29). */
const SAYS_DONE: readonly RegExp[] = [/[{,]\s*type:\s*['"]task\.done['"]/u, /state:\s*['"](?:done|merged)['"]/u];

/** Where a running daemon cannot make a task done: the clients draw the event the daemon already sent, and the
 *  evals and fixtures seed finished rows for a test to look at. */
const NOT_THE_DAEMON: ReadonlySet<string> = new Set(['ui', 'engine', 'clients', 'evals']);

const daemonFiles = (at = ''): readonly string[] =>
  readdirSync(join(SRC, at), { withFileTypes: true }).flatMap((e) => {
    const here = at === '' ? e.name : `${at}/${e.name}`;
    if (e.isDirectory()) return NOT_THE_DAEMON.has(e.name) ? [] : daemonFiles(here);
    return here.endsWith('.ts') && !here.endsWith('.test.ts') && !here.includes('fixture') ? [here] : [];
  });

const files = daemonFiles();
const sayers = files.filter((f) => SAYS_DONE.some((r) => r.test(readFileSync(join(SRC, f), 'utf8'))));

describe('who may say a task is done', () => {
  it('only the runner that ran the verifier, and the merge commands after it', () => {
    expect(sayers.filter((f) => !MAY_FINISH.includes(f))).toEqual([]);
    expect(sayers).toContain('harness/task-completion.ts');
    expect(readFileSync(join(SRC, 'harness/legs.ts'), 'utf8')).toContain('return announceDone(o, taskId, outcome.value, workerId)');
  });

  it('never the supervisor, by any of its surfaces', () => {
    for (const file of SUPERVISOR) expect(sayers).not.toContain(file);
  });

  it('names surfaces that exist, so neither list can rot into a check of nothing', () => {
    for (const file of [...MAY_FINISH, ...SUPERVISOR]) expect(files).toContain(file);
  });

  it('would catch a new grader in either shape', () => {
    expect(SAYS_DONE.some((r) => r.test("o.bus.emit({ type: 'task.done', taskId })"))).toBe(true);
    expect(SAYS_DONE.some((r) => r.test("o.store.updateTask(id, { state: 'done' })"))).toBe(true);
    expect(SAYS_DONE.some((r) => r.test("o.bus.emit({ taskId, type: 'task.done' })"))).toBe(true);
    // A validator's readonly event type cannot publish an outcome.
    expect(SAYS_DONE.some((r) => r.test("type Done = Extract<Stamped, { readonly type: 'task.done' }>;"))).toBe(false);
    // Reading the event is not saying it: a goal that waits on `task.done` is not a grader.
    expect(SAYS_DONE.some((r) => r.test("if (e.type === 'task.done') next();"))).toBe(false);
  });
});
