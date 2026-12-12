// **The gate's checks are read off the tree, never the report** (2026-11-16). Of a median 18 s Briefy spent on a task
// (28 tasks, 2026-11-15/16), 69% was these checks, run only once the report came — while an agent worker spends 21 to
// 91 s writing that report on a tree already final. On 19 of 23 agent legs the progress watch had passed the same
// typecheck on the same tree 5 to 85 s before, and the verifier ran it again. So this is the part of the verification
// that reads no report, one function for both: the verifier runs it after the report (`verify.ts verifyWorktree`), the
// watch on a clean, committed tree while the report is written (`progress.ts`, `watchGate`). Each check goes through
// the receipt book (`receipts.ts`), the one owner of "this exact tree passed this check", so a pass the watch kept, or
// a run it has in flight, is what the verifier's identical request finds: no command started twice for one tree.
import { KILL } from '../core/budgets.js';
import { inSeries } from '../core/series.js';
import type { TaskRow } from '../memory/store-tasks.js';
import { keepDurations } from '../test-near.js';
import { daemonGit } from '../workers/daemon-git.js';
import type { Jail } from '../workers/jail.js';
import type { Worktree } from '../workers/worktree.js';
import { checkLimitMs, newerSaid, taskChecks, taskDiffBase, type DeclaredCheck } from './checks.js';
import { keeping } from './kept.js';
import { probeIn } from './kept-probe.js';
import { gateRecorder, receiptsFor } from './receipts.js';
import { runsTests } from './spec.js';
import { noted } from './steady.js';
import { existsIn, formOf, GOAL_TESTS_COVERED, planned, ruleUncovered, saidTimedOut, scopedCheck, scopeOf, touchedOf, widerFor } from './verify-scope.js';
import { changedIn, clean, command, gateOf, tipOf, touchedIn, wholeRun, type Check, type VerifyInput } from './verify.js';

/** What the gate reads: the checkout and where its work starts, never the report. `signal`: the watch's life — a run
 *  it started stops with it, in a worktree about to be removed (`progress.ts stop`). */
type GateInput =Pick<VerifyInput, 'cwd' | 'base' | 'jail'> & { readonly [K in 'ruleChecks' | 'tested' | 'repo' | 'full' | 'goalTests' | 'checksRef']?: VerifyInput[K] | undefined } & { readonly signal?: AbortSignal };

/** What the gate ran, and what the verifier reads beside it. `ran`: the project's checks and the rules'; `own`: the
 *  checks the task's own `.briefy.json` added, apart (`verify.ts Verification.own`). */
type GateRun = {
  readonly from: string; readonly contract: Check; readonly gate: readonly DeclaredCheck[]; readonly touched: readonly string[] | null; readonly exists: (path: string) => boolean;
  readonly run: (c: DeclaredCheck, line?: string, ms?: number, timed?: true) => Promise<Check>; readonly ran: readonly Check[]; readonly own: readonly Check[]; readonly keep: Awaited<ReturnType<typeof gateRecorder>>;
};

/** A rule check, and a check Briefy found from the project's files, are Briefy's own, not the project's declared check: their red never blocks. */
const RULE_NOTE = 'a rule check Briefy compiled went red; a note, not a block', GUESSED_NOTE = 'a check Briefy found from the project’s files went red; a note, not a block — `/checks ci` has your agent declare it';

/** The checks of a task's gate on its tree, each through its receipt, and what the verifier reads beside them: where the
 *  builder's work starts (`from`), the contract, the gate's checks, what was touched, the one way a check's
 *  command is run here, and the gate's recorder, made before any check runs (`receipts.ts gateRecorder`). */
