// A refused report, judged (fix 3, gate a): what each of the judge's four words does to the task, what the judge
// is shown, and the card an `ask` raises.
import { describe, expect, it } from 'vitest';
import { UNASKED, WITHDRAWN } from './ask.js';
import { answering, bootHarness, judgeSaying, recordedHarness } from './fixture.js';
import { arbiterOn, type Arbiter } from './arbiter.js';
import type { BaseRed, ReadBase } from './base-red.js';
import { afterRefusal, type Refused, type Refusals } from './recourse.js';
import { fileParentGoal } from './accounting-parent.js';
import type { Report } from '../workers/report.js';
import type { Check, Verification } from './verify.js';
import { pausedOutcome } from './legs.js';
import { err, ok } from '../core/result.js';
import { notToldApart, OWNER_ACCEPTED, SINCE_DIFFERS, UNREAD_ASK, unreadHeld } from '../core/words.js';
import { NOT_DIALLED_HERE } from '../core/profile.js';
import { REVIEW } from '../core/budgets.js';
import { CUT_BEFORE } from '../core/fit.js';
import { failedBy } from '../core/check-words.js';
import type { Stamped } from '../core/events.js';

const REPORT: Report = { kind: 'report', summary: 'done: the sum test passes', changes: [{ path: 'sum.mjs', kind: 'modified', note: '' }], decisions: ['kept node:test'], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };

/** A red `test` as the verifier's run writes it, its own words kept beside its evidence (`verify.ts command`). */
const refusedBy = (evidence: string): Verification => ({ passed: false, checks: [{ name: 'committed', ok: true, evidence: 'clean' }, { name: 'test', ok: false, evidence, words: evidence }] });

const fresh = (): Refusals => ({ retries: 0, refused: '' });
/** The `committed` check red with `evidence`: `empty` as the verifier marks a branch that holds nothing on a clean tree. */
const bare = (evidence: string, empty = true): Check => ({ name: 'committed', ok: false, evidence, ...(empty ? { empty: true as const } : {}) });
/** What follows `report` refused on its `committed` check alone. */
const afterUncommitted = (deps: Parameters<typeof afterRefusal>[0], report: Report, committed: Check): ReturnType<typeof afterRefusal> =>
  afterRefusal(deps, TASK, { v: { passed: false, checks: [committed] }, report }, fresh());
const TASK = { taskId: '1', line: 'fix the sum\nSpec:\nSize: small\nEvidence: x' };

const uncheckedTest: Check = { name: 'test', ok: false, unrun: true, notChecked: true, evidence: 'not run — not checked — selection failed; missing selector' };

it('sends all-unrun checks to the judge, which may ask for a retry', async () => {
  const h = bootHarness();
  const { judge, asked } = judgeSaying({ recourse: { kind: 'retry', note: 'repair the declared selector' } });
  const checks = [uncheckedTest, { ...uncheckedTest, name: 'integration' }];
  const l = fresh();
  const next = await afterRefusal({ ...h, judge }, TASK, { v: { passed: false, checks }, report: REPORT }, l);
  expect('retry' in next ? next.retry : '').toContain('The judge’s note: repair the declared selector');
  expect(asked.recourse).toHaveLength(1);
  expect(l.retries).toBe(1);
});

/** What each refused round recorded of where its red checks stand against the starting commit. */
const placements = (h: { readonly seen: readonly Stamped[] }): unknown[] => h.seen.flatMap((e) => (e.type === 'task.placed' ? [e.red] : []));

