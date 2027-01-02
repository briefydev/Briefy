import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unjailed, type Jail } from '../workers/jail.js';
import { ended, onHost } from '../workers/jail-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { bentCheckout, branchedRepo, commitAll, commitFiles, fixtureRepo, gitSync, headSha, NO_RULES, tempDir, tempRepo } from '../workers/fixture.js';
import { nestedCheckout } from '../workers/nested-fixture.js';
import { bootHarness, freshStore } from './fixture.js';
import { greenGateAt, greenGateHeads, useReceipts } from './receipts.js';
import { createWorktree, uncommittedWork } from '../workers/worktree.js';
import { emptyReport, type Report } from '../workers/report.js';
import { failureKey } from '../core/red-since.js';
import { KILL } from '../core/budgets.js';
import { heardBy, verifiedCheck, verifiedRows } from './verified-check.js';
import { CUT_BEFORE } from '../core/fit.js';
import { failedBy, failedLine, failedLines } from '../core/check-words.js';
import { changedIn, clean, command, gateOf, PROJECT_CHECK, verifierPrompt, verifyWorktree, type Check, type Verification, type VerifyInput } from './verify.js';
import { verdictGate } from './nothing-ran.js';
import { UNGATED, UNGATED_OWN } from '../core/words.js';
import { checkStatus } from '../core/check-mark.js';
import { firstUngated } from '../memory/first-ungated.js';
import { ok } from '../core/result.js';
import * as budgets from '../core/budgets.js';
import { formOf, pickedBy, planned, saidTimedOut, scopedCheck, statusOf, timedOutOnly } from './verify-scope.js';
import { briefId, taskHashOf } from './identity.js';
import { DECLARATION, declarationText, declaredChecks, newerSaid, type DeclaredCheck } from './checks.js';
import { ranIn } from './merge-after.js';
import { git } from './results.js';
import { verifiedGoal } from './goal-check.js';
import { createBus, stampedSchema } from '../core/events.js';
import { durationLogs, JAIL_LOG, testDurations } from '../test-near.js';
import { afterRefusal } from './recourse.js';
import type { ReadBase } from './base-red.js';

const report = (paths: readonly string[]): Report => emptyReport({ summary: 's', changes: paths.map((path) => ({ path, kind: 'modified', note: '' })) });

const CARD_LINES = 10;
const THIRTY_SECONDS = 30_000;
describe('a report has to answer the brief it was sent', () => {
  it('says where one names another brief, judging the work all the same, and takes silence for what it is', async () => {
    const dir = await tempRepo();
    const base = headSha(dir);
    const mine = briefId(taskHashOf({ repoRoot: dir, base, brief: 'add dark mode', rulesHash: 'r', cardHash: 'c' }));
    const forged = briefId(taskHashOf({ repoRoot: dir, base, brief: 'something else entirely', rulesHash: 'r', cardHash: 'c' }));
    const answering = (claimed: string): Promise<Verification> => verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: { ...report([]), brief: claimed }, briefId: mine });

    const named = (v: Verification): Verification['checks'][number] | undefined => v.checks.find((c) => c.name === 'brief');
    const wrong = await answering(forged);
    expect([named(wrong)?.warning, wrong.checks.some((c) => c.name === 'committed')]).toEqual([true, true]);
    expect(named(wrong)?.evidence).toContain('not this brief');
    // The mac is the half a worker cannot compute: the right hash with the wrong signature is still said.
    expect(named(await answering(`${mine.split('.')[0] ?? ''}.0000000000000000`))?.warning).toBe(true);
    // Its own brief passes the check (the rest of the gate still judges the work).
    expect((await answering(mine)).checks.find((c) => c.name === 'brief')?.ok).toBe(true);
    // Saying nothing is not a claim: an adapter that never learned the field must not fail every task on it.
    expect((await answering('')).checks.find((c) => c.name === 'brief')?.evidence).toBe('the report names no brief');
    // …and neither are words in the field (the fourth walk: a goal's judge wrote `Goal verdict: met` there).
    expect((await answering('Goal verdict: met')).checks.find((c) => c.name === 'brief')).toMatchObject({ ok: true, evidence: 'the report names no brief' });
  });
});

/** A branch one commit past its base, holding `files`. */
const committedRepo = async (files: Readonly<Record<string, string>> = { 'feature.txt': 'the work' }): Promise<{ readonly dir: string; readonly base: string }> => {
  const dir = await tempRepo();
  const base = headSha(dir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  commitAll(dir, 'the work');
  return { dir, base };
};

/** A branch that committed two files, for a report that names one of them. */
const twoFiles = (): Promise<{ readonly dir: string; readonly base: string }> => committedRepo({ 'a.txt': 'a', 'b.txt': 'b' });

/** A check's word that it ran nothing: passed, ungated, and said so. */
const ranNothing = (v: Verification, name: string): readonly unknown[] => {
  const c = v.checks.find((x) => x.name === name);
  return [c?.ok, c?.ungated, c?.evidence.startsWith('ran nothing: ')];
};

/** `verify.ts` loaded again with every check capped at `ms` (`KILL.verifyTimeoutMs`); `uncapped` puts it back. */
const cappedAt = async (ms: number): Promise<typeof import('./verify.js')> => {
  vi.resetModules();
  vi.doMock('../core/budgets.js', async (importOriginal) => {
    const real = await importOriginal<typeof budgets>();
    return { ...real, KILL: { ...real.KILL, verifyTimeoutMs: ms } };
  });
  return import('./verify.js');
};
const uncapped = (): void => {
  vi.doUnmock('../core/budgets.js');
  vi.resetModules();
};

// Were a Constraint that forbids a file read only against the worker's plan, written before it has read any code, a
// worker that planned one file and edited a forbidden one would pass. The commits are read against the same rules, and
// what they find is a note, never a refusal: a check of Briefy's own must not end a task whose project checks are all
// green.
describe('Briefy’s own checks send work back once', () => {
  it('refuses a file left beside the commits the first time, and says it on a pass after that', async () => {
    const dir = await tempRepo();
    const base = headSha(dir);
    await commitFiles(dir, { 'a.txt': 'work\n' }, 'the work');
    await writeFile(join(dir, 'left.txt'), 'built by a check\n');
    const told = (from: string, o: { readonly sentBack: (check: string) => boolean }): Promise<Verification> => verifyWorktree({ jail: unjailed(), cwd: dir, base: from, mode: 'implement', report: report(['a.txt']), ...o });
    expect((await told(base, { sentBack: (check) => check === 'declared checks' })).passed).toBe(false);
    const after = await told(base, { sentBack: (check) => check === 'committed' });
    const left = after.checks.find((c) => c.name === 'committed');
    expect([after.passed, left?.ok, left?.warning, left?.evidence.includes('left.txt')]).toEqual([true, true, true, true]);
    // Nothing on the branch is no work, however often it is said.
    expect((await told(headSha(dir), { sentBack: () => true })).passed).toBe(false);
  });

  it('counts a check as heard only where it was sent back itself, or nothing more goes back', () => {
    const red = { type: 'task.verified' as const, taskId: '1', passed: false, ungated: false, checks: [{ name: 'test', ok: false, evidence: 'red', rule: '' }, { name: 'committed', ok: true, evidence: '', rule: '' }], seq: 1, at: 1, repo: '' };
    const store = { events: () => ({ ok: true as const, value: [red] }) };
    expect(['test', 'committed'].map(heardBy(store, '1', 1))).toEqual([true, false]);
    expect(heardBy(store, '1', KILL.verifyRetries)('committed')).toBe(true);
  });

  it('takes a review whose finding names no line once it was sent back, and never one that read nothing', async () => {
    const dir = await tempRepo();
    const vague = { ...report([]), findings: [{ path: 'src/a.ts', line: 0, severity: 'blocker' as const, claim: 'something is wrong' }] };
    const unread = { ...report([]), confidence: 0, done_when: [{ criterion: 'read the diff', met: false, evidence: 'Operation not permitted' }] };
    const reads = await Promise.all([vague, unread].map((said) => verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'review', report: said, sentBack: () => true })));
    expect(reads.map((v) => v.passed)).toEqual([true, false]);
  });
});

describe('verifier gate', () => {
  it('sends work back whose checkout is on other work than the branch that lands', async () => {
    const { dir, base } = await committedRepo(), checked = (): Promise<Verification> => verifyWorktree({ cwd: dir, base, branch: 'feat/x', mode: 'implement', report: emptyReport({}), jail: unjailed() });
    gitSync(dir, ['branch', 'feat/x']);
    gitSync(dir, ['checkout', '-q', '--detach', base]);
    const { passed, checks } = await checked();
    expect([passed, checks.find(({ name }) => name === 'committed')?.evidence.startsWith(`what is checked is not what lands: the checkout is on commit ${base.slice(0, 12)}`)]).toEqual([false, true]);
    gitSync(dir, ['checkout', '-q', '--detach', 'feat/x']);
    expect((await checked()).checks.find(({ name }) => name === 'committed')?.ok).toBe(true);
  });

  // A green build must not fail on "report omits: package-lock.json". The gate is the repo's checks; what the report
  // says about itself is said on the verdict, and the report holds.
  it('says when a report omits a changed path — a warning, never a refusal', async () => {
    const { dir, base } = await twoFiles();
    const partial = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['a.txt']) });
    expect(partial.checks.find((c) => c.name === 'summary')).toEqual({ name: 'summary', ok: true, warning: true, evidence: 'warning: report omits: b.txt' });
    expect(partial.passed).toBe(true);
    const whole = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['a.txt', 'b.txt']) });
    expect(whole.checks.find((c) => c.name === 'summary')).toEqual({ name: 'summary', ok: true, evidence: '2 changed paths all reported' });
    expect(whole.passed).toBe(true);
    // 2026-11-16: the list is read from the commits (`workers/committed.ts`); a file the worker named besides them is said.
    const named = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: { ...report(['a.txt', 'b.txt']), unheld: ['c.txt', 'a.txt, b.txt'] } });
    expect([named.passed, named.checks.find((c) => c.name === 'summary')?.evidence]).toEqual([true, 'warning: report lists paths that match no file its commits changed: “c.txt”, “a.txt, b.txt”']);
  });

  it('tells the next leg what was only said, under what refused the report', async () => {
    const { dir, base } = await twoFiles();
    await writeFile(join(dir, 'c.txt'), 'uncommitted');
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['a.txt']) });
    expect(v.passed).toBe(false);
    expect(verifierPrompt(v)).toBe('The verifier rejected the report. Fix these and report again:\n- committed: uncommitted:\n?? c.txt\nAlso, said and not refused — fix it with the rest:\n- summary: report omits: b.txt');
  });
  it('notes the packages below the top that the checkout lacks, refusing nothing and asking no repair of the next leg', async () => {
    useReceipts(freshStore());
    try {
      const { path: cwd, repo, base } = await nestedCheckout({ [DECLARATION]: declarationText([{ name: 'test', run: 'true' }]) });
      await commitFiles(cwd, { 'a.txt': 'work' }, 'the work');
      const input = { jail: unjailed(), cwd, repo, base, mode: 'implement', report: report(['a.txt']), full: true } as const;
      const v = await verifyWorktree(input);
      expect([v.passed, v.checks.at(-1)]).toEqual([true, { name: 'nested packages', ok: true, warning: true, evidence: 'warning: the checks started on other package versions than the main checkout in client (vitest 4.1.12, there 3.2.7)' }]);
      // The proof of the checks is still kept, so a merge of this tree does not run them all again.
      expect(await greenGateHeads(cwd)).toEqual([headSha(cwd)]);
      await writeFile(join(cwd, 'left.txt'), 'uncommitted');
      const refused = await verifyWorktree(input);
      expect([refused.passed, verifierPrompt(refused).includes('client')]).toEqual([false, false]);
    } finally {
      useReceipts();
    }
  });
  // A clipped evidence begins at a line, never inside one (2026-09-18): cut mid-number, two rounds of the one
  // failure keyed as two (`arbiter.ts failureKey`) and the same check ran a third time.
  it('clips long evidence to whole lines', async () => {
    const { dir, base } = await twoFiles();
    const MANY = 90;
    await Promise.all(Array.from({ length: MANY }, (_, i) => writeFile(join(dir, `f${String(i).padStart(2, '0')}.txt`), 'x')));
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['a.txt', 'b.txt']) });
    const evidence = v.checks.find((c) => c.name === 'committed')?.evidence ?? '';
    const [head, ...lines] = evidence.split('\n');
    expect(head).toBe('uncommitted:');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.length).toBeLessThan(MANY);
    for (const line of lines) expect(line).toMatch(/^\?\? f\d\d\.txt$/u);
  });
  // Two rounds of one failure, each duration a digit longer the second time (2026-09-26): measured in raw
  // characters the window kept three lines fewer, the rounds keyed as two failures and a third round ran.
  it('keeps the same lines of one failure whatever its numbers', async () => {
    const { dir } = await twoFiles();
    const failing = (ms: string): Promise<Check> => command(dir, 'test', { file: '/bin/sh', args: ['-c', `for k in $(seq 1 60); do echo "✖ case $k (${ms}ms)"; done; exit 1`] });
    const [short, long] = await Promise.all([failing('9.8'), failing('10.25')]);
    expect(short.evidence.split('\n').length).toBeGreaterThan(1);
    expect(failureKey([short])).toBe(failureKey([long]));
  });
  // The branch that committed nothing (2026-09-05): the whole implement gate used to pass on it — "working tree
  // clean", "0 changed paths all reported" — and the report's invented changes were merged as a no-op.
  it('rejects an implement branch that committed nothing, and names the changes it claimed', async () => {
    const dir = await tempRepo();
    const base = headSha(dir);
    const invented = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['src/feature.ts', '/etc/hosts']) });
    expect(invented.passed).toBe(false);
    expect(invented.checks.find((c) => c.name === 'committed')?.evidence).toBe('nothing was committed — the branch is exactly its base, and the report names 2 changed files that are not on it');
    const gate = (v: Verification, claimed: number): string | null => verdictGate({ passed: v.passed, ungated: v.ungated === true, ...verifiedRows(v, claimed) });
    const mark = (v: Verification, claimed: number): readonly string[] => verifiedRows(v, claimed).checks.filter((c) => c.name === 'committed').map(checkStatus);
    expect([gate(invented, 2), mark(invented, 2)]).toEqual(['accepted over red checks: committed', ['fail']]);
    expect(verifierPrompt(invented)).toContain('- committed: nothing was committed');
    // A task that truly changed nothing is refused too — there is no branch to merge — but it is not called a liar.
    const honest = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report([]) });
    expect(honest.checks.find((c) => c.name === 'committed')?.evidence).toBe('nothing was committed — the branch is exactly its base, so there is nothing to merge');
    // Taken, it was taken over nothing: the store's own copy of the verdict says so too.
    expect([honest.passed, gate(honest, 0), mark(honest, 0)]).toEqual([false, UNGATED, ['not run']]);

    await writeFile(join(dir, 'feature.txt'), 'a');
    commitAll(dir, 'the work');
    const did = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['feature.txt']) });
    expect(did.checks.find((c) => c.name === 'committed')?.evidence).toBe('working tree clean, 1 commit on the branch');
    expect(did.passed).toBe(true);
    // The opposite contract, on the same count: a reviewer's commit is still the failure it always was.
    const reviewed = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'review', report: report([]) });
    expect(reviewed.checks.find((c) => c.name === 'changed nothing')?.evidence).toBe('1 commit on a branch that was only to be read');
    expect(reviewed.passed).toBe(false);
  });

  // The words name the way out where the undo is what was asked (`recourse.ts noChangeReason`), and count no commits: a
  // worker that takes its work out once more has the same failure, so it is sent back once.
  it('refuses commits that change no file, an empty one or work reverted', async () => {
    const UNDO = 'where taking the change out is what was asked, commit nothing more and report no changes, its summary saying why';
    const dir = await tempRepo();
    const base = headSha(dir);
    const committed = async (paths: readonly string[] = []): Promise<Verification['checks'][number] | undefined> =>
      (await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(paths) })).checks.find((c) => c.name === 'committed');
    gitSync(dir, ['commit', '-q', '--allow-empty', '-m', 'looked']);
    const refused = { name: 'committed', ok: false, empty: true, evidence: `no change was committed — the branch has commits, and every file is as its base has it, so there is nothing to merge; ${UNDO}` };
    expect(await committed()).toEqual(refused);
    await writeFile(join(dir, 'feature.txt'), 'a');
    commitAll(dir, 'the work');
    expect((await committed(['feature.txt']))?.ok).toBe(true);
    gitSync(dir, ['rm', '-q', 'feature.txt']);
    gitSync(dir, ['commit', '-qm', 'take it back']);
    expect((await committed(['feature.txt']))?.evidence).toBe(`no change was committed — the branch has commits, and every file is as its base has it, and the report names 1 changed file that are not on it; ${UNDO}`);
    expect(await committed()).toEqual(refused);
  });

  it('keeps a merge that resolves to what already stood', async () => {
    const dir = await tempRepo();
    const base = headSha(dir);
    gitSync(dir, ['checkout', '-q', '-b', 'side']);
    await writeFile(join(dir, 'theirs.txt'), 'theirs');
    commitAll(dir, 'their work');
    gitSync(dir, ['checkout', '-q', '-']);
    gitSync(dir, ['merge', '-q', '--no-ff', '-s', 'ours', '-m', 'bring it in', 'side']);
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report([]) });
    expect([v.passed, v.checks.find((c) => c.name === 'committed')?.evidence]).toEqual([true, 'working tree clean, 2 commits on the branch']);
  });

  it('takes a merge of the landing branch alone for no work of its own', async () => {
    const dir = await tempRepo();
    gitSync(dir, ['checkout', '-q', '-b', 'task']);
    gitSync(dir, ['commit', '-q', '--allow-empty', '-m', 'looked']);
    gitSync(dir, ['checkout', '-q', 'main']);
    await writeFile(join(dir, 'landed.txt'), 'landed');
    commitAll(dir, 'main moved');
    const fork = headSha(dir);
    gitSync(dir, ['checkout', '-q', 'task']);
    gitSync(dir, ['merge', '-q', '--no-ff', '-m', 'take main in', 'main']);
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base: fork, mode: 'implement', report: report([]) });
    const committed = v.checks.find((c) => c.name === 'committed');
    expect([committed?.ok, committed?.evidence.startsWith('no change was committed')]).toEqual([false, true]);
  });

  // A brief that is a slash command is refused where it is filed (the `+` dialog, the forced kind): the verifier makes
  // no guess of its own at the brief's words.
  it('judges a report on what the repo says, whatever words the brief begins with', async () => {
    const dir = await tempRepo();
    const base = headSha(dir);
    await writeFile(join(dir, '.briefy.json'), JSON.stringify({ checks: ['model'] }));
    commitAll(dir, 'what the worker did with "/model"');
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['.briefy.json']) });
    expect(v.passed).toBe(true);
    expect(v.checks.map((c) => c.name)).not.toContain('brief is work');
  });

  it('rejects an uncommitted tree, and runs no check nobody declared; accepts a clean green one', async () => {
    const dir = await tempRepo();
    // The checks come from the base commit (M11.3): the repo's package.json is committed, its declaration of
    // "no checks" dropped, and the worker's uncommitted edit is what makes the tree dirty.
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'v', scripts: { test: 'node -e "process.exit(1)"' } }));
    execFileSync('git', ['-C', dir, 'rm', '-q', '.briefy.json']);
    commitAll(dir, 'red');
    await writeFile(join(dir, 'edit.txt'), 'uncommitted');
    const dirty = await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'implement', report: report([]) });
    expect(dirty.passed).toBe(false);
    // A red test script nobody declared runs nowhere: Briefy guesses no check from the repo's files.
    expect(dirty.checks.map((c) => `${c.name}:${String(c.ok)}`)).toEqual(['committed:false', 'summary:true', 'checks:true']);
    expect(verifierPrompt(dirty)).toContain('- committed: uncommitted');
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'v', scripts: { test: 'node -e "process.exit(0)"' } }));
    commitAll(dir, 'green');
    const green = await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'implement', report: report([]) });
    expect(green.passed).toBe(true);
    // A review is verified by its own contract now (A3): it read the change, and it changed nothing.
    const clean = await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'review', report: report([]) });
    expect(clean.passed).toBe(true);
    expect(clean.checks.map((c) => c.name)).toEqual(['read the change', 'changed nothing']);
    // The drive's row 4, at the gate: the sandbox refused every read, the reviewer said so in its own report,
    // and the two checks that used to be the whole gate are both trivially true of it.
    const blocked = { ...report([]), summary: 'Review could not be completed: the sandbox rejected all reads.', confidence: 0, done_when: [{ criterion: 'read the diff', met: false, evidence: 'sandbox_apply: Operation not permitted' }] };
    const refused = await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'review', report: blocked });
    expect(refused.passed).toBe(false);
    expect(refused.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['read the change']);
    expect(refused.checks[0]?.evidence).toContain('sandbox_apply: Operation not permitted');
    // One that names what it could not read has answered: its review ends here, and the review loop says it.
    const blind = await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'review', report: { ...report([]), unread: ['book.xlsx, a binary file'] } });
    expect([blind.passed, blind.checks[0]]).toMatchObject([true, { ok: true, warning: true, evidence: 'warning: it could not read book.xlsx, a binary file · s · 0 findings at confidence 1' }]);
    // A finding about the whole change has no line to name, and its review is not sent back for one.
    const whole = { ...report([]), findings: [{ path: '', line: 0, severity: 'blocker' as const, claim: 'it does not do what was asked' }] };
    expect((await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'review', report: whole })).passed).toBe(true);
    await writeFile(join(dir, 'sneaky.txt'), 'a reviewer must not write');
    expect((await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'review', report: report([]) })).passed).toBe(false);
    // …and a tracked file a declared check rewrote is the same failure (S92): a review may run its repo's checks, and
    // what they write to the checkout still fails it here.
    await rm(join(dir, 'sneaky.txt'));
    await writeFile(join(dir, 'package.json'), '{"name":"rewritten by a check"}');
    const rewrote = (await verifyWorktree({ jail: unjailed(), cwd: dir, base: '', mode: 'review', report: report([]) })).checks.find((c) => c.name === 'changed nothing');
    expect(rewrote?.ok).toBe(false);
    expect(rewrote?.evidence).toContain('package.json');
  });
});

