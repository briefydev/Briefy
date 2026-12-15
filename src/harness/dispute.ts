import { inputBasis } from './task-completion.js';
import { grantRefusal, renewAttempts } from './retry-limits.js';
// **A test the tester got wrong goes back to the tester** (task row 32, after the K=3 bench). The tester writes the
// acceptance tests before any code exists (P10), and the builder may not edit them — so a tester that wrote
// `median([100,1,50,2])` as 25.5, or `100h100m100s` as 363700, left a bar no correct build can clear. The builder
// then takes the conflict exit (`conflict.ts`), rightly, and the task ended failed: four times in eighteen runs, once
// on code the hidden oracle called correct.
//
// So a conflict that names one of the tester's own test files is the tester's to answer first, once: it works the
// value out again from the task, with the builder's reason in front of it, and either corrects its own test or holds
// it. Corrected, the builder goes on against the corrected tests, still guarded. Held, it is the conflict it always
// was — the owner's card, or the task's ending with nobody to ask.
//
// **It opens no way round the guard.** The builder still edits nothing it did not write; the tester may change only
// its own files and, in them, no line the repo had before its tests — so on the bench's impossible tasks, whose
// contradiction is an *existing* test, there is nothing it can take back, and the task still ends in conflict. An
// answer that touched anything else is undone and read as held. The corrected tests become the tester's tip on the
// row (`correctedTip`), so the verifier holds them exactly as it held the first ones.
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, type Result } from '../core/result.js';
import { cutToHeadline, HEADLINE_CHARS, headlineFault, headlineOf, type Report } from '../workers/report.js';
import type { Leased } from '../workers/pool.js';
import { daemonGit } from '../workers/daemon-git.js';
import { linesLost } from './base-lines.js';
import { declaredChecks, type TaskChecks } from './checks.js';
import { afterConflict, conflictOf, sidesOf } from './conflict.js';
import { proofContradicted } from './proof-conflict.js';
import { KILL } from '../core/budgets.js';
import { board, briefFor, leg, settled, type Progress, type TaskRunnerOptions } from './legs.js';
import { testerWrote, without } from './hollow.js';
import type { Next, Refusals } from './recourse.js';
import { salvaged } from './salvage.js';
import { earsLine, parseSpec, splitSpec } from './spec.js';
import { TESTER_LEG } from './spend.js';
import { handTo, keptClean, linesForTester, placementOf, runnersIn, say, testerFor, testerRules } from './tester.js';
import { hostOf } from './brief.js';
import { changedIn, endsOf, testedRange } from './verify.js';

/** The dispute's first words: what tells it from the tester's first brief, to a worker and to a fixture (R7). */
export const DISPUTE_OPENING = 'You are the tester. The builder says one of your acceptance tests is wrong.';

/** `p`: the task on the tester's session, whose lease names the machine and jail its standing rules are read from. */
const disputeBrief = (p: Pick<Progress, 'line' | 'mode' | 'lease'>, files: readonly string[], conflict: string, others: readonly string[]): string =>
  [
    DISPUTE_OPENING,
    '',
    ...testerRules(hostOf(p.lease)),
    `The task: ${splitSpec(p.line).line}`,
    ...linesForTester(p.line, p.mode).map((a) => `- ${earsLine(a)}`),
    '',
    `You wrote ${files.join(', ')} before any code existed. The builder may not edit it, and stopped with this:`,
    conflict,
    '',
    'Work out again, by hand and from the task alone, each expected value it names. The task decides — not the',
    'builder’s code, which you need not read, and not any other test.',
    `- Your test is wrong: correct it in ${files.join(', ')} and report only that change. Never change a line that was in the`,
    '  repo before you wrote your tests, nor any other file.',
    '- Your test is right: change nothing, and say why in your report’s summary.',
    ...keptClean(others),
  ].join('\n');