describe('what the judge’s word does to the task', () => {
  // No words of the summary are read. An empty branch whose report claims no change ends done as it said, the summary's
  // first line quoted in the note, whatever that line says.
  it.each([
    ['Nothing to do here: a greeting\nasks for no repo change', 'nothing to do here: “Nothing to do here: a greeting” — finished with no change'],
    ['The flag is already on in src/flags.ts; nothing needed changing', 'nothing to do here: “The flag is already on in src/flags.ts; nothing needed changing” — finished with no change'],
    ['done', 'nothing to do here: “done” — finished with no change'],
    ['', 'nothing to do here — finished with no change'],
    ['It is there already', 'nothing to do here: “It is there already” — finished with no change', 'no change was committed — the branch has commits, and every file is as its base has it, so there is nothing to merge'],
  ])('finishes an enabled honest no-change report as it said, a note on its row, never a pause: %j', async (summary, note, evidence = 'nothing was committed — the branch is exactly its base, so there is nothing to merge') => {
    const h = bootHarness();
    h.store.ensureTask('1', 'Hello', 'implement');
    const { judge, asked } = judgeSaying({ recourse: { kind: 'accept', why: 'must not reach the judge' } });
    const report = { ...REPORT, changes: [], summary };
    const next = await afterUncommitted({ ...h, judge }, report, bare(evidence));
    expect(next).toEqual({ outcome: ok(report) });
    expect(asked.recourse).toEqual([]);
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([note]);
  });

  // A report that claims a change on an empty branch, or a dirty tree, is still refused.
  it.each([
    ['Nothing to do: a greeting', REPORT.changes, 'nothing was committed — the report claims a change', true],
    ['Added the flag to src/flags.ts', REPORT.changes, 'nothing was committed — the branch is exactly its base', true],
    ['Nothing to do: a greeting', [], 'uncommitted changes in a.txt', false],
  ] as const)('keeps ordinary refusal for %s / %j / %s', async (summary, changes, evidence, empty) => {
    const h = bootHarness();
    const { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: 'the refusal stands' } });
    const next = await afterUncommitted({ ...h, judge }, { ...REPORT, changes: [...changes], summary }, bare(evidence, empty));
    expect(next).toEqual({ outcome: err(`verifier: committed failed — the refusal stands — it said last: ${evidence}`) });
    expect(asked.recourse).toHaveLength(1);
  });

  it('retry: the next leg reads the verifier’s list and the judge’s note, and the round is counted', async () => {
    const h = bootHarness();
    const { judge } = judgeSaying({ recourse: { kind: 'retry', note: 'the expectation is wrong, not the code' } });
    const l = fresh();
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('FAIL sum'), report: REPORT }, l);
    expect('retry' in next && next.retry).toContain('- test: FAIL sum');
    expect('retry' in next && next.retry).toContain('The judge’s note: the expectation is wrong, not the code');
    expect(l.retries).toBe(1);
  });

  it('accept: the report is the task’s outcome, and the decision is said where briefy’s decisions are', async () => {
    const h = bootHarness();
    const { judge } = judgeSaying({ recourse: { kind: 'accept', why: 'the failing check is the port macOS holds' } });
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('EADDRINUSE :5000'), report: REPORT }, fresh());
    expect('outcome' in next && next.outcome.ok).toBe(true);
    const decided = h.seen.find((e) => e.type === 'supervisor.decided');
    expect(decided?.type === 'supervisor.decided' && decided.outcome).toBe('allowed');
    expect(decided?.type === 'supervisor.decided' && decided.what).toBe('accepted the report over test failing — the failing check is the port macOS holds');
    // …and on the row and to the chat, not only in the digest (step 4, #179).
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual(['accepted over red checks: test — the judge: the failing check is the port macOS holds']);
  });

  it('kill: the task fails on the verifier’s word, as the spent loop always ended', async () => {
    const h = bootHarness();
    const { judge } = judgeSaying({ recourse: { kind: 'kill', why: 'not getting there' } });
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('FAIL sum'), report: REPORT }, fresh());
    expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe('verifier: test failed — not getting there — it said last: FAIL sum');
  });

  // Never cut silently: a first line past the budget says so in the ending, and where it is whole.
  it('kill: a long last line is cut in the ending with the cut said, and /report named for the rest', async () => {
    const h = bootHarness(), long = `FAIL ${'x'.repeat(REVIEW.claimChars)}`;
    const { judge } = judgeSaying({ recourse: { kind: 'kill', why: 'not getting there' } });
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy(long), report: REPORT }, fresh());
    const mark = `… [${String(REVIEW.claimChars)} of ${String(long.length)} characters shown; /report 1 has the whole line]`;
    expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe(`verifier: test failed — not getting there — it said last: ${long.slice(0, REVIEW.claimChars)}${mark}`);
    // A line the verdict kept from its end is not whole in /report either, so the words do not promise it.
    const kept = `${CUT_BEFORE}${'y'.repeat(REVIEW.claimChars)}`;
    const cut = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy(kept), report: REPORT }, fresh());
    expect('outcome' in cut && !cut.outcome.ok && cut.outcome.error).toBe(`verifier: test failed — not getting there — it said last: ${kept.slice(0, REVIEW.claimChars)}… [${String(REVIEW.claimChars)} of ${String(kept.length)} characters shown; /report 1 has what was kept of it]`);
  });
});

describe('what the judge is shown', () => {
  it('the round alone — whether it repeated, how many went before, and whether somebody can be asked — never the task’s words', async () => {
    const h = bootHarness();
    const { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: '' } });
    await afterRefusal({ ...h, judge, nobodyAsked: () => true }, TASK, { v: refusedBy('FAIL sum'), report: REPORT }, fresh());
    expect(asked.recourse).toEqual([{ repeated: false, retries: 0, canAsk: false }]);
  });

  it('the same check refusing with the same output again is said as repeated; a different failure is not', async () => {
    const h = bootHarness();
    const { judge, asked } = judgeSaying({ recourse: { kind: 'retry', note: 'n' } });
    const l = fresh();
    await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('FAIL sum (12ms)'), report: REPORT }, l);
    await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('FAIL sum (9ms)'), report: REPORT }, l);
    await expect(afterRefusal({ ...h, judge }, TASK, { v: refusedBy('FAIL product'), report: REPORT }, l)).rejects.toThrow('no fix attempts are left');
    expect(l.retries).toBe(2);
    expect(asked.recourse.map((a) => [a.repeated, a.retries])).toEqual([[false, 0], [true, 1], [false, 2]]);
  });
});

