// Evidence beats opinion (`refute.ts`): proof run 5's Settings page was held back on a review's claim that it failed
// typecheck, on a branch whose typecheck had passed.
import { describe, expect, it } from 'vitest';
import { REVIEW } from '../core/budgets.js';
import { UNGATED } from '../core/words.js';
import { freshStore } from './fixture.js';
import { clip } from './fix-line.js';
import { hostOnly, passedChecks, passedTestFiles, refuted } from './refute.js';

const RUN_5 = { path: 'src/components/settings/ProfileForm.tsx', line: 1, severity: 'blocker', claim: "imports `type SubmitEvent` from 'react', but the 'react' package does not export a `SubmitEvent` type; this fails typecheck/build" };
const REAL = { path: 'src/a.ts', line: 3, severity: 'must-fix', claim: 'divides by zero when the list is empty' };
const WHY = "not a blocker, as this repo's own checks pass on the branch — ";

const must = (claim: string): typeof REAL => ({ ...REAL, claim });

describe('a review finding that says the build fails', () => {
  it('is refuted to a nit where the branch’s own checks passed, and says so first', () => {
    const [claim, bug] = refuted([RUN_5, REAL], { green: true });
    expect(claim?.severity).toBe('nit');
    expect(claim?.claim).toBe(`${WHY}${RUN_5.claim}`);
    expect(bug).toEqual(REAL);
  });
  it('stands where the checks did not pass, or none ran', () => {
    expect(refuted([RUN_5], { green: false })).toEqual([RUN_5]);
  });

  it('keeps a claimed test failure when green scoped checks excluded the named file', () => {
    const finding = { ...must('npm test fails in src/excluded.test.ts: the new assertion is red'), path: 'src/feature.ts' };
    const checks = { green: true, picked: ['src/included.test.ts'] };
    expect(refuted([finding], checks)).toEqual([finding]);
  });

  it.each([
    { claim: 'npm test fails in src/a.test.ts:17', path: 'src/a.ts' },
    { claim: 'the test suite fails in src/a.test.ts > saves a row', path: 'src/a.ts' },
    { claim: 'npm test fails: the "saves a row" case is red', path: 'src/a.test.ts' },
  ])('refutes a test failure only with the named file in the run: $claim', (finding) => {
    const f = { ...must(finding.claim), path: finding.path };
    expect(refuted([f], { green: true, picked: ['src/a.test.ts'] })).toEqual([{ ...f, severity: 'nit', claim: `${WHY}${f.claim}` }]);
    expect(refuted([f], { green: false, picked: ['src/a.test.ts'] })).toEqual([f]);
    expect(refuted([f], { green: true })).toEqual([f]);
    expect(refuted([f], { green: true, picked: [] })).toEqual([f]);
    expect(refuted([f], { green: true, picked: ['other/src/a.test.ts'] })).toEqual([f]);
    expect(refuted([{ ...f, severity: 'nit' }], { green: true, picked: ['src/a.test.ts'] })).toEqual([{ ...f, severity: 'nit' }]);
  });

  it.each([
    'npm test fails on the branch',
    'npm test fails in src/a.test.ts and src/b.test.ts',
    'npm test fails in src/excluded.test.ts',
  ])('keeps insufficiently covered test failures: %s', (claim) => {
    const f = { ...must(claim), path: 'src/a.test.ts' };
    // Even a matching finding location cannot override a different file explicitly named in the claim.
    const finding = claim === 'npm test fails on the branch' ? must(claim) : f;
    expect(refuted([finding], { green: true, picked: ['src/a.test.ts'] })).toEqual([finding]);
  });

  // S134: a claim is a red check only when it says this repo's build, compile, typecheck, lint or test suite fails.
  it.each([
    RUN_5.claim,
    'this breaks the typecheck',
    'the build fails on the branch',
    'the change fails to compile',
    'lint now errors on src/a.ts',
    'tsc reports type errors in src/a.ts',
    'core/words.ts is not exported from the barrel, a missing export',
  ])('refutes %j with green checks, and leaves it standing with red ones', (claim) => {
    expect(refuted([must(claim)], { green: true })).toEqual([{ ...must(claim), severity: 'nit', claim: `${WHY}${claim}` }]);
    expect(refuted([must(claim)], { green: false })).toEqual([must(claim)]);
  });

  // S134: #377 reviewed the test-run pane, and its two feature claims about the tests a row shows were cut to nits by
  // the words "failing … tests". These are the two, verbatim as the review wrote them.
  it.each([
    "`failuresIn` keeps only the first TEST_FAILURES=8 names and the pane (tool-rows.ts runRows) draws no '+N more failed' row. I ran testRunOf on 12 vitest FAIL rows with 'Tests 12 failed | 3 passed (15)': failed=12 but failures.length=8. The count row says ✕ 12 while 8 names are open, and the other 4 failing tests vanish from the pane. Spec: failing names open by default.",
    "The fold `+18 ▸` is built from run.passed (moreRow(run.passed…)), but the press (expanded branch, line 144) shows t.lines, which is the raw first or last 20 rows of output (the test asserts 'line 11'). No passing-test names are ever extracted, so the fold doesn't open the 18 passing tests it counts; a failed run's tail also has no passing rows. Spec says 'passing tests fold behind +18 ▸'.",
    'the pane hides failing tests',
  ])('keeps %j a finding with green checks: a claim about tests on screen is not a red check', (claim) => {
    expect(refuted([must(claim)], { green: true })).toEqual([must(claim)]);
  });

  it('keeps its reason when a long claim is clipped onto a row', () => {
    const long = `${'the settings page renders a form whose submit handler reads a type that '.repeat(6)}fails typecheck`;
    const [down] = refuted([must(long)], { green: true });
    const shown = clip(down?.claim ?? '');
    expect(long.length).toBeGreaterThan(REVIEW.claimChars);
    expect(shown.startsWith(WHY)).toBe(true);
    expect(shown.endsWith('…')).toBe(true);
  });

  // Row 41: a verdict that ran no check is `ungated` — every check ok because none ran — and it read as "this repo's own
  // checks pass": a review saying the tests fail was cut to a nit on the word of checks that never ran.
  it.each([
    { name: 'npm test', picked: ['sum.test.ts'] },
    { name: 'npm test' },
    { name: 'unit', tests: true as const },
  ])('is refuted only by a verdict whose checks ran: an ungated one refutes nothing ($name, $picked)', (check) => {
    const store = freshStore();
    const contract = { name: 'checks', ok: true, rule: '' };
    const test = { ...check, ok: true, evidence: '12 passed', rule: '', execution: { ran: ['sum.test.ts'], setupFailed: [], leftOut: [] } };
    store.appendEvent({ type: 'task.verified', taskId: '4', passed: true, checks: [{ ...contract, evidence: 'npm test' }, test], seq: 1, at: 1 });
    store.appendEvent({ type: 'task.verified', taskId: '5', passed: true, ungated: true, checks: [{ ...contract, evidence: `${UNGATED} · .briefy.json declares no checks` }, test], seq: 2, at: 2 });
    store.appendEvent({ type: 'task.verified', taskId: '6', passed: true, ungated: false, checks: [], seq: 3, at: 3 });
    expect(['4', '5', '6', '7'].map((id) => passedChecks(store, id))).toEqual([true, false, false, false]);
    expect(['4', '5', '6', '7'].map((id) => passedTestFiles(store, id))).toEqual([['sum.test.ts'], [], [], []]);
    const finding = must('npm test fails in sum.test.ts');
    expect(refuted([finding], { green: passedChecks(store, '4'), picked: passedTestFiles(store, '4') })).toEqual([{ ...finding, severity: 'nit', claim: `${WHY}${finding.claim}` }]);
    store.appendEvent({ type: 'task.verified', taskId: '4', passed: true, checks: [
      { ...test, picked: ['src/b.test.ts'], execution: { ran: ['src/b.test.ts'], setupFailed: [], leftOut: [] } },
      { ...test, warning: true },
      { ...test, ungated: true },
      { ...test, timedOut: true },
      { ...test, ok: false },
    ], seq: 4, at: 4 });
    expect(passedTestFiles(store, '4')).toEqual(['src/b.test.ts']);
    expect(refuted([RUN_5], { green: passedChecks(store, '5') })).toEqual([RUN_5]);
    store.close();
  });

  it.each([
    { evidence: 'missing execution', execution: undefined },
    { evidence: 'no case started', execution: { ran: [], setupFailed: [], leftOut: [] } },
    { evidence: 'setup failed', execution: { ran: ['sum.test.ts'], setupFailed: ['load.test.ts'], leftOut: [] } },
    { evidence: 'selection omitted tests', execution: { ran: ['sum.test.ts'], setupFailed: [], leftOut: ['other.test.ts'] } },
    { evidence: 'picked file never ran', execution: { ran: ['other.test.ts'], setupFailed: [], leftOut: [] } },
  ])('keeps a finding when checks say green with $evidence', ({ evidence, execution }) => {
    const store = freshStore();
    store.appendEvent({ type: 'task.verified', taskId: '1', passed: true, checks: [{
      name: 'unit', tests: true, ok: true, rule: '', evidence, picked: ['sum.test.ts'], ...(execution === undefined ? {} : { execution }),
    }], seq: 1, at: 1 });
    expect(passedChecks(store, '1')).toBe(false);
    expect(passedTestFiles(store, '1')).toEqual([]);
    expect(refuted([RUN_5], { green: passedChecks(store, '1') })).toEqual([RUN_5]);
    store.close();
  });
});

