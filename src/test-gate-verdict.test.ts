import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportGateVerdict } from '../scripts/gate-verdict.mjs';
import { EVIDENCE_CHARS } from './harness/main-watch.js';
import { readSlowCheck } from './harness/slow-checks.js';

vi.mock('node:fs/promises', { spy: true });

const TREE = 'a'.repeat(40);
const COMMIT = '12345678';
let state = '';
const log = (): string => join(state, 'logs', `full-${COMMIT}.log`);
const record = (word: string): Promise<void> => writeFile(join(state, 'full'), `${TREE} ${COMMIT} 2026-10-21 09:00 ${word}\n`);
const published = (tree = TREE): string => join(state, 'verdicts', `${tree}.json`);
const observed = (tree = TREE) => readSlowCheck(state, { name: 'full', verdict: 'verdicts/{tree}.json' }, tree);
const QUIET = 'gate: waited 0s for load 0.5 below half of 10 cores\n';
/** A full run red on `files` and e12, each still red when run again alone, whose isolation logs said `alone` and `e12`. */
const savedRed = async (files: readonly string[], alone: string, e12: string): Promise<void> => {
  await record(`red ${files.join(' ')} e12 (${log()}) (flaky red: e7)`);
  await writeFile(log(), `${QUIET}gate: still red alone (${log()}.alone): ${files.join(' ')}\n`);
  await writeFile(`${log()}.alone`, alone);
  await writeFile(`${log()}.still`, `${files.join(' ')}\n`);
  await writeFile(`${log()}.evals`, `failed: e12 e40\n${QUIET}`);
  await writeFile(`${log()}.evals.e12`, e12);
};
const SDK = 'FAIL  src/core/sdk-doc.test.ts > docs/sdk.md > names every event the bus carries, and none it does not';
/** `bun scripts/near.mts test <file>`'s own output for one file red on an assertion and one red at its import, as
 *  vitest 4.1 prints it to a log (read off a probe run here, 2026-10-22). */
const ALONE = [
  ' RUN  v4.1.11 /repo', '', ' ❯ src/core/sdk-doc.test.ts (1 test | 1 failed) 4ms', '     ✗ names every event the bus carries, and none it does not 3ms', '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯', '', ` ${SDK}`, "AssertionError: expected [ 'task.gone' ] to deeply equal []", '',
  '- Expected', '+ Received', '', '- []', '+ [', '+   "task.gone",', '+ ]', '', ' ❯ src/core/sdk-doc.test.ts:14:56',
  '     14|     expect(types.filter((t) => !listed.includes(t))).toEqual([]);', '       |                                                        ^', '',
  ' Test Files  1 failed (1)', ' RUN  v4.1.11 /repo', '', '⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯', '',
  ' FAIL  src/core/events.test.ts [ src/core/events.test.ts ]', "TypeError: Cannot read properties of undefined (reading 'kind')",
  ' ❯ src/core/events.test.ts:3:1', '      3| const kinds = events.kind;', '', ' Test Files  1 failed (1)', '',
].join('\n');