export const gateChecks = async ({ cwd, base, jail, ruleChecks = [], tested = '', repo, full, goalTests, checksRef, signal }: GateInput): Promise<GateRun> => {
  // The builder's own work starts at the tester's tip (P10): what it changed, what it committed and what it did to
  // the suite are all read from there, never from a base whose next commit is somebody else's. The contract is
  // still read at the base — a tester may not rewrite the checks it is about to be held to.
  const tip = tipOf(tested); const from = tip === '' ? base : tip;
  const { contract, gate, declared, added, byProject } = await gateOf(cwd, base, checksRef);
  // The verifier's own boundary: the worker's, with the loopback a test suite serves itself on (`forChecks`).
  const gated = jail.forChecks(); const keep = await gateRecorder({ cwd, boundary: gated, tidy: () => clean(cwd, repo), checks: declared, kind: 'checked' });
  const stop = signal === undefined ? {} : { signal };
  const run = (c: DeclaredCheck, line = c.run, ms = checkLimitMs(c), timed?: true): Promise<Check> => command(cwd, c.name, gated.wrap('/bin/sh', ['-c', line]), { ms, ...stop, ...(timed === true ? { timed: (stdout: string) => { keepDurations(stdout); } } : {}) });
  // What the work's own commits changed, for each check's receipt.
  const changed = await changedIn(cwd, `${from}..HEAD`);
  // A task runs each check's scoped form on what it changed, then its wider form in the time left; the merge gate, the
  // full form alone (`checks.ts scopedRun`, `widerRun`).
  // What the task touched, deleted and renamed files too, decides which checks run at all: one that covers none of it,
  // and every check but the tests of a task that changed nothing, is not run (`checks.ts covered`).
  const [scope, touched, exists] = [await scopeOf({ cwd, base, full }, changedIn), await touchedOf({ cwd, base, full }, touchedIn), existsIn(cwd)];
  const selecting = (c: DeclaredCheck) => (line: string): Promise<Check> => command(cwd, c.name, gated.wrap('/bin/sh', ['-c', line]), { ms: checkLimitMs(c), whole: true, ...stop }),
    receipt = receiptsFor({ cwd, boundary: gated, tidy: () => clean(cwd, repo) });
  // A check that already passed this exact request on this exact committed tree is not run again (`receipts.ts`): nor
  // is its `select`, whose line the declared check in the key already holds.
  const scoped = (c: DeclaredCheck): Promise<Check> => {
    const passes = { run: (line: string, ms?: number, timed?: true) => run(c, line, ms, timed), touched, wider: widerFor(c, scope, full), ms: checkLimitMs(c) };
    return receipt({ purpose: 'checked', declared: c, lines: [formOf(c, { cwd, scope, full })?.run ?? '', passes.wider?.run ?? ''], ms: checkLimitMs(c), changed, base }, async () => keeping(cwd, c, await scopedCheck(c, await planned(c, { cwd, scope, touched, full, select: selecting(c) }), passes), { probe: probeIn(gated, signal) }));
  };
  const remaining = async (c: DeclaredCheck, files: readonly string[]): Promise<Check> => scopedCheck(c, await planned(c, { cwd, scope: files, touched: files, select: selecting(c), goalTests: true }), { run: (line: string, ms?: number, timed?: true) => run(c, line, ms, timed), touched: files, wider: null, ms: checkLimitMs(c), once: true });
  const checked = async (c: DeclaredCheck): Promise<Check> => {
    // **A tree with no change still has a verdict, the tree's own** (E9, 2026-10-20): a claim of done that changed nothing
    // — a merge with no file changed counts for `committed` — runs its test check once in full, as a room's quiet check does, or takes
    // that check's receipt for this exact tree. A red tree sends the claim back, as before `covers`; every other check of
    // it stays unrun.
    // A covered goal has no test command left to run; other checks still see the whole goal change.
    // A check that keeps files is no suite to narrow: narrowed, or covered and not run, it would pass and keep nothing.
    const suite = runsTests(c) && c.keeps === undefined;
    const ran = suite && goalTests !== undefined ? goalTests.length === 0 ? { name: c.name, ok: true, evidence: GOAL_TESTS_COVERED } : await remaining(c, goalTests) : suite && touched?.length === 0 ? await wholeRun(cwd, gated, receipt, signal)(c) : await scoped(c);
    return { ...(await newerSaid({ cwd, base, checksRef }, ran)), ...(runsTests(c) && ran.unrun !== true ? { tests: true } : {}) };
  };
  // One after another, as `repoChecks` runs them: side by side they starved each other past their time (`core/series.ts`).
  // The project's, then the checks the branch added, each run the same way and kept apart, so none of them is ever read
  // as the project's (`verify.ts Verification.own`), then the rules'. A rule's check, like any check, runs only where the
  // task changed a file (`ruleUncovered`). A rule's check is Briefy's, compiled from memory: its red is a note (`noted`).
  const project = (await inSeries(gate.filter((c) => !added.includes(c)), checked)).map((c) => (byProject ? { ...c, declared: true as const } : noted(c, GUESSED_NOTE))), own = (await inSeries(added, checked)).map((c) => ({ ...c, declared: true as const }));
  const ran = [...project, ...(await inSeries(ruleChecks, async (c) => ruleUncovered(c, touched) ?? noted(await receipt({ purpose: 'run', declared: c, lines: [c.run], ms: KILL.verifyTimeoutMs, changed: null, base }, async () => saidTimedOut(await command(cwd, c.name, gated.wrap('/bin/sh', ['-c', c.run]), { rule: c.rule, ...stop }))), RULE_NOTE)))];
  return { from, contract, gate, touched, exists, run, ran, own, keep };
};

