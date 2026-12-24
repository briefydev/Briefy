import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startTips } from './first-tips.js';
import { briefLines } from './doctor.js';
import { createBus, type Stamped } from '../core/events.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { UNPROVEN, verifyWorktree } from './verify.js';
import { verifiedRows } from './verified-check.js';
import { emptyReport } from '../workers/report.js';
import { commitFiles, fixtureRepo, headSha } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';

const verified = (o: { readonly passed: boolean }) => ({ type: 'task.verified' as const, taskId: '1', passed: o.passed, checks: [] });
type Tip = Extract<Stamped, { type: 'tour.step' }>;
/** Every tip the bus says, in order. */
const heard = (bus: ReturnType<typeof createBus>): Tip[] => {
  const tips: Tip[] = [];
  bus.subscribe((e) => {
    if (e.type === 'tour.step') tips.push(e);
  });
  return tips;
};
/** The same red twice in one repo: a tip must still be said only once. */
const redTwice = (bus: ReturnType<typeof createBus>): void => {
  const app = bus.forRepo('/app');
  app.emit(verified({ passed: false }));
  app.emit(verified({ passed: false }));
};

/** Tips started on a bus of their own with the default config, nothing saved, no repo skipped. */
const tipping = (more: Partial<Parameters<typeof startTips>[0]> = {}): { readonly bus: ReturnType<typeof createBus>; readonly tips: Tip[] } => {
  const bus = createBus(0);
  const tips = heard(bus);
  startTips({ bus, config: () => DEFAULT_CONFIG, save: () => Promise.resolve(), skip: () => false, ...more });
  return { bus, tips };
};