/** An empty repo, briefy's own `{"checks": []}` at the base, and the task creates the project. The check it declares
 *  runs and is shown as its own; the gate is what the base declares. */
describe('a project the task created runs its own check, which is no gate until it lands (row 11)', () => {
  /** The branch writes the project and declares its test in its own `.briefy.json`, over a base that declares none. */
  const bringing = (test: string): Promise<{ readonly dir: string; readonly base: string }> => committedRepo({ 'package.json': JSON.stringify({ name: 'made', scripts: { test } }), 'index.js': 'export const made = true;\n', [DECLARATION]: JSON.stringify({ checks: [{ name: 'test', run: 'npm run -s test' }] }) });
  const ADDED_TEST = '.briefy.json declares no checks · the branch added test, run as the task’s own: no gate until it lands';
  const verified = ({ dir, base }: { readonly dir: string; readonly base: string }): Promise<Verification> => verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['package.json', 'index.js', DECLARATION]) });

  it('runs the check the branch declared when the base declares none, as the task’s own: red refuses, and it is never among the project’s', async () => {
    const red = await verified(await bringing('node -e "process.exit(1)"'));
    expect([red.passed, red.ungated]).toEqual([false, true]);
    expect(red.checks.find((c) => c.name === 'checks')).toMatchObject({ ok: true, ungated: true, evidence: `${UNGATED_OWN} · ${ADDED_TEST}` });
    expect([red.checks.some((c) => c.name === 'test'), red.own?.map((c) => [c.name, c.ok]), red.checks.filter((c) => !c.ok).map((c) => c.name)]).toEqual([false, [['test', false]], ['the task’s own checks']]);
  });

  // Briefy guesses no check from a repo's files: a test script the branch brought and never declared runs nowhere, so
  // nothing it says blocks, and the verdict says nothing gated the work.
  it('runs no script the branch only brought: nothing declared, nothing blocks, and the verdict is ungated', async () => {
    const { dir, base } = await committedRepo({ 'package.json': JSON.stringify({ name: 'made', scripts: { test: 'node -e "process.exit(1)"' } }) });
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['package.json']) });
    expect([v.passed, v.ungated, v.checks.some((c) => c.name === 'test')]).toEqual([true, true, false]);
  });

  // A Reel's first task sets the project up and declares the render that keeps the film: it runs and keeps the film, as
  // the task's own.
  it('runs the checks the branch declares, where the base declares none, and keeps what they make', async () => {
    const render = { name: 'render', run: "mkdir -p out && printf 'a film' > out/final.mp4", keeps: ['out/final.mp4'] };
    const { dir, base } = await committedRepo({ [DECLARATION]: JSON.stringify({ checks: [render] }), '.gitignore': 'out/\n' });
    useReceipts(freshStore());
    try {
      const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report([DECLARATION, '.gitignore']) });
      expect(v.checks.find((c) => c.name === 'checks')?.evidence).toBe(`${UNGATED_OWN} · .briefy.json declares no checks · the branch added render, run as the task’s own: no gate until it lands`);
      // Run once, as the task's own, never among the project's rows.
      expect([v.passed, v.ungated, v.checks.some((c) => c.name === 'render'), v.own]).toMatchObject([true, true, false, [{ name: 'render', ok: true, kept: [{ path: 'out/final.mp4', bytes: 6 }] }]]);
    } finally {
      useReceipts();
    }
  });

  // A check the worker wrote can only say what the worker made it say: green, the work is still proved by nothing of the
  // project's, and the verdict says so in every place a reader takes a pass from.
  it('passes on green as ungated, with a note that only the task’s own check ran, and asks the worker for nothing more', async () => {
    useReceipts(freshStore());
    try {
      const at = await bringing('node -e "process.exit(0)"'), green = await verified(at);
      expect([green.passed, green.ungated, green.own?.map((c) => [c.name, c.ok])]).toEqual([true, true, [['test', true]]]);
      expect(green.checks.find((c) => c.name === 'checks')?.evidence).toBe(`${UNGATED_OWN} · ${ADDED_TEST}`);
      expect(verdictGate({ passed: green.passed, ungated: green.ungated === true, ...verifiedRows(green) })).toBe(UNGATED_OWN);
      const proven = green.checks.find((c) => c.name === 'project check');
      expect([proven?.ok, proven?.warning, proven?.evidence.includes('only checks this branch added did')]).toEqual([true, true, true]);
      // The landing contract still declares no checks: the branch's own check is no receipt for that contract.
      expect(await greenGateHeads(at.dir)).toEqual([]);
    } finally {
      useReceipts();
    }
  });
});