describe('the user’s card, when the judge says ask', () => {
  it('is raised for a worker with no sandbox where the dial that asks nobody was not set at this machine, and says why; for any other, none is', async () => {
    const raised = async (lease: { readonly open?: true }): Promise<readonly unknown[]> => {
      // As the judge answers a task whose retries are spent: it asks only where somebody can be asked.
      const h = answering(bootHarness(), 'accept'), { judge, asked } = judgeSaying({ recourse: ({ canAsk }) => (canAsk ? { kind: 'ask' } : { kind: 'kill', why: 'the retries are spent' }) });
      const next = await afterRefusal({ ...h, judge, nobodyAsked: (by) => by?.open !== true }, { ...TASK, lease }, { v: refusedBy('FAIL sum'), report: REPORT }, fresh());
      return [asked.recourse[0]?.canAsk, h.seen.flatMap((e) => (e.type === 'question.asked' ? [e.text.endsWith(`\n${NOT_DIALLED_HERE}`)] : [])), 'outcome' in next && next.outcome.ok];
    };
    expect([await raised({ open: true }), await raised({})]).toEqual([[true, [true], true], [false, [], false]]);
  });

  // A noisy run that names no failure: its first lines are a passing test's, under a warning; its end is what failed.
  const NOISY = ['ResourceWarning: unclosed file <_io.TextIOWrapper name="data.csv">', '    self.assertEqual(load("data.csv"), ROWS)', 'F.', 'FAIL: test_sum (test_calc.TestCalc.test_sum)', 'AssertionError: 3 != 4', 'Ran 2 tests in 0.004s', 'FAILED (failures=1)'].join('\n');
  const NAMED: Check = { name: 'test', ok: false, evidence: 'Tests  2 failed | 1 passed (3)', failedCases: ['a.test.ts > adds', 'a.test.ts > takes'] };

  /** What a task ends with where the judge's word over `v` is to stop it, or the card its ask raises. */
  const endedOver = async (v: Verification, said: 'kill' | 'ask'): Promise<string> => {
    const h = bootHarness();
    answering(h, 'accept');
    const next = await afterRefusal({ ...h, judge: judgeSaying({ recourse: said === 'kill' ? { kind: 'kill', why: 'not getting there' } : { kind: 'ask' } }).judge }, TASK, { v, report: REPORT }, fresh());
    const card = h.seen.find((e) => e.type === 'question.asked');
    return said === 'ask' ? (card?.type === 'question.asked' ? card.text : '') : 'outcome' in next && !next.outcome.ok ? next.outcome.error : '';
  };

  it('kill: the ending quotes a failure by its name, else the last line the run printed, never a passing test’s line', async () => {
    expect(await endedOver(refusedBy(NOISY), 'kill')).toBe('verifier: test failed — not getting there — it said last: FAILED (failures=1)');
    expect(await endedOver({ passed: false, checks: [NAMED] }, 'kill')).toBe('verifier: test failed — not getting there — it said last: a.test.ts > adds and 1 more');
  });

  // Checks as the verifier writes them where Briefy says something before the run's own words: stopped at its limit
  // (naming a failing file, so it is a failure and not a timeout alone), with no case names and with one; and ended at
  // vitest's startup error.
  const stopped = (failedCases: readonly string[]): Check => ({ name: 'test', ok: false, timedOut: true, failing: ['a.test.ts'], failedCases, ...failedBy({ exit: null, killed: true, stdout: NOISY, stderr: '' }, NOISY, NOISY) });
  const STARTUP = '⎯⎯⎯⎯ Startup Error ⎯⎯⎯⎯\nError: [vitest-pool]: Worker exited unexpectedly\n\n\n';
  const STARTED: Check = { name: 'test', ok: false, ...failedBy({ exit: 1, killed: false, cut: true, stdout: STARTUP, stderr: '' }, STARTUP, STARTUP) };

  it('keeps what Briefy says before the run’s own words in front, on the failed row and on the card', async () => {
    const [bare, named] = [stopped([]), stopped(['a.test.ts > adds'])];
    expect(bare.lead).toContain('it ran past its time');
    expect(STARTED.lead).toBe('vitest could not start (Startup Error), ended there, not at its cap: ');
    const ended = (c: Check): Promise<string> => endedOver({ passed: false, checks: [c] }, 'kill');
    expect([await ended(bare), await ended(named), await ended(STARTED)]).toEqual([`${bare.lead ?? ''}FAILED (failures=1)`, `${named.lead ?? ''}a.test.ts > adds`, `${STARTED.lead ?? ''}Error: [vitest-pool]: Worker exited unexpectedly`].map((said) => `verifier: test failed — not getting there — it said last: ${said}`));
    const card = async (c: Check): Promise<readonly string[]> => (await endedOver({ passed: false, checks: [c] }, 'ask')).split('\n').slice(1);
    expect((await card(bare)).slice(0, 2)).toEqual(['test:', (bare.lead ?? '').trimEnd()]);
    expect((await card(bare)).at(-1)).toBe('FAILED (failures=1)');
    expect(await card(named)).toEqual(['test:', (named.lead ?? '').trimEnd(), 'a.test.ts > adds']);
    expect(await card(STARTED)).toEqual(['test:', (STARTED.lead ?? '').trimEnd(), 'Error: [vitest-pool]: Worker exited unexpectedly']);
  });

  it('the card lists the failures a run named, in place of its last lines', async () => {
    expect(await endedOver({ passed: false, checks: [NAMED] }, 'ask')).toBe('the verifier refused the report — `test` failed\ntest:\na.test.ts > adds\na.test.ts > takes');
  });

  it('a retry names what is new since the task began apart from what failed before it, and says where the two runs could not be told apart', async () => {
    const h = bootHarness();
    const { judge } = judgeSaying({ recourse: { kind: 'retry', note: 'fix it' } });
    const since: ReadBase = () => Promise.resolve({ branch: 'main', red: [], since: [
      { name: 'test', since: { kind: 'new', new: ['a.test.ts > takes'], old: ['a.test.ts > adds'], by: 'names' } },
      { name: 'lint', since: { kind: 'unread', why: SINCE_DIFFERS, then: '' } },
    ] });
    const v: Verification = { passed: false, checks: [NAMED, { name: 'lint', ok: false, evidence: 'src/a.ts: 2 problems' }] };
    const next = await afterRefusal({ ...h, judge, onBase: since }, TASK, { v, report: REPORT }, fresh());
    const retry = 'retry' in next ? next.retry : '';
    expect(retry).toContain("\n- test: new since this task began: a.test.ts > takes; failing before it too, and not this task's to fix: a.test.ts > adds");
    expect(retry).toContain(`\n- lint was red on the commit this task began from too, and the two runs could not be told apart: ${SINCE_DIFFERS}`);
    expect(retry.indexOf('lint was red')).toBeLessThan(retry.indexOf('The judge’s note: fix it'));
  });

  it('names the check and the last ten lines it printed, offers retry · accept · kill with what each does, and is the task’s', async () => {
    const h = bootHarness();
    answering(h, 'accept');
    const { judge } = judgeSaying({ recourse: { kind: 'ask' } });
    const lines = Array.from({ length: 14 }, (_, i) => `line ${String(i + 1)}`).join('\n');
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy(lines), report: REPORT }, fresh());
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' && card.options).toEqual(['retry', 'accept', 'kill']);
    expect(card?.type === 'question.asked' && card.taskId).toBe('1');
    // The gate's face (fix 5): the check by name, then its tail — never the whole output, never a `Task #n:`
    // the chip already says, never a sentence about keys the rows say themselves.
    expect(card?.type === 'question.asked' && card.text).toBe(`the verifier refused the report — \`test\` failed\ntest:\n${Array.from({ length: 10 }, (_, i) => `line ${String(i + 5)}`).join('\n')}`);
    expect(card?.type === 'question.asked' && card.consequences).toEqual({ retry: 'sends it back with what failed', accept: 'takes the work as done', kill: 'stops it and keeps the branch' });
    expect('outcome' in next && next.outcome.ok).toBe(true);
  });

  it('a line typed at the card is the retry’s note — the user telling the worker what to do, never a kill', async () => {
    const h = bootHarness();
    answering(h, 'serve on $PORT, not 5000');
    const { judge } = judgeSaying({ recourse: { kind: 'ask' } });
    const l = fresh();
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('EADDRINUSE :5000'), report: REPORT }, l);
    expect('retry' in next && next.retry).toContain('The judge’s note: serve on $PORT, not 5000');
    expect(l.retries).toBe(1);
  });

  it('retry sends it back on the user’s word; kill, or nobody answering, stops it', async () => {
    const back = bootHarness();
    answering(back, 'retry');
    const { judge } = judgeSaying({ recourse: { kind: 'ask' } });
    const l = fresh();
    const sent = await afterRefusal({ ...back, judge }, TASK, { v: refusedBy('FAIL sum'), report: REPORT }, l);
    expect('retry' in sent && sent.retry).toContain('The judge’s note: the owner sent it back');
    expect(l.retries).toBe(1);
    const stop = bootHarness();
    answering(stop, 'kill');
    const stopped = await afterRefusal({ ...stop, judge }, TASK, { v: refusedBy('FAIL sum'), report: REPORT }, fresh());
    expect('outcome' in stopped && !stopped.outcome.ok && stopped.outcome.error).toBe('verifier: test failed — the owner stopped it — it said last: FAIL sum');
    const nobody = bootHarness();
    answering(nobody, WITHDRAWN);
    const gone = await afterRefusal({ ...nobody, judge }, TASK, { v: refusedBy('FAIL sum'), report: REPORT }, fresh());
    // A card nobody answered pauses the task with the reason, never fails it.
    expect('outcome' in gone && !gone.outcome.ok && gone.outcome.error).toBe(pausedOutcome('verifier: test failed — nobody answered the card — it said last: FAIL sum'));
  });
});

