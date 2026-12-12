// A refused report, judged (fix 3, gate a): what each of the judge's four words does to the task, what the judge
// is shown, and the card an `ask` raises.
import { describe, expect, it, vi } from 'vitest';
import type { Recourse } from './arbiter.js';
import { UNASKED, WITHDRAWN } from './ask.js';
import { answering, bootHarness, judgeSaying, recordedHarness, settled } from './fixture.js';
import { failingOf } from './check-words.js';
import { fileHeal, isHealLine } from './main-watch.js';
import { afterRefusal, goalRedCarry, type Refusals } from './recourse.js';
import { createRootCause } from './root-cause.js';
import { taskRows } from '../memory/store.js';
import type { StartTask } from '../tools/types.js';
import { parseWorkerOutput, type Report } from '../workers/report.js';
import type { Check, Verification } from './verify.js';
import type { Evidence, Probe } from './throw-probe.js';
import { announce, pausedOutcome } from './legs.js';
import { fakeCompletion } from './completion-fixture.js';
import { err, ok } from '../core/result.js';
import { parseBriefLine } from '../core/intent.js';
import { doneRows } from '../ui/screens/done-card.js';
import { textOf } from '../ui/paint/model.js';
import type { Profile } from './modes.js';
import { KILL as CAPS } from '../core/budgets.js';
import type { Gh } from './gh.js';
import { publishes } from './pr-auto.js';
import { fixtureRepo, gitSync } from '../workers/fixture.js';

const REPORT: Report = { kind: 'report', summary: 'done: the sum test passes', changes: [{ path: 'sum.mjs', kind: 'modified', note: '' }], decisions: ['kept node:test'], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };

const refusedBy = (evidence: string): Verification => ({ passed: false, checks: [{ name: 'committed', ok: true, evidence: 'clean' }, { name: 'test', ok: false, evidence }] });

const fresh = (): Refusals => ({ retries: 0, refused: '' });
/** The main watch's gate a red already on the base is filed as a heal past (`main-watch.ts healHeld`): full-auto, in a
 *  repo that publishes. */
const HEALING = { dial: (): Profile => 'full-auto', publishes: (): Promise<boolean> => Promise.resolve(true) };
const TASK = { taskId: '1', line: 'fix the sum\nSpec:\nSize: small\nEvidence: x' };

const uncheckedTest: Check = { name: 'test', ok: false, unrun: true, notChecked: true, evidence: 'not run — not checked — selection failed; missing selector' };

it('sends all-unrun checks to the judge, which may ask for a retry', async () => {
  const h = bootHarness();
  const { judge, asked } = judgeSaying({ recourse: { kind: 'retry', note: 'repair the declared selector' } });
  const checks = [uncheckedTest, { ...uncheckedTest, name: 'integration' }];
  const l = fresh();
  const next = await afterRefusal({ ...h, judge }, TASK, { v: { passed: false, checks }, report: REPORT }, l);
  expect('retry' in next ? next.retry : '').toContain('The judge’s note: repair the declared selector');
  expect(asked.recourse[0]?.failed).toEqual(checks.map((c) => ({ name: c.name, tail: c.evidence })));
  expect(l.retries).toBe(1);
});