// 2026-11-29, a new user's second film: the project declared the render of its first Reel, and the task for a 30-second
// Short declared `render-short` beside it. Only the base's ran, so the Short was never rendered, measured or kept, and the
// take offered the old Reel. A check the branch adds runs beside the project's, and never changes or removes one of them.
describe('a task’s own new checks run beside the project’s', () => {
  const render = { name: 'render', run: "mkdir -p out && printf 'the first reel' > out/final.mp4", keeps: ['out/final.mp4'] };
  const short = { name: 'render-short', run: "mkdir -p out && printf 'a short film' > out/short.mp4", keeps: ['out/short.mp4'] };
  type On = { readonly atBase?: readonly DeclaredCheck[]; readonly landed?: readonly DeclaredCheck[] };
  /** A project whose base declares `atBase` (the render), and the Short's work on it committed with `declaration` as the
   *  branch's own `.briefy.json` — or with that file deleted, `null`. `landed`: the landing branch moved on to declare
   *  these after the work forked, and the work's checks are read at its tip. */
  const branchOn = async (declaration: string | null, o: On = {}): Promise<{ readonly dir: string; readonly base: string; readonly tip: string }> => {
    const dir = await fixtureRepo({ [DECLARATION]: declarationText(o.atBase ?? [render]), '.gitignore': 'out/\n' }, 'the first reel');
    const base = headSha(dir);
    if (o.landed !== undefined) await commitFiles(dir, { [DECLARATION]: declarationText(o.landed) }, 'the project changes its checks');
    const tip = headSha(dir);
    gitSync(dir, ['checkout', '-q', '--detach', base]);
    if (declaration === null) gitSync(dir, ['rm', '-q', DECLARATION]);
    await commitFiles(dir, { ...(declaration === null ? {} : { [DECLARATION]: declaration }), 'short.html': 'a 30-second short' }, 'the short');
    return { dir, base, tip };
  };
  /** That work, verified as its runner verifies it. */
  const shortOn = async (declaration: string | null, o: On = {}): Promise<Verification> => {
    const { dir, base, tip } = await branchOn(declaration, o);
    useReceipts(freshStore());
    try {
      return await verifyWorktree({ jail: unjailed(), cwd: dir, base, checksRef: tip, mode: 'implement', report: report(['short.html']) });
    } finally {
      useReceipts();
    }
  };
  /** Each render among these rows, in order, with the files it kept. */
  const rendersOf = (rows: readonly Check[] | undefined): readonly unknown[] => (rows ?? []).filter((c) => c.name.startsWith('render')).map((c) => ({ name: c.name, ok: c.ok, kept: (c.kept ?? []).map((f) => f.path) }));
  /** What the verdict says: whether it passed, each render among the project's rows (`checks`), each among the task's own
   *  (`own`), and the checks contract's line. */
  const said = (v: Verification): readonly unknown[] => [v.passed, rendersOf(v.checks), rendersOf(v.own), v.checks.find((c) => c.name === 'checks')?.evidence];
  const theReel = { name: 'render', ok: true, kept: ['out/final.mp4'] }, theShort = { name: 'render-short', ok: true, kept: ['out/short.mp4'] };
  /** Both films kept: the Reel by the project's render, the Short by the check the branch added — never among the
   *  project's rows — and the line naming it. */
  const bothKept = [true, [theReel], [theShort], '.briefy.json: render · the branch added render-short, run as the task’s own: no gate until it lands'];
  /** The checks a branch's `atBase` and `own` checks make the gate add, each with its minutes, and the contract's line. */
  const addedBy = async (atBase: readonly DeclaredCheck[], own: readonly DeclaredCheck[]): Promise<readonly unknown[]> => {
    const { dir, base, tip } = await branchOn(declarationText([...atBase, ...own]), { atBase });
    const gate = await gateOf(dir, base, tip);
    return [gate.added.map((c) => [c.name, c.minutes]), gate.contract.evidence];
  };

  it('runs a check the branch adds beside the base’s, and keeps both films', async () => {
    expect(said(await shortOn(declarationText([render, short])))).toEqual(bothKept);
  });

  // Never the branch's version of a project check, and never none of it: the base's render runs and keeps the Reel.
  it.each([
    { what: 'redefines the render with weaker keeps', declaration: declarationText([{ name: 'render', run: 'true' }]) },
    { what: 'deletes the render from its declaration', declaration: declarationText([]) },
    { what: 'deletes its whole declaration', declaration: null },
    { what: 'declares checks in a form that does not read', declaration: '{"checks": [{"name": "render-short"}]}' },
  ])('runs the base’s check alone where the branch $what', async ({ declaration }) => {
    expect(said(await shortOn(declaration))).toEqual([true, [theReel], [], '.briefy.json: render']);
  });

  // The landing branch took a red check out after the work forked; the branch only still holds it, and adds the Short.
  it('adds no check the fork point declared that the landing branch has since dropped', async () => {
    const dropped = { name: 'render-old', run: 'exit 1' };
    expect(said(await shortOn(declarationText([render, dropped, short]), { atBase: [render, dropped], landed: [render] }))).toEqual(bothKept);
  });

  // The read of the first build: beside a project check the change did not reach, a worker's own `"run": "true"` lifted
  // `ungated`, and full-auto merged a diff no check of the project's ran on. An added check only adds proof.
  // The read of the second build: the line then said "no checks ran" beside a green `render-short`.
  it('never lets a check the branch added vouch where none of the project’s ran, and still runs it and keeps its film', async () => {
    const test = { name: 'test', run: 'exit 1', covers: ['src/**'] };
    const v = await shortOn(declarationText([test, short]), { atBase: [test] });
    const gate = verdictGate({ passed: v.passed, ungated: v.ungated === true, ...verifiedRows(v) });
    expect([v.passed, v.ungated, said(v)[2], gate, said(v)[3]]).toEqual([true, true, [theShort], UNGATED_OWN, `${UNGATED_OWN} · .briefy.json: test · the branch added render-short, run as the task’s own: no gate until it lands`]);
    // Red, it refuses the work, as a project check would: the verifier's own row names it, and it goes back to the worker.
    const red = await shortOn(declarationText([test, { name: 'smoke', run: 'echo the smoke went red; exit 1' }]), { atBase: [test] });
    const refusing = red.checks.filter((c) => !c.ok);
    expect([red.passed, refusing.map((c) => [c.name, c.declared]), red.own?.map((c) => [c.name, c.ok, c.declared])]).toEqual([false, [['the task’s own checks', true]], [['smoke', false, true]]]);
    expect(verifiedRows(red).checks.filter((c) => !c.ok).map((c) => c.declared)).toEqual([true]);
    expect(refusing[0]?.evidence).toMatch(/^smoke: .*the smoke went red/su);
    expect(verifierPrompt(red)).toContain('- the task’s own checks: smoke: ');
  });

  // A check of the task's own that only ran past its time must not be judged a failure, which the judge could end the
  // task on: a project check in that spot gets the user's card. Timeouts alone are no failure.
  it('marks a check of the task’s own that only ran past its time as timed out, for the user’s card, and a red one not', async () => {
    const capped = await cappedAt(300);
    try {
      const refusal = async (run: string): Promise<readonly unknown[]> => {
        const { dir, base, tip } = await branchOn(declarationText([render, { name: 'render-short', run }]));
        const v = await capped.verifyWorktree({ jail: unjailed(), cwd: dir, base, checksRef: tip, mode: 'implement', report: report(['short.html']) });
        const row = v.checks.find((c) => !c.ok);
        return [v.passed, row?.name, row?.timedOut, v.timedOut];
      };
      expect([await refusal('sleep 5'), await refusal('exit 1')]).toEqual([[false, 'the task’s own checks', true, undefined], [false, 'the task’s own checks', undefined, undefined]]);
    } finally {
      uncapped();
    }
  });

  // The door is a real one; only the jail around the command is not, so the run needs no sandbox of its own.
  onHost('says beside a red check of the task’s own what its run was refused, in the one row that goes back', async () => {
    const bare = unjailed(), doored: Jail = { ...bare, wrap: (file, args) => ({ file, args, through: () => ({ file, args }) }) };
    const { dir, base, tip } = await branchOn(declarationText([render, { name: 'fetches', run: 'curl -sS https://site.example/' }, { name: 'smoke', run: 'echo went red; exit 1' }]));
    const v = await verifyWorktree({ jail: { ...bare, forChecks: () => doored }, cwd: dir, base, checksRef: tip, mode: 'implement', report: report(['short.html']) });
    const red = v.checks.filter((c) => !c.ok);
    expect([v.passed, red.map((c) => c.name)]).toEqual([false, ['the task’s own checks']]);
    expect(red[0]?.evidence).toContain('while it ran it was refused site.example\nsmoke: went red');
    expect(verifiedRows(v).own?.map((c) => [c.name, c.refused])).toEqual([['fetches', ['site.example']], ['smoke', undefined]]);
  });

  // A branch's first declaration of a long build was cut to five minutes, and the cut run then refused the work.
  it('adds the first three checks a branch declares, each for the minutes it declares, and says a long one and how many it left out', async () => {
    const slow = Array.from({ length: 5 }, (_, i) => ({ name: `slow-${String(i)}`, run: 'sleep 3599', minutes: i === 0 ? 90 : 10 }));
    expect(await addedBy([{ ...render, minutes: 10 }], slow)).toEqual([[['slow-0', 90], ['slow-1', 10], ['slow-2', 10]], '.briefy.json: render · the branch added slow-0 (may run 90 min) · slow-1 · slow-2, run as the task’s own: no gate until it lands; it declared 2 more, not run: a task adds 3 checks at most']);
    // The base declares none: the branch's first declaration keeps its minutes too, and one that gives none has the default.
    expect((await addedBy([], [...slow.slice(0, 1), { name: 'lint', run: 'true' }]))[0]).toEqual([['slow-0', 90], ['lint', undefined]]);
  });

  // A name is the worker's own words, and it reaches every surface's checks line: one line, and cut.
  it('says a name the branch gave a check on one line, cut to 40 characters', async () => {
    const [, line] = await addedBy([render], [{ name: `render\nshort ${'x'.repeat(60)}`, run: 'true' }]);
    expect(line).toBe(`.briefy.json: render · the branch added render short ${'x'.repeat(26)}…, run as the task’s own: no gate until it lands`);
  });
});

/** Row 41 (2026-10-01): tasks went "done" with no check run, and read as passed. Nothing ran is neither a pass nor
 *  a failure: the verdict says it — `ungated` — and the work is never held on it. */
describe('a gate that ran nothing is ungated, never a plain pass', () => {
  /** The work committed on the repo as it stands, verified against the commit it forked from. */
  const workOn = async (dir: string): Promise<Verification> => {
    const base = headSha(dir);
    await commitFiles(dir, { 'feature.txt': 'the work' }, 'the work');
    return verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['feature.txt']) });
  };
  /** The work, verified against a base that declares these checks. */
  const gatedBy = async (checks: readonly DeclaredCheck[]): Promise<Verification> => workOn(await fixtureRepo({ [DECLARATION]: declarationText(checks) }, 'declared'));
  /** What pytest says, and exits with, when it collected no tests: 5 (measured, pytest 8.4 and 9.1). */
  const COLLECTED_NOTHING = "printf '\\nno tests ran in 0.01s\\n'; exit 5";

  it('never counts what a check wrote into the checkout as uncommitted work', async () => {
    const v = await gatedBy([{ name: 'build', run: 'mkdir -p .build && echo made > .build/out && touch left.pyc' }]);
    expect([v.passed, v.checks.find((c) => c.name === 'committed')?.ok]).toEqual([true, true]);
  });

  it('says so on the contract where the gate is empty, and holds the work', async () => {
    const v = await workOn(await tempRepo());
    expect([v.passed, v.ungated]).toEqual([true, true]);
    expect(v.checks.find((c) => c.name === 'checks')).toEqual({ name: 'checks', ok: true, ungated: true, evidence: 'ungated — no checks ran · .briefy.json declares no checks' });
  });

  // A goal's task, a fix task and an adopted session fork before any declaration (no `contracted` runs for them):
  // their base holds no `.briefy.json` at all, and nothing to run there used to fail every round of them.
  it('holds a task whose base declares nothing and has nothing to run, as it holds a typed one', async () => {
    const dir = await tempRepo();
    execFileSync('git', ['-C', dir, 'rm', '-q', DECLARATION]);
    commitAll(dir, 'nothing declared');
    const v = await workOn(dir);
    expect(firstUngated({ recent: () => ok([]) }, { repo: dir, taskId: '1' }, { passed: v.passed, ...verifiedRows(v) })).toEqual({ firstUngated: true });
    expect([v.passed, v.ungated]).toEqual([true, true]);
    expect(v.checks.find((c) => c.name === 'checks')?.evidence).toBe('ungated — no checks ran · no checks declared in .briefy.json, so Briefy runs none of this project’s tests before work lands and checks only the commit and its summary; /checks ci has your agent declare them');
  });

  it('takes pytest’s exit 5 — no tests collected — as nothing ran, never as the worker’s failure', async () => {
    const v = await gatedBy([{ name: 'pytest', run: COLLECTED_NOTHING }]);
    expect([v.passed, v.ungated]).toEqual([true, true]);
    expect(v.checks.find((c) => c.name === 'pytest')).toMatchObject({ ok: true, ungated: true });
    expect(v.checks.find((c) => c.name === 'checks')?.evidence).toContain('ungated — no checks ran');
  });

  it('is gated by whatever did run, and an exit 5 that is not pytest’s word is a failure', async () => {
    const ran = await gatedBy([{ name: 'unit', run: 'true' }, { name: 'pytest', run: COLLECTED_NOTHING }]);
    expect([ran.passed, ran.ungated]).toEqual([true, undefined]);
    expect((await gatedBy([{ name: 'other', run: 'exit 5' }])).passed).toBe(false);
  });

  // Which output is a run of nothing is `nothing-ran.test.ts`'s; here, what the verdict makes of it on each way out.
  it('takes go’s own word that it ran no test, exit 0 and all', async () => {
    const v = await gatedBy([{ name: 'tests', run: "printf '?   \\texample.com/calc\\t[no test files]\\n'" }]);
    expect([v.passed, v.ungated]).toEqual([true, true]);
    expect(ranNothing(v, 'tests')).toEqual([true, true, true]);
  });

  it('takes go’s exit 1 in a module with no package as nothing ran, never as the worker’s failure', async () => {
    const v = await gatedBy([{ name: 'go test', run: "printf 'go: warning: \"./...\" matched no packages\\nno packages to test\\n' >&2; exit 1" }]);
    expect([v.passed, v.ungated]).toEqual([true, true]);
    expect(v.checks.find((c) => c.name === 'go test')).toMatchObject({ ok: true, ungated: true, evidence: 'ran nothing: go: warning: "./..." matched no packages\nno packages to test' });
  });

  // The shell's own exits: 127 for a program not found, 126 for one found but not run; a runner inside passes them on.
  it('holds a check whose program could not start as not checked, never as a failed test', async () => {
    const v = await gatedBy([{ name: 'test', run: 'briefy-no-such-program --test' }, { name: 'nested', run: "sh -c 'briefy-no-such-tool'" }, { name: 'unrun', run: 'exit 126' }]);
    expect(v.passed).toBe(false);
    const rows = ['test', 'nested', 'unrun'].map((name) => v.checks.find((c) => c.name === name));
    expect(rows.map((c) => [c?.ok, c?.notChecked, c?.exit, c?.evidence.startsWith('could not start: a program it runs was not found')])).toEqual([[false, true, 127, true], [false, true, 127, true], [false, true, 126, true]]);
  });

  // `vitest run; missing-tool` exits 127 after its tests ran: what they found stays the red it is.
  it('keeps a red whose tests were counted before a program could not start, with its failing cases', async () => {
    const said = String.raw`printf 'test at sum.test.mjs:1:65
✖ sum (1.4ms)
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
'; briefy-no-such-tool`;
    const red = await command('.', 'test', { file: '/bin/sh', args: ['-c', said] }, { ms: 60_000 });
    expect([red.ok, red.notChecked, red.failedCases, red.evidence.includes('could not start')]).toEqual([false, undefined, ['sum.test.mjs > sum'], false]);
  });

  it('takes a check its jail refused to start as nothing ran, never a red test for the user', async () => {
    const v = await gatedBy([{ name: 'test', run: "printf 'nice: setpriority: Operation not permitted\\nsandbox-exec: sandbox_apply: Operation not permitted\\n' >&2; exit 71" }]);
    expect([v.passed, v.ungated]).toEqual([true, true]);
  });

  // A `__pycache__` the gate itself wrote is "uncommitted" to the check that reads the tree next (measured: Homebrew's
  // python 3.14 under pytest 9.1 left two .pyc files in a fresh repo; Apple's python keeps its own elsewhere).
  it('runs every check with Python’s bytecode kept out of the checkout', async () => {
    expect((await gatedBy([{ name: 'env', run: 'test "$PYTHONDONTWRITEBYTECODE" = 1' }])).passed).toBe(true);
  });

  // Row 41: a verdict's evidence read `No entry for terminal type "xterm-ghostty"` — pytest's stderr under the TERM of
  // the terminal that started the daemon, whose terminfo the check never had. A check runs with no terminal.
  it('runs every check with no terminal, whatever terminal started the daemon', async () => {
    vi.stubEnv('TERM', 'xterm-ghostty');
    try {
      expect((await gatedBy([{ name: 'env', run: 'test "$TERM" = dumb && test "$NO_COLOR" = 1' }])).passed).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('a goal’s later part, where the goal forked from a project with no checks', () => {
  it('counts as its own only the checks the part itself added, never those an earlier part brought', async () => {
    const { dir } = await committedRepo({ 'README.md': 'shop\n' });
    const fork = headSha(dir);
    await commitFiles(dir, { '.briefy.json': JSON.stringify({ checks: [{ name: 'earlier', run: 'false' }] }) }, 'part 1 brings a red check');
    const partBase = headSha(dir);
    await commitFiles(dir, { '.briefy.json': JSON.stringify({ checks: [{ name: 'earlier', run: 'false' }, { name: 'mine', run: 'true' }] }), 'sum.js': 'export const sum = (a, b) => a + b;\n' }, 'part 2 adds its own');
    const gate = await gateOf(dir, partBase, fork);
    expect([gate.declared, gate.added.map((c) => c.name)]).toEqual([[], ['mine']]);
  });
});

describe('the gate is the repo’s, never the spec’s', () => {
  // The verifier is never handed the brief: what runs is the contract's, on the branch as committed.
  it('judges by the contract alone: no accept: row, and none for what a worker graded itself', async () => {
    const { dir, base } = await committedRepo();
    const graded = { ...report(['feature.txt']), done_when: [{ criterion: 'the endpoint returns 200', met: true, evidence: 'I checked' }] };
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: graded });
    expect(v.checks.map((c) => c.name)).toEqual(['committed', 'summary', 'checks', 'test files']);
    expect(v.passed).toBe(true);
  });

  it('lets code that no declared check proves land ungated at once, and sends nothing back for a check', async () => {
    const { dir } = await committedRepo({ 'README.md': 'sum\n' });
    const base = headSha(dir);
    await commitFiles(dir, { 'sum.js': 'export const sum = (a, b) => a + b;\n' }, 'add sum');
    const first = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['sum.js']) });
    expect([first.passed, first.ungated, first.checks.some((c) => c.name === PROJECT_CHECK), first.checks.some((c) => c.once === true)]).toEqual([true, true, false, false]);
    // The contract row is what says it: no check gated this work.
    expect(first.checks.find((c) => c.name === 'checks')?.evidence.startsWith('ungated')).toBe(true);
    // A declared check that does not reach the change proves nothing of it: ungated, and still nothing asked.
    await commitFiles(dir, { '.briefy.json': JSON.stringify({ checks: [{ name: 'docs', run: 'true', covers: ['docs/**'] }] }) }, 'narrow it');
    const narrow = headSha(dir);
    await commitFiles(dir, { 'sum.js': 'export const sum = (a, b) => a + b + 0;\n' }, 'again');
    const unreached = await verifyWorktree({ jail: unjailed(), cwd: dir, base: narrow, mode: 'implement', report: report(['sum.js']) });
    expect([unreached.passed, unreached.ungated, unreached.checks.some((c) => c.name === PROJECT_CHECK)]).toEqual([true, true, false]);
  });

  it('holds a task to its own red check where the project declares checks or the user asked for them, and elsewhere sends it back once', async () => {
    const red = { '.briefy.json': JSON.stringify({ checks: [{ name: 'mine', run: 'false' }] }), 'sum.js': 'export const sum = (a, b) => a + b;\n' };
    const { dir } = await committedRepo({ 'README.md': 'sum\n' });
    const base = headSha(dir);
    await commitFiles(dir, red, 'add sum and a check');
    const own = (v: Verification): Check | undefined => v.checks.find((c) => c.name === 'the task’s own checks');
    // No checks declared, not asked for: back once with its reason, then a note that holds nothing.
    const once = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['.briefy.json', 'sum.js']), sentBack: () => false });
    expect([once.passed, own(once)?.ok, own(once)?.once]).toEqual([false, false, true]);
    const noted = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['.briefy.json', 'sum.js']), sentBack: (name) => name === 'the task’s own checks' });
    expect([noted.passed, own(noted)?.ok, own(noted)?.warning]).toEqual([true, true, true]);
    // A `/checks` task: proving its checks is its job, so a red one refuses it, heard before or not.
    const asked = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['.briefy.json', 'sum.js']), asked: true, sentBack: () => true });
    expect([asked.passed, own(asked)?.ok, own(asked)?.once]).toEqual([false, false, undefined]);
    // A project that declares checks: the task's own red one refuses it, as before.
    const { dir: gated } = await committedRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'ok', run: 'true' }] }) });
    const from = headSha(gated);
    await commitFiles(gated, { '.briefy.json': JSON.stringify({ checks: [{ name: 'ok', run: 'true' }, { name: 'mine', run: 'false' }] }), 'sum.js': red['sum.js'] }, 'add one');
    const held = await verifyWorktree({ jail: unjailed(), cwd: gated, base: from, mode: 'implement', report: report(['.briefy.json', 'sum.js']), sentBack: () => true });
    expect([held.passed, own(held)?.ok]).toEqual([false, false]);
    // Declared, but no declared check covers this change: the project chose a gate, so the red one still refuses.
    const { dir: narrow } = await committedRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'docs', run: 'true', covers: ['docs/**'] }] }) });
    const at = headSha(narrow);
    await commitFiles(narrow, { '.briefy.json': JSON.stringify({ checks: [{ name: 'docs', run: 'true', covers: ['docs/**'] }, { name: 'mine', run: 'false' }] }), 'sum.js': red['sum.js'] }, 'add one');
    const uncovered = await verifyWorktree({ jail: unjailed(), cwd: narrow, base: at, mode: 'implement', report: report(['.briefy.json', 'sum.js']), sentBack: () => true });
    expect([uncovered.passed, own(uncovered)?.ok, own(uncovered)?.once]).toEqual([false, false, undefined]);
    // A check that keeps files builds the work (a film): red, it holds the task in a project with no checks, heard before
    // or not; a red test beside it is still sent back only once, decided per check.
    const render = { name: 'render', run: 'false', keeps: ['out/final.mp4'] };
    const { dir: film } = await committedRepo({ 'README.md': 'film\n' });
    const start = headSha(film);
    await commitFiles(film, { '.briefy.json': JSON.stringify({ checks: [render, { name: 'mine', run: 'false' }] }), 'film.js': 'export const film = 1;\n' }, 'add a film');
    const rows = (v: Verification): readonly (readonly [boolean, boolean, boolean])[] => v.checks.filter((c) => c.name === 'the task’s own checks').map((c) => [c.ok, c.once === true, c.warning === true]);
    const first = await verifyWorktree({ jail: unjailed(), cwd: film, base: start, mode: 'implement', report: report(['.briefy.json', 'film.js']), sentBack: () => false });
    expect([first.passed, rows(first)]).toEqual([false, [[false, false, false], [false, true, false]]]);
    const again = await verifyWorktree({ jail: unjailed(), cwd: film, base: start, mode: 'implement', report: report(['.briefy.json', 'film.js']), sentBack: () => true });
    expect([again.passed, rows(again)]).toEqual([false, [[false, false, false], [true, false, true]]]);
  });

  it('says a deleted test file on the verdict, and never refuses the work for it', async () => {
    const { dir } = await committedRepo({ 'sum.test.js': "it('adds', () => {});\n", 'two.test.js': "it('doubles', () => {});\n", 'kept.test.js': "it('holds', () => {});\n" });
    const base = headSha(dir);
    gitSync(dir, ['rm', '-q', 'sum.test.js']);
    // Renamed to a name no runner finds, and one case skipped in place: both are said, from git's own facts.
    gitSync(dir, ['mv', 'two.test.js', 'two.js.bak']);
    writeFileSync(join(dir, 'kept.test.js'), "it.skip('holds', () => {});\n");
    commitAll(dir, 'drop it');
    // The repo declares no check: the worker already heard that, so nothing proving its change is a note too.
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['sum.test.js', 'two.js.bak', 'kept.test.js']), sentBack: () => true });
    expect(v.passed).toBe(true);
    expect(v.checks.find((c) => c.name === 'test files')).toEqual({ name: 'test files', ok: true, warning: true, evidence: 'warning: sum.test.js deleted · two.test.js deleted · kept.test.js -1 +1 — read why before you merge' });
  });

  it('never calls a test file that only gained lines cut, and still says it changed', async () => {
    const { dir } = await committedRepo({ 'sum.test.js': "it('adds', () => {});\n" }), base = headSha(dir);
    await commitFiles(dir, { 'sum.test.js': "it('adds', () => {});\nit('adds twice', () => {});\n" }, 'one more case');
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['sum.test.js']), sentBack: () => true });
    expect(v.checks.filter((c) => c.warning === true && c.evidence.includes('sum.test.js')).map((c) => [c.name, c.evidence])).toEqual([['test files', 'warning: sum.test.js -0 +1 — read why before you merge']]);
  });
});