describe('the dial taking the card', () => {
  it('has the judge answer again as it would have with nobody to ask', async () => {
    const h = bootHarness();
    h.bus.subscribe((e) => {
      if (e.type === 'question.asked') h.asker.unask();
    });
    const { judge, asked } = judgeSaying({ recourse: (ask) => (ask.canAsk ? { kind: 'ask' } : { kind: 'accept', why: 'the check is the environment’s' }) });
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('EADDRINUSE'), report: REPORT }, fresh());
    expect(asked.recourse.map((a) => a.canAsk)).toEqual([true, false]);
    expect('outcome' in next && next.outcome.ok).toBe(true);
    const card = h.seen.find((e) => e.type === 'question.answered');
    expect(card?.type === 'question.answered' && card.answer).toBe(UNASKED);
  });
});

// 2026-10-14: at load 64 to 85 the whole-repo checks hit their caps and refused #188 and #190, whose own tests passed.
describe('a verdict refused by timeouts alone', () => {
  const late: Verification = { passed: false, timedOut: true, checks: [{ name: 'test', ok: true, scoped: true, evidence: 'ok' }, { name: 'lint', ok: false, timedOut: true, evidence: 'timed out, not failed — stopped at 5 min' }] };
  const judged = (): ReturnType<typeof judgeSaying> => judgeSaying({ recourse: { kind: 'kill', why: 'never asked' } });

  it('raises retry · accept, never asks the judge, and accept takes the work', async () => {
    const h = bootHarness();
    answering(h, 'accept');
    const { judge, asked } = judged();
    const next = await afterRefusal({ ...h, judge }, TASK, { v: late, report: REPORT }, fresh());
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' && [card.text, card.options]).toEqual(['`lint` timed out — not failed; nothing failed', ['retry', 'accept']]);
    expect(asked.recourse).toEqual([]);
    expect('outcome' in next && next.outcome.ok).toBe(true);
  });

  it('charges a timeout retry; a stopped task is held, never the verifier’s failure', async () => {
    const back = bootHarness();
    answering(back, 'retry');
    const l = fresh();
    const sent = await afterRefusal({ ...back, judge: judged().judge }, TASK, { v: late, report: REPORT }, l);
    expect('retry' in sent && sent.retry).toContain('nothing failed: lint timed out at its cap');
    expect(l.retries).toBe(1);
    const gone = bootHarness();
    answering(gone, WITHDRAWN);
    const held = await afterRefusal({ ...gone, judge: judged().judge }, TASK, { v: late, report: REPORT }, fresh());
    expect('outcome' in held && !held.outcome.ok && held.outcome.error).toBe('held: lint timed out — the task was stopped');
  });

  it('in full-auto takes work whose scoped checks passed, and says so on the row', async () => {
    const h = bootHarness();
    const next = await afterRefusal({ ...h, judge: judged().judge, nobodyAsked: () => true }, TASK, { v: late, report: REPORT }, fresh());
    expect('outcome' in next && next.outcome.ok).toBe(true);
    expect(h.seen.some((e) => e.type === 'question.asked')).toBe(false);
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual(['accepted with full checks timed out: lint — its scoped checks passed']);
  });

  // 10-28/29: six near test runs killed at their 5 min cap were put to a probe as failed tests and held
  // "test unresolved — it named no failing test file", though nothing failed.
  it('takes a scoped test check killed at its cap here, never run on the starting commit; full-auto takes it too, said so', async () => {
    const capped: Verification = { passed: false, checks: [{ name: 'test', ok: false, tests: true, scoped: true, timedOut: true, evidence: 'timed out, not failed — stopped at 5m00s: it ran past its time' }] };
    const probes: unknown[] = [];
    const onBase: ReadBase = (_id, red) => { probes.push(...red); return Promise.resolve({ branch: '', red: [], since: [] }); };
    const h = bootHarness();
    answering(h, 'accept');
    const next = await afterRefusal({ ...h, judge: judged().judge, onBase }, TASK, { v: capped, report: REPORT }, fresh());
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' && card.text).toBe('`test` timed out — not failed; nothing failed');
    expect('outcome' in next && next.outcome.ok).toBe(true);
    const auto = bootHarness();
    // A check that ran past its time failed nothing: with nobody to ask it is taken, never held, and says so.
    const held = await afterRefusal({ ...auto, judge: judged().judge, onBase, nobodyAsked: () => true }, TASK, { v: capped, report: REPORT }, fresh());
    expect('outcome' in held && held.outcome.ok).toBe(true);
    expect(auto.seen.some((e) => e.type === 'question.asked')).toBe(false);
    const said = 'accepted with full checks timed out: test — it ran past its time and failed nothing, and no scoped run of it passed';
    expect(auto.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([said]);
    // A passing scoped lint vouches for no test: it is taken in the same words, never as a scoped pass.
    const linted: Verification = { passed: false, checks: [{ name: 'lint', ok: true, scoped: true, evidence: 'ok' }, ...capped.checks] };
    const lintH = bootHarness();
    const kept = await afterRefusal({ ...lintH, judge: judged().judge, onBase, nobodyAsked: () => true }, TASK, { v: linted, report: REPORT }, fresh());
    expect('outcome' in kept && kept.outcome.ok).toBe(true);
    expect(lintH.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([said]);
    expect(probes).toEqual([]);
  });
});

/** A refused test check, and what the starting commit says of it. */
const RED: Check = { name: 'test', ok: false, tests: true, evidence: 'FAIL sum.test.mjs > adds', failing: ['sum.test.mjs'] };
const TEST_RUN = { name: 'test', run: 'node --test sum.test.mjs' };
const onBase = (red: Awaited<ReturnType<ReadBase>>['red']): ReadBase => () => Promise.resolve({ branch: 'main', red, since: [] });
const alerts = (h: ReturnType<typeof bootHarness>): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []));
/** `RED` sent back once with what it said, and the same red again ending the task failed with its words. */
const backThenFailed = async (deps: Parameters<typeof afterRefusal>[0]): Promise<void> => {
  const l = fresh(), refused = { v: { passed: false, checks: [RED] }, report: REPORT };
  const back = await afterRefusal(deps, TASK, refused, l);
  expect('retry' in back ? back.retry : '').toContain('- test: FAIL sum.test.mjs > adds');
  expect(l.retries).toBe(1);
  expect(await afterRefusal(deps, TASK, refused, l)).toEqual({ outcome: err('verifier: test failed — the same check refused it twice with the same output — it said last: FAIL sum.test.mjs > adds') });
};