describe('one-time tips (task row 54)', () => {
  it('says each moment once, in its own repo, and stays out of the dry run', async () => {
    const bus = createBus(0);
    let config: Config = DEFAULT_CONFIG;
    const tips = heard(bus);
    startTips({ bus, config: () => config, save: (p) => { config = { ...config, ...(typeof p === 'function' ? p(config) : p) }; return Promise.resolve(); }, skip: (repo) => repo === '/dry' });
    bus.forRepo('/dry').emit(verified({ passed: false }));
    expect(tips).toEqual([]);
    redTwice(bus);
    await Promise.resolve();
    expect(tips.map((t) => t.repo)).toEqual(['/app']);
    expect(tips[0]?.of).toBe(0);
    expect(config.onboarding.tips).toEqual(['red']);
    bus.forRepo('/app').emit(verified({ passed: true }));
    expect(tips).toHaveLength(1);
  });

  // The first-time walk, 2026-11-28: the tip said a check was red, never which one or why.
  it('names the red check and what it said', () => {
    const { bus, tips } = tipping();
    bus.forRepo('/app').emit({ type: 'task.verified', taskId: '16', passed: false, ungated: false, checks: [{ name: 'test', ok: true, evidence: 'pass 5', rule: '' }, { name: 'typecheck', ok: false, evidence: 'sh: tsc: command not found', rule: '' }] });
    bus.forRepo('/app').emit({ type: 'task.failed', taskId: '16', message: 'verifier: typecheck failed' });
    expect(tips[0]?.text).toBe('typecheck ✗ (sh: tsc: command not found), so task #16 is not done — nothing reaches your branch until your own checks pass');
  });

  // A new person's first task: a repo that declares no check, and work that lands. The verdicts are the verifier's own.
  it('says of work no declared check proves that it goes on, never that nothing lands, and keeps the red tip for a red check', async () => {
    const dir = await fixtureRepo({ 'README.md': 'shop\n' }, 'base'), base = headSha(dir), { bus, tips } = tipping(), app = bus.forRepo('/app');
    await commitFiles(dir, { 'multiply.js': 'export const multiply = (a, b) => a * b;\n' }, 'add multiply');
    const judge = (sentBack: (check: string) => boolean) => verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: emptyReport({ summary: 'add multiply', changes: [{ path: 'multiply.js', kind: 'added', note: '' }] }), sentBack });
    const [first, again] = [await judge(() => false), await judge(() => true)];
    expect([first.passed, again.passed]).toEqual([false, true]);
    app.emit({ type: 'task.verified', taskId: '1', passed: first.passed, ungated: true, ...verifiedRows(first) });
    app.emit({ type: 'task.verified', taskId: '1', passed: again.passed, ungated: true, ...verifiedRows(again) });
    const text = 'no declared check of this repo ran on what task #1 changed, so nothing proves it. It goes back to its worker once, then goes on with a note saying so — that alone does not stop it landing. /checks ci has your agent declare the checks';
    expect(tips.map((t) => t.text)).toEqual([text]);
    const red = { name: 'test', ok: false, evidence: 'ℹ pass 5\nℹ fail 1', rule: '', declared: true as const };
    app.emit({ type: 'task.verified', taskId: '2', passed: false, ungated: false, checks: [red] });
    app.emit({ type: 'task.failed', taskId: '2', message: 'verifier: test failed' });
    expect(tips.map((t) => t.text)).toEqual([text, 'test ✗ (tests: 1 failed, 5 passed), so task #2 is not done — nothing reaches your branch until your own checks pass']);
  });

  it('names only what is red where work no check proves is refused for something else too', () => {
    const { bus, tips } = tipping(), app = bus.forRepo('/app');
    app.emit({ type: 'task.verified', taskId: '3', passed: false, ungated: true, checks: [{ name: 'committed', ok: false, evidence: 'nothing was committed', rule: '' }, { name: 'project check', ok: false, evidence: UNPROVEN, rule: '', once: true }] });
    app.emit({ type: 'task.failed', taskId: '3', message: 'verifier: committed failed' });
    expect(tips.map((t) => t.text)).toEqual(['committed ✗ (nothing was committed), so task #3 is not done — nothing reaches your branch until your own checks pass']);
  });

  // The verdict is the verifier's own: the project's check is green, and one file was left out of the commit.
  it('says of a file left uncommitted that the task goes on after one return, and keeps the red tip for a red check', async () => {
    const dir = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'echo ok' }] }) }, 'base'), base = headSha(dir), { bus, tips } = tipping(), app = bus.forRepo('/app');
    await commitFiles(dir, { 'sum.js': 'export const sum = (a, b) => a + b;\n' }, 'add sum');
    await writeFile(join(dir, 'c.txt'), 'left out');
    const judge = (sentBack: (check: string) => boolean) => verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: emptyReport({ summary: 'add sum', changes: [{ path: 'sum.js', kind: 'added', note: '' }] }), sentBack });
    const [first, again] = [await judge(() => false), await judge(() => true)];
    expect([first.passed, again.passed]).toEqual([false, true]);
    app.emit({ type: 'task.verified', taskId: '4', passed: first.passed, ungated: false, ...verifiedRows(first) });
    app.emit({ type: 'task.verified', taskId: '4', passed: again.passed, ungated: false, ...verifiedRows(again) });
    const text = 'committed ✗ (uncommitted: ?? c.txt). Task #4 goes back to its worker once for this, then goes on with a note saying so — that alone does not stop it';
    expect(tips.map((t) => t.text)).toEqual([text]);
    app.emit({ type: 'task.verified', taskId: '5', passed: false, ungated: false, checks: [{ name: 'test', ok: false, evidence: 'ℹ pass 5\nℹ fail 1', rule: '', declared: true }] });
    app.emit({ type: 'task.failed', taskId: '5', message: 'verifier: test failed' });
    expect(tips.map((t) => t.text)).toEqual([text, 'test ✗ (tests: 1 failed, 5 passed), so task #5 is not done — nothing reaches your branch until your own checks pass']);
  });

  // The third 17-job matrix, 2026-11-30: the tip said "not done" at the verdict, and the throw-probe then found the only red
  // already red on the base and took the work. It waits for the task's next step, and is dropped where the red was the
  // base's. The developer drive, 2026-12-10: any other event about the task (a row update) said it 20 s early.
  it('says a red verdict once its refusal stands, and nothing where its only red was already red on the base', () => {
    const { bus, tips } = tipping();
    const app = bus.forRepo('/app');
    const red = { type: 'task.verified' as const, passed: false, ungated: false, checks: [{ name: 'test', ok: false, evidence: 'ℹ pass 5\nℹ fail 1', rule: '' }] };
    app.emit({ ...red, taskId: '1' });
    app.emit({ type: 'task.change-unavailable', taskId: '1', detail: 'change counts unavailable: busy' });
    app.emit({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'main is red at e6de254c before this change' });
    app.emit({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'still red, as before: 1 test already failing on main — the verifier: …', onBase: { tests: 1, branch: 'main' } });
    app.emit({ type: 'task.done', taskId: '1', summary: 'added --json', confidence: null, workerId: 'w', reviewOf: null, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: true });
    expect(tips).toEqual([]);
    app.emit({ ...red, taskId: '2' });
    app.emit({ type: 'task.alert', taskId: '2', kind: 'declared', detail: 'set aside from worker retry' });
    expect(tips).toEqual([]);
    app.emit({ type: 'task.failed', taskId: '2', message: 'verifier: test failed' });
    expect(tips.map((t) => t.text)).toEqual(['test ✗ (tests: 1 failed, 5 passed), so task #2 is not done — nothing reaches your branch until your own checks pass']);
  });

  // Walk 3, 2026-11-28: the ready tip came at `task.done`, while the review still ran and `m` was not offered, three rows
  // long. It comes with the offer — a clean verdict, or no review to come — for a task of its own, naming that task.
  it('says the ready tip when the merge offer is there, for a task of its own, in one short row', () => {
    const { bus, tips } = tipping({ own: (id) => id !== '8' });
    const app = bus.forRepo('/app');
    const reviewed = { type: 'task.reviewed' as const, taskId: '3', reviewTaskId: '4', adapter: 'w:m', blockers: 0, blocking: 0, fixTaskId: '', findings: [] };
    app.emit({ type: 'task.done', taskId: '3', summary: 'fixed', confidence: null, workerId: 'w', reviewOf: null, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: true });
    app.emit({ ...reviewed, blocking: 1, blockers: 1 });
    app.emit({ ...reviewed, taskId: '8' });
    expect(tips).toEqual([]);
    app.emit(reviewed);
    expect(tips.map((t) => [t.taskId, t.text])).toEqual([['3', 'ready to take: ↓ onto its offer · d shows the diff · m merges it']]);
  });

  it('says a tip once while its write is in flight, and a failed write neither repeats it nor rejects unhandled', async () => {
    const bus = createBus(0);
    const tips = heard(bus);
    const writes: Config[] = [];
    // The config learns nothing until a write lands; this one never does.
    startTips({ bus, config: () => DEFAULT_CONFIG, save: (p) => { writes.push({ ...DEFAULT_CONFIG, ...(typeof p === 'function' ? p(DEFAULT_CONFIG) : p) }); return Promise.reject(new Error('read only')); }, skip: () => false });
    redTwice(bus);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tips).toHaveLength(1);
    expect(writes.map((c) => c.onboarding.tips)).toEqual([['red']]);
  });

  it('ends an install on what needs fixing, or on ready and the next step', () => {
    const fine = [{ name: 'models', ok: true, detail: 'a plan login' }, { name: 'jail', ok: true, detail: 'seatbelt' }, { name: 'gh', ok: true, detail: 'gh 2' }];
    expect(briefLines(fine)).toEqual(['✓ ready — models: a plan login · jail: seatbelt', 'next: cd into a project and run `briefy` — the first run offers a free one-minute dry run']);
    const broken = briefLines([...fine, { name: 'git', ok: false, detail: 'not found' }]);
    expect(broken[0]).toContain('✗ git');
    expect(broken).toHaveLength(2);
  });
});