describe('a run task', () => {
  it('verifies as it always did, and carries the browser\'s checks when it was asked for a test in the paired Chrome (T5, D9)', async () => {
    const { dir, base } = await committedRepo();
    const plain = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'run', report: report([]) });
    expect(plain).toEqual({ passed: true, checks: [] });
    const browsed = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'run', report: report([]), browse: () => Promise.resolve([{ name: 'browser: the login works', ok: true, warning: true, evidence: 'warning: the password field is missing' }]) });
    expect(browsed).toEqual({ passed: true, checks: [{ name: 'browser: the login works', ok: true, warning: true, evidence: 'warning: the password field is missing' }] });
    // Not for an investigate task, whose browse is nobody's.
    const looked = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'investigate', report: report([]), browse: () => Promise.resolve([{ name: 'x', ok: false, evidence: 'y' }]) });
    expect(looked).toEqual({ passed: true, checks: [] });
  });
});

// §1.51: "what did this task change" is asked of the task's checkout, whose `.git` the worker can point at a repo of
// its own — and then the answer was that repo's history, read by the daemon as the user.
describe('what a checkout changed', () => {
  it('is read through Briefy’s own git dir, never through a .git the worker pointed elsewhere', async () => {
    const { w, fired } = await bentCheckout();
    expect(await changedIn(w.path, 'HEAD~1..HEAD')).toBeNull();
    expect(fired()).toBe(false);
  });

  it('names only the task’s own changes when it merges main, and keeps the full diff when the goal lands it', async () => {
    const { repo } = await branchedRepo({
      files: { 'shared.txt': 'base\n', 'same.txt': 'A\n', 'removed.test.ts': "it('keeps the work', () => work());\n" },
      branch: 'goal', then: { 'goal.txt': 'the goal\n' },
    });
    const w = await createWorktree(repo, 'feat/merge-main', NO_RULES, { from: 'goal', detach: true });
    if (!w.ok) throw w.error;
    gitSync(w.value.path, ['rm', 'removed.test.ts']);
    await commitFiles(w.value.path, { 'task.txt': 'the task\n', 'shared.txt': 'the task side\n', 'same.txt': 'B\n' }, 'the task');
    const range = `${w.value.base}..HEAD`;
    expect(await changedIn(w.value.path, range)).toEqual(['removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);

    // A clean landing differs from only its first parent: combined history alone names none of this work.
    const goal = await createWorktree(repo, 'feat/landed', NO_RULES, { from: 'goal', detach: true });
    if (!goal.ok) throw goal.error;
    gitSync(goal.value.path, ['merge', '--no-ff', '--no-edit', headSha(w.value.path)]);
    expect(await changedIn(goal.value.path, `${goal.value.base}..HEAD`)).toEqual(['removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);
    const v = await verifyWorktree({
      jail: unjailed(), cwd: goal.value.path, base: goal.value.base, mode: 'implement', full: true,
      report: report(['removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']), sentBack: () => true,
    });
    expect(v.checks.find((c) => c.name === 'summary')).toEqual({ name: 'summary', ok: true, evidence: '4 changed paths all reported' });
    expect(v.passed).toBe(true);
    expect(v.checks.find((c) => c.name === 'test files')?.evidence).toContain('removed.test.ts deleted');

    // Main independently makes the same edit; it still belongs to the task's earlier commit.
    await commitFiles(repo, { 'main.txt': 'only main\n', 'after.txt': 'from main\n', 'shared.txt': 'the main side\n', 'same.txt': 'B\n' }, 'main moves on');
    expect(() => gitSync(w.value.path, ['merge', '--no-edit', 'main'])).toThrow();
    await commitFiles(w.value.path, { 'shared.txt': 'both sides resolved\n' }, 'resolve both sides');
    expect(await changedIn(w.value.path, range)).toEqual(['removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);
    await commitFiles(w.value.path, { 'after.txt': 'the task edits it after the merge\n' }, 'work after the merge');
    expect(await changedIn(w.value.path, range)).toEqual(['after.txt', 'removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);

    // A branch lookup that succeeds but cannot supply a merge base also leaves every net change visible.
    const mainTip = headSha(repo);
    gitSync(repo, ['update-ref', '-d', 'refs/heads/main']);
    expect(await changedIn(w.value.path, range)).toEqual(['after.txt', 'main.txt', 'removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);
    gitSync(repo, ['update-ref', 'refs/heads/main', mainTip]);
    // No shared branch can be read from a detached canonical checkout: fall back to the net diff.
    gitSync(repo, ['checkout', '--quiet', '--detach']);
    expect(await changedIn(w.value.path, range)).toEqual(['after.txt', 'main.txt', 'removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);
    gitSync(repo, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    gitSync(repo, ['merge', '--no-ff', '--no-edit', headSha(w.value.path)]);
    // Once landed on main, the complete range belongs to main, even when its base predates the merge.
    expect(await changedIn(w.value.path, range)).toEqual(['after.txt', 'main.txt', 'removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);
    expect(await changedIn(repo, range)).toEqual(['after.txt', 'main.txt', 'removed.test.ts', 'same.txt', 'shared.txt', 'task.txt']);
  });

  // Row 52: a repo that keeps its own AGENTS.md keeps it in the checkout, Briefy's rules in a block beside the repo's
  // text that git is told to leave alone. Nothing of that block is the worker's, and an edit the task asked for in the
  // repo's text is the worker's like any other — it used to be hidden from this list along with Briefy's copy.
  it('names an edit the branch made to the repo’s own AGENTS.md, and nothing of Briefy’s', async () => {
    const repo = await tempRepo();
    await writeFile(join(repo, 'AGENTS.md'), '# the repo’s own notes\n');
    commitAll(repo, 'the repo keeps its agent notes');
    const w = await createWorktree(repo, 'feat/notes', { ...NO_RULES, rules: '- a compiled rule' }, { detach: true });
    if (!w.ok) throw w.error;
    await writeFile(join(w.value.path, 'work.txt'), 'the task\n');
    gitSync(w.value.path, ['add', '-A']);
    gitSync(w.value.path, ['commit', '-qm', 'the work']);
    const verified = await verifyWorktree({ jail: unjailed(), cwd: w.value.path, repo, base: w.value.base, mode: 'implement', report: report(['work.txt']) });
    expect(verified.checks.find((c) => c.name === 'committed')).toMatchObject({ ok: true });
    expect(await changedIn(w.value.path, `${w.value.base}..HEAD`)).toEqual(['work.txt']);
    const file = join(w.value.path, 'AGENTS.md');
    expect(await readFile(file, 'utf8')).toContain('# the repo’s own notes');
    await writeFile(file, (await readFile(file, 'utf8')).replace('# the repo’s own notes\n', '# the repo’s own notes\nrun the tests first\n'));
    expect((await uncommittedWork(w.value.path)).ok).toBe(true);
    gitSync(w.value.path, ['commit', '-qm', 'the notes say to run the tests first']);
    expect(await changedIn(w.value.path, `${w.value.base}..HEAD`)).toEqual(['AGENTS.md', 'work.txt']);
  });
});

/** The work committed on `dir` and reported whole, then `use` given one verify round of it, with a fresh receipt store. */
const withReceipts = async (dir: string, work: Readonly<Record<string, string>>, use: (round: () => Promise<Verification>) => Promise<void>): Promise<void> => {
  const base = headSha(dir);
  await commitFiles(dir, work, 'the work');
  useReceipts(freshStore());
  try {
    await use(() => verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(Object.keys(work)) }));
  } finally {
    useReceipts();
  }
};

// 2026-10-14: at load 64 to 85 the whole-repo checks hit their caps and refused #188 and #190, whose own tests, lint and
// types passed in 15 s and 41 s. A task runs each check's scoped form on what it changed; the merge gate, the full form.
describe('a check’s scoped form, and a check killed at its cap', () => {
  const declared = [{ name: 'lint', run: 'echo full', scoped: 'echo scoped {files}', of: ['.ts'] }];
  /** The work, `files` committed on a base that declares `checks`, verified as a task or as the merge gate. */
  const verified = async (files: Readonly<Record<string, string>>, full?: true, checks: readonly DeclaredCheck[] = declared, verify = verifyWorktree): Promise<Verification> => {
    const dir = await fixtureRepo({ [DECLARATION]: declarationText(checks) }, 'declared');
    const base = headSha(dir);
    await commitFiles(dir, files, 'the work');
    return verify({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(Object.keys(files)), ...(full === undefined ? {} : { full }) });
  };
  const lintOf = (v: Verification): Check | undefined => v.checks.find((c) => c.name === 'lint');

  it('runs the scoped form on the task’s changed files, and the merge gate the full form', async () => {
    const task = await verified({ 'src/a.ts': 'x', 'notes.md': 'y' });
    expect(lintOf(task)).toMatchObject({ ok: true, scoped: true });
    expect(lintOf(task)?.evidence).toBe('scoped src/a.ts\n· scoped to 1 changed file');
    const gate = await verified({ 'src/a.ts': 'x' }, true);
    expect(lintOf(gate)?.evidence.trim()).toBe('full');
    expect(lintOf(gate)?.scoped).toBeUndefined();
  });

  it('runs a check that passed on this exact committed tree once: the next round reuses its pass', async () => {
    const runs = join(await tempDir(), 'runs');
    const dir = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'lint', run: `echo ran >> '${runs}'` }]) }, 'declared');
    await withReceipts(dir, { 'src/a.ts': 'x' }, async (round) => {
      expect(lintOf(await round())?.reused).toBeUndefined();
      const again = await round();
      expect([again.passed, lintOf(again)?.ok, lintOf(again)?.reused]).toEqual([true, true, true]);
      expect(await readFile(runs, 'utf8')).toBe('ran\n');
    });
  });

  it('records a whole checked tree under its landing contract, never a scoped or skipped baseline, and the merge checks it once itself', async () => {
    const log = join(await tempDir(), 'runs');
    const append = (text: string): string => `echo '${text}' >> '${log}'`;
    const checks = [
      { name: 'types', run: `${append('whole:types')}; ! grep -q red src/a.ts`, covers: ['src/**'] },
      { name: 'docs', run: append('whole:docs'), scoped: `${append('scoped:docs')}; : {files}`, covers: ['docs/**'] },
    ];
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText(checks), 'src/a.ts': 'green', 'docs/note.md': 'before' }, 'contract');
    const checksRef = headSha(cwd);
    const jail = { ...unjailed(), forChecks: () => ({ ...unjailed(), net: 'local' as const }) };
    const where = { cwd, boundary: jail.forChecks(), tidy: () => clean(cwd, undefined), checks: (await declaredChecks(cwd, checksRef)).checks };
    const runs = (): Promise<string> => readFile(log, 'utf8');
    vi.stubEnv('BRIEFY_JAIL', 'off');
    useReceipts(freshStore());
    try {
      await commitFiles(cwd, { 'src/a.ts': 'still green' }, 'task work');
      const verified = await verifyWorktree({ cwd, base: checksRef, checksRef, jail, mode: 'implement', full: true, report: report(['src/a.ts']) });
      expect(verified.passed).toBe(true);
      expect((await greenGateAt({ ...where, head: headSha(cwd) }))?.proof).toMatchObject({ kind: 'checked', checks: [{ name: 'types', scoped: false, ungated: false }, { name: 'docs', scoped: false, ungated: false }] });
      gitSync(cwd, ['commit', '-qm', 'same tree merge', '--allow-empty']);
      // The task's own pass does not stand for the merge's check; the merge's own does.
      const merged = async (): Promise<readonly unknown[]> => (await ranIn(git, cwd, { sha: headSha(cwd), from: headSha(cwd), checks: where.checks })).map((c) => [c.ok, c.reused === true]);
      expect([await merged(), await runs()]).toEqual([[[true, false], [true, false]], 'whole:types\nwhole:docs\nwhole:types\nwhole:docs\n']);
      expect([await merged(), await runs()]).toEqual([[[true, true], [true, true]], 'whole:types\nwhole:docs\nwhole:types\nwhole:docs\n']);

      // The base is already red in types. A docs-only task passes its scoped gate, but cannot vouch for types.
      await commitFiles(cwd, { 'src/a.ts': 'red' }, 'red target');
      const base = headSha(cwd);
      await commitFiles(cwd, { 'docs/note.md': 'task docs' }, 'docs work');
      const scoped = await verifyWorktree({ cwd, base, checksRef, jail, mode: 'implement', report: report(['docs/note.md']) });
      expect(scoped.passed).toBe(true);
      expect(scoped.checks.find((c) => c.name === 'types')).toMatchObject({ ok: true, ungated: true });
      expect(scoped.checks.find((c) => c.name === 'docs')).toMatchObject({ ok: true, scoped: true });
      expect(await greenGateAt({ ...where, head: headSha(cwd) })).toBeNull();
      expect((await ranIn(git, cwd, { sha: headSha(cwd), from: headSha(cwd), checks: where.checks })).map((c) => [c.name, c.ok])).toEqual([['types', false], ['docs', true]]);
      expect(await runs()).toBe('whole:types\nwhole:docs\nwhole:types\nwhole:docs\nscoped:docs\nwhole:types\nwhole:docs\nwhole:types\n');
    } finally {
      useReceipts();
      vi.unstubAllEnvs();
    }
  });

  it('runs nothing where no changed file fits the scoped form, and vouches for nothing', async () => {
    const v = await verified({ 'notes.md': 'y' });
    expect(lintOf(v)).toEqual({ name: 'lint', ok: true, ungated: true, declared: true, evidence: 'not applicable — no changed .ts file to check; the merge gate runs `echo full`', execution: { ran: [], setupFailed: [], leftOut: [] } });
  });

  it('runs a {tests} form on the changed source’s own test, and the check whole where none is beside it', async () => {
    const test = { name: 'test', run: 'echo full', scoped: 'echo ran {tests}', of: ['.ts'] };
    const dir = await fixtureRepo({ [DECLARATION]: declarationText([test]), 'src/a.ts': 'a', 'src/a.test.ts': 't' }, 'tests');
    const base = headSha(dir);
    await commitFiles(dir, { 'src/a.ts': 'a2' }, 'the work');
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['src/a.ts']) });
    expect(v.checks.find((c) => c.name === 'test')).toMatchObject({ ok: true, scoped: true, evidence: 'ran src/a.test.ts\n· scoped to 1 changed file' });
    const alone = await verified({ 'src/b.ts': 'b' }, undefined, [test]);
    expect(alone.checks.find((c) => c.name === 'test')?.evidence).toBe('full');
  });

  it.each([
    { why: 'each source has a test beside it', work: { 'src/a.ts': 'a2', 'src/b.ts': 'b2' }, ran: 'ran src/a.test.ts src/b.test.ts' },
    { why: 'a test alone was deleted beside the change', work: { 'src/a.ts': 'a2' }, gone: 'src/b.test.ts', ran: 'ran src/a.test.ts' },
    { why: 'the untested source is one the check does not cover', work: { 'src/a.ts': 'a2', 'docs/x.ts': 'x' }, ran: 'ran src/a.test.ts' },
    { why: 'one source has none', work: { 'src/a.ts': 'a2', 'src/c.ts': 'c' }, ran: 'full' },
    { why: 'one source was deleted', work: { 'src/a.ts': 'a2' }, gone: 'src/b.ts', ran: 'full' },
    { why: 'one source has none and a wider pass takes it', work: { 'src/a.ts': 'a2', 'src/c.ts': 'c' }, wider: 'echo related {files}', ran: 'ran src/a.test.ts', related: true },
    { why: 'one source has none and a selection owns the files', work: { 'src/a.ts': 'a2', 'src/c.ts': 'c' }, select: `echo '["src/b.test.ts"]' # {files}`, ran: 'ran src/b.test.ts' },
  ])('runs a {tests} form only where it answers for every covered source: $why', async ({ work, gone, wider, select, ran, related }) => {
    const test: DeclaredCheck = { name: 'test', run: 'echo full', scoped: 'echo ran {tests}', of: ['.ts'], covers: ['src/**'], ...(wider === undefined ? {} : { wider }), ...(select === undefined ? {} : { select }) };
    const dir = await fixtureRepo({ [DECLARATION]: declarationText([test]), 'src/a.ts': 'a', 'src/a.test.ts': 't', 'src/b.ts': 'b', 'src/b.test.ts': 't' }, 'mixed');
    const base = headSha(dir);
    if (gone !== undefined) gitSync(dir, ['rm', '-q', gone]);
    await commitFiles(dir, work, 'the work');
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(Object.keys(work)) });
    const lines = v.checks.find((c) => c.name === 'test')?.evidence.split('\n') ?? [];
    expect([lines[0], lines.some((line) => line.startsWith('· related: passed'))]).toEqual([ran, related === true]);
  });

  /** What vitest 4.1 prints, and exits with, when its filters match no test file (measured on this repo, 2026-10-14). */
  const NO_FILES = "printf ' RUN  v4.1.11 /r\\n\\n'; printf 'No test files found, exiting with code 1\\n\\nfilter: src/x.test.ts\\ninclude: src/**/*.test.{ts,tsx}\\nexclude:  **/node_modules/**\\n' >&2; exit 1";

  it('takes vitest’s no test files found as ran nothing, never a pass and never the work’s failure', async () => {
    const v = await verified({ 'src/a.ts': 'x' }, undefined, [{ name: 'test', run: 'true', scoped: `${NO_FILES} # {files}` }]);
    expect(ranNothing(v, 'test')).toEqual([true, true, true]);
  });

  it.each([
    ['an exit its line does not give', NO_FILES.replace('exit 1', 'exit 2')],
    ['a line that is not vitest’s own', NO_FILES.replace('; exit 1', "; echo 'FAIL src/a.test.ts'; exit 1")],
  ])('fails on vitest’s word with %s', async (_what, run) => {
    const v = await verified({ 'src/a.ts': 'x' }, undefined, [{ name: 'test', run: 'true', scoped: `${run} # {files}` }]);
    expect(v.checks.find((c) => c.name === 'test')?.ok).toBe(false);
  });

  // 2026-10-14: #195 broke parking.test.ts by changing a worker and legs.ts; only `vitest related` follows the
  // imports to it. The wider form runs after the scoped one held, in the rest of the check's time.
  const both = { name: 'test', run: 'echo full', scoped: 'echo first {files}', wider: 'echo related {files}', of: ['.ts'] };
  const testOf = (v: Verification): Check | undefined => v.checks.find((c) => c.name === 'test');

  it('runs the wider form after the scoped one, and says both', async () => {
    const v = await verified({ 'src/a.ts': 'x' }, undefined, [both]);
    expect(testOf(v)).toMatchObject({ ok: true, scoped: true, evidence: 'first src/a.ts\n· scoped to 1 changed file\n· related: passed on 1 changed file' });
  });

  it('refuses where the wider form fails for real', async () => {
    const v = await verified({ 'src/a.ts': 'x' }, undefined, [{ ...both, wider: 'echo FAIL {files}; exit 1' }]);
    const test = testOf(v);
    expect([v.passed, v.timedOut, test && statusOf(test)]).toEqual([false, undefined, 'failed']);
  });

  it('holds where the wider form ran nothing, and runs it alone where the scoped form had nothing to run', async () => {
    const v = await verified({ 'src/a.ts': 'x' }, undefined, [{ ...both, wider: `${NO_FILES} # {files}` }]);
    expect(testOf(v)).toMatchObject({ ok: true, evidence: 'first src/a.ts\n· scoped to 1 changed file\n· related: ran nothing' });
    const alone = await verified({ 'src/a.ts': 'x' }, undefined, [{ ...both, scoped: 'echo first {tests}' }]);
    expect(testOf(alone)).toMatchObject({ ok: true, scoped: true, evidence: 'related src/a.ts\n· scoped to 1 changed file' });
  });

  it('the merge gate runs neither the scoped nor the wider form', async () => {
    const v = await verified({ 'src/a.ts': 'x' }, true, [both]);
    expect(testOf(v)?.evidence.trim()).toBe('full');
  });

  it('a real failure still refuses, and is no timeout', async () => {
    const v = await verified({ 'src/a.ts': 'x' }, undefined, [{ name: 'lint', run: 'true', scoped: 'exit 1 {files}' }]);
    const lint = lintOf(v);
    expect([v.passed, v.timedOut, lint && statusOf(lint)]).toEqual([false, undefined, 'failed']);
  });

  it('a check killed at its cap is timed out, not failed, in those words', async () => {
    const killed = await command('.', 'slow', { file: '/bin/sh', args: ['-c', 'sleep 5'] }, { ms: 100 });
    expect([killed.ok, killed.timedOut, statusOf(killed)]).toEqual([false, true, 'timed out']);
    expect(saidTimedOut(killed).evidence.startsWith('timed out, not failed — ')).toBe(true);
    expect(saidTimedOut({ name: 'x', ok: false, evidence: 'FAIL' }).evidence).toBe('FAIL');
  });

  // A key of a run cut short would match another run cut at the same place whatever followed.
  it('keys a red run captured whole, and no run cut short', async () => {
    const red = (said: string): Promise<Check> => command('.', 'test', { file: '/bin/sh', args: ['-c', `${said}; exit 1`] });
    const [one, again, other] = await Promise.all([red('echo 1 failed in 0.4s'), red('echo 1 failed in 2.9s'), red('echo 2 failed in 0.4s')]);
    expect([one.digest === again.digest, one.digest === other.digest, one.digest?.length]).toEqual([true, false, 64]);
    expect((await command('.', 'slow', { file: '/bin/sh', args: ['-c', 'echo 1 failed; sleep 5'] }, { ms: 100 })).digest).toBeUndefined();
  });

  it('keys each failed case by the block printed under it, read from all it printed', async () => {
    const keyOf = async (assertion: string, of: string): Promise<string | undefined> => new Map((await command('.', 'test', { file: '/bin/sh', args: ['-c', String.raw`printf ' FAIL  a.test.ts > adds\n${assertion}\n⎯⎯⎯⎯[${of}]⎯\n'; i=0; while [ $i -lt 400 ]; do echo "    at frame $i of a long stack"; i=$((i+1)); done; exit 1`] }, { ms: 60_000 })).caseKeys).get('a.test.ts > adds');
    const [first, counted, other] = await Promise.all([keyOf('AssertionError: expected 12 to be 0', '1/2'), keyOf('AssertionError: expected 12 to be 0', '1/3'), keyOf('AssertionError: expected 1 to be 0', '1/2')]);
    expect([first !== undefined, first === counted, first === other]).toEqual([true, true, false]);
  });

  it('keeps every failed case by name, though its evidence is the tail alone', async () => {
    const said = String.raw`printf 'test at sum.test.mjs:1:65
✖ sum (1.4ms)
'; i=0; while [ $i -lt 400 ]; do echo "    at frame $i of a long stack"; i=$((i+1)); done; exit 1`;
    const red = await command('.', 'test', { file: '/bin/sh', args: ['-c', said] }, { ms: 60_000 });
    expect(red.evidence).not.toContain('test at sum.test.mjs');
    expect(red.failedCases).toEqual(['sum.test.mjs > sum']);
  });

  // A line kept from its end says its start was cut, so the ending never calls it the whole line (`recourse.ts saidLast`).
  it('keeps the end of one line over the budget, opened with the cut’s mark', async () => {
    const red = await command('.', 'bundle', { file: '/bin/sh', args: ['-c', `printf '%s%s\\n' ${'a'.repeat(1400)} ${'b'.repeat(600)}; exit 1`] }, { ms: 60_000 });
    expect([red.evidence.includes(`${CUT_BEFORE}${'b'.repeat(599)}`), red.evidence.includes('a')]).toEqual([true, false]);
  });

  it('says what failed first where the tool paints its words', async () => {
    const painted = String.raw`printf '\033[90mClone found (typescript):\033[39m\n - \033[32msrc/a.ts\033[39m [1:1 - 4:2]\n   src/b.ts [5:1 - 8:2]\n'; printf '\033[90m├────┤\033[39m\nERROR: too many duplicates\n' >&2; exit 1`;
    const { evidence } = await command('.', 'dup', { file: '/bin/sh', args: ['-c', painted] }, { ms: 60_000 });
    expect(evidence).not.toContain('\u001b');
    expect(evidence.split('\n')[0]).toBe('Clone found (typescript): - src/a.ts [1:1 - 4:2] src/b.ts [5:1 - 8:2]');
  });

  it('keeps a green run’s test count where the runner prints it on stderr, as bun does', async () => {
    const bun = String.raw`printf 'bun test v1.4.2\nbriefy-test-ran a.test.ts\n'; printf '\n 1 pass\n 0 fail\nRan 1 test across 1 file.\n' >&2`;
    const green = await command('.', 'test', { file: '/bin/sh', args: ['-c', bun] }, { ms: 60_000 });
    expect([green.ok, green.execution?.ran]).toEqual([true, ['a.test.ts']]);
    expect(green.evidence).toContain(' 1 pass');
    // A runner that counts on stdout keeps stdout alone: its stderr noise stays out of the evidence.
    const vitest = await command('.', 'test', { file: '/bin/sh', args: ['-c', String.raw`printf ' Test Files  1 passed (1)\n      Tests  2 passed (2)\n'; printf 'a warning\n' >&2`] }, { ms: 60_000 });
    expect([vitest.ok, vitest.evidence.includes('2 passed'), vitest.evidence.includes('a warning')]).toEqual([true, true, false]);
  });

  // Task #2859 (2026-10-29): vitest printed its Startup Error banner and `reviveInvokeError`, then sat silent until the
  // 5-minute cap killed it. vitest's own shape (4.1 `cac.*.js start`): banner, error, two blank lines, then exit.
  it('a check that prints vitest’s Startup Error ends there, red with that error, and is never a cap kill', async () => {
    const banner = String.raw`printf '\n⎯⎯⎯⎯⎯⎯⎯ Startup Error ⎯⎯⎯⎯⎯⎯⎯\nError: [vitest-pool]: Worker exited unexpectedly\n    at reviveInvokeError (node_modules/vitest/dist/chunks/pool.js:1:1)\n\n\n\n' >&2; sleep 30`;
    const red = await command('.', 'test', { file: '/bin/sh', args: ['-c', banner] }, { ms: 60_000 });
    expect([red.ok, red.timedOut, statusOf(red)]).toEqual([false, undefined, 'failed']);
    expect(red.evidence).toContain('Error: [vitest-pool]: Worker exited unexpectedly');
    expect(red.evidence).toContain('at reviveInvokeError');
    // A test merely named so is no banner: its run is waited on as before.
    const named = await command('.', 'test', { file: '/bin/sh', args: ['-c', String.raw`printf ' ✓ a.test.ts > Startup Error handling\n\n\n\n'; exit 3`] }, { ms: 60_000 });
    expect([named.ok, named.timedOut, named.evidence.includes('could not start')]).toEqual([false, undefined, false]);
  });

  // execFile made no process group: the cap killed sh alone, and the runner under it lived on and held the pipes, so
  // the check settled only when the runner ended by itself. A process group is the machine's: none is made in a jail.
  onHost('a check killed at its cap leaves no runner under sh alive', async () => {
    const cwd = await tempRepo();
    const killed = await command(cwd, 'slow', { file: '/bin/sh', args: ['-c', 'sleep 30 & echo $! > runner.pid; wait'] }, { ms: 300 });
    const runner = Number(await readFile(join(cwd, 'runner.pid'), 'utf8'));
    expect([killed.timedOut, runner > 0, ended(runner)]).toEqual([true, true, true]);
    await rm(cwd, { recursive: true, force: true });
  });

  it('a verdict refused by full forms timed out after a scoped check passed says so, and is marked for the user’s card; a scoped pass timed out refuses', async () => {
    const capped = await cappedAt(300);
    const passing = { name: 'test', run: 'true', scoped: 'echo ok {files}' };
    try {
      const v = await verified({ 'src/a.ts': 'x' }, undefined, [passing, { name: 'lint', run: 'sleep 5' }], capped.verifyWorktree);
      expect([v.passed, v.timedOut]).toEqual([false, true]);
      expect(lintOf(v)?.evidence.startsWith('timed out, not failed — ')).toBe(true);
      // Lint's own scoped pass timed out: the test that passed never stands for it, so it is no hold for the card.
      const slow = { name: 'lint', run: 'true', scoped: 'sleep 5 # {files}' };
      const unproved = await verified({ 'src/a.ts': 'x' }, undefined, [passing, slow], capped.verifyWorktree);
      expect([unproved.passed, unproved.timedOut, lintOf(unproved)?.scoped]).toEqual([false, undefined, true]);
      // The only scoped check timed out: nothing proved the work.
      const alone = await verified({ 'src/a.ts': 'x' }, undefined, [slow], capped.verifyWorktree);
      const lint = lintOf(alone);
      expect([alone.passed, alone.timedOut, lint && statusOf(lint)]).toEqual([false, undefined, 'timed out']);
    } finally {
      uncapped();
    }
  });

  it('a check killed at its cap after it named a failing file failed; its full form stays the card’s, and a cut wider pass a warning that names it', async () => {
    const capped = await cappedAt(1500);
    const cutRed = "echo ' FAIL  src/a.test.ts > adds'; sleep 5";
    try {
      const lint = { name: 'lint', run: 'true', scoped: 'echo ok {files}' };
      const full = await verified({ 'src/a.ts': 'x' }, undefined, [lint, { name: 'test', run: cutRed }], capped.verifyWorktree);
      const cut = testOf(full);
      expect([full.passed, full.timedOut, timedOutOnly(full.checks), cut && statusOf(cut)]).toEqual([false, true, false, 'failed']);
      expect(cut).toMatchObject({ ok: false, timedOut: true, failing: ['src/a.test.ts'] });
      const wide = testOf(await verified({ 'src/a.ts': 'x' }, undefined, [lint, { ...both, wider: `${cutRed} # {files}` }], capped.verifyWorktree));
      expect([wide?.ok, wide?.warning]).toEqual([true, true]);
      expect(wide?.evidence).toContain('it named src/a.test.ts as failing, and not all of it ran');
    } finally {
      uncapped();
    }
  });

  it('a wider pass cut at the cap after the scoped one held is timed out, not failed, and never refuses', async () => {
    const capped = await cappedAt(1500);
    try {
      const v = await verified({ 'src/a.ts': 'x' }, undefined, [{ ...both, wider: 'sleep 5 # {files}' }], capped.verifyWorktree);
      const test = testOf(v);
      expect([test?.ok, test?.warning, test && statusOf(test), v.timedOut]).toEqual([true, true, 'passed', undefined]);
      expect(test?.evidence.startsWith('warning: timed out, not failed')).toBe(true);
      expect(v.checks.filter((c) => !c.ok).map((c) => c.name)).not.toContain('test');
    } finally {
      uncapped();
    }
  });
});

// 2026-10-20: #888 changed docs, no path of the code, and still ran typecheck, dup, knip, product and skills; a test file
// the scoped pass and `wider` both picked ran twice, and the steady re-runs and the mutants ran the whole near set again.
// Every command appends its words to a log, so what these cases count is the commands run, never what a check said.
describe('a task runs the checks that cover what it changed, and each test file once', () => {
  // The log is named from beside the fixture repo (`tmpdir()/briefy-*`, where its checks run), apart from the test root.
  const logged = (): Promise<{ readonly log: string; readonly lines: () => Promise<readonly string[]> }> => {
    const name = `ran-${randomUUID()}.log`;
    const at = join(tmpdir(), name);
    return Promise.resolve({ log: `../${name}`, lines: async () => (existsSync(at) ? (await readFile(at, 'utf8')).split('\n').filter((l) => l !== '') : []) });
  };
  const wholeRepo = (log: string): readonly DeclaredCheck[] => [
    { name: 'typecheck', run: `echo typecheck >> ${log}` },
    { name: 'dup', run: `echo dup >> ${log}`, covers: ['src/**'] },
    { name: 'lint', run: `echo lint-full >> ${log}`, scoped: `echo lint {files} >> ${log}`, of: ['.ts'], covers: ['src/**'] },
  ];
  /** A base that declares `checks` and holds `files`, the work `change` makes on it, and the verification of that. */
  const after = async (checks: readonly DeclaredCheck[], files: Readonly<Record<string, string>>, change: (dir: string) => Promise<void>, mustPass?: readonly string[]): Promise<Verification> => {
    const dir = await fixtureRepo({ [DECLARATION]: declarationText(checks), ...files }, 'declared');
    const base = headSha(dir);
    await change(dir);
    return verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report([]), mustPass });
  };
  const named = (v: Verification, name: string): Check | undefined => v.checks.find((c) => c.name === name);

  // Briefy reads no check's name to call it a test check: where the task changed only the checks contract, the
  // harness's own and not the work's, each declared check runs once in full on the tree.
  it('runs each declared check once in full where the task changed only the contract', async () => {
    const { log, lines } = await logged();
    const checks = wholeRepo(log);
    const v = await after(checks, { 'src/a.ts': 'a' }, (dir) => commitFiles(dir, { [DECLARATION]: declarationText([...checks, { name: 'extra', run: 'true' }]) }, 'the contract'));
    expect(await lines()).toEqual(['typecheck', 'dup', 'lint-full']);
    expect(checks.map((c) => named(v, c.name)?.ok)).toEqual([true, true, true]);
  });

  // A worker claimed done at once on a repo whose test fails. A report that claims no change proves nothing by saying so:
  // each declared check runs once on the tree as it stands, and a red one refuses it. A report that names changes the
  // branch does not hold, or a tree that holds some uncommitted, goes back at once with no check run.
  it('runs each check of a report that claims no change once, on its tree: red refuses, a green receipt runs nothing; a claimed change goes back with none run, and a review runs none', async () => {
    const { log, lines } = await logged();
    const checks = [...wholeRepo(log), { name: 'test', run: `echo test >> ${log}; test -f green && echo green` }];
    const emptyCommit = (dir: string): Promise<void> => {
      gitSync(dir, ['commit', '-q', '--allow-empty', '-m', 'done']);
      return Promise.resolve();
    };
    const whole = ['typecheck', 'dup', 'lint-full', 'test'];
    const refusal = (v: Verification): readonly unknown[] => [v.passed, named(v, 'committed')?.empty, named(v, 'test')?.ok];
    expect(refusal(await after(checks, { 'src/a.ts': 'a' }, () => Promise.resolve()))).toEqual([false, true, false]);
    expect(await lines()).toEqual(whole);
    expect(refusal(await after(checks, { 'src/a.ts': 'a' }, emptyCommit))).toEqual([false, true, false]);
    expect(await lines()).toEqual([...whole, ...whole]);
    const dir = await fixtureRepo({ [DECLARATION]: declarationText(checks), green: '' }, 'declared');
    const base = headSha(dir);
    const round = (mode: VerifyInput['mode'], paths: readonly string[] = []): Promise<Verification> => verifyWorktree({ jail: unjailed(), cwd: dir, base, mode, report: report(paths) });
    const atOnce = (v: Verification): readonly unknown[] => [v.passed, v.checks.map((c) => c.name), named(v, 'committed')?.empty];
    expect(atOnce(await round('implement', ['src/a.ts']))).toEqual([false, ['committed'], true]);
    await writeFile(join(dir, 'left.txt'), 'uncommitted');
    expect(atOnce(await round('implement'))).toEqual([false, ['committed'], undefined]);
    await rm(join(dir, 'left.txt'));
    expect(await lines()).toEqual([...whole, ...whole]);
    useReceipts(freshStore());
    try {
      await emptyCommit(dir);
      expect(named(await round('implement'), 'test')?.ok).toBe(true);
      const again = await round('implement');
      expect([again.passed, named(again, 'test')?.ok, named(again, 'test')?.reused]).toEqual([false, true, true]);
      // With no receipt for this tree, a review that ran the test check would log a fourth round.
      useReceipts(freshStore());
      await round('review');
      expect(await lines()).toEqual([...whole, ...whole, ...whole]);
    } finally {
      useReceipts();
    }
  });

  // A Python, Go or Rust test named after a source does not show that no other test reaches it, so the check runs whole.
  it('runs a tests check whole where no test is found beside a changed source, never none', async () => {
    const { log, lines } = await logged();
    const pytest = { name: 'test', run: `echo full >> ${log}`, scoped: `echo {tests} >> ${log}`, of: ['.py'] };
    await after([pytest], { 'calc.py': 'a', 'test_calc.py': 't' }, (dir) => commitFiles(dir, { 'calc.py': 'b' }, 'code'));
    expect(await lines()).toEqual(['full']);
  });

  const polyglot = (log: string): DeclaredCheck => ({ name: 'test', run: `echo full >> ${log}`, scoped: `echo {tests} >> ${log}`, of: ['.py', '.go', '.rs'] });
  const goModule = { 'go.mod': 'module m', 'pkg/a.go': 'package a', 'pkg/a_test.go': 'package a', 'main_test.go': 'package main' };

  it.each([
    { why: 'a pytest file in tests/', base: { 'calc.py': 'a', 'tests/test_calc.py': 't' }, work: { 'tests/test_calc.py': 't2' }, ran: 'tests/test_calc.py' },
    { why: 'a new pytest file beside its source', base: { 'pkg/calc.py': 'a' }, work: { 'pkg/calc_test.py': 't' }, ran: 'pkg/calc_test.py' },
    { why: 'two pytest files, one importing the other', base: { 'test_a.py': 'a' }, work: { 'test_a.py': 'a2', 'test_b.py': 'import test_a' }, ran: 'test_a.py test_b.py' },
    { why: 'a longer name that only begins with the changed one', base: { 'test_a.py': 'a', 'test_a_more.py': 'test_a_more' }, work: { 'test_a.py': 'a2' }, ran: 'test_a.py' },
    { why: 'Go test files, as their packages once each', base: goModule, work: { 'pkg/a_test.go': 'package a // 2', 'pkg/b_test.go': 'package a', 'main_test.go': 'package main // 2' }, ran: '. ./pkg' },
  ])('runs changed test files alone where nothing else can reach them: $why', async ({ base, work, ran }) => {
    const { log, lines } = await logged();
    const v = await after([polyglot(log)], base, (dir) => commitFiles(dir, work, 'the work'));
    expect(await lines()).toEqual([ran]);
    expect(named(v, 'test')).toMatchObject({ ok: true, scoped: true });
  });

  it.each([
    { why: 'a source changed with its test', base: { 'calc.py': 'a' }, work: { 'calc.py': 'b', 'test_calc.py': 't' } },
    { why: 'a config changed with a test', base: { 'test_calc.py': 't' }, work: { 'test_calc.py': 't2', 'pytest.ini': '[pytest]' } },
    { why: 'a shared conftest', base: { 'test_calc.py': 't' }, work: { 'conftest.py': 'x' } },
    { why: 'another file imports the test', base: { 'test_base.py': 'b', 'test_calc.py': 'from test_base import Case' }, work: { 'test_base.py': 'b2' } },
    { why: 'two tests of one name', base: { 'a/test_calc.py': 't' }, work: { 'b/test_calc.py': 't2' } },
    { why: 'tests of two runners', base: goModule, work: { 'pkg/a_test.go': 'package a // 2', 'test_calc.py': 't' } },
    { why: 'a Go source', base: goModule, work: { 'pkg/a.go': 'package a // 2' } },
    { why: 'a Go test of a nested module', base: { ...goModule, 'sub/go.mod': 'module s' }, work: { 'sub/deep/a_test.go': 'package deep' } },
    { why: 'a Go test with no module at the root', base: { 'sub/go.mod': 'module s' }, work: { 'sub/a_test.go': 'package s' } },
    { why: 'a Go file ./... skips', base: goModule, work: { 'pkg/testdata/a_test.go': 'package x' } },
    { why: 'a Rust integration test', base: { 'Cargo.toml': '[package]' }, work: { 'tests/api.rs': 'x' } },
  ])('runs the whole check where another test may reach the change: $why', async ({ base, work }) => {
    const { log, lines } = await logged();
    await after([polyglot(log)], base, (dir) => commitFiles(dir, work, 'the work'));
    expect(await lines()).toEqual(['full']);
  });

  it('runs the whole check where a test file was deleted or renamed, or a goal gave the paths', async () => {
    const { log, lines } = await logged();
    const base = { 'test_a.py': 'a', 'test_b.py': 'b' };
    await after([polyglot(log)], base, async (dir) => {
      gitSync(dir, ['rm', '-q', 'test_b.py']);
      await commitFiles(dir, { 'test_a.py': 'a2' }, 'one deleted');
    });
    await after([polyglot(log)], base, (dir) => {
      gitSync(dir, ['mv', 'test_b.py', 'test_c.py']);
      commitAll(dir, 'one renamed');
      return Promise.resolve();
    });
    expect(await lines()).toEqual(['full', 'full']);
    const cwd = await fixtureRepo(base, 'goal'), check = polyglot(log), paths = ['test_a.py'];
    const select = vi.fn(() => Promise.resolve({ name: 'test', ok: true, evidence: '' }));
    expect(await planned(check, { cwd, scope: paths, touched: paths, select, goalTests: true })).toEqual({ run: check.run, files: [] });
    expect((await planned(check, { cwd, scope: paths, touched: paths, select }))?.files).toEqual(paths);
    expect(select).not.toHaveBeenCalled();
  });

  it('runs a check that covers a changed file, and none that covers only other files; one that declares no covers runs for any change', async () => {
    const { log, lines } = await logged();
    await after(wholeRepo(log), { 'src/a.ts': 'a' }, (dir) => commitFiles(dir, { 'docs/a.md': 'y' }, 'docs'));
    expect(await lines()).toEqual(['typecheck']);
    const again = await logged();
    await after(wholeRepo(again.log), { 'src/a.ts': 'a' }, (dir) => commitFiles(dir, { 'src/a.ts': 'b' }, 'code'));
    expect(await again.lines()).toEqual(['typecheck', 'dup', 'lint src/a.ts']);
  });

  // Changed paths are read whole (`diff -z`), whatever characters a name holds.
  it('reads a changed file whose name git would quote as the file it is', async () => {
    const { log, lines } = await logged();
    await after(wholeRepo(log), { 'src/a.ts': 'a' }, (dir) => commitFiles(dir, { 'src/café.ts': 'b' }, 'code'));
    expect(await lines()).toEqual(['typecheck', 'dup', 'lint src/café.ts']);
  });

  it('runs a check the task was filed to turn green in full, whatever the change touched', async () => {
    const [uncovered, scoped] = [await logged(), await logged()];
    await after(wholeRepo(uncovered.log), { 'src/a.ts': 'a' }, (dir) => commitFiles(dir, { 'docs/a.md': 'y' }, 'docs'), ['lint']);
    expect(await uncovered.lines()).toEqual(['typecheck', 'lint-full']);
    await after(wholeRepo(scoped.log), { 'src/a.ts': 'a' }, (dir) => commitFiles(dir, { 'src/a.ts': 'b' }, 'code'), ['lint']);
    expect(await scoped.lines()).toEqual(['typecheck', 'dup', 'lint-full']);
  });

  it('runs a covering check in full where the covered change was a deleted file, which no scoped form can take', async () => {
    const { log, lines } = await logged();
    await after(wholeRepo(log), { 'src/gone.ts': 'a' }, (dir) => {
      gitSync(dir, ['rm', '-q', 'src/gone.ts']);
      commitAll(dir, 'deleted');
      return Promise.resolve();
    });
    expect(await lines()).toEqual(['typecheck', 'dup', 'lint-full']);
  });

  // Review of #897: the progress watch asks `formOf` with no `touched`, and a clean tree or a doc it wrote ran the
  // check's full form, the whole suite, after every write. With no `touched` given, nothing no scoped form fits runs.
  it('gives the progress watch, which says nothing of what was touched, no full form where nothing changed fits', async () => {
    const cwd = await tempDir();
    const lint = wholeRepo('log').find((c) => c.name === 'lint');
    if (lint === undefined) throw new Error('no lint check');
    expect([formOf(lint, { cwd, scope: [] }), formOf(lint, { cwd, scope: ['README.md'] })]).toEqual([null, null]);
    expect(formOf(lint, { cwd, scope: [], touched: ['src/gone.ts'] })).toEqual({ run: lint.run, files: [] });
    await writeFile(join(cwd, 'a.test.ts'), 't');
    const test = { name: 'test', run: 'full', scoped: 'near {tests}', of: ['.ts'] }, scope = ['a.ts', 'b.ts'];
    expect(formOf(test, { cwd, scope })).toEqual({ run: "near 'a.test.ts'", files: ['a.test.ts'] });
    expect(formOf(test, { cwd, scope, touched: scope })).toEqual({ run: 'full', files: [] });
  });

  // `select` names the files the scoped pass runs with, so one of them that `testsOf` also picks runs once, `wider`
  // never runs, and the steady re-runs and the mutants run the work's own test files, not the near set again.
  const near = (log: string, select = `echo '["src/a.test.ts","src/b.test.ts"]' # {files}`): DeclaredCheck => ({ name: 'test', run: `echo full >> ${log}`, scoped: `echo scoped {tests} >> ${log}`, wider: `echo wider {files} >> ${log}`, select, of: ['.ts'] });
  const tests = { 'src/a.ts': 'a', 'src/a.test.ts': 't', 'src/b.test.ts': 't' };

  it('runs each test file once where the selection and the test beside the source both name it, and never the wider pass', async () => {
    const { log, lines } = await logged();
    const v = await after([near(log)], tests, (dir) => commitFiles(dir, { 'src/a.ts': 'a2' }, 'the work'));
    expect(await lines()).toEqual(['scoped src/a.test.ts src/b.test.ts']);
    expect(named(v, 'test')).toMatchObject({ ok: true, scoped: true });
  });

  /** The near test check on the files `changed`, planned on `select` and run by `run` once. */
  const scopedOn = async (changed: readonly string[], select: (line: string) => Promise<Check>, run: (line: string) => Promise<Check>, options: { readonly goalTests?: true } = {}): Promise<Check> => {
    const check = near('unused');
    const form = await planned(check, { cwd: process.cwd(), scope: changed, select, ...options });
    return scopedCheck(check, form, { run, wider: null, ms: 1000, ...options });
  };

  const capped = (log: string, picked: readonly string[], left: number): DeclaredCheck => ({
    ...near(log, `echo select >> ${log}; echo '${JSON.stringify({ picked, left })}' # {files}`),
    run: `echo near >> ${log}`, full: `echo full >> ${log}`,
  });

  it.each([1, 0])('keeps near when its budget leaves %s reachable tests for the merge queue', async (left) => {
    const { log, lines } = await logged();
    const v = await after([capped(log, ['src/a.test.ts'], left)], tests, (dir) => commitFiles(dir, { 'src/a.ts': 'a2' }, 'the work'));
    expect(await lines()).toEqual(['select', 'scoped src/a.test.ts']);
    expect(v.passed).toBe(true);
    expect(named(v, 'test')).toMatchObject({ ok: true, scoped: true });
    if (left > 0) expect(named(v, 'test')?.evidence).toContain('near budget omitted 1 reachable test file; the merge queue runs the whole test suite');
  });

  // #2749, #2756: the red one ran no test, yet was said as a test run, so it was held as "named no failing
  // test file". It stays red with its words, said as unrun.
  it.each([
    { left: 1, ok: false, evidence: 'no test files fit the near budget', unrun: true, ranTests: undefined },
    { left: 0, ok: true, evidence: 'not applicable', unrun: undefined, ranTests: true },
  ])('reports an empty near selection with $left tests left, without running the whole suite', async ({ left, ok, evidence, unrun, ranTests }) => {
    const { log, lines } = await logged();
    const v = await after([capped(log, [], left)], tests, (dir) => commitFiles(dir, { 'src/a.ts': 'a2' }, 'the work'));
    expect(await lines()).toEqual(['select']);
    expect(named(v, 'test')?.ok).toBe(ok);
    expect(named(v, 'test')?.evidence).toContain(evidence);
    expect([named(v, 'test')?.unrun, named(v, 'test')?.tests]).toEqual([unrun, ranTests]);
  });

  it.each([
    { left: 1 },
    { left: 0, goalTests: true },
  ] as const)('keeps recourse for a successful selector with no tests fitting its budget: %j', async (options) => {
    const select = vi.fn(() => Promise.resolve({ name: 'test', ok: true, evidence: JSON.stringify({ picked: [], left: options.left }) }));
    const run = vi.fn(() => Promise.resolve({ name: 'test', ok: true, evidence: 'unexpected test run' }));
    const check = await scopedOn(['src/harness/verify.test.ts'], select, run, 'goalTests' in options ? { goalTests: options.goalTests } : {});
    expect(select).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(check).toMatchObject({ ok: false, unrun: true, execution: { ran: [], setupFailed: [], leftOut: [] } });
    expect(check.evidence).toContain('no test files fit the near budget');
    expect(statusOf(check)).toBe('failed');
    const h = bootHarness(), refusals = { retries: 0, refused: '' };
    const deps = { ...h, nobodyAsked: () => true };
    const task = { taskId: '1', line: 'fix a' }, refused = { v: { passed: false, checks: [check] }, report: report([]) };
    const next = await afterRefusal(deps, task, refused, refusals);
    expect('retry' in next ? next.retry : '').toContain(`Fix these and report again:\n- test: ${check.evidence}`);
    expect('retry' in next ? next.retry : '').not.toContain('Not checked');
    expect(refusals.retries).toBe(1);
    const repeated = await afterRefusal(deps, task, refused, refusals);
    expect('outcome' in repeated && !repeated.outcome.ok ? repeated.outcome.error : '').toBe(`verifier: test failed — the same check refused it twice with the same output — it said last: ${check.evidence.split('\n')[0] ?? ''}`);
  });

  // S261, review of #1430: the per-file times a selecting test check's run printed are kept where the next selection
  // costs files by them (`near.mts measured`); lost, it costs them at the host's times again. A check that selects
  // nothing keeps none.
  it('keeps the per-file times a selecting test check prints for the next selection, and one that selects nothing none', async () => {
    const timing: DeclaredCheck = { name: 'test', run: 'true', scoped: "printf ' ❯ src/a.test.ts (3 tests) 49000ms\\n ✓ src/b.test.ts (1 test) 12ms\\n' # {tests}", of: ['.ts'] };
    const kept = (): readonly string[] => (existsSync(durationLogs()) ? readdirSync(durationLogs()).filter((f) => JAIL_LOG.test(f)) : []);
    vi.stubEnv('BRIEFY_GATE_STATE', await tempDir());
    try {
      await after([timing], tests, (dir) => commitFiles(dir, { 'src/a.ts': 'a2' }, 'the work'));
      expect(kept()).toEqual([]);
      await after([{ ...timing, select: `echo '["src/a.test.ts","src/b.test.ts"]' # {files}` }], tests, (dir) => commitFiles(dir, { 'src/a.ts': 'a2' }, 'the work'));
      expect(kept().length).toBe(1);
      expect([...testDurations(await readFile(join(durationLogs(), kept()[0] ?? ''), 'utf8'))]).toEqual([['src/a.test.ts', 49_000], ['src/b.test.ts', 12]]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    {},
    { goalTests: true },
  ] as const)('runs the declared full form for a failed or unreadable selection, and says why: %j', async (options) => {
    const changed = ['src/harness/verify.test.ts'];
    for (const selected of [
      { ok: false, evidence: 'selector exited 1' },
      { ok: false, exit: 1, evidence: 'selector exited 1' },
      { ok: false, timedOut: true, evidence: 'selector timed out' },
      { ok: true, ungated: true, evidence: '[]' },
      { ok: true, evidence: '' },
      { ok: true, evidence: '[oops' },
      { ok: true, evidence: '["src/harness/verify.test.ts","../x.test.ts"]' },
      { ok: true, evidence: '["src/none.test.ts"]' },
      { ok: true, evidence: '{"picked":["src/harness/verify.test.ts"],"left":-1}' },
    ] satisfies readonly Omit<Check, 'name'>[]) {
      const select = vi.fn(() => Promise.resolve({ name: 'test', ...selected }));
      const run = vi.fn(() => Promise.resolve({ name: 'test', ok: true, evidence: 'own test passed' }));
      const result = await scopedOn(changed, select, run, options);
      expect(select).toHaveBeenCalledTimes(1);
      // Briefy's own selection failing is no red of the project's: its declared check runs whole.
      expect(run.mock.calls.length).toBe(1);
      expect(result.ok).toBe(true);
      expect(result.evidence).toContain('own test passed\n· test selection failed, so the full declared check ran; select `');
      expect(result.evidence).toMatch(/`; exit: .+; first error line: .+$/su);
      // A red run keeps its exit status (`verify.ts command`), and the note says it.
      expect(result.evidence).toContain(`; exit: ${'exit' in selected ? String(selected.exit) : 'unavailable'};`);
    }
  });

  it('quotes a red by the run’s own words, whatever Briefy says before or after them: scoped, or stopped at its limit', async () => {
    const said = 'boom\nexpected 1 to be 2';
    const red: Check = { name: 'test', ok: false, exit: 1, ...failedBy({ exit: 1, killed: false, stdout: said, stderr: '' }, said, said) };
    const select = vi.fn(() => Promise.resolve({ name: 'test', ok: true, evidence: '{"picked":["src/harness/verify.test.ts"],"left":0}' }));
    const scoped = await scopedOn(['src/harness/verify.test.ts'], select, vi.fn(() => Promise.resolve(red)));
    expect(scoped.evidence).toContain('\n· scoped to 1 changed file');
    expect([failedLine(scoped), failedLines(scoped, CARD_LINES)]).toEqual(['expected 1 to be 2', ['boom', 'expected 1 to be 2']]);
    const limit = 'timed out, not failed — stopped at 30s: it ran past its time';
    for (const { out, row, card } of [
      { out: '', row: limit, card: [limit] },
      { out: said, row: `${limit} — it said last: expected 1 to be 2`, card: [`${limit} — it said last:`, 'boom', 'expected 1 to be 2'] },
    ]) {
      const stopped = saidTimedOut({ name: 'test', ok: false, timedOut: true, ...failedBy({ exit: null, killed: true, stdout: out, stderr: '' }, out, out, THIRTY_SECONDS) });
      expect([statusOf(stopped), stopped.evidence.startsWith(limit)]).toEqual(['timed out', true]);
      expect([failedLine(stopped), failedLines(stopped, CARD_LINES)]).toEqual([row, card]);
    }
  });

  it('keeps the picked test files, run time, cap kill and load on the check and its task.verified', async () => {
    const changed = ['src/harness/verify.test.ts'];
    const select = vi.fn(() => Promise.resolve({ name: 'test', ok: true, evidence: '{"picked":["src/harness/verify.test.ts"],"left":0}' }));
    const load = { start: 1.5, end: 6.25 };
    const run = vi.fn(() => Promise.resolve({ name: 'test', ok: true, evidence: '1 passed', ranMs: 4200, load }));
    const result = await scopedOn(changed, select, run);
    expect(result).toMatchObject({ ok: true, picked: changed, ranMs: 4200, load });
    // A cap kill and a pass both reach the store whole: the event keeps what the run was, not only its words.
    for (const k of [result, { ...result, ok: false, timedOut: true } satisfies Check]) {
      const stored = stampedSchema.parse({ seq: 1, at: 0, type: 'task.verified', taskId: '1', passed: k.ok, checks: [verifiedCheck(k)] });
      expect(stored.type === 'task.verified' ? stored.checks[0] : null).toMatchObject({ picked: changed, ranMs: 4200, load, ...(k.ok ? {} : { timedOut: true }) });
    }
  });

  // A green declared check stands as it said; Briefy runs no subset of its own again over it.
  it('runs a green test check once, where the work wrote a test too', async () => {
    const { log, lines } = await logged();
    await after([near(log)], tests, (dir) => commitFiles(dir, { 'src/a.test.ts': 't2' }, 'a test'));
    expect(await lines()).toEqual(['scoped src/a.test.ts src/b.test.ts']);
  });

  // Every command one green task runs, pinned: a gate shaped as this repo's, on a change to a source and its test. Before
  // the goal the test check ran its scoped pass, then `wider`, then both again twice; the skills check ran on no skill;
  // and the next round on the same tree ran it all again.
  it('runs each command a green task that touched a test file needs once, and the next round on the same tree none', async () => {
    const { log, lines } = await logged();
    const gate = [
      near(log, `echo select >> ${log}; echo '["src/a.test.ts","src/b.test.ts"]' # {files}`),
      ...wholeRepo(log),
      { name: 'skills', run: `echo skills >> ${log}`, covers: ['skills/**'] },
    ];
    const dir = await fixtureRepo({ [DECLARATION]: declarationText(gate), ...tests }, 'declared');
    await withReceipts(dir, { 'src/a.ts': 'a2', 'src/a.test.ts': 't2' }, async (round) => {
      expect((await round()).passed).toBe(true);
      expect(await lines()).toEqual(['select', 'scoped src/a.test.ts src/b.test.ts', 'typecheck', 'dup', 'lint src/a.test.ts src/a.ts']);
      const again = await round();
      expect((await lines()).length).toBe(5);
      expect(['test', 'typecheck', 'dup', 'lint'].map((name) => named(again, name)?.reused)).toEqual([true, true, true, true]);
    });
  });
});

describe('the test files a `select` command may name', () => {
  const said = (evidence: string, o: Partial<Check> = {}): Check => ({ name: 'test', ok: true, evidence, ...o });
  const disk = (path: string): boolean => path.endsWith('.test.ts');

  it('takes a list on one line of what it printed, each file once, and nothing it cannot trust', () => {
    expect(pickedBy(said('loading\n["src/a.test.ts","src/a.test.ts","src/b.test.ts"]'), disk)).toEqual({ picked: ['src/a.test.ts', 'src/b.test.ts'], left: 0 });
    expect(pickedBy(said('[]'), disk)).toEqual({ picked: [], left: 0 });
    expect(pickedBy(said('{"picked":["src/a.test.ts"],"left":2}'), disk)).toEqual({ picked: ['src/a.test.ts'], left: 2 });
    for (const bad of [said('["/etc/x.test.ts"]'), said('["../x.test.ts"]'), said('["src/a.ts"]'), said('[1]'), said('{"a":1}'), said('{"picked":["src/a.test.ts"],"left":-1}'), said('["src/a.test.ts"]', { ok: false }), said('["src/a.test.ts"]', { ungated: true })]) expect(pickedBy(bad, disk)).toBeNull();
  });
});

describe('check execution evidence', () => {
  const check: DeclaredCheck = { name: 'test', run: 'vitest run', scoped: 'vitest run {tests}', select: 'select {files}' };
  const passes = (run: (line: string) => Promise<Check>) => ({
    run, changed: ['src/cli.ts'], own: null, wider: null, ms: 1000,
  });

  it('does not hold work for a selected setup red on both base and head', async () => {
    const error = 'error: preload not found "./preload.ts"';
    const result = await scopedCheck(check, { run: 'selected', files: ['src/cli.test.ts'] }, passes(() =>
      command(process.cwd(), 'test', unjailed().wrap('/bin/sh', ['-c', `printf '%s\\n' '${error}'; exit 1`]))));
    const h = bootHarness();
    const onBase = vi.fn<ReadBase>().mockResolvedValue({ branch: 'main', red: [{ name: 'test', run: 'bun test', tests: 0 }], since: [] });
    const next = await afterRefusal({ ...h, onBase, nobodyAsked: () => true }, { taskId: '1', line: 'fix the cli' },
      { v: { passed: false, checks: [result] }, report: report([]) }, { retries: 0, refused: '' });
    expect(onBase.mock.calls).toEqual([['1', [result]]]);
    expect('outcome' in next && next.outcome.ok).toBe(true);
    // With no model for the judge nobody can say whether the task asked for it, so it is set apart, the row saying so.
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual(['accepted over red checks: test — the verifier: test failed the same way before this task began; no model is set up for the judge, so none could be asked whether the task asked for test to pass']);
    expect(result.execution).toEqual({ ran: [], setupFailed: ['src/cli.test.ts'], leftOut: [] });
  });

  it('lists the left-out test files on the check result and its recorded event', async () => {
    const form = await planned(check, { cwd: process.cwd(), scope: ['src/cli.ts'], select: () =>
      Promise.resolve({ name: 'test', ok: true, evidence: JSON.stringify({ picked: ['src/harness/verify.test.ts'], left: 1, leftOut: ['src/cli.test.ts'] }) }) });
    const result = await scopedCheck(check, form, passes(() => command(process.cwd(), 'test',
      unjailed().wrap('/bin/sh', ['-c', "printf 'briefy-test-ran src/harness/verify.test.ts\\n'"]))));
    expect(result.execution).toEqual({ ran: ['src/harness/verify.test.ts'], setupFailed: [], leftOut: ['src/cli.test.ts'] });
    const event = stampedSchema.parse({ type: 'task.verified', taskId: '1', passed: true, checks: [verifiedCheck(result)], at: 0, seq: 1, repo: '' });
    expect(event.type === 'task.verified' && event.checks[0]?.execution).toEqual(result.execution);
  });
});

// S109, 2026-10-15: the screens check landed on main at 26f720e4; #253, forked from 1072f8d3 before it, had no
// `screens:near` script, and was refused as "screens exited 1, saying nothing". Its checks are read at the landing tip.
describe('a check the landing branch added after the task forked', () => {
  const lint = { name: 'lint', run: 'true' };
  const screens = { name: 'screens', run: 'test -f screens.mjs' };
  /** A base declaring `atFork`, a landing tip on `main` that declares screens and adds `tipFiles`, and the task's work
   *  committed on a detached HEAD forked at the base. */
  const forked = async (atFork: readonly DeclaredCheck[], tipFiles: Readonly<Record<string, string>>): Promise<{ readonly dir: string; readonly base: string; readonly tip: string }> => {
    const dir = await fixtureRepo({ [DECLARATION]: declarationText(atFork) }, 'declared');
    const base = headSha(dir);
    await commitFiles(dir, { [DECLARATION]: declarationText([lint, screens]), ...tipFiles }, 'the screens check');
    const tip = headSha(dir);
    gitSync(dir, ['checkout', '-q', '--detach', base]);
    await commitFiles(dir, { 'src/a.ts': 'x' }, 'the work');
    return { dir, base, tip };
  };
  const verified = (dir: string, base: string, tip: string, full?: true): Promise<Verification> => verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: report(['src/a.ts']), checksRef: tip, ...(full === undefined ? {} : { full }) });
  const screensOf = (v: Verification): Check | undefined => v.checks.find((c) => c.name === 'screens');

  it('names the newer check, the commit that added it and the fork point, and says to merge the landing branch — and moves no branch', async () => {
    const { dir, base, tip } = await forked([lint], { 'screens.mjs': '' });
    const head = headSha(dir);
    const v = await verified(dir, base, tip);
    expect(v.passed).toBe(false);
    expect(screensOf(v)?.ok).toBe(false);
    expect(screensOf(v)?.evidence).toBe(`screens was added to the landing branch at ${tip.slice(0, 8)}, after this branch forked at ${base.slice(0, 8)}, so this branch may lack what it runs — merge the landing branch into this branch and report again · it said: exited 1, saying nothing`);
    expect([gitSync(dir, ['rev-parse', 'main']), headSha(dir)]).toEqual([tip, head]);
  });

  it('keeps a check the fork point declared already in its own words, naming no newer check', async () => {
    const { dir, base, tip } = await forked([lint, screens], { 'notes.md': 'n' });
    const v = await verified(dir, base, tip);
    expect(screensOf(v)).toMatchObject({ ok: false, evidence: 'exited 1, saying nothing' });
  });

  it('names the commit that added the check when later commits touched the declaration, and its last add where it was dropped and added again', async () => {
    const { dir, base, tip } = await forked([lint], { 'notes.md': 'n' });
    gitSync(dir, ['checkout', '-q', 'main']);
    await commitFiles(dir, { [DECLARATION]: declarationText([lint, screens, { name: 'types', run: 'true' }]) }, 'a later check');
    const later = headSha(dir);
    const failed = { name: 'screens', ok: false, evidence: 'exited 1, saying nothing' };
    expect((await newerSaid({ cwd: dir, base, checksRef: later }, failed)).evidence).toContain(`added to the landing branch at ${tip.slice(0, 8)}, after this branch forked at ${base.slice(0, 8)}`);
    await commitFiles(dir, { [DECLARATION]: declarationText([lint]) }, 'screens dropped');
    await commitFiles(dir, { [DECLARATION]: declarationText([lint, screens]) }, 'screens again');
    const again = headSha(dir);
    expect((await newerSaid({ cwd: dir, base, checksRef: again }, failed)).evidence).toContain(`added to the landing branch at ${again.slice(0, 8)},`);
  });

  it('says where git could not read when the check landed, and keeps a check with no fork point, a passing one, or no landing tip as it was', async () => {
    const { dir, base } = await forked([lint], { 'notes.md': 'n' });
    const failed = { name: 'screens', ok: false, evidence: 'exited 1, saying nothing' };
    const unread = await newerSaid({ cwd: dir, base, checksRef: 'f'.repeat(40) }, failed);
    expect(unread.ok).toBe(false);
    expect(unread.evidence.startsWith('exited 1, saying nothing · when screens reached the landing branch is not read: ')).toBe(true);
    expect(unread.evidence.length).toBeGreaterThan('exited 1, saying nothing · when screens reached the landing branch is not read: '.length);
    expect(await newerSaid({ cwd: dir, base: '', checksRef: 'f'.repeat(40) }, failed)).toEqual(failed);
    expect(await newerSaid({ cwd: dir, base, checksRef: undefined }, failed)).toEqual(failed);
    expect(await newerSaid({ cwd: dir, base, checksRef: 'f'.repeat(40) }, { ...failed, ok: true })).toEqual({ ...failed, ok: true });
  });

  // A goal check with no scoped forms still runs each check's full form on its own checkout.
  it('the goal check runs checks without scoped forms in full, and a newer one that fails there still refuses', async () => {
    const { dir, tip } = await forked([lint], { 'screens.mjs': '' });
    gitSync(dir, ['merge', '-q', '--no-edit', tip]);
    const goal = { path: dir, repo: dir, base: tip, branch: 'goal' };
    const gate = (): Promise<{ readonly passed: boolean; readonly text: string }> => verifiedGoal({ store: freshStore(), bus: createBus(), jail: () => unjailed() }, 'g1', goal, 's');
    const green = await gate();
    expect(green.passed).toBe(true);
    expect(green.text).toContain('lint ✓ · screens ✓');
    gitSync(dir, ['rm', '-q', 'screens.mjs']);
    gitSync(dir, ['commit', '-q', '-m', 'screens.mjs dropped']);
    const red = await gate();
    expect([red.passed, red.text]).toEqual([false, 'screens ✗ (exited 1, saying nothing)']);
    expect(gitSync(dir, ['rev-parse', 'main'])).toBe(tip);
  });
});

