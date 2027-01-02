// A task's own checks, as `/checks` declares them, refused as one row: a red that was there before the task is set apart
// as a declared check's is, and only the rest is the worker's.
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { bootHarness, judgeSaying } from './fixture.js';
import type { ReadBase } from './base-red.js';
import { afterRefusal, type Refusals } from './recourse.js';
import { OWN_REFUSED, type Check, type Verification } from './verify.js';
import type { Report } from '../workers/report.js';

const REPORT: Report = { kind: 'report', summary: 'declared test and lint in .briefy.json; test already fails on main', changes: [{ path: '.briefy.json', kind: 'added', note: '' }], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };
const TASK = { taskId: '1', line: 'Declare in .briefy.json the checks this repo runs\nSpec:\nSize: small\nEvidence: x' };
const fresh = (): Refusals => ({ retries: 0, refused: '' });

const OLD: Check = { name: 'test', ok: false, tests: true, evidence: 'FAIL tests/gitignore.rs > counts', failing: ['tests/gitignore.rs'] };
const NEW: Check = { name: 'lint', ok: false, evidence: 'error: unused variable `n` in src/count.rs' };
/** The row refusing `own` as `verify.ts ownRefused` makes it, `more` beside it. */
const row = (own: readonly Check[], more: Partial<Check> = {}): Check => ({ name: OWN_REFUSED, ok: false, declared: true, speaksFor: own.map((c) => c.name), evidence: own.map((c) => `${c.name}: ${c.evidence}`).join('\n'), ...more });
/** The verifier's verdict on `own`: the contract green, and `rows` for the own checks red among them, one by default. */
const verdict = (own: readonly Check[], rows: readonly Check[] = [row(own)]): Verification => ({ passed: false, checks: [{ name: 'committed', ok: true, evidence: 'clean' }, ...rows], own });
/** The starting commit red the same way for `names`, each failing one test; what it was asked, kept. */
const onBase = (names: readonly string[], asked: string[] = []): ReadBase => (_id, red) => {
  asked.push(...red.map((c) => c.name));
  return Promise.resolve({ branch: 'main', red: red.filter((c) => names.includes(c.name)).map((c) => ({ name: c.name, run: `cargo ${c.name}`, tests: 1 })), since: [] });
};
const alerts = (h: ReturnType<typeof bootHarness>): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []));

describe('a task’s own check refused', () => {
  it('red the same way before the task began: asked of the starting commit by its own name, set apart, the report taken said still red', async () => {
    const h = bootHarness(), asked: string[] = [], { judge, asked: judged } = judgeSaying({ recourse: { kind: 'kill', why: 'must not be reached' } });
    const next = await afterRefusal({ ...h, judge, onBase: onBase(['test'], asked) }, TASK, { v: verdict([OLD]), report: REPORT }, fresh());
    expect(next).toEqual({ outcome: ok(REPORT) });
    expect([asked, judged.recourse]).toEqual([['test'], []]);
    expect(alerts(h)).toEqual(['still red, as before: 1 test already failing on main — the verifier: test failed the same way before this task began']);
  });

  it('that the task turned red goes back to the worker with its words', async () => {
    const h = bootHarness();
    const next = await afterRefusal({ ...h, judge: judgeSaying({ recourse: { kind: 'retry', note: 'fix it' } }).judge, onBase: onBase([]) }, TASK, { v: verdict([OLD]), report: REPORT }, fresh());
    expect('retry' in next ? next.retry : '').toContain('test: FAIL tests/gitignore.rs > counts');
    expect(alerts(h)).toEqual([]);
  });

  it('one red before the task and one new: refused, and only the new one goes back as the task’s', async () => {
    const h = bootHarness();
    const next = await afterRefusal({ ...h, judge: judgeSaying({ recourse: { kind: 'retry', note: 'fix it' } }).judge, onBase: onBase(['test']) }, TASK, { v: verdict([OLD, NEW]), report: REPORT }, fresh());
    const back = 'retry' in next ? next.retry : '';
    expect([back.includes('unused variable `n`'), back.includes('tests/gitignore.rs')]).toEqual([true, false]);
    expect(alerts(h)).toEqual(['test failed the same way before this task began — not sent back to the worker']);
  });

  // Where the project declares no checks, a check that builds the work holds the task and any other goes back once:
  // two rows of the one name, each speaking for its own (`verify.ts ownHeld`).
  const BUILD: Check = { ...OLD, name: 'build', builds: true };
  it('of two rows, sets apart the one whose every check was red before, and sends back only the other’s', async () => {
    const h = bootHarness(), asked: string[] = [];
    const next = await afterRefusal({ ...h, judge: judgeSaying({ recourse: { kind: 'retry', note: 'fix it' } }).judge, onBase: onBase(['build'], asked) }, TASK, { v: verdict([BUILD, NEW], [row([BUILD]), row([NEW], { once: true })]), report: REPORT }, fresh());
    const back = 'retry' in next ? next.retry : '';
    expect([asked, back.includes('unused variable `n`'), back.includes('tests/gitignore.rs')]).toEqual([['build', 'lint'], true, false]);
    expect(alerts(h)).toEqual(['build failed the same way before this task began — not sent back to the worker']);
  });

  it('asks nothing of the starting commit for an own red that is only a note', async () => {
    const h = bootHarness(), asked: string[] = [];
    await afterRefusal({ ...h, judge: judgeSaying({ recourse: { kind: 'retry', note: 'fix it' } }).judge, onBase: onBase([], asked) }, TASK, { v: verdict([BUILD, NEW], [row([BUILD]), { name: OWN_REFUSED, ok: true, warning: true, evidence: 'warning: lint: unused' }]), report: REPORT }, fresh());
    expect(asked).toEqual(['build']);
  });

  it('keeps a row that does not say which checks it speaks for refused, whatever was red before', async () => {
    const h = bootHarness(), unsaid: Check = { name: OWN_REFUSED, ok: false, declared: true, evidence: `test: ${OLD.evidence}` };
    const next = await afterRefusal({ ...h, judge: judgeSaying({ recourse: { kind: 'retry', note: 'fix it' } }).judge, onBase: onBase(['test']) }, TASK, { v: verdict([OLD], [unsaid]), report: REPORT }, fresh());
    expect(['retry' in next, alerts(h)]).toEqual([true, []]);
  });
});