describe('a red check not told apart from its red before the task began', () => {
  const notTold = (more: BaseRed['since'] = []): ReadBase => () => Promise.resolve({ branch: 'main', red: [], since: [{ name: 'test', since: { kind: 'unread', why: SINCE_DIFFERS, then: 'ImportError: no module y' } }, ...more] });
  const refused = { v: refusedBy('ImportError: no module x'), report: REPORT };
  /** A check that only ran past its time, naming no failing file: nothing new is known of it either. */
  const LATE: Check = { name: 'e2e', ok: false, timedOut: true, evidence: 'stopped at 5m00s: it ran past its time' };
  const LATE_SAID = '`e2e` timed out — not failed; nothing failed';

  it.each([
    { what: 'alone', late: [], said: '' },
    { what: 'beside a check that only ran past its time, the card saying which is which', late: [LATE], said: `; ${LATE_SAID}` },
  ])('goes back once in the task’s life with what it printed there, then is held on the user’s card, never failed: $what', async ({ late, said }) => {
    const h = answering(bootHarness(), 'accept'), { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: 'not getting there' } }), l = fresh();
    const deps = { ...h, judge, onBase: notTold(), nobodyAsked: () => true }, both = { ...refused, v: { passed: false, checks: [...refused.v.checks, ...late] } };
    const back = await afterRefusal(deps, TASK, both, l);
    const retry = 'retry' in back ? back.retry : '';
    expect(retry).toContain(`- test was red on the commit this task began from too, and the two runs could not be told apart: ${SINCE_DIFFERS}; the last lines it printed there:\n    ImportError: no module y`);
    expect(retry.endsWith(`\n${UNREAD_ASK}`)).toBe(true);
    expect([l.retries, l.unreadSent, asked.recourse.length, h.seen.some((e) => e.type === 'question.asked')]).toEqual([0, true, 0, false]);
    // Any later round, a review's fix round as much as the next: held for the user, whatever the dial.
    const held = await afterRefusal(deps, TASK, both, l);
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' ? card.text.split('\n')[0] : '').toBe(unreadHeld(`${notToldApart(['test'])}${said}`));
    expect([held, asked.recourse.length]).toEqual([{ outcome: ok(REPORT) }, 0]);
    // One placement a round, each naming every red check by what its round knew of it.
    expect(placements(h)).toEqual([0, 1].map(() => [{ name: 'test', since: 'unread' }, ...late.map((c) => ({ name: c.name, since: 'late' }))]));
  });

  it('spends no round beside a new failure: the rounds, the same failure again and the failed row are the new one’s', async () => {
    const h = bootHarness(), l = fresh();
    const lint = (block: string, count: number): Check => ({ name: 'lint', ok: false, evidence: `FAIL a.test.ts > takes\n Tests  ${String(count)} failed | 1 passed`, failedCases: ['a.test.ts > takes'], caseKeys: [['a.test.ts > takes', block]] });
    const round = (test: string, block: string, count: number): Refused => ({ v: { passed: false, checks: [...refusedBy(test).checks, lint(block, count)] }, report: REPORT });
    const deps = { ...h, onBase: notTold([{ name: 'lint', since: { kind: 'new', new: ['a.test.ts > takes'], old: ['a.test.ts > adds'], by: 'names' } }]), nobodyAsked: () => true };
    expect('retry' in (await afterRefusal(deps, TASK, round('ImportError: no module x', 'key of a block: module not found', 2), l))).toBe(true);
    // The same test failing another way is progress, whatever the check not told apart printed.
    expect('retry' in (await afterRefusal(deps, TASK, round('ImportError: no module z', 'key of a block: expected 1 to be 2', 2), l))).toBe(true);
    // The same block with only the old failures' count moved is the same new failure, and the row quotes it, not the check not told apart.
    const ended = await afterRefusal(deps, TASK, round('ImportError: no module q', 'key of a block: expected 1 to be 2', 3), l);
    const error = 'outcome' in ended && !ended.outcome.ok ? ended.outcome.error : '';
    expect([error.includes('the same check refused it twice with the same output'), error.endsWith('it said last: a.test.ts > takes')]).toEqual([true, true]);
  });

  it.each([
    { what: 'alone', late: [], said: '' },
    { what: 'beside a check that only ran past its time', late: [LATE], said: `; ${LATE_SAID}` },
  ])('holds a no-change report on the user’s card at once, its empty branch apart, and never judges it: $what', async ({ late, said }) => {
    const h = answering(bootHarness(), 'accept'), { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: 'not getting there' } }), l = fresh();
    const idle = { ...REPORT, changes: [], summary: 'Nothing to do: the sum already passes' };
    const next = await afterRefusal({ ...h, judge, onBase: notTold(), nobodyAsked: () => true }, TASK, { v: { passed: false, checks: [bare('nothing was committed — the branch is exactly its base'), ...refusedBy('ImportError: no module x').checks, ...late] }, report: idle }, l);
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' ? card.text : '').toBe(`finished with no change — ${notToldApart(['test'])}${said}`);
    expect([next, l.retries, l.unreadSent, asked.recourse.length]).toEqual([{ outcome: ok(idle) }, 0, undefined, 0]);
  });
});

