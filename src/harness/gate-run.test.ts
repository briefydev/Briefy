// What is under test first: in the usual order these lines repeated another test's header (jscpd, PR #227).
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { watchGate } from './gate-run.js';
import { watchProgress } from './progress.js';
import { verifyWorktree } from './verify.js';
import { emptyReport } from '../workers/report.js';
import { useReceipts } from './receipts.js';
import { taskChecks, taskDiffBase } from './checks.js';
import { freshStore, recording } from './fixture.js';
import { JUDGED_MS } from './task-fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitFiles, headSha, tempDir, tempRepo, until } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';

/** A real watch over a real filesystem and two real shell checks: its own budget, as `progress.test.ts`'s cases have,
 *  and for each wait a poll, a quiet window and a run, three times over. */
const BUDGET_MS = 90_000;
const PATIENCE_MS = JUDGED_MS * 3;

afterEach(() => {
  useReceipts();
});

/** A task's checkout whose two declared checks each add their name to a file outside it, once per command started,
 *  watched as the task runner watches it (`tasks.ts progressFor`) until the watch has run the gate on a clean, committed
 *  tree and kept a receipt of each pass. `report` then verifies the checkout as the runner does, its base and checks
 *  read by the same lookups, and `started` counts each check's commands so far. */
const passedOnTheWatch = async () => {
  const store = freshStore();
  const book = { findReceipt: store.findReceipt, keepReceipt: vi.fn(store.keepReceipt) };
  useReceipts(book);
  const cwd = await tempRepo(), counts = join(await tempDir(), 'started');
  await writeFile(counts, '');
  const checks = ['types', 'lint'].map((name) => ({ name, run: `echo ${name} >> '${counts}'` }));
  await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks }) }, 'checks');
  const lease = { worktree: { path: cwd, base: headSha(cwd), repo: cwd }, jail: unjailed(), mode: 'implement' };
  const row = { landsOn: null, base: lease.worktree.base, tested: null };
  const rows: string[] = [];
  const w = watchProgress({ taskId: '1', cwd, base: lease.worktree.base, jail: lease.jail, check: checks[0] ?? null, bus: recording().bus, onRow: (l) => rows.push(l), onBackwards: () => undefined, gate: watchGate({ lease, row: () => row, rules: () => [] }) });
  // The tree the leg was handed is judged first, by the check's own run, as ever.
  expect(await until(() => rows.length > 0, PATIENCE_MS)).toBe(true);
  await commitFiles(cwd, { 'a.ts': 'export const a = 1;\n' }, 'the work');
  expect(await until(() => book.keepReceipt.mock.calls.length >= checks.length, PATIENCE_MS)).toBe(true);
  w.stop();
  const started = async (name: string): Promise<number> => (await readFile(counts, 'utf8')).split('\n').filter((l) => l === name).length;
  const report = async () => {
    const [base, at] = await Promise.all([taskDiffBase(lease, row), taskChecks(lease, row)]);
    if (!base.ok || !at.ok) throw new Error('no base or checks');
    return verifyWorktree({ cwd, repo: cwd, base: base.value, checksRef: at.value.ref, mode: 'implement', report: emptyReport({ summary: 'the work', changes: [{ path: 'a.ts', kind: 'added', note: '' }] }), jail: lease.jail });
  };
  return { cwd, started, report, kept: book.keepReceipt.mock.calls.length };
};

const named = (v: Awaited<ReturnType<typeof verifyWorktree>>, names: readonly string[]) => v.checks.filter((c) => names.includes(c.name));

describe('the progress watch runs the gate on a clean, committed tree (2026-11-16)', () => {
  it('a report arriving after the gate passed on the same tree starts zero check commands', async () => {
    const t = await passedOnTheWatch();
    expect(t.kept).toBe(2);
    // Lint is no row's check: only the watch's run of the gate started it, once.
    const before = [await t.started('types'), await t.started('lint')];
    expect(before[1]).toBe(1);
    const v = await t.report();
    expect([await t.started('types'), await t.started('lint')]).toEqual(before);
    expect(v.passed).toBe(true);
    expect(named(v, ['types', 'lint']).map((c) => [c.name, c.ok, c.reused])).toEqual([['types', true, true], ['lint', true, true]]);
  }, BUDGET_MS);

  it('a tree changed after that pass runs every check again', async () => {
    const t = await passedOnTheWatch();
    const before = [await t.started('types'), await t.started('lint')];
    await commitFiles(t.cwd, { 'a.ts': 'export const a = 2;\n' }, 'more work');
    const v = await t.report();
    expect([await t.started('types'), await t.started('lint')]).toEqual(before.map((n) => n + 1));
    expect(v.passed).toBe(true);
    expect(named(v, ['types', 'lint']).map((c) => [c.name, c.ok, c.reused === true])).toEqual([['types', true, false], ['lint', true, false]]);
  }, BUDGET_MS);
});