/** Something committed since `from` and nothing left uncommitted, in the verifier's own reading (`verify.ts clean`). A
 *  checkout still on its fork point has nothing of the task's to vouch for, and its whole suite is no row's reading. */
const committedClean = async (o: { readonly cwd: string; readonly repo: string | undefined; readonly from: string }): Promise<boolean> => {
  if (o.from === '' || !(await clean(o.cwd, o.repo)).ok) return false;
  const count = await daemonGit(o.cwd, ['rev-list', '--count', `${o.from}..HEAD`]);
  return count.ok && Number(count.value) > 0;
};

type Watched = {
  readonly lease: { readonly worktree: Pick<Worktree, 'path' | 'base' | 'repo'>; readonly jail: Jail; readonly mode: string; readonly answer?: true };
  readonly row: () => Pick<TaskRow, 'landsOn' | 'base' | 'tested'> | undefined;
  readonly rules: () => NonNullable<VerifyInput['ruleChecks']>;
};

/** **What the progress watch runs on a clean, committed tree**: the gate the verifier runs on it, its inputs read as the
 *  task's verifier reads them (`tasks.ts verify`), so each pass it keeps is the receipt of the verifier's own request —
 *  the task's own checks' too, though the rows it hands the watch are the project's and the rules' (`gateChecks`).
 *  Null — the watch measures as it always has — where the tree is not clean and committed, where the task's report is
 *  not verified by its checks (an answer, a review), or where git could not say where its diff starts. */
export const watchGate = (o: Watched) => async (signal: AbortSignal): Promise<readonly Check[] | null> => {
  const row = o.row();
  if (o.lease.mode !== 'implement' || o.lease.answer === true) return null;
  const [base, checks] = await Promise.all([taskDiffBase(o.lease, row), taskChecks(o.lease, row)]);
  if (!base.ok || !checks.ok) return null;
  const tested = row?.tested ?? '', tip = tipOf(tested);
  const input = { cwd: o.lease.worktree.path, repo: o.lease.worktree.repo, base: base.value, checksRef: checks.value.ref, jail: o.lease.jail, tested, ruleChecks: o.rules() };
  return (await committedClean({ ...input, from: tip === '' ? base.value : tip })) ? (await gateChecks({ ...input, signal })).ran : null;
};