describe('a red check whose run was refused a host', () => {
  it('goes back to the worker with what was refused beside what failed, and asks nobody', async () => {
    const h = bootHarness(), l = fresh();
    const next = await afterRefusal({ ...h, judge: judgeSaying({ recourse: { kind: 'retry', note: 'fix it' } }).judge, onBase: onBase([]) }, TASK, { v: { passed: false, checks: [{ ...RED, refused: ['telemetry.example', 'cdn.example'] }] }, report: REPORT }, l);
    expect('retry' in next ? next.retry : '').toContain('- test: FAIL sum.test.mjs > adds\n· while it ran it was refused telemetry.example, cdn.example');
    expect([l.retries, h.seen.some((e) => e.type === 'question.asked')]).toEqual([1, false]);
  });
});

describe('a check already red before the task began', () => {
  /** The judge as the daemon builds it, its model answering whether the task asked for the check to pass: `asked` in
   *  turn, the last one for every later call. `asks` counts the calls. */
  const judgeOn = ({ asked }: { readonly asked: boolean | readonly boolean[] }): { readonly judge: Arbiter; readonly asks: () => number } => {
    let n = 0;
    const said = typeof asked === 'boolean' ? [asked] : asked;
    return { judge: arbiterOn(() => () => { n += 1; return Promise.resolve(ok(JSON.stringify({ asked: said[Math.min(n, said.length) - 1] }))); }), asks: () => n };
  };
  it('is set apart as any other where its run was refused a host too', async () => {
    const h = bootHarness();
    const next = await afterRefusal({ ...h, judge: judgeOn({ asked: false }).judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]) }, TASK, { v: { passed: false, checks: [{ ...RED, refused: ['telemetry.example'] }] }, report: REPORT }, fresh());
    expect([('outcome' in next) && next.outcome.ok, h.seen.some((e) => e.type === 'question.asked')]).toEqual([true, false]);
  });
  it('is set apart where the task did not ask for it to pass: the report is taken, said still red as before, with no retry', async () => {
    const h = bootHarness(), { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: 'not asked' } }), l = fresh();
    const next = await afterRefusal({ ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]) }, TASK, { v: { passed: false, checks: [RED] }, report: REPORT }, l);
    expect(next).toEqual({ outcome: ok(REPORT) });
    expect([l.retries, asked.recourse, asked.wanted]).toEqual([0, [], [{ taskId: '1', task: TASK.line, owner: '', check: 'test', run: 'node --test sum.test.mjs' }]]);
    expect(alerts(h)).toEqual(['still red, as before: 1 test already failing on main — the verifier: test failed the same way before this task began']);
    // Placed before the report is taken, so the work that ends done over an old red is on record.
    expect(placements(h)).toEqual([[{ name: 'test', since: 'before', apart: true }]]);
  });

  it('beside a red of the task’s own, only that one goes back to the worker', async () => {
    const h = bootHarness(), types: Check = { name: 'typecheck', ok: false, evidence: 'TS2322: expected number' };
    const next = await afterRefusal({ ...h, judge: judgeOn({ asked: false }).judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]) }, TASK, { v: { passed: false, checks: [RED, types] }, report: REPORT }, fresh());
    expect('retry' in next ? next.retry : '').toContain('TS2322: expected number');
    expect('retry' in next ? next.retry : '').not.toContain('sum.test.mjs');
    // A check the starting commit gave no verdict on is said to have none, never left out.
    expect(placements(h)).toEqual([[{ name: 'test', since: 'before', apart: true }, { name: 'typecheck', since: 'none' }]]);
    expect(alerts(h)).toEqual(['test failed the same way before this task began — not sent back to the worker']);
  });

  it.each([
    ['cannot say how many cases fail', { tests: 0 }, {}, ''],
    ['was stopped at its time limit', { tests: 1 }, { timedOut: true }, '; test stopped at its time limit, so not all of it ran'],
  ] as const)('is never said as a pass where its run %s', async (_what, red, check, more) => {
    const h = bootHarness();
    const next = await afterRefusal({ ...h, judge: judgeSaying({}).judge, onBase: onBase([{ ...TEST_RUN, ...red }]) }, TASK, { v: { passed: false, checks: [{ ...RED, ...check }] }, report: REPORT }, fresh());
    expect(next).toEqual({ outcome: ok(REPORT) });
    expect(alerts(h)).toEqual([`accepted over red checks: test — the verifier: test failed the same way before this task began${more}`]);
  });

  it('goes back to the worker where the task asked for it to pass, and the same red again ends the task failed with what it said', async () => {
    // Its model would say no the second time: the answer kept from the first round is the one every later round reads.
    const h = bootHarness(), { judge, asks } = judgeOn({ asked: [true, false] });
    await backThenFailed({ ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]), nobodyAsked: () => true });
    expect(asks()).toBe(1);
    expect(alerts(h)).toEqual(['test failed the same way before this task began, and the task asked for it to pass — the worker’s to answer']);
  });

  it('is asked again once the user has spoken to the task since, their words shown, and goes back where they asked for it', async () => {
    const h = recordedHarness(), { judge, asked } = judgeSaying({ wanted: ok(false) }), l = fresh();
    const deps = { ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]), nobodyAsked: () => true }, refused = { v: { passed: false, checks: [RED] }, report: REPORT };
    expect(await afterRefusal(deps, TASK, refused, l)).toEqual({ outcome: ok(REPORT) });
    expect(await afterRefusal(deps, TASK, refused, l)).toEqual({ outcome: ok(REPORT) });
    h.bus.emit({ type: 'task.told', taskId: '1', text: 'also make the failing test suite green' });
    const again = { ...refused, v: { passed: false, checks: [{ ...RED, evidence: 'FAIL sum.test.mjs > adds two' }] } };
    const back = await afterRefusal({ ...deps, judge: arbiterOn(() => () => Promise.resolve(ok('{"asked": true}'))) }, TASK, again, l);
    expect('retry' in back ? back.retry : '').toContain('- test: FAIL sum.test.mjs > adds two');
    expect(asked.wanted.map((a) => a.owner)).toEqual(['']);
    expect(l.wanted?.asked).toEqual({ test: true });
  });

  // What a brief Briefy wrote asks of an old red is known when it is filed: no model reads it. A fix asks only the reds it
  // names, so its words are still read.
  it.each([
    ['declares the checks (`/checks ci`)', { kind: 'command', ref: '/checks' }, 0],
    ['resolves a conflict', { kind: 'land', ref: '7' }, 0],
    ['turns the queue’s reds green', { kind: 'queue-fix', ref: 'g1' }, 1],
  ] as const)('is set apart by the filing, or read by the judge, where Briefy wrote the brief that %s', async (_what, origin, judged) => {
    const h = bootHarness(), { judge, asks } = judgeOn({ asked: false });
    const id = h.store.addTaskFrom(origin, 'a brief Briefy wrote', 'implement');
    const task = { ...TASK, taskId: id.ok ? id.value : '' };
    const next = await afterRefusal({ ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]), nobodyAsked: () => true }, task, { v: { passed: false, checks: [RED] }, report: REPORT }, fresh());
    expect([asks(), next]).toEqual([judged, { outcome: ok(REPORT) }]);
  });

  it('is set apart by the filing for a conflict fix inside a goal the user gave protected words', async () => {
    const h = recordedHarness(), { judge, asks } = judgeOn({ asked: true });
    const request = h.store.takeRequest('', 'goal-line', 'Build export and import');
    if (!request.ok) throw request.error;
    const goal = fileParentGoal(h.store, { origin: { kind: 'typed', ref: 'goal-line' }, line: 'Build export and import', owner: 'Never change rounding.', parent: { repo: '', ref: 'goal-line', at: request.value.request.at, origin: 'front' } });
    const id = h.store.addTaskFrom({ kind: 'land', ref: '7' }, 'Bring your branch into this work', 'implement');
    if (!goal.ok || !id.ok) throw new Error('not filed');
    expect(h.store.updateTask(id.value, { goalId: goal.value }).ok).toBe(true);
    const next = await afterRefusal({ ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]), nobodyAsked: () => true }, { ...TASK, taskId: id.value }, { v: { passed: false, checks: [RED] }, report: REPORT }, fresh());
    expect([asks(), next]).toEqual([0, { outcome: ok(REPORT) }]);
  });

  it('puts a brief Briefy wrote to the judge once the user has spoken to the task since', async () => {
    const h = recordedHarness(), { judge, asks } = judgeOn({ asked: true });
    const id = h.store.addTaskFrom({ kind: 'command', ref: '/checks' }, 'declare the checks', 'implement'), taskId = id.ok ? id.value : '';
    h.bus.emit({ type: 'task.told', taskId, text: 'and make the failing suite green too' });
    const next = await afterRefusal({ ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]), nobodyAsked: () => true }, { ...TASK, taskId }, { v: { passed: false, checks: [RED] }, report: REPORT }, fresh());
    expect(['retry' in next, asks()]).toEqual([true, 1]);
  });

  it('shows the judge what the user has said to the task', async () => {
    const h = recordedHarness(), { judge, asked } = judgeSaying({ wanted: ok(false) });
    h.bus.emit({ type: 'task.told', taskId: '1', text: 'also make the failing test suite green' });
    await afterRefusal({ ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]) }, TASK, { v: { passed: false, checks: [RED] }, report: REPORT }, fresh());
    expect(asked.wanted[0]?.owner).toContain('you said: also make the failing test suite green');
  });

  it('stays the worker’s, said why, where the judge’s model gives no answer, and is asked again the next round', async () => {
    let asks = 0;
    const h = bootHarness(), judge = arbiterOn(() => () => { asks += 1; return Promise.resolve(ok('yes, it did')); });
    await backThenFailed({ ...h, judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]), nobodyAsked: () => true });
    const unheard = 'test failed the same way before this task began, and the judge could not say whether the task asked for it to pass (test: its model answered something other than {"asked": true} or {"asked": false}) — the worker’s to answer';
    expect([asks, alerts(h)]).toEqual([2, [unheard, unheard]]);
  });

  it('is set apart, said why, where no model is set up for the judge, and nothing is kept, so a later round asks', async () => {
    const h = bootHarness(), l = fresh();
    const next = await afterRefusal({ ...h, onBase: onBase([{ ...TEST_RUN, tests: 1 }]) }, TASK, { v: { passed: false, checks: [RED] }, report: REPORT }, l);
    expect([next, l.retries, l.wanted]).toEqual([{ outcome: ok(REPORT) }, 0, undefined]);
    expect(alerts(h)).toEqual(['still red, as before: 1 test already failing on main — the verifier: test failed the same way before this task began; no model is set up for the judge, so none could be asked whether the task asked for test to pass']);
  });
});