const git = async (cwd: string, args: readonly string[], index?: string): Promise<string | null> => {
  const r = await daemonGit(cwd, args, index === undefined ? {} : { index });
  return r.ok ? r.value : null;
};

/** Why the tester's answer cannot stand — '' when it may: only its own files, each still there, and no line the repo
 *  had before its tests that its first commit kept. */
const refusal = async (cwd: string, tested: string, at: { readonly before: string; readonly after: string }, files: readonly string[]): Promise<string> => {
  const changed = await changedIn(cwd, `${at.before}..${at.after}`);
  const other = changed?.filter((f) => !files.includes(f)) ?? ['its commits could not be read'];
  if (other.length > 0) return `it changed ${other.join(', ')}, not only its own tests`;
  if ((await git(cwd, ['ls-tree', '--name-only', at.after, '--', ...files]))?.split('\n').length !== files.length) return 'it deleted its own test';
  const { from, to } = endsOf(tested);
  const lost = without(await linesLost(cwd, `${from}..${at.after}`, files), await linesLost(cwd, `${from}..${to}`, files));
  return lost.length === 0 ? '' : `it changed a line that was there before its tests: ${lost.join(' · ')}`;
};

/** The tester's first tree with these files as its answer left them, written beside the checkout's own index. */
const fixedTree = async (cwd: string, tip: string, after: string, files: readonly string[]): Promise<string | null> => {
  const index = join(tmpdir(), `briefy-dispute-${randomUUID()}`);
  try {
    if ((await git(cwd, ['read-tree', tip], index)) === null) return null;
    for (const f of files) {
      const [mode = '', , blob = ''] = ((await git(cwd, ['ls-tree', after, '--', f])) ?? '').split(/\s/u);
      if ((await git(cwd, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${f}`], index)) === null) return null;
    }
    return await git(cwd, ['write-tree'], index);
  } finally {
    await rm(index, { force: true });
  }
};

/** **The corrected tests as the tester's tip**: its first commit with these files taken from its answer, and HEAD a
 *  merge of the work and that tip, with the very tree the answer left. The verifier reads the builder's work from the
 *  tip and holds the tester's files at it (`verify.ts`), so the builder's commits are read as its own and the
 *  corrected tests as the tester's; the merge keeps that tip on the branch, where nothing collects it. */
const correctedTip = async (cwd: string, tested: string, at: { readonly before: string; readonly after: string }, files: readonly string[]): Promise<string | null> => {
  const tip = endsOf(tested).to;
  const tree = await fixedTree(cwd, tip, at.after, files);
  const [name = '', email = ''] = ((await git(cwd, ['log', '-1', '--format=%an%n%ae', at.after])) ?? '').split('\n');
  const as = ['-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit-tree'];
  const fixed = tree === null ? null : await git(cwd, [...as, tree, '-p', tip, '-m', 'tester: the acceptance tests, corrected on the builder’s dispute']);
  const merged = fixed === null ? null : await git(cwd, [...as, `${at.after}^{tree}`, '-p', at.before, '-p', fixed, '-m', 'Take the tester’s corrected tests']);
  return merged !== null && (await git(cwd, ['reset', '--soft', merged])) !== null ? fixed : null;
};

/** `queued`: the runner's tells for the builder's next leg (`legs.ts briefFor`), never in the brief it is handed back. */
type Dispute = { readonly conflict: string; readonly sides: readonly string[]; readonly tested: string; readonly hold: (lease: Leased) => void; readonly queued: () => readonly string[] };

/** What the tester answered: the corrected tip, or why its test stands. A refused answer is undone first. */
const answerOf = async (cwd: string, d: Dispute, at: { readonly before: string; readonly after: string }, files: readonly string[]): Promise<{ readonly tip: string } | { readonly held: string }> => {
  if (at.after === at.before) {
    await git(cwd, ['checkout', 'HEAD', '--', ...files]);
    return { held: '' };
  }
  const why = await refusal(cwd, d.tested, at, files);
  const tip = why === '' ? await correctedTip(cwd, d.tested, at, files) : null;
  if (tip !== null) return { tip };
  await git(cwd, ['reset', '--keep', at.before]);
  return { held: `its answer was not taken — ${why === '' ? 'it could not be written as the tests’ tip' : why}` };
};

/** Back on the builder's placement, in a fresh session: the brief, and what happened. */
const resumed = async (o: TaskRunnerOptions, d: Dispute, at: { readonly on: Progress; readonly was: Progress }, note: string): Promise<Next> => {
  const back = await handTo(o, d, at.on, { to: placementOf(at.was.lease), role: at.was.role });
  return back.ok ? { retry: `${await briefFor(o, back.value, d.queued)}\n${note}`, p: back.value } : { outcome: err(`tester: could not hand the task back — ${back.error}`) };
};

/** The tester's own test files the conflict names, none once a task has had its dispute. */
const namedIn = async (cwd: string, d: Dispute, l: Refusals): Promise<readonly string[]> =>
  l.disputed === true || d.tested === '' ? [] : testerWrote((await changedIn(cwd, d.tested)) ?? []).filter((f) => d.conflict.includes(f));

type Opened = { readonly on: Progress; readonly before: string; readonly files: readonly string[] };

/** The task on the tester's session, at the HEAD the builder left — or null: not this tester's to answer. */
const opened = async (o: TaskRunnerOptions, p: Progress, d: Dispute, l: Refusals): Promise<Opened | null> => {
  const files = await namedIn(p.lease.worktree.path, d, l);
  const tester = files.length === 0 ? null : testerFor(o.assign, placementOf(p.lease), { small: parseSpec(p.line)?.size === 'small' });
  const before = tester === null ? null : await git(p.lease.worktree.path, ['rev-parse', 'HEAD']);
  if (tester === null || before === null) return null;
  grantRefusal(o, p, l, { disputed: true });
  const on = await handTo(o, d, p, { to: tester, role: TESTER_LEG });
  return on.ok ? { on: on.value, before, files } : null;
};

/** The builder's conflict, put to the tester when it names the tester's own test — once a task. Null: not this
 *  tester's to answer, and the conflict goes on as it always did. */
const disputed = async (o: TaskRunnerOptions, p: Progress, d: Dispute, l: Refusals): Promise<Next | null> => {
  const at = await opened(o, p, d, l);
  if (at === null) return null;
  const { before, files } = at;
  let { on } = at;
  const cwd = p.lease.worktree.path;
  say(o, p.taskId, `tester: the builder disputes ${files.join(', ')} — back to the tester, once`);
  const others = runnersIn((await declaredChecks(cwd, p.lease.worktree.base)).checks);
  const ran = await leg(o, on, { input: disputeBrief(on, files, d.conflict, others), onAlert: () => undefined });
  on = ran.on;
  const said = settled(ran);
  const why = said.ok ? said.value.summary : said.error;
  const answer = await answerOf(cwd, d, { before, after: (await git(cwd, ['rev-parse', 'HEAD'])) ?? before }, files);
  if ('held' in answer) {
    say(o, p.taskId, `tester: held ${files.join(', ')}`);
    const next = await afterConflict(o, p, { conflict: `${d.conflict} — the tester held its test${answer.held === '' ? '' : ` (${answer.held})`}: ${why}`, sides: d.sides }, l);
    return 'outcome' in next ? next : resumed(o, d, { on, was: p }, next.retry);
  }
  const owed = { ...on, request: inputBasis(o.store, on.taskId).request };
  renewAttempts(o, owed, l);
  grantRefusal(o, owed, l, { retries: l.retries + 1 });
  board(o, p.taskId, { tested: testedRange(endsOf(d.tested).from, answer.tip) });
  say(o, p.taskId, `tester: corrected ${files.join(', ')} on the builder’s dispute`);
  return resumed(o, d, { on, was: p }, `A builder before you stopped on a conflict: ${d.conflict}\nThe tester worked its test out again from the task and corrected it: ${why}\nThat builder's work is in this checkout. The tests are still not yours to edit: make them pass, and report as before.`);
};

/** **Past the limit, cut here** (decision 26, 2026-11-16): a summary over the limit whose own first sentence is a headline
 *  is cut to it at once, the whole kept in `notes`. Sending it back was a model call to shorten one line: on the
 *  16 November bench "the summary is 94 characters, over 90" cost a second leg of 57k tokens. */
const cutsClean = (summary: string): boolean => summary.trim().length > HEADLINE_CHARS && headlineFault(headlineOf(summary)) === '';

/** **A summary is a headline** (the owner, 2026-10-15): one written as a story goes back to its worker once for a short
 *  rewrite, with the reasoning sent to `notes`; one only too long is cut here (`cutsClean`). Bounded: a second story is
 *  not sent back again — its headline is taken from its first line and the whole of it kept in `notes`, for the trace.
 *  A report written from git (`salvage.ts`) and a review's are taken as they are. */
const headlined = (o: TaskRunnerOptions, p: Pick<Progress, 'taskId' | 'mode' | 'request' | 'stopRevision'>, { said, report }: { readonly said: Result<Report, string>; readonly report: Report }, l: Refusals): Report | { readonly retry: string } => {
  const fault = p.mode === 'review' || !said.ok ? '' : headlineFault(report.summary);
  if (fault === '') return report;
  if (l.rewritten !== true && !cutsClean(report.summary)) {
    const retry = `${fault} — send the same report again with summary as one headline line under ${String(HEADLINE_CHARS)} characters saying what changed (no story, no commit hashes); put your reasoning in notes.`;
    grantRefusal(o, p, l, { rewritten: true, sent: retry });
    return { retry };
  }
  return cutToHeadline(report);
};

/** What a leg left, made ready for the verifier (lever 2b and lever 4): a report written from git when the worker
 *  committed but sent none (`salvage.ts`), and a conflict heard instead of graded — the tester's to answer first when
 *  it names the tester's own test. `report` is what to verify, from `base` (`diff-base.ts`), by `checks` (`checks.ts
 *  taskChecks`); any other answer is the leg's outcome, or the next leg's input — a diff base or a checks commit git
 *  failed to read is the outcome, in git's words. */
export const readied = async (o: TaskRunnerOptions, p: Progress, leg: { readonly said: Result<Report, string>; readonly cwd: string; readonly base: Result<string, string>; readonly checks: Result<TaskChecks, string>; readonly tested: string; readonly hold: (lease: Leased) => void; readonly queued: () => readonly string[] }, l: Refusals): Promise<{ readonly report: Report; readonly base: string; readonly checks: TaskChecks } | Next> => {
  if (!leg.base.ok) return { outcome: leg.base };
  if (!leg.checks.ok) return { outcome: leg.checks };
  const report = await salvaged(leg.said, { ...leg, base: leg.base.value });
  if (!report.ok) return { outcome: report };
  const conflict = conflictOf(report.value);
  const sides = sidesOf(report.value);
  const proofSettled = conflict === '' || l.retries >= KILL.verifyRetries ? null : await proofContradicted(o.store, p.taskId, [conflict, ...sides].join('\n'), { cwd: leg.cwd, base: leg.base.value });
  if (proofSettled !== null) {
    grantRefusal(o, p, l, { retries: l.retries + 1, sent: proofSettled });
    return { retry: proofSettled };
  }
  if (conflict !== '') return (await disputed(o, p, { conflict, sides, tested: leg.tested, hold: leg.hold, queued: leg.queued }, l)) ?? afterConflict(o, p, { conflict, sides }, l);
  const face = headlined(o, p, { said: leg.said, report: report.value }, l);
  return 'retry' in face ? face : { report: face, base: leg.base.value, checks: leg.checks.value };
};