// g44, 2026-10-18: the goal's check ran lint's whole `lint:near` ("634 changed files"), timed out at 5 min under load
// and failed a goal whose 3 files lint clean in 24 s. A goal branch runs each scoped form on its own files.
describe('a goal branch, checked', () => {
  it('runs each check’s scoped form on the goal’s files, excluding changes merged from its landing branch', async () => {
    // The full form fails; the scoped form holds only when it is handed the goal's one file and nothing else.
    const lint = { name: 'lint', run: 'exit 3', scoped: 'test {files} = src/goal.ts', of: ['.ts'] };
    const dir = await fixtureRepo({ [DECLARATION]: declarationText([lint]) }, 'declared');
    // Follow this repo's landing branch, including when its name is not main.
    gitSync(dir, ['branch', '-m', 'release']);
    const started = headSha(dir);
    const path = `${dir}-goal`;
    gitSync(dir, ['worktree', 'add', '-q', '-b', 'goal', path, started]);
    await commitFiles(path, { 'src/goal.ts': 'export {};\n' }, 'the goal’s work');
    await commitFiles(dir, { 'src/release.ts': 'export {};\n' }, 'release moves on');
    gitSync(path, ['merge', '-q', '--no-edit', 'release']);
    const v = await verifiedGoal({ store: freshStore(), bus: createBus(), jail: () => unjailed() }, 'g1', { path, repo: dir, base: started, branch: 'goal' }, 's');
    expect({ passed: v.passed, text: v.text }).toEqual({ passed: true, text: 'committed ✓ · summary ✓ · checks ✓ · lint ✓ · test files ✓' });
    if (v.checks === undefined) throw new Error('goal verification omitted its checks');
    expect(v.checks.map((check) => ({ name: check.name, ok: check.ok }))).toEqual([{ name: 'committed', ok: true }, { name: 'summary', ok: true }, { name: 'checks', ok: true }, { name: 'lint', ok: true }, { name: 'test files', ok: true }]);
    expect(v.checks.find((check) => check.name === 'lint')).toMatchObject({ scoped: true });
  });
});