// A report that claims no change is taken as nothing to do only where the checks run on its unchanged tree leave nothing
// of the task's own red: the ones that passed, ran past their time or were red before it began are named in its note.
describe('an empty branch whose report claims no change, beside what its checks said of the unchanged tree', () => {
  const BARE = bare('nothing was committed — the branch is exactly its base, so there is nothing to merge'), IDLE: Report = { ...REPORT, changes: [], summary: 'It is there already' };
  const NOTE = 'nothing to do here: “It is there already” — finished with no change';

  // A red declared check holds: red on the unchanged tree as before the task, it is the person's to take or send back,
  // on full-auto too, where the task did not ask for it to pass. No recourse is judged, and no worker round is spent until they say so.
  it.each([
    ['accept', { outcome: ok(IDLE) }, [`${NOTE}; test failed the same way before this task began — ${OWNER_ACCEPTED}`]],
    [WITHDRAWN, { outcome: err('held: finished with no change — test failed the same way before this task began — the task was stopped') }, []],
  ] as const)('is held on the user’s card where a check is red as before the task, whatever the dial: %s', async (answer, ending, notes) => {
    const h = answering(bootHarness(), answer), { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: 'not asked' } }), l = fresh();
    const next = await afterRefusal({ ...h, judge, nobodyAsked: () => true, onBase: onBase([{ ...TEST_RUN, tests: 1 }]) }, TASK, { v: { passed: false, checks: [BARE, RED] }, report: IDLE }, l);
    expect(next).toEqual(ending);
    expect([l.retries, asked.recourse, asked.wanted.length]).toEqual([0, [], 1]);
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' && [card.text, card.options]).toEqual(['finished with no change — test failed the same way before this task began', ['retry', 'accept']]);
    expect(alerts(h)).toEqual(notes);
  });

  it('goes back with both rows where the user sends it back from that card', async () => {
    const h = answering(bootHarness(), 'retry');
    const next = await afterRefusal({ ...h, judge: judgeSaying({}).judge, onBase: onBase([{ ...TEST_RUN, tests: 1 }]) }, TASK, { v: { passed: false, checks: [BARE, RED] }, report: IDLE }, fresh());
    expect('retry' in next ? next.retry : '').toContain('- committed: nothing was committed — the branch is exactly its base, so there is nothing to merge\n- test: FAIL sum.test.mjs > adds');
  });

  it('goes back with both named where a red check was not red before the task, or is the task’s own to turn green', async () => {
    const h = bootHarness();
    const next = await afterRefusal({ ...h, onBase: onBase([]) }, TASK, { v: { passed: false, checks: [BARE, RED] }, report: IDLE }, fresh());
    expect('retry' in next ? next.retry : '').toContain('- committed: nothing was committed — the branch is exactly its base, so there is nothing to merge\n- test: FAIL sum.test.mjs > adds');
    expect(alerts(h)).toEqual([]);
  });

  it('ends done at once only where every check passed, and names them', async () => {
    const h = bootHarness(), { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: 'not asked' } });
    const checks: readonly Check[] = [BARE, { name: 'lint', ok: true, declared: true, evidence: 'clean' }, { name: 'docs', ok: true, declared: true, ungated: true, evidence: 'not applicable' }];
    expect(await afterRefusal({ ...h, judge }, TASK, { v: { passed: false, checks }, report: IDLE }, fresh())).toEqual({ outcome: ok(IDLE) });
    expect([asked.recourse, alerts(h)]).toEqual([[], [`${NOTE}; lint passed on the unchanged tree`]]);
  });

  // A check that only ran past its time proved nothing of the unchanged tree: the timed-out card, as for any work.
  it('puts a check that only ran past its time to the timed-out card, never a done with a note', async () => {
    const h = answering(bootHarness(), 'accept');
    const checks: readonly Check[] = [BARE, { name: 'test', ok: false, declared: true, timedOut: true, evidence: 'timed out' }];
    expect(await afterRefusal(h, TASK, { v: { passed: false, checks }, report: IDLE }, fresh())).toEqual({ outcome: ok(IDLE) });
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' && card.text).toBe('`test` timed out — not failed; nothing failed');
    expect(alerts(h)).toEqual([`accepted with full checks timed out: test — ${OWNER_ACCEPTED}`]);
  });
});

it('a failure that is new goes back to the worker that made it, and the same one again ends the task with its words', async () => {
  await backThenFailed({ ...bootHarness(), onBase: onBase([]), nobodyAsked: () => true });
});