beforeEach(async () => {
  state = await mkdtemp(join(process.cwd(), '.gate-verdict-'));
  await mkdir(join(state, 'logs'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(state, { recursive: true, force: true });
});

describe('exporting the gate’s existing full result', () => {
  it('publishes saved green atomically under the full tree, keeping flaky reds as evidence', async () => {
    await record('green (flaky red: e7)');
    await writeFile(log(), 'host checks passed\n');
    await writeFile(`${log()}.evals`, 'CI evals passed\n');
    await mkdir(join(state, 'verdicts'));
    const before = '{"status":"pending"}\n';
    await writeFile(published(), before);
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      expect(await readFile(published(), 'utf8')).toBe(before);
      expect(JSON.parse(await readFile(from, 'utf8'))).toMatchObject({ name: 'full', tree: TREE, status: 'green' });
      expect(to).toBe(published());
      await fs.rename(from, to);
    });
    expect(await exportGateVerdict(state, TREE)).toMatchObject({ ok: true, value: { status: 'green' } });
    const green = await observed();
    expect(green).toMatchObject({ ok: true, value: { name: 'full', tree: TREE, status: 'green' } });
    expect(green.ok && green.value.evidence).toContain('flaky red: e7');
    expect(await readdir(join(state, 'verdicts'))).toEqual([`${TREE}.json`]);
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('requires completed isolation for red and keeps missing, unisolated or timed-out results pending', async () => {
    const empty = await exportGateVerdict(state, TREE);
    expect(empty).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(empty.ok && empty.value.evidence).toContain('No saved full result');
    await savedRed(['src/b.test.ts'], 'src/b.test.ts failed alone\n', 'e12 failed alone\n');
    expect(await exportGateVerdict(state, TREE)).toMatchObject({ ok: true, value: { status: 'red' } });
    const red = await observed();
    expect(red).toMatchObject({ ok: true, value: { status: 'red' } });
    expect(red.ok && red.value.evidence).toContain('src/b.test.ts e12');
    for (const missing of ['.alone', '.still', '.evals.e12']) {
      const file = `${log()}${missing}`;
      const text = await readFile(file, 'utf8');
      await rm(file);
      const pending = await exportGateVerdict(state, TREE);
      expect(pending, missing).toMatchObject({ ok: true, value: { status: 'pending' } });
      expect(pending.ok && pending.value.evidence, missing).toContain('isolation');
      await writeFile(file, text);
    }
    await writeFile(`${log()}.still`, 'src/a.test.ts\n');
    expect(await exportGateVerdict(state, TREE)).toMatchObject({ ok: true, value: { status: 'pending' } });
    await writeFile(`${log()}.still`, 'src/b.test.ts\n');
    const timeout = 'gate: load 5.0 still not below half of 10 cores after 900s: no rerun alone, the reds stay red\n';
    await appendFile(log(), timeout);
    await appendFile(`${log()}.evals`, timeout);
    for (const failure of ['src/b.test.ts', 'e12', 'check', 'checkout', 'evals', 'check killed by signal 9']) {
      await record(`red ${failure} (${log()})`);
      expect(await exportGateVerdict(state, TREE), failure).toMatchObject({ ok: true, value: { status: 'pending' } });
    }
    await record('green');
    await rm(`${log()}.evals`);
    const missing = await exportGateVerdict(state, TREE);
    expect(missing).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(missing.ok && missing.value.evidence).toContain('log');
    await rm(log());
    await mkdir(log());
    expect(await exportGateVerdict(state, TREE)).toMatchObject({ ok: true, value: { status: 'pending' } });
  });

  // S263: a heal whose brief named only these host logs was refused each read of them, and paused.
  it('carries each failure in the isolation logs’ own words, fitted to the heal’s brief with any clip said', async () => {
    const files = ['src/core/sdk-doc.test.ts', 'src/core/events.test.ts'];
    await savedRed(files, ALONE, 'e12 FAIL  41s  /logs/e12.log\ngate ✗ the question card never drew (3 of 3 checks) · samples → /tmp/e12\n');
    const red = await exportGateVerdict(state, TREE);
    expect(red).toMatchObject({ ok: true, value: { status: 'red' } });
    const evidence = red.ok ? red.value.evidence : '';
    expect(evidence.split('\nFailures, as the isolation logs say them:\n')[1]?.split('\n')).toEqual([
      SDK, "  AssertionError: expected [ 'task.gone' ] to deeply equal []", '  ❯ src/core/sdk-doc.test.ts:14:56',
      'FAIL  src/core/events.test.ts [ src/core/events.test.ts ]', "  TypeError: Cannot read properties of undefined (reading 'kind')", '  ❯ src/core/events.test.ts:3:1',
      'e12: gate ✗ the question card never drew (3 of 3 checks)',
    ]);
    expect(evidence.length).toBeLessThanOrEqual(EVIDENCE_CHARS);
    // Forty red cases, one with a page-long message: whole blocks, as many as fit, and what is left out said.
    const block = (i: number, why = 'expected 1 to be 2 // Object.is equality'): string => ` FAIL  src/core/sdk-doc.test.ts > docs/sdk.md > case ${String(i)}\nAssertionError: ${why}\n ❯ src/core/sdk-doc.test.ts:${String(i)}:5\n`;
    await savedRed(files, Array.from({ length: 40 }, (_, i) => block(i, i === 0 ? `expected ${'word '.repeat(120).trim()}` : undefined)).join('\n'), 'e12 gate ✗\n');
    const clipped = await exportGateVerdict(state, TREE);
    const said = (clipped.ok ? clipped.value.evidence : '').split('\n');
    const shown = said.slice(said.indexOf('Failures, as the isolation logs say them:') + 1, -1);
    expect(said.join('\n').length).toBeLessThanOrEqual(EVIDENCE_CHARS);
    expect(shown.length % 3).toBe(0);
    expect(shown.at(-1)).toMatch(/^ {2}❯ src\/core\/sdk-doc\.test\.ts:\d+:5$/u);
    expect(shown[1]).toMatch(/^ {2}AssertionError: expected (?:word )+word…$/u);
    expect(said.at(-1)).toBe(`… clipped to fit the heal's brief: ${String(40 * 3 + 1 - shown.length)} more line(s) left out, 1 cut short at …; only the host logs hold them whole`);
    // Forty red evals name forty host logs: the head itself is cut, and says so.
    const evals = Array.from({ length: 40 }, (_, i) => `e${String(100 + i)}`);
    await record(`red ${evals.join(' ')} (${log()})`);
    await writeFile(`${log()}.evals`, `failed: ${evals.join(' ')}\n${QUIET}`);
    await Promise.all(evals.map((e) => writeFile(`${log()}.evals.${e}`, `${e} gate ✗\n`)));
    const many = await exportGateVerdict(state, TREE);
    expect(many).toMatchObject({ ok: true, value: { status: 'red' } });
    const head = (many.ok ? many.value.evidence : '').split('\n');
    expect(head.join('\n').length).toBeLessThanOrEqual(EVIDENCE_CHARS);
    expect(head.at(-1)).toBe(`… clipped to fit the heal's brief at ${String(EVIDENCE_CHARS)} characters; only the host logs hold it whole`);
    // A killed run names a hundred unfinished files, not failures: whole names, as many as fit, and how many are left out.
    const unfinished = Array.from({ length: 100 }, (_, i) => `src/unfinished-${String(i)}.test.ts`);
    await record(`red check killed by signal 9 (${log()})`);
    await writeFile(log(), `gate: check killed by signal 9\ngate: test files started but unfinished (as shown in log):\n${unfinished.join('\n')}\n`);
    const killed = await exportGateVerdict(state, TREE);
    expect(killed).toMatchObject({ ok: true, value: { status: 'red' } });
    const lines = (killed.ok ? killed.value.evidence : '').split('\n');
    const kept = lines.slice(lines.indexOf('gate: test files started but unfinished (as shown in log):') + 1, -1);
    expect(lines.join('\n').length).toBeLessThanOrEqual(EVIDENCE_CHARS);
    expect(lines).toContain('gate: check killed by signal 9');
    expect(kept[0]).toBe(unfinished[0]);
    expect(kept).toEqual(unfinished.slice(0, kept.length));
    expect(lines.at(-1)).toBe(`… clipped to fit the heal's brief: ${String(100 - kept.length)} more line(s) left out; only the host logs hold them whole`);
  });

  it('matches the requested full tree exactly and reports publication errors without replacing a verdict', async () => {
    const tree = 'b'.repeat(64);
    await record('green');
    expect(await exportGateVerdict(state, tree)).toMatchObject({ ok: true, value: { tree, status: 'pending' } });
    for (const invalid of ['HEAD', TREE.slice(0, 8), `${TREE}\n`, '../escape']) {
      expect(await exportGateVerdict(state, invalid)).toEqual({ ok: false, error: 'gate verdict: expected a full Git tree hash' });
    }
    const before = await readFile(published(tree), 'utf8');
    vi.mocked(rename).mockRejectedValueOnce(new Error('disk refused publication'));
    expect(await exportGateVerdict(state, tree)).toEqual({ ok: false, error: 'gate verdict: disk refused publication' });
    expect(await readFile(published(tree), 'utf8')).toBe(before);
    expect(await readdir(join(state, 'verdicts'))).toEqual([`${tree}.json`]);
  });
});