// S202: review #682 made "23/23 not shown" a blocker for cases declared `onHost`, which neither it nor its fix task
// could run; e56's review did the same over 3/6 in the jail. Both are verbatim from the owner's dismissals.
const FORCED_PARK = "The three cases this fix targets ('a watch that kills a parked task', lines 414, 431, 439) are declared with onHost = it.skipIf(insideJail()), so in this jail they are skipped. `bun --bun node_modules/vitest/vitest.mjs run src/harness/forced-park.test.ts` here ends 'Tests 20 passed | 3 skipped (23)', not 23/23. The commit message quotes no run output, so nothing here shows the three cases pass with the added `yield { type: 'result', id: 't1', ... }`. The author or the host gate must show 23/23 on the host with the command tail; I can only report these three cases as host-only.";
const E56_JAILED = "The Accept line 'scripts/evals.sh e56 finishes 6/6' is not shown in this review. Two consecutive runs here (BRIEFY_JAILED is set) took about 9 s each and gave 3/6 ('gate 3/6 (50%) FAIL'). The three that fail all need a check command to run, so the cause is likely that the jail cannot start nested sandboxes (S168). The author must show two 6/6 runs with their times.";
describe('a review finding about a run the jail cannot make', () => {
  it.each([
    [FORCED_PARK, 'src/a.ts, src/harness/forced-park.test.ts'],
    [E56_JAILED, 'src/a.ts'],
    ['e90 could not run in the jail: listen EPERM, so its pass is not shown', 'src/a.ts'],
    ['the three onHost cases are skipped here, so the host gate runs them', 'src/a.ts'],
  ])('sets %j down as host-only, whether or not the checks passed', (claim, files) => {
    const down = { ...must(claim), severity: 'nit', claim: `needs a host run: ${files} — post-push full run (scripts/gate.sh --full) — ${claim}` };
    expect(hostOnly([must(claim)])).toEqual([down]);
    expect(refuted([{ ...must(claim), severity: 'blocker' }], { green: false })).toEqual([down]);
    expect(refuted([must(claim)], { green: true })).toEqual([down]);
  });
  it.each([
    'insideJail() returns true on the host when BRIEFY_JAILED is empty, so every host-only case is dropped from the host gate',
    'npm test fails on the branch: 3 of 23 cases are not shown passing',
    'The diff adds no test and no recorded before/after evidence for the Omission line',
    // #794's review: a bug in the jail's own code that says skipped, a fraction, EPERM or cannot run, but of no missing run.
    'a jailed worker that hits EPERM is skipped silently, so its task is reported done with no checks run',
    'a jailed worker that hits EPERM is skipped here, so its task is reported done with no checks run',
    'insideJail() is true for a nested sandbox, so the watch cannot start it and the 3 of 4 cases are skipped',
    'On the host, the loop reads index 1/2 wrongly: off-by-one drops the last line',
    'the seatbelt profile denies EPERM for writes under .git so commits fail: cannot run git',
  ])('keeps %j a finding: a jail bug, or a missing run with no jail in it, still blocks', (claim) => {
    const blocker = { ...must(claim), severity: 'blocker' };
    expect([...hostOnly([must(claim)]), ...refuted([blocker], { green: false })]).toEqual([must(claim), blocker]);
  });
});