describe('what the judge’s word does to the task', () => {
  it.each([
    ['Nothing to do here: a greeting\nasks for no repo change', 'a greeting asks for no repo change'],
    ['Nothing to do. a greeting asks for no repo change', 'a greeting asks for no repo change'],
    ['Nothing to do — a greeting asks for no repo change', 'a greeting asks for no repo change'],
    ['Nothing to do here — a greeting asks for no repo change', 'a greeting asks for no repo change'],
    ['Nothing to do here a greeting asks for no repo change', 'a greeting asks for no repo change'],
    ['Nothing to do a greeting asks for no repo change', 'a greeting asks for no repo change'],
    ['nothing to do here: the flag is already on', 'the flag is already on'],
    ['Nothing to do here: 已完成', '已完成'],
    ['Nothing to do  here:  the flag\tis on', 'the flag is on'],
    ['Nothing to do. Here the flag is on', 'the flag is on'],
    ['Nothing to do: it is there already', 'it is there already', 'no change was committed — the branch has commits, and every file is as its base has it, so there is nothing to merge'],
  ])('finishes an enabled honest no-change report as it said, a note on its row, never a pause: %s', async (summary, reason, evidence = 'nothing was committed — the branch is exactly its base, so there is nothing to merge') => {
    const h = bootHarness();
    h.store.ensureTask('1', 'Hello', 'implement');
    const { judge, asked } = judgeSaying({ recourse: { kind: 'accept', why: 'must not reach the judge' } });
    const report = { ...REPORT, changes: [], summary };
    const next = await afterRefusal({ ...h, config: () => ({ ownCalls: { [h.repo]: 'on' } }), judge }, TASK, {
      v: { passed: false, checks: [{ name: 'committed', ok: false, evidence }] },
      report,
    }, fresh());
    expect(next).toEqual({ outcome: ok(report) });
    expect(asked.recourse).toEqual([]);
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([`nothing to do here: ${reason} — finished with no change`]);
  });

  it.each([
    ['off', 'Nothing to do: a greeting', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here', [], 'nothing was committed — the branch is exactly its base'],
    ['on', '...', [], 'nothing was committed — the branch is exactly its base'],
    ['on', ': +', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here...', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here: — ...', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here: +', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here: 42', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here: a + b', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here —', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do —', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here :', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here .', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here -', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here:\n  ', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do  here', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do\there', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do. Here', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do: here.', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do... here.', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do here here', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to doing: a greeting', [], 'nothing was committed — the branch is exactly its base'],
    ['on', 'Nothing to do: a greeting', REPORT.changes, 'nothing was committed — the report claims a change'],
    ['on', 'Nothing to do: a greeting', [], 'uncommitted changes in a.txt'],
    ['on', 'done', [], 'nothing was committed — the branch is exactly its base'],
  ] as const)('keeps ordinary refusal for %s / %s / %j / %s', async (word, summary, changes, evidence) => {
    const h = bootHarness();
    const { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: 'the refusal stands' } });
    const next = await afterRefusal({ ...h, config: () => ({ ownCalls: { [h.repo]: word } }), judge }, TASK, {
      v: { passed: false, checks: [{ name: 'committed', ok: false, evidence }] },
      report: { ...REPORT, changes: [...changes], summary },
    }, fresh());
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
});

/** What the judge is shown after these decisions were made — persisted the way `boot.ts` persists the bus, because the
 *  judge reads the decisions off the store's log. */
const judgedAfter = async (decided: (bus: ReturnType<typeof bootHarness>['bus'], allowed: (taskId: string, what: string) => void) => void): Promise<ReturnType<typeof judgeSaying>['asked']['recourse'][number] | undefined> => {
  const h = recordedHarness();
  decided(h.bus, (taskId, what) => h.bus.emit({ type: 'supervisor.decided', taskId, what, outcome: 'allowed', rule: '', lift: '', until: 0, routine: true }));
  await settled();
  const { judge, asked } = judgeSaying({ recourse: { kind: 'kill', why: '' } });
  await afterRefusal({ ...h, judge, nobodyAsked: () => true }, TASK, { v: refusedBy('FAIL sum'), report: REPORT }, fresh());
  return asked.recourse[0];
};

describe('what the judge is shown', () => {
  it('the task’s own line without its spec, the failing check, the report, and the decisions briefy made for it', async () => {
    const shown = await judgedAfter((bus, allowed) => {
      allowed('1', 'allowed npm test');
      allowed('2', 'another task’s');
      bus.emit({ type: 'decision.made', taskId: '1', question: 'which runner?', answer: 'node:test', reason: 'the repo has it', until: 0, rule: '' });
    });
    const asked = { recourse: [shown] };
    expect(asked.recourse[0]?.line).toBe('fix the sum');
    expect(asked.recourse[0]?.failed).toEqual([{ name: 'test', tail: 'FAIL sum' }]);
    expect(asked.recourse[0]?.report).toBe('done: the sum test passes\ndecisions: kept node:test');
    expect(asked.recourse[0]?.decided).toEqual(['allowed: allowed npm test', 'answered “which runner?” with “node:test” — the repo has it']);
    expect(asked.recourse[0]?.canAsk).toBe(false);
  });

  // 2026-09-25 (heavy workspaces): the decisions were the repo's newest forty with this task's kept; a busy crew's
  // pushed task 1's out and the judge raised a question the supervisor had already settled.
  it('the task’s own decisions, however many the rest of the crew made since', async () => {
    const shown = await judgedAfter((_bus, allowed) => {
      allowed('1', 'allowed npm test');
      for (let i = 0; i < 60; i += 1) allowed(String(100 + i), 'another task’s');
    });
    expect(shown?.decided).toEqual(['allowed: allowed npm test']);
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

describe('the owner’s card, when the judge says ask', () => {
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

  it('a line typed at the card is the retry’s note — the owner telling the worker what to do, never a kill', async () => {
    const h = bootHarness();
    answering(h, 'serve on $PORT, not 5000');
    const { judge } = judgeSaying({ recourse: { kind: 'ask' } });
    const l = fresh();
    const next = await afterRefusal({ ...h, judge }, TASK, { v: refusedBy('EADDRINUSE :5000'), report: REPORT }, l);
    expect('retry' in next && next.retry).toContain('The judge’s note: serve on $PORT, not 5000');
    expect(l.retries).toBe(1);
  });

  it('retry sends it back on the owner’s word; kill, or nobody answering, stops it', async () => {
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
    // A card nobody answered pauses the task with the reason, never fails it (owner, 2026-12-05).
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

  // 10-28/29: six near test runs killed at their 5 min cap were put to the throw-probe as failed tests and held
  // "test unresolved — it named no failing test file", though nothing failed.
  it('takes a scoped test check killed at its cap here, never to the throw-probe; full-auto takes it too, said so', async () => {
    const capped: Verification = { passed: false, checks: [{ name: 'test', ok: false, tests: true, scoped: true, timedOut: true, evidence: 'timed out, not failed — stopped at 5m00s: it ran past its time' }] };
    const probes: unknown[] = [];
    const probe: Probe = (...args) => { probes.push(args); return Promise.resolve([]); };
    const h = bootHarness();
    answering(h, 'accept');
    const next = await afterRefusal({ ...h, judge: judged().judge, probe }, TASK, { v: capped, report: REPORT }, fresh());
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' && card.text).toBe('`test` timed out — not failed; nothing failed');
    expect('outcome' in next && next.outcome.ok).toBe(true);
    const auto = bootHarness();
    // A check that ran past its time failed nothing: with nobody to ask it is taken, never held, and says so.
    const held = await afterRefusal({ ...auto, judge: judged().judge, probe, nobodyAsked: () => true }, TASK, { v: capped, report: REPORT }, fresh());
    expect('outcome' in held && held.outcome.ok).toBe(true);
    expect(auto.seen.some((e) => e.type === 'question.asked')).toBe(false);
    const said = 'accepted with full checks timed out: test — it ran past its time and failed nothing, and no scoped run of it passed';
    expect(auto.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([said]);
    // A passing scoped lint vouches for no test: it is taken in the same words, never as a scoped pass.
    const linted: Verification = { passed: false, checks: [{ name: 'lint', ok: true, scoped: true, evidence: 'ok' }, ...capped.checks] };
    const lintH = bootHarness();
    const kept = await afterRefusal({ ...lintH, judge: judged().judge, probe, nobodyAsked: () => true }, TASK, { v: linted, report: REPORT }, fresh());
    expect('outcome' in kept && kept.outcome.ok).toBe(true);
    expect(lintH.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([said]);
    expect(probes).toEqual([]);
  });
});

// The owner's quality rule (2026-10-16): a failing test is the worker's only on the throw-probe's word.
describe('a failing test, put to the throw-probe first', () => {
  const red = (also: readonly Verification['checks'][number][] = []): Verification => ({ passed: false, checks: [{ name: 'test', ok: false, evidence: 'FAIL sum.test.mjs', failing: ['sum.test.mjs'] }, ...also] });
  const REACHED: Evidence = { kind: 'reachable', file: 'sum.test.mjs', hits: ['sum.mjs:3'], why: 'green on the base, red with the change' };
  const ZERO: Evidence = { kind: 'zero', file: 'sum.test.mjs', planted: 2, ran: { passed: 0, failed: 1 } };
  const LOAD: Evidence = { kind: 'load', file: 'sum.test.mjs', ran: { passed: 7, failed: 0, failures: [], ms: 26_000 }, output: 'Tests  7 passed (7)' };
  const BASED: Evidence = { kind: 'based', file: 'sum.test.mjs', base: 'b'.repeat(40), run: 'npm test', cases: { head: ['sum.test.mjs > adds'], base: ['sum.test.mjs > adds'] } };
  const UNSURE: Evidence = { kind: 'inconclusive', file: 'sum.test.mjs', why: 'red on the base too' };
  /** The judge's kill, and the verifier's failure it ends in — the prefix the light worker's hand-back reads. */
  const KILL: Recourse = { kind: 'kill', why: 'not getting there' };
  const KILLED = 'verifier: test failed — not getting there — it said last: FAIL sum.test.mjs';
  const probing = (evidence: readonly Evidence[] | Error): { readonly probe: Probe; readonly asked: Parameters<Probe>[1][] } => {
    const asked: Parameters<Probe>[1][] = [];
    return { asked, probe: (_id, tests) => { asked.push(tests); return evidence instanceof Error ? Promise.reject(evidence) : Promise.resolve(evidence); } };
  };
  const unjudged = (): ReturnType<typeof judgeSaying> => judgeSaying({ recourse: { kind: 'accept', why: 'the judge was asked' } });
  const repairGoal = (h: ReturnType<typeof bootHarness>, branch: string | null): string => {
    const goal = h.store.addGoal('fix the sum', '');
    if (!goal.ok) throw goal.error;
    h.store.updateGoal(goal.value, { branch });
    return goal.value;
  };
  /** A refusal of `v` put to a probe that finds `evidence`, before a judge that would take it: `nobody` is full-auto. */
  /** …and `probedWith`, what the probe was asked of. `task` is TASK's place, `says` the judge's word in place of accept. */
  const probedOn = async (evidence: readonly Evidence[] | Error, o: { readonly v?: Verification; readonly nobody?: true; readonly answer?: string; readonly task?: typeof TASK; readonly says?: Recourse; readonly ownCalls?: 'on' | 'off' } = {}): Promise<{ readonly h: ReturnType<typeof bootHarness>; readonly next: Awaited<ReturnType<typeof afterRefusal>>; readonly asked: ReturnType<typeof judgeSaying>['asked']; readonly l: Refusals; readonly probedWith: Parameters<Probe>[1][] }> => {
    const h = bootHarness();
    if (o.answer !== undefined) answering(h, o.answer);
    const { judge, asked } = o.says === undefined ? unjudged() : judgeSaying({ recourse: o.says });
    const l = fresh();
    const { probe, asked: probedWith } = probing(evidence);
    const ownCalls = o.ownCalls;
    const next = await afterRefusal({ ...h, judge, probe, ...(ownCalls === undefined ? {} : { config: () => ({ ownCalls: { [h.repo]: ownCalls } }) }), ...(o.nobody === undefined ? {} : { nobodyAsked: () => true }) }, o.task ?? TASK, { v: o.v ?? red(), report: REPORT }, l);
    return { h, next, asked, l, probedWith };
  };
  /** Nobody ruled on it: the judge was asked for no recourse, and no supervisor decision was said. */
  const undecided = (h: Pick<ReturnType<typeof bootHarness>, 'seen'>, asked: ReturnType<typeof judgeSaying>['asked']): void => {
    expect(asked.recourse).toEqual([]);
    expect(h.seen.some((e) => e.type === 'supervisor.decided')).toBe(false);
  };
  /** A runner's own count of a red run that named no failing file (a crash at load, a runner whose files no words
   *  read). */
  const COUNTED = 'ℹ tests 1\nℹ pass 0\nℹ fail 1';
  const NONE_NAMED = 'inconclusive — it named no failing test file, so nothing was probed';

  const FIRST_ERROR = "Error: EPERM: operation not permitted, mkdir '/repo/.briefy-test'";
  const STARTUP: Evidence = { kind: 'startup', file: 'test', base: 'b'.repeat(40), error: FIRST_ERROR };
  const crashed = (evidence = `${FIRST_ERROR}\n    at Vitest._initializeGlobalSetup`): Verification => ({ passed: false, checks: [{ name: 'test', ok: false, tests: true, evidence }] });

  it.each([
    [FIRST_ERROR, []],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing'", ['sum.test.mjs']],
  ] as const)('startup failure on both branch and base: finishes over red and keeps the caveat on the saved done card: %s, %j', async (error, failing) => {
    const v: Verification = { passed: false, checks: [{ name: 'test', ok: false, tests: true, evidence: `FAIL sum.test.mjs\n${error}`, failing }] };
    const { h, next, asked, l, probedWith } = await probedOn([{ ...STARTUP, error }], { v, ownCalls: 'on', nobody: true });
    expect('outcome' in next && next.outcome.ok).toBe(true);
    expect(probedWith).toEqual([[{ name: 'test', failing, startup: error }]]);
    expect(l.retries).toBe(0);
    expect(asked.recourse).toEqual([]);
    if (!('outcome' in next) || !next.outcome.ok) throw new Error('startup failure was held');
    h.store.ensureTask('1', TASK.line, 'implement');
    announce({ ...h, completion: fakeCompletion(h.store, '1', next.outcome.value, { id: '', verification: v }) }, '1', next.outcome, '');
    const saved = h.store.task('1');
    if (!saved.ok || saved.value === null) throw new Error('no saved task');
    const report = parseWorkerOutput(saved.value.report);
    if (report?.kind !== 'report') throw new Error('no saved report');
    expect(doneRows({ report, span: '', word: 'done', id: '1', open: true }, 200).map(textOf).join('\n')).toContain(`tests could not start here: ${error}`);
    expect(h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : [])).toEqual([`accepted over red checks: test — the throw-probe: tests could not start here: ${error}`]);
  });

  it.each([
    { other: false, setup: false },
    { other: true, setup: false },
    { other: false, setup: true },
    { other: true, setup: true },
  ])('an unavailable probe stays unresolved beside normal checks, other red check: $other, setup error: $setup', async ({ other, setup }) => {
    const why = setup ? 'EACCES: probe checkout is unreadable' : "the base did not load — Cannot find package 'dep'";
    const proof = `sum.test.mjs: could not check — ${why}`;
    const { h, next, asked } = await probedOn(setup ? new Error(why) : [{ kind: 'unavailable', file: 'sum.test.mjs', why }], {
      nobody: true,
      v: red(other ? [{ name: 'typecheck', ok: false, evidence: 'TS2322' }] : []),
      says: { kind: 'retry', note: 'fix the types' },
    });
    if (other) {
      expect(asked.recourse.map((a) => a.failed)).toEqual([[{ name: 'typecheck', tail: 'TS2322' }]]);
      expect('retry' in next && next.retry).toContain('- typecheck: TS2322');
    } else {
      expect(next).toEqual({ outcome: err(`held: test unresolved — ${proof}`) });
      expect(asked.recourse).toEqual([]);
      expect(h.seen.filter((e) => e.type === 'task.alert')).toEqual([]);
    }
    expect(h.seen.filter((e) => e.type === 'supervisor.decided')).toEqual([]);
  });

  it.each([
    { mode: 'automatic', nobody: true as const, startup: false },
    { mode: 'card', answer: 'accept', startup: false },
    { mode: 'automatic', nobody: true as const, startup: true },
    { mode: 'card', answer: 'accept', startup: true },
  ])('all red tests could not be probed: held with evidence, never accepted in $mode, startup: $startup', async (options) => {
    const why = options.startup ? 'the base did not start tests or show the same startup error' : 'probe checkout is unreadable';
    const file = options.startup ? 'test' : 'sum.test.mjs';
    const otherFile = options.startup ? 'unit' : 'other.test.mjs';
    const proof = `${file}: could not check — ${why}`;
    const otherProof = `${otherFile}: could not check — ${why}`;
    const startup = options.startup ? `\n${FIRST_ERROR}` : '';
    const v = red([
      { name: 'unit', ok: false, evidence: `FAIL other.test.mjs${startup}`, failing: ['other.test.mjs'] },
      { name: 'committed', ok: true, evidence: 'clean' },
    ]);
    const { h, next, asked, l, probedWith } = await probedOn([
      { kind: 'unavailable', file, why },
      { kind: 'unavailable', file: otherFile, why },
    ], { ...options, ownCalls: 'on', v: { ...v, checks: v.checks.map((c) => c.name === 'test' ? { ...c, evidence: `${c.evidence}${startup}` } : c) } });
    expect(probedWith).toEqual([[
      { name: 'test', failing: ['sum.test.mjs'], ...(options.startup ? { startup: FIRST_ERROR } : {}) },
      { name: 'unit', failing: ['other.test.mjs'], ...(options.startup ? { startup: FIRST_ERROR } : {}) },
    ]]);
    const held = `held: test, unit unresolved — ${proof}; ${otherProof}`;
    expect(next).toEqual({ outcome: err(held) });
    expect(asked.recourse).toEqual([]);
    expect(l.retries).toBe(0);
    const cards = h.seen.filter((e) => e.type === 'question.asked');
    if (options.mode === 'card') {
      expect(cards).toMatchObject([{ text: `the verifier refused the report — \`test\`, \`unit\` failed\ntest:\nFAIL sum.test.mjs${startup}\nunit:\nFAIL other.test.mjs${startup}\nthe throw-probe:\n${proof}\n${otherProof}` }]);
    } else expect(cards).toEqual([]);
    expect(h.seen.filter((e) => e.type === 'task.done' || e.type === 'supervisor.decided')).toEqual([]);
  });

  it('startup recourse stays off unless enabled, and an unnamed red alone is never startup evidence', async () => {
    for (const [ownCalls, evidence] of [
      ['off', crashed()],
      ['on', crashed('the runner exited without naming a file')],
      ['on', crashed(`${FIRST_ERROR}\nTests  1 failed (1)`)],
      ['on', crashed('AssertionError: expected 1 to be 2')],
    ] as const) {
      // Unnamed and unattributed: run whole on the base, then back to the worker once, said so, never as a startup error (g307).
      const { next, probedWith } = await probedOn([STARTUP], { v: evidence, ownCalls, nobody: true });
      expect('retry' in next && next.retry).toContain('without naming a failing test file');
      expect('retry' in next && next.retry).not.toContain('could not start');
      expect(probedWith).toEqual([[{ name: 'test', failing: [] }]]);
    }
  });

  it.each(['typecheck', 'test'] as const)('a matching startup failure beside an inconclusive %s keeps the caveat when accepted', async (other) => {
    const v = crashed();
    const { next, asked } = await probedOn(other === 'test' ? [STARTUP, UNSURE] : [STARTUP], {
      v: { ...v, checks: [...v.checks, { name: other === 'test' ? 'unit' : other, ok: false, evidence: other === 'test' ? 'FAIL sum.test.mjs' : 'TS2322', ...(other === 'test' ? { failing: ['sum.test.mjs'] } : {}) }] },
      ownCalls: 'on', answer: 'accept',
    });
    expect(asked.recourse.map((a) => a.failed)).toEqual(other === 'test' ? [] : [[{ name: 'typecheck', tail: 'TS2322' }]]);
    expect('outcome' in next && next.outcome.ok && next.outcome.value.decisions).toContain(`tests could not start here: ${FIRST_ERROR}`);
  });

  it.each([
    { retriedTypes: false, file: 'test' },
    { retriedTypes: true, file: 'test' },
    { retriedTypes: false, file: 'sum.test.mjs' },
  ])('startup failure only on the branch: retries once with its note, even after an unrelated retry: $retriedTypes, file: $file', async ({ retriedTypes, file }) => {
    const h = bootHarness();
    const { probe, asked: probedWith } = probing([{ kind: 'startup-regression', file, base: 'b'.repeat(40), error: FIRST_ERROR }]);
    const { judge, asked } = judgeSaying({ recourse: { kind: 'retry', note: 'fix the types' } });
    const o = { ...h, judge, probe, config: () => ({ ownCalls: { [h.repo]: 'on' as const } }), nobodyAsked: () => true };
    const refused = { v: file === 'test' ? crashed() : red(), report: REPORT };
    const l = fresh();
    if (retriedTypes) {
      const before = await afterRefusal(o, TASK, { v: { passed: false, checks: [{ name: 'typecheck', ok: false, evidence: 'TS2322' }] }, report: REPORT }, l);
      expect('retry' in before && before.retry).toContain('fix the types');
    }
    const next = await afterRefusal(o, TASK, refused, l);
    expect('retry' in next && next.retry).toContain(`tests started on the base bbbbbbbb, but could not start with the change: ${FIRST_ERROR}`);
    expect(await afterRefusal(o, TASK, refused, l)).toEqual({ outcome: err(`held: test unresolved — ${file}: tests started on the base bbbbbbbb, but could not start with the change: ${FIRST_ERROR}`) });
    expect(l.retries).toBe(retriedTypes ? 2 : 1);
    expect(probedWith).toHaveLength(2);
    expect(asked.recourse.map((a) => a.failed)).toEqual(retriedTypes ? [[{ name: 'typecheck', tail: 'TS2322' }]] : []);
  });

  // Task #3774 (2026-11-07): `test` was killed at 5 min with one of its seven files red on the base too, and the whole
  // check was accepted though three files had never finished.
  describe('a test run stopped at its time limit after it named a failing file', () => {
    const SLOW = 'slow.test.mjs';
    const cut = (picked?: readonly string[], also: Partial<Check> = {}): Verification => ({ passed: false, checks: [{ name: 'test', ok: false, tests: true, scoped: true, timedOut: true, evidence: 'stopped at 5m00s: it ran past its time — it said last: FAIL sum.test.mjs', failing: ['sum.test.mjs'], ...(picked === undefined ? {} : { picked }), ...also }] });
    /** Each file asked of the probe, answered by what it is: the first run's named file red on the base, `slow` as given. */
    const cutOn = async (slow: Evidence, o: { readonly v?: Verification; readonly named?: Evidence; readonly answer?: string } = {}): Promise<{ readonly h: ReturnType<typeof recordedHarness>; readonly next: Awaited<ReturnType<typeof afterRefusal>>; readonly asked: Parameters<Probe>[1][]; readonly alerts: string; readonly l: Refusals; readonly roots: readonly string[] }> => {
      const h = recordedHarness();
      h.store.ensureTask('1', TASK.line, 'implement');
      if (o.answer !== undefined) answering(h, o.answer);
      const roots: string[] = [];
      const watch = createRootCause({ ...h, file: (line) => { roots.push(line); return Promise.resolve('→ implement #9'); } });
      const asked: Parameters<Probe>[1][] = [];
      const probe: Probe = (_id, tests) => { asked.push(tests); return Promise.resolve(tests.flatMap((t) => t.failing.map((file) => file === SLOW ? slow : { ...(o.named ?? BASED), file }))); };
      const l = fresh();
      const refused = { v: o.v ?? cut(['sum.test.mjs', SLOW]), report: REPORT };
      const next = await afterRefusal({ ...h, judge: unjudged().judge, probe, ...(o.answer === undefined ? { nobodyAsked: () => true } : {}) }, TASK, refused, l);
      // The same cut on a second task: a held one would be the repeat a root-cause task is filed for.
      if ('outcome' in next && !next.outcome.ok) for (const taskId of ['1', '2']) h.bus.emit({ type: 'task.failed', taskId, message: next.outcome.error });
      watch.stop();
      return { h, next, asked, l, roots, alerts: h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : [])).join('\n') };
    };
    const taken = (next: Awaited<ReturnType<typeof afterRefusal>>): boolean => 'outcome' in next && next.outcome.ok;
    const GREEN: Evidence = { ...LOAD, file: SLOW };

    it('runs the files it never finished alone, once; green, it is taken as before and says so: no hold, no retry, no root cause', async () => {
      const { next, asked, alerts, l, roots } = await cutOn(GREEN);
      expect(taken(next)).toBe(true);
      expect(asked).toEqual([[{ name: 'test', failing: ['sum.test.mjs'] }], [{ name: 'test', failing: [SLOW] }]]);
      expect(alerts).toContain('accepted over red checks: test — the throw-probe: ');
      expect(alerts).toContain('slow.test.mjs green alone');
      expect(alerts).toContain('test: its run was stopped at its time limit, so every file of it was run alone');
      expect([l.retries, roots]).toEqual([0, []]);
    });

    it('sends back an unfinished file the change broke, and files its base red as any other', async () => {
      const broke = await cutOn({ ...REACHED, file: SLOW });
      expect('retry' in broke.next && broke.next.retry).toContain('slow.test.mjs reached the change at sum.mjs:3');
      expect('retry' in broke.next && broke.next.retry).not.toContain('accepted');
      expect(broke.l.retries).toBe(1);
      expect(taken((await cutOn({ ...BASED, file: SLOW })).next)).toBe(true);
    });

    it('puts an unfinished file the probe cannot clear on the existing road: the owner’s card, or the hold it always had', async () => {
      const unsure: Evidence = { ...UNSURE, file: SLOW };
      const held = await cutOn(unsure);
      expect(held.next).toEqual({ outcome: err(expect.stringMatching(/^held: test unresolved — .*slow\.test\.mjs: inconclusive — red on the base too$/u)) });
      const card = await cutOn(unsure, { answer: 'accept' });
      expect(taken(card.next)).toBe(true);
    });

    it('never runs the rest where a named file is not cleared', async () => {
      const { asked } = await cutOn(GREEN, { named: UNSURE });
      expect(asked).toHaveLength(1);
    });

    it('with no pick kept, takes it as before and says not all of it ran', async () => {
      const { next, asked, alerts, roots } = await cutOn(GREEN, { v: cut() });
      expect([taken(next), asked.length, roots]).toEqual([true, 1, []]);
      expect(alerts).toContain('test: its run was stopped at its time limit, so not every file of it ran');
    });

    it('a full form beside a scoped pass is the timeout’s as before, and its card and row name the failure', async () => {
      const v: Verification = { passed: false, timedOut: true, checks: [{ name: 'lint', ok: true, scoped: true, evidence: 'ok' }, ...cut().checks] };
      const auto = await cutOn(GREEN, { v });
      expect([taken(auto.next), auto.asked]).toEqual([true, []]);
      const said = 'test (its run was stopped at its time limit and not all of it ran; it named sum.test.mjs as failing)';
      expect(auto.alerts).toBe(`accepted with full checks timed out: ${said} — its scoped checks passed`);
      const { h } = await cutOn(GREEN, { v, answer: 'accept' });
      const card = h.seen.find((e) => e.type === 'question.asked');
      expect(card?.type === 'question.asked' && card.text).toBe(`\`${said}\` timed out`);
    });

    it('a failure read with no file named is the timeout’s: taken, said so, never the judge’s', async () => {
      const v = cut(undefined, { failing: [], redCases: [{ file: 'sum.test.mjs' }] });
      const { next, asked } = await cutOn(GREEN, { v });
      expect(taken(next)).toBe(true);
      expect(asked).toEqual([]);
    });
  });

  // Task #3774 (2026-11-07): `test` was killed at 5 min with one of its seven files red on the base too, and the check
  // was accepted in words that said nothing of the cut, though three files had never finished.
  it('says the run was cut where a test stopped at its time limit is taken on the files it named', async () => {
    const cut = (stopped: Partial<Check>): Verification => ({ passed: false, checks: [{ name: 'test', ok: false, tests: true, scoped: true, ...stopped, evidence: 'stopped at 5m00s: it ran past its time — it said last: FAIL sum.test.mjs', failing: ['sum.test.mjs'] }] });
    const said = async (v: Verification): Promise<string> => {
      const h = recordedHarness();
      h.store.ensureTask('1', TASK.line, 'implement');
      const next = await afterRefusal({ ...h, judge: unjudged().judge, probe: () => Promise.resolve([BASED]), nobodyAsked: () => true }, TASK, { v, report: REPORT }, fresh());
      expect('outcome' in next && next.outcome.ok).toBe(true);
      return h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : [])).join('\n');
    };
    const whole = await said(cut({}));
    expect(whole).toContain('accepted over red checks: test — the throw-probe: ');
    expect(await said(cut({ timedOut: true }))).toBe(`${whole}; test: its run was stopped at its time limit, so not every file of it ran`);
  });

  it.each(['on', 'off'] as const)('reachable with own-calls %s: back to the worker with the lines it reached, the round counted, and the judge never asked', async (ownCalls) => {
    const { next, asked, l, probedWith } = await probedOn([REACHED], { ownCalls });
    expect(probedWith).toEqual([[{ name: 'test', failing: ['sum.test.mjs'] }]]);
    expect('retry' in next && next.retry).toContain('The throw-probe’s note: sum.test.mjs reached the change at sum.mjs:3 — green on the base, red with the change');
    expect(l.retries).toBe(1);
    expect(asked.recourse).toEqual([]);
  });

  /** Two refusals in a row, the first of `red()` and the second of `second`, each put to a probe that finds `evidence`. */
  const twice = async (evidence: Evidence, second: Verification): Promise<{ readonly again: Awaited<ReturnType<typeof afterRefusal>>; readonly l: Refusals }> => {
    const h = bootHarness();
    const { probe } = probing([evidence]);
    const l = fresh();
    await afterRefusal({ ...h, judge: unjudged().judge, probe }, TASK, { v: red(), report: REPORT }, l);
    return { again: await afterRefusal({ ...h, judge: unjudged().judge, probe }, TASK, { v: second, report: REPORT }, l), l };
  };

  // The ending says what the check said too: a root-cause task handed only "constraints failed" guessed (2026-12-11).
  it('reachable twice with the same output: never a third round, the loop’s own rule', async () => {
    const { again } = await twice(REACHED, red());
    expect('outcome' in again && !again.outcome.ok && again.outcome.error).toBe('verifier: test failed — the same check refused it twice with the same output — it said last: FAIL sum.test.mjs');
  });

  // Walk 5's review: a file the change left unable to load (an export it dropped, two files importing it) was ruled as a
  // startup break, which gets one turn, and the worker that mended one importer was held while it mended the next. It is
  // reached, as main sent it back: a second round with new output goes back to the worker.
  it('a file the change cannot load, again with new output: back to the worker on its normal rounds, never held', async () => {
    const why = "it cannot load with the change, and loads on the base: SyntaxError: The requested module './sum.mjs' does not provide an export named 'add' (sum.test.mjs:3)";
    const { again, l } = await twice({ ...REACHED, hits: [], why }, { passed: false, checks: [{ name: 'test', ok: false, evidence: 'FAIL sum.test.mjs\nFAIL other.test.mjs', failing: ['sum.test.mjs'] }] });
    expect('retry' in again && again.retry).toContain(`sum.test.mjs hit no planted throw — ${why}`);
    expect(l.retries).toBe(2);
  });

  const goalOutcome = (next: Awaited<ReturnType<typeof afterRefusal>>, text: string, owner: string | null): void => {
    if (owner === null) {
      expect(text).toContain('Repair sum.test.mjs as your own responsibility');
      expect(text).toContain('commit the repair before reporting');
      expect('outcome' in next).toBe(false);
      return;
    }
    if (!('outcome' in next) || !next.outcome.ok) throw new Error('goal scope was refused');
    const { notes, ...report } = next.outcome.value;
    expect(report).toEqual(REPORT);
    expect(notes).toContain('#2 owns the remaining red in sum.test.mjs');
    expect(text).toContain('#2 owns the remaining red in sum.test.mjs');
  };

  const recoveredGoal = async (h: ReturnType<typeof recordedHarness>, goal: Extract<Evidence, { readonly kind: 'goal' }>): Promise<void> => {
    h.store.updateTask('1', { state: 'failed', summary: 'held: test unresolved — it reached the change, but it is red on the base too' });
    h.bus.emit({ type: 'task.verified', taskId: '1', passed: false, checks: [{ name: 'test', ok: false, evidence: 'FAIL sum.test.mjs', rule: '' }] });
    const row = h.store.task('1');
    if (!row.ok || row.value === null) throw new Error('missing held task');
    const calls: Parameters<Probe>[] = [];
    const carry = await goalRedCarry({ ...h, probe: (...args) => { calls.push(args); return Promise.resolve([goal]); } }, row.value);
    expect(calls).toEqual([['1', [{ name: 'test', failing: ['sum.test.mjs'] }]]]);
    expect(carry).toContain(goal.owner === null ? 'Repair sum.test.mjs as your own responsibility' : '#2 owns the remaining red in sum.test.mjs');
    expect(carry).toContain(`introduced by ${goal.introduced}`);
    expect(h.seen.filter((e) => e.type === 'task.alert').at(-1)).toMatchObject({ taskId: '1', detail: carry });
    h.store.updateTask('1', { summary: 'killed by you: stopped from the board' });
    const stopped = h.store.task('1');
    if (!stopped.ok || stopped.value === null) throw new Error('missing stopped task');
    expect(await goalRedCarry({ ...h, probe: () => { throw new Error('a user stop must never probe or recover'); } }, stopped.value)).toBeUndefined();
  };

  it.each([null, '2'])('goal red owned by %s: repair it here or accept only this task’s scope, keeping its cause visible', async (owner) => {
    const h = recordedHarness();
    h.store.ensureTask('1', TASK.line, 'implement');
    h.store.updateTask('1', { goalId: 'g1', landsOn: 'goal/sum' });
    const introduced = 'c'.repeat(40);
    const goal = { kind: 'goal' as const, file: 'sum.test.mjs', goalId: 'g1', branch: 'goal/sum', base: 'b'.repeat(40), introduced, owner, evidence: 'FAIL sum.test.mjs > adds\nExpected 3, received 2', run: 'node --test' };
    const other = { ...goal, file: 'other.test.mjs', owner: '9' };
    const { judge, asked } = unjudged();
    const next = await afterRefusal({ ...h, judge, probe: () => Promise.resolve([goal, other]), nobodyAsked: () => true }, TASK, { v: { passed: false, checks: [{ name: 'test', ok: false, evidence: 'FAIL sum.test.mjs\nFAIL other.test.mjs', failing: ['sum.test.mjs', 'other.test.mjs'] }] }, report: REPORT }, fresh());
    const text = owner === null ? ('retry' in next ? next.retry : '') : h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : []).join('\n');
    goalOutcome(next, text, owner);
    expect(text).toContain('goal g1 (goal/sum)');
    expect(text).toContain(`introduced by ${introduced}`);
    expect(text).toContain('Expected 3, received 2');
    expect(text).toContain('#9 owns the remaining red in other.test.mjs');
    expect(asked.recourse).toEqual([]);
    expect(taskRows(h.store).filter((r) => isHealLine(r.brief))).toEqual([]);
    // The already-held task's existing recovery path hands these same instructions to its resumed worker.
    await recoveredGoal(h, goal);
    if (owner !== null) {
      const blocked = await afterRefusal({ ...h, judge: judgeSaying({ recourse: KILL }).judge, probe: () => Promise.resolve([goal]), nobodyAsked: () => true }, TASK, { v: red([{ name: 'typecheck', ok: false, evidence: 'TS2322' }]), report: REPORT }, fresh());
      expect('outcome' in blocked && !blocked.outcome.ok && blocked.outcome.error).toBe('verifier: typecheck failed — not getting there — it said last: TS2322');
    }
  });

  it('zero hits everywhere: taken as unrelated, the zero-hit proof kept in the decision and on the row', async () => {
    const { h, next, asked } = await probedOn([ZERO]);
    expect('outcome' in next && next.outcome.ok).toBe(true);
    const proof = 'sum.test.mjs: 0 hits from 2 throws planted in the changed lines (0 passed, 1 failed with them in)';
    const decided = h.seen.find((e) => e.type === 'supervisor.decided');
    expect(decided?.type === 'supervisor.decided' && decided.what).toBe(`accepted the report over test failing — ${proof}`);
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([`accepted over red checks: test — the throw-probe: ${proof}`]);
    expect(asked.recourse).toEqual([]);
  });

  // S259 (the owner, 2026-10-22: "yes file fix A"): six of ten tasks held "test unresolved" were one file red on the base
  // too, each waiting on a person's /resume. A goal task's base is a goal commit: its heal lands on the goal's branch.
  // Each task's row names the heal that has its red, the one filed or the one already open. Review of #1378: the two
  // tasks run side by side, as the six holds did — each finds no heal open before either has filed one.
  it.each([
    { landsOn: 'goal/g1', goalBranch: 'goal/other' },
    { landsOn: null, goalBranch: 'goal/g1' },
  ])('red on the base too with landing $landsOn: the alert and brief name its branch, and one repair lands there even when only the goal names it', async ({ landsOn, goalBranch }) => {
    const h = bootHarness();
    const goalId = repairGoal(h, goalBranch);
    for (const id of ['7', '2']) {
      h.store.ensureTask(id, TASK.line, 'implement');
      h.store.updateTask(id, { landsOn, goalId });
    }
    const started: Parameters<StartTask>[] = [];
    const start: StartTask = (...a) => { started.push(a); };
    const { judge, asked } = unjudged();
    const { probe } = probing([BASED]);
    const nexts = await Promise.all(['7', '2'].map((taskId) => afterRefusal({ ...h, judge, probe, nobodyAsked: () => true, start, ...HEALING }, { ...TASK, taskId }, { v: red(), report: REPORT }, fresh())));
    expect(nexts.map((next) => 'outcome' in next && next.outcome.ok)).toEqual([true, true]);
    const heals = taskRows(h.store).filter((r) => isHealLine(r.brief));
    expect(heals).toHaveLength(1);
    expect(heals[0]?.landsOn).toBe('goal/g1');
    expect(parseBriefLine(heals[0]?.brief ?? '').task.split('\n')).toContain('sum.test.mjs');
    expect(heals[0]?.brief).toContain('Fix goal/g1: it is red at bbbbbbbb');
    expect(heals[0]?.brief).toContain('sum.test.mjs: red on the base bbbbbbbb too, no new failing case');
    expect(started).toEqual([[heals[0]?.id, heals[0]?.brief, 'implement', { from: BASED.base }]]);
    const filed = h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === heals[0]?.id ? [e.detail] : []));
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatch(new RegExp(`^goal/g1 went red at bbbbbbbb \\(test\\) — healing it in #${String(heals[0]?.id)}, charged to #[72]’s request$`, 'u'));
    const row = (taskId: string): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === taskId ? [e.detail] : []));
    // Its only red was already red where it lands: said as a pass apart from that test (the third 17-job matrix, 2026-11-30).
    const said = heals.map((r) => `passed apart from 1 test already failing on goal/g1 — the throw-probe: #${r.id} heals sum.test.mjs: red on the base bbbbbbbb too, no new failing case — with the change: sum.test.mjs > adds · on the base: sum.test.mjs > adds`);
    expect([row('7'), row('2')]).toEqual([said, said]);
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' && e.onBase !== undefined ? [e.onBase] : []))).toEqual([{ tests: 1, branch: 'goal/g1' }, { tests: 1, branch: 'goal/g1' }]);
    expect(asked.recourse).toEqual([]);
  });

  // One red commit, one open fixer (2026-12-04, #4856/#4857): an independent cause at the same base joins its open heal.
  it.each([
    { incident: 'shared', starts: 1 },
    { incident: 'independent', starts: 1 },
  ])('handles a $incident main incident for a different base-red file without sending the worker back', async ({ incident, starts }) => {
    const h = bootHarness();
    const evidence = (file: string): string => `${incident === 'shared' ? `FAIL other.test.mjs\nFAIL ${BASED.file}` : `FAIL ${file}`}\nError: shared setup crashed\n ❯ setup src/setup.ts:8:1`;
    const start = vi.fn<StartTask>();
    fileHeal({ ...h, cwd: '.', start }, { branch: 'main', sha: BASED.base, subject: 'setup', red: [{ name: 'test', evidence: evidence('other.test.mjs'), alone: { files: ['other.test.mjs'], run: 'bun test' } }] });
    h.store.ensureTask('7', TASK.line, 'implement');
    h.store.updateTask('7', { landsOn: 'main' });
    const { judge, asked } = unjudged();
    const l = fresh();
    const v: Verification = { passed: false, checks: [{ name: 'test', ok: false, failing: [BASED.file], evidence: evidence(BASED.file) }] };
    const next = await afterRefusal({ ...h, judge, start, probe: probing([BASED]).probe, nobodyAsked: () => true, ...HEALING }, { ...TASK, taskId: '7' }, { v, report: REPORT }, l);
    expect(next).toEqual({ outcome: ok(REPORT) });
    expect(start).toHaveBeenCalledTimes(starts);
    expect({ retries: l.retries, judged: asked.recourse }).toEqual({ retries: 0, judged: [] });
    expect(h.seen.flatMap((e) => e.type === 'task.alert' && e.taskId === '7' ? [e.detail] : []).join('\n')).toContain(`#${start.mock.calls.at(-1)?.[0] ?? 'missing repair'} heals sum.test.mjs`);
  });

  // The plan's rules for the probe's heal (2026-11-16 audit): the main watch's own gate (full-auto, in a repo that
  // publishes), never a heal for an environment limit, and the heal charged to the request that found it.
  /** Task #7, landing on main, refused over a red its probe found already on its base; `publish` reads whether the repo
   *  publishes, with the task's store. */
  const foundOnBase = async (o: { readonly dial?: Profile; readonly evidence?: string; readonly publish?: (h: ReturnType<typeof bootHarness>) => Promise<boolean> }) => {
    const h = bootHarness();
    h.store.ensureTask('7', TASK.line, 'implement');
    const start = vi.fn<StartTask>(), { dial, publish } = o;
    h.store.updateTask('7', { landsOn: 'main' });
    const v = o.evidence === undefined ? red() : { passed: false, checks: [{ name: 'test', ok: false, evidence: o.evidence, failing: [BASED.file] }] };
    const gate = { ...(dial === undefined ? {} : { dial: () => dial }), ...(publish === undefined ? {} : { publishes: () => publish(h) }) };
    const next = await afterRefusal({ ...h, judge: unjudged().judge, start, probe: probing([BASED]).probe, nobodyAsked: () => true, ...gate }, { ...TASK, taskId: '7' }, { v, report: REPORT }, fresh());
    return { h, start, next, said: h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === '7' ? [e.detail] : [])) };
  };

  // A bench, 2026-11-16: a probe on full-auto filed a heal in a repo with no remote, for a red its own jail made; the
  // timed main watch, which heals only a repo that publishes, would not have. The probe now passes the same gate.
  it.each([
    { origin: null, heals: 0 },
    { origin: 'https://github.com/example/repo.git', heals: 1 },
  ])('files a heal on full-auto only in a repo that publishes, as the main watch does (origin $origin)', async ({ origin, heals }) => {
    const repo = await fixtureRepo({ 'README.md': 'x\n' }, 'base');
    if (origin !== null) gitSync(repo, ['remote', 'add', 'origin', origin]);
    const gh = vi.fn<Gh>().mockResolvedValue(ok('Logged in to github.com'));
    const { h, start, said } = await foundOnBase({ dial: 'full-auto', publish: (on) => publishes({ store: on.store, gh }, repo) });
    expect(start).toHaveBeenCalledTimes(heals);
    expect(taskRows(h.store).filter((r) => isHealLine(r.brief))).toHaveLength(heals);
    expect(said.filter((s) => s.startsWith('main is red at bbbbbbbb before this change: sum.test.mjs — '))).toEqual(heals === 0 ? ['main is red at bbbbbbbb before this change: sum.test.mjs — /pr of a fix: this repo does not publish, so nothing heals it on its own'] : []);
  });

  it.each([undefined, 'auto-edits', 'manual'] as const)('files no heal off full-auto, as the main watch files none (dial %s): the red is said on the task', async (dial) => {
    const { start, next, said } = await foundOnBase(dial === undefined ? {} : { dial });
    expect(start).not.toHaveBeenCalled();
    expect(next).toEqual({ outcome: ok(REPORT) });
    expect(said).toContain('main is red at bbbbbbbb before this change: sum.test.mjs — /pr of a fix, or full-auto heals it');
  });

  it('files no heal for a red the jail refused: it is said as an environment limit, on full-auto too', async () => {
    const { start, said } = await foundOnBase({ dial: 'full-auto', evidence: `FAIL ${BASED.file} > adds\nError: listen EPERM: operation not permitted 127.0.0.1:4100` });
    expect(start).not.toHaveBeenCalled();
    expect(said).toContain(`main at bbbbbbbb: ${BASED.file} (Error: listen EPERM: operation not permitted 127.0.0.1:4100) — red where the jail, or a tool or service it lacks, refused it: an environment limit, so no heal is filed; check it on the host`);
  });

  it('charges the heal to the request that found it, and the two spend one correction limit', async () => {
    const { h, start } = await foundOnBase({ dial: 'full-auto', publish: HEALING.publishes });
    expect(start).toHaveBeenCalledTimes(1);
    const heal = taskRows(h.store).find((r) => isHealLine(r.brief));
    const finder = h.store.task('7');
    if (heal === undefined || !finder.ok || finder.value === null) throw new Error('missing heal or finder');
    const parent = h.store.workRequest({ kind: 'task', id: heal.id, at: heal.at });
    expect(parent.ok && parent.value).not.toBe(null);
    expect(parent).toEqual(h.store.workRequest({ kind: 'task', id: '7', at: finder.value.at }));
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === heal.id ? [e.detail] : []))).toEqual([`main went red at bbbbbbbb (test) — healing it in #${heal.id}, charged to #7’s request`]);
    // #7 has spent its correction rounds: the heal's own regression is not sent back on a fresh allowance.
    const rounds = h.store.taskRetries.bind(h.store);
    vi.spyOn(h.store, 'taskRetries').mockImplementation((id) => {
      const read = rounds(id);
      return id === '7' && read.ok ? ok({ ...read.value, state: { ...read.value.state, retries: CAPS.verifyRetries } }) : read;
    });
    const l = fresh();
    const next = await afterRefusal({ ...h, judge: unjudged().judge, probe: probing([REACHED]).probe, nobodyAsked: () => true }, { ...TASK, taskId: heal.id }, { v: red(), report: REPORT }, l);
    expect(next).toEqual({ outcome: err('verifier: test failed — the retries are spent — it said last: FAIL sum.test.mjs') });
    expect(l.retries).toBe(0);
  });

  it.each([
    ['missing goal', 'goal g1 has no branch to repair'],
    ['unnamed goal', 'goal g1 has no branch to repair'],
    ['empty goal branch', 'goal g1 has no branch to repair'],
    ['unreadable goal', "goal g1's branch could not be read: database is locked"],
    ['empty landing', 'task #1 lands on no branch'],
    ['missing task', 'task #1 was not found'],
    ['unreadable task', 'task #1 could not be read: database is locked'],
  ])('refuses an unsafe repair destination with a visible error: %s', async (state, why) => {
    const h = bootHarness();
    h.store.ensureTask('1', TASK.line, 'implement');
    h.store.updateTask('1', { goalId: 'g1', ...(state === 'empty landing' ? { landsOn: '' } : {}) });
    if (state !== 'missing goal') repairGoal(h, state === 'empty goal branch' ? '' : null);
    const store = {
      ...h.store,
      task: (id: string) => state === 'unreadable task' ? err(new Error('database is locked')) : state === 'missing task' ? ok(null) : h.store.task(id),
      goal: (id: string) => state === 'unreadable goal' ? err(new Error('database is locked')) : h.store.goal(id),
    };
    const started: string[] = [];
    const { judge } = unjudged();
    await afterRefusal({ ...h, store, judge, probe: probing([BASED]).probe, nobodyAsked: () => true, start: (id) => { started.push(id); } }, TASK, { v: red(), report: REPORT }, fresh());
    expect(started).toEqual([]);
    expect(taskRows(h.store).map((r) => r.id)).toEqual(['1']);
    expect(h.seen.filter((e) => e.type === 'task.alert')).toContainEqual(expect.objectContaining({ taskId: '1', kind: 'declared', detail: `cannot file heal: ${why}` }));
  });

  it('a red check whose only file is green alone is accepted as load, with its counts in the decision and alert', async () => {
    const { h, next, asked } = await probedOn([LOAD], { nobody: true });
    expect('outcome' in next && next.outcome.ok && next.outcome.value).toEqual(REPORT);
    const proof = 'accepted as load: sum.test.mjs green alone, 7 passed';
    expect(h.seen.flatMap((e) => e.type === 'supervisor.decided' ? [e.what] : [])).toEqual([`accepted the report over test failing — ${proof}`]);
    expect(h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : [])).toEqual([`accepted over red checks: test — the throw-probe: ${proof}`]);
    expect(h.seen.some((e) => e.type === 'question.asked')).toBe(false);
    expect(asked.recourse).toEqual([]);
  });

  it('green alone beside zero-hit proof accepts the check and keeps both proofs', async () => {
    const zero = { ...ZERO, file: 'other.test.mjs' };
    const v: Verification = { passed: false, checks: [{ name: 'test', ok: false, evidence: 'FAIL sum.test.mjs\nFAIL other.test.mjs', failing: [LOAD.file, zero.file] }] };
    const { h, next, asked } = await probedOn([LOAD, zero], { v });
    expect('outcome' in next && next.outcome.ok).toBe(true);
    const alert = h.seen.find((e) => e.type === 'task.alert');
    expect(alert?.type === 'task.alert' && alert.detail).toContain('accepted as load: sum.test.mjs green alone, 7 passed');
    expect(alert?.type === 'task.alert' && alert.detail).toContain('other.test.mjs: 0 hits from 2 throws');
    expect(asked.recourse).toEqual([]);
  });

  it('zero hits beside another red check: the proof is kept, and the judge decides only the other', async () => {
    const h = bootHarness();
    const { judge, asked } = judgeSaying({ recourse: { kind: 'retry', note: 'fix the types' } });
    const next = await afterRefusal({ ...h, judge, probe: probing([ZERO]).probe }, TASK, { v: red([{ name: 'typecheck', ok: false, evidence: 'TS2322' }]), report: REPORT }, fresh());
    expect(asked.recourse[0]?.failed).toEqual([{ name: 'typecheck', tail: 'TS2322' }]);
    expect('retry' in next && next.retry).toContain('- typecheck: TS2322');
    expect('retry' in next && next.retry).not.toContain('FAIL sum.test.mjs');
    const decided = h.seen.find((e) => e.type === 'supervisor.decided');
    expect(decided?.type === 'supervisor.decided' && decided.what).toContain('set test aside as unrelated to the change — sum.test.mjs: 0 hits');
  });

  it('inconclusive or no evidence at all, with nobody to ask: held — never sent back, never taken, never judged', async () => {
    const cases: readonly (readonly [readonly Evidence[], string])[] = [
      [[UNSURE], 'sum.test.mjs: inconclusive — red on the base too'],
      [[], 'sum.test.mjs: inconclusive — the probe returned no attribution'],
    ];
    for (const [evidence, why] of cases) {
      const { h, next, asked, l, probedWith } = await probedOn(evidence, { nobody: true, ownCalls: 'off' });
      expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe(`held: test unresolved — ${why}`);
      expect(probedWith).toEqual([[{ name: 'test', failing: ['sum.test.mjs'] }]]);
      expect(l.retries).toBe(0);
      expect(asked.recourse).toEqual([]);
      expect(h.seen.some((e) => e.type === 'supervisor.decided' || e.type === 'task.alert')).toBe(false);
    }
  });

  // g307 (2026-12-04): on full-auto a red that named no file was held at once, no card and no retry, and its goal sat
  // waiting on nobody. The probe had nothing to go on, so the worker hears so once; the same red again holds.
  // go-http (2026-12-05): red again, it sat `held:` with nobody asked. It fails, in the check's own last lines.
  it('a red test that named no failing file, with nobody to ask: back to the worker once, said as unattributed, then failed with its output — never held, judged or taken', async () => {
    const unnamed: Verification = { passed: false, checks: [{ name: 'test', ok: false, evidence: COUNTED }] };
    // A test runner that crashed at load: no file named, no count a runner's words read — a test check by its declaration.
    const crashed: Verification = { passed: false, checks: [{ name: 'test', ok: false, evidence: 'SyntaxError: Unexpected token }', tests: true }] };
    // Off, said: with own calls on (the default) a runner that crashed at load is a startup error, compared on the base.
    for (const v of [unnamed, crashed]) {
      const h = bootHarness();
      const { judge, asked } = unjudged();
      // The run on the base settled nothing (no base it could run on): it answers of no file.
      const { probe, asked: probedWith } = probing([]);
      const o = { ...h, judge, probe, config: () => ({ ownCalls: { [h.repo]: 'off' as const } }), nobodyAsked: () => true };
      const l = fresh();
      const first = await afterRefusal(o, TASK, { v, report: REPORT }, l);
      expect('retry' in first && first.retry).toContain('The throw-probe’s note: the test check failed without naming a failing test file');
      expect(l.retries).toBe(1);
      const again = await afterRefusal(o, TASK, { v, report: REPORT }, l);
      expect('outcome' in again && !again.outcome.ok && again.outcome.error).toBe(`verifier: test failed — red with no failing test file named, and its retry is spent: ${v.checks[0]?.evidence.split('\n').join(' · ') ?? ''}`);
      // One that named no file is run whole on the base, each time: red only with the change, it is the change's.
      expect(probedWith).toEqual([[{ name: 'test', failing: [] }], [{ name: 'test', failing: [] }]]);
      undecided(h, asked);
    }
  });

  // S211: #776 was held twice on NONE_NAMED, over output that named its file in an unhandled error's words.
  it('a red test named only by an unhandled error’s words, or by ❯ file:line, is probed with that file', async () => {
    const said = ['Error: Test timed out in 20000ms.', ' ❯ src/harness/judge-verdicts.test.ts:490:21', 'This error originated in "src/ui/client.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.', 'The latest test that might\'ve caused the error is "reaches its caller whole".'].join('\n');
    const v: Verification = { passed: false, checks: [{ name: 'test', ok: false, evidence: said, ...failingOf(said) }] };
    const files = ['src/harness/judge-verdicts.test.ts', 'src/ui/client.test.ts'];
    const { next, probedWith } = await probedOn(files.map((file) => ({ ...UNSURE, file })), { v, nobody: true });
    expect(probedWith).toEqual([[{ name: 'test', failing: ['src/harness/judge-verdicts.test.ts', 'src/ui/client.test.ts'] }]]);
    expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe(`held: test unresolved — ${files.map((file) => `${file}: inconclusive — red on the base too`).join('; ')}`);
  });

  it('a zero beside an inconclusive is still unresolved: zero-hit proof must cover every failing file', async () => {
    const h = bootHarness();
    const next = await afterRefusal({ ...h, judge: unjudged().judge, probe: probing([ZERO, { ...UNSURE, file: 'b.test.mjs' }]).probe, nobodyAsked: () => true }, TASK, { v: red(), report: REPORT }, fresh());
    expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe('held: test unresolved — sum.test.mjs: 0 hits from 2 throws planted in the changed lines (0 passed, 1 failed with them in); b.test.mjs: inconclusive — red on the base too');
  });

  it('a red test that named no file beside one with zero-hit proof: unresolved, never taken as unrelated', async () => {
    const { h, next, asked, probedWith } = await probedOn([ZERO], { v: red([{ name: 'e2e', ok: false, evidence: COUNTED }]), nobody: true });
    expect(probedWith).toEqual([[{ name: 'test', failing: ['sum.test.mjs'] }, { name: 'e2e', failing: [] }]]);
    expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe(`held: test, e2e unresolved — sum.test.mjs: 0 hits from 2 throws planted in the changed lines (0 passed, 1 failed with them in); e2e: ${NONE_NAMED}`);
    undecided(h, asked);
  });

  it('inconclusive with someone to ask: the owner’s card carries the evidence, and their word decides', async () => {
    const { h, next, asked } = await probedOn([UNSURE], { answer: 'retry' });
    const card = h.seen.find((e) => e.type === 'question.asked');
    expect(card?.type === 'question.asked' && card.text).toBe('the verifier refused the report — `test` failed\ntest:\nFAIL sum.test.mjs\nthe throw-probe:\nsum.test.mjs: inconclusive — red on the base too');
    expect('retry' in next && next.retry).toContain('The judge’s note: the owner sent it back');
    expect(asked.recourse).toEqual([]);
    const { next: held } = await probedOn([UNSURE], { answer: WITHDRAWN });
    expect('outcome' in held && !held.outcome.ok && held.outcome.error).toBe('held: test unresolved — sum.test.mjs: inconclusive — red on the base too');
  });

  it('inconclusive beside another red check: the judge decides the other, and cannot take the report over the unresolved test', async () => {
    const { h, next, asked } = await probedOn([UNSURE], { v: red([{ name: 'typecheck', ok: false, evidence: 'TS2322' }]), nobody: true });
    expect(asked.recourse[0]?.failed).toEqual([{ name: 'typecheck', tail: 'TS2322' }]);
    expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe('held: test unresolved — sum.test.mjs: inconclusive — red on the base too');
    expect(h.seen.some((e) => e.type === 'supervisor.decided')).toBe(false);
  });

  describe('the judge’s word, as before #444 (S183)', () => {
    const NAMED = { taskId: '1', line: 'fix the failing expectation in sum.test.mjs\nSpec:\nSize: small' };

    it('an empty change: nothing was probed, so the judge rules on the whole refusal (eval e9)', async () => {
      const UNCHANGED: Evidence = { kind: 'unchanged', file: 'sum.test.mjs' };
      const { h, next, asked, l } = await probedOn([UNCHANGED], { v: red([{ name: 'typecheck', ok: false, evidence: 'TS2322' }]), nobody: true, says: { kind: 'retry', note: 'nothing was changed' } });
      expect(asked.recourse[0]?.failed).toEqual([{ name: 'test', tail: 'FAIL sum.test.mjs' }, { name: 'typecheck', tail: 'TS2322' }]);
      expect('retry' in next && next.retry).toContain('The judge’s note: nothing was changed');
      expect(l.retries).toBe(1);
      expect(h.seen.some((e) => e.type === 'supervisor.decided' || e.type === 'question.asked')).toBe(false);
      const { next: killed } = await probedOn([UNCHANGED], { nobody: true, says: KILL });
      expect('outcome' in killed && !killed.outcome.ok && killed.outcome.error).toBe(KILLED);
      const { next: held, asked: unasked } = await probedOn([UNCHANGED, { kind: 'unavailable', file: 'other.test.mjs', why: 'probe checkout is unreadable' }], {
        v: red([{ name: 'unit', ok: false, evidence: 'FAIL other.test.mjs', failing: ['other.test.mjs'] }]), nobody: true,
      });
      expect(held).toEqual({ outcome: err('held: test, unit unresolved — sum.test.mjs: not probed — the change is empty, no path differs from the base; other.test.mjs: could not check — probe checkout is unreadable') });
      expect(unasked.recourse).toEqual([]);
    });

    it('compares explicitly named failures before any retry', async () => {
      const message = 'FAIL sum.test.mjs > adds\nAssertionError: expected 2 to be 3';
      const v: Verification = { passed: false, checks: [{ name: 'test', ok: false, evidence: message, failing: ['sum.test.mjs'] }] };
      const options = { v, task: NAMED, nobody: true as const };
      const base = await probedOn([BASED], options);
      expect(base.probedWith).toEqual([[{ name: 'test', failing: ['sum.test.mjs'] }]]);
      expect(base.next).toEqual({ outcome: ok(REPORT) });
      expect(base.l.retries).toBe(0);
      expect(base.asked.recourse).toEqual([]);
      expect(base.h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : []).join('\n')).toContain('red on the base bbbbbbbb too');

      // The shared decision must compare the cases even if a caller retained a "based" envelope.
      const newMessage = 'FAIL sum.test.mjs > takes\nAssertionError: expected 4 to be 1';
      const regression = await probedOn([{ ...BASED, cases: { head: ['sum.test.mjs > adds', 'sum.test.mjs > takes'], base: ['sum.test.mjs > adds'] } }], {
        ...options, v: { ...v, checks: v.checks.map((c) => ({ ...c, evidence: `${message}\n${newMessage}` })) },
      });
      expect('retry' in regression.next ? regression.next.retry : '').toContain(newMessage);
      expect('retry' in regression.next ? regression.next.retry : '').not.toContain(message);
      expect('retry' in regression.next ? regression.next.retry : '').toContain('red only with the change: sum.test.mjs > takes');
      expect(regression.l.retries).toBe(1);
      expect(regression.asked.recourse).toEqual([]);
    });

    it.each([
      { order: 'base first' },
      { order: 'change first' },
      { order: 'shared error' },
      { order: 'source locations' },
    ] as const)('keeps independent base and change causes while retrying only the regression: $order', async ({ order }) => {
      const baseMessage = 'FAIL sum.test.mjs > adds\nAssertionError: expected 2 to be 3';
      const header = order === 'source locations' ? 'FAIL other.test.mjs:9:2 > draws' : 'FAIL other.test.mjs > draws';
      const changeMessage = `${header}\nError: frame is blank\n  at draw (view.mjs:9)`;
      const message = order === 'shared error' ? `FAIL sum.test.mjs > adds\n${changeMessage}`
        : order === 'change first' ? `${changeMessage}\n${baseMessage}` : `${baseMessage}\n${changeMessage}`;
      const v: Verification = { passed: false, checks: [{ name: 'test', ok: false, evidence: message, failing: ['sum.test.mjs', 'other.test.mjs'] }] };
      const other: Evidence = { ...REACHED, file: 'other.test.mjs', hits: ['view.mjs:9'] };
      const { h, next, asked, probedWith } = await probedOn([BASED, other], { v, task: NAMED, nobody: true });
      expect(probedWith).toEqual([[{ name: 'test', failing: ['sum.test.mjs', 'other.test.mjs'] }]]);
      const retry = 'retry' in next ? next.retry : '';
      expect(retry).toContain(changeMessage);
      expect(retry).not.toContain('sum.test.mjs');
      expect(retry).not.toContain('expected 2 to be 3');
      expect(retry).toContain('other.test.mjs reached the change at view.mjs:9');
      expect(h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : []).join('\n')).toContain('sum.test.mjs: red on the base bbbbbbbb too');
      expect(asked.recourse).toEqual([]);
    });

    it('sets main red aside before returning a separate static failure', async () => {
      const { next, asked } = await probedOn([BASED], {
        v: red([{ name: 'typecheck', ok: false, evidence: 'TS2322: expected number, got string' }]),
        task: NAMED, nobody: true, says: { kind: 'retry', note: 'fix the types' },
      });
      const retry = 'retry' in next ? next.retry : '';
      expect(retry).toContain('TS2322: expected number, got string');
      expect(retry).not.toContain('FAIL sum.test.mjs');
      expect(asked.recourse).toEqual([expect.objectContaining({ failed: [{ name: 'typecheck', tail: 'TS2322: expected number, got string' }] })]);
    });

    it.each([
      'FAIL sum.test.mjs',
      "FAIL sum.test.mjs\nError [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing'",
    ])('own-calls off keeps a named red on the failing-file path when only its source is in the task line: %s', async (evidence) => {
      const v: Verification = { passed: false, checks: [{ name: 'test', ok: false, tests: true, evidence, failing: ['sum.test.mjs'] }] };
      const { next, asked, probedWith } = await probedOn([UNSURE], { v, ownCalls: 'off', task: { taskId: '1', line: 'fix sum.mjs' }, nobody: true });
      expect(probedWith).toEqual([[{ name: 'test', failing: ['sum.test.mjs'] }]]);
      expect('outcome' in next && !next.outcome.ok && next.outcome.error).toBe('held: test unresolved — sum.test.mjs: inconclusive — red on the base too');
      expect(asked.recourse).toEqual([]);
    });
  });
});
