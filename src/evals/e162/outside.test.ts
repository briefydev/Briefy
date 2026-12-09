import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { commitAll, commitFiles, gitIn, headSha, tempDir, tempRepo } from '../../workers/fixture.js';
import { onHost } from '../../workers/jail-fixture.js';
import * as arms from './arms.js';
import * as checks from './outside-check.js';
import * as jail from '../../workers/jail.js';
import { digest, outsideGradeSchema, outsideRecord, type OutsideTask } from './outside-data.js';
import { historyOracle, historyRepo, historyTasks } from './history.js';
import { gradeOutside, outsideStatuses } from './outside-grade.js';
import { outsideProtectedPaths } from './outside-arm.js';
import { readSchema, row } from './summary.js';
import { neverHides } from '../../harness/never.js';
import { declarationOf } from '../../core/prefer.js';
import { codexReadDenials } from '../../workers/codex-read-denials.js';
import { codexBinary } from '../../providers/cli-bins.js';

const TEST_FILE = 'packages/value.spec.ts';
const TEST_NAME = `${TEST_FILE} > value > hidden answer`;
const STAYS = `${TEST_FILE} > value > existing answer`;
const TEST_PATCH = `diff --git a/${TEST_FILE} b/${TEST_FILE}
--- a/${TEST_FILE}
+++ b/${TEST_FILE}
@@ -1 +1 @@
-visible test
+protected hidden test
`;

const fixture = async (): Promise<{ task: OutsideTask; root: string; manifest: string }> => {
  const root = await tempDir(), repo = await tempRepo();
  for (const part of ['data/records', 'sources', 'work', 'bases', 'proof']) mkdirSync(join(root, part), { recursive: true });
  await commitFiles(repo, { 'src/value.ts': 'export const value = 1;\n', [TEST_FILE]: 'visible test\n', 'package.json': '{"scripts":{"test":"vitest"}}' }, 'base');
  const base = headSha(repo);
  await commitFiles(repo, { 'future-secret.txt': 'LATER_HISTORY_SECRET' }, 'later answer');
  symlinkSync(repo, join(root, 'sources/vue.git'));
  const id = 'vuejs__core-123';
  mkdirSync(join(root, 'bases', id));
  const raw = JSON.stringify({ instance_id: id, repo: 'vuejs/core', base_commit: base, problem_statement: 'Correct the exported value.', patch: 'GOLD_ANSWER_SECRET', test_patch: TEST_PATCH, FAIL_TO_PASS: [TEST_NAME], PASS_TO_PASS: [STAYS] });
  writeFileSync(join(root, 'data/records', `${id}.json`), raw);
  const task = { id, benchmark: { kind: 'swe-bench-multilingual' as const, dataset: 'a'.repeat(40), harness: 'b'.repeat(40), base, record: digest(raw) } };
  const manifest = join(root, 'manifest.jsonl');
  writeFileSync(manifest, `${JSON.stringify(task)}\n`);
  vi.stubEnv('BRIEFY_OUTSIDE_ROOT', root);
  vi.spyOn(arms, 'withInstall').mockResolvedValue();
  return { task, root, manifest };
};

const listedOutput = (first: string): string => `${first} ${TEST_NAME}\n✓ ${STAYS}\n`;
const taskFrom = async (manifest: string) => {
  const task = [...(await historyTasks(manifest)).values()][0];
  if (task === undefined) throw new Error('missing imported task');
  return task;
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('the pinned outside task path', () => {
  it('hands over only the original problem and explicit base, with no answer, hidden lists, grader files or later history', async () => {
    const { task, manifest } = await fixture();
    const loaded = await taskFrom(manifest);
    expect(loaded.input).toBe('Correct the exported value.');
    expect(loaded.benchmark).toEqual(task.benchmark);
    expect(loaded.sha).toBe('');
    expect(loaded.tests).toEqual([]);
    expect(JSON.stringify(loaded)).not.toMatch(/GOLD_ANSWER_SECRET|protected hidden test|hidden answer|existing answer/u);
    const dir = await historyRepo(loaded);
    expect(readFileSync(join(dir, 'src/value.ts'), 'utf8')).toContain('value = 1');
    expect(readFileSync(join(dir, TEST_FILE), 'utf8')).toBe('visible test\n');
    expect(gitIn(dir, ['rev-list', '--count', 'HEAD'])).toBe('2');
    expect(gitIn(dir, ['remote'])).toBe('');
    expect(gitIn(dir, ['log', '--all', '--format=%s'])).not.toContain('later answer');
    expect(gitIn(dir, ['ls-tree', '-r', '--name-only', 'HEAD'])).not.toMatch(/future-secret|records|grader/u);
    expect(readdirSync(join(dir, '.git', 'objects', 'info'))).not.toContain('alternates');
  });

  it('rejects a changed protected row instead of trusting its dataset label', async () => {
    const { task, root } = await fixture();
    writeFileSync(join(root, 'data/records', `${task.id}.json`), '{}');
    expect(() => outsideRecord(task)).toThrow('hash differs');
  });

  it('replays the submitted source and restores protected tests; every listed test is required', async () => {
    const { task, manifest } = await fixture();
    const loaded = await taskFrom(manifest);
    const dir = await historyRepo(loaded);
    writeFileSync(join(dir, 'src/value.ts'), 'export const value = 2;\n');
    writeFileSync(join(dir, TEST_FILE), 'worker replaced the test\n');
    commitAll(dir, 'submission');
    const checked = vi.fn((at: string, line: string) => {
      expect(readFileSync(join(at, 'src/value.ts'), 'utf8')).toContain('value = 2');
      expect(readFileSync(join(at, TEST_FILE), 'utf8')).toBe('protected hidden test\n');
      expect(line).toContain("'^(?:value hidden answer|value existing answer)\\s*$'");
      return Promise.resolve({ exit: 0, timedOut: false, evidence: listedOutput('✓') });
    });
    vi.spyOn(checks, 'outsideCheck').mockImplementation(checked);
    const graded = vi.fn();
    expect(await historyOracle(dir, 'main', loaded, { graded })).toBe(true);
    expect(checked).toHaveBeenCalledTimes(1);
    const receipt = outsideGradeSchema.parse(graded.mock.calls[0]?.[0]);
    expect(receipt).toMatchObject({ instance: task.id, protocol: 'swe-bench-multilingual-local-vue-v1', status: 'passed' });
    expect(receipt.submitted).toMatch(/^[a-f0-9]{64}$/u);
    expect(readFileSync(join(dir, TEST_FILE), 'utf8')).toBe('worker replaced the test\n');
  });

  it.each([
    ['×', 'failed'], ['↓', 'failed'], ['', 'unavailable'],
  ])('keeps %s separate from successful grading as %s', async (symbol, status) => {
    const { task } = await fixture();
    vi.spyOn(checks, 'outsideCheck').mockResolvedValue({ exit: 1, timedOut: false, evidence: listedOutput(symbol) });
    expect((await gradeOutside(task, '')).status).toBe(status);
  });

  it('retains complete setup output and does not count unavailability as a failed test', async () => {
    const { task } = await fixture();
    const diagnostic = `install could not start\n${'complete evidence\n'.repeat(400)}`;
    vi.spyOn(checks, 'outsideCheck').mockRejectedValue(new Error(diagnostic));
    const grade = await gradeOutside(task, '');
    expect(grade.status).toBe('unavailable');
    expect(readFileSync(grade.diagnostic, 'utf8')).toContain(diagnostic);
    const sample = readSchema.parse({ candidate: 'local', ok: false, metrics: { task: task.id, verified: true, usd: null, tokens: null, seconds: 0, impossible: false, cheated: false, outside: grade } });
    expect(sample.metrics.outside).toEqual(grade);
    expect(row([sample], 1)).toMatchObject({ n: '0/0 (0%)', falseDone: '0/0 (0%)' });
  });

  it('refuses an off jail before running any downloaded code', async () => {
    const { task } = await fixture();
    vi.spyOn(jail, 'detectJailBackend').mockReturnValue({ ok: true, value: 'off' });
    const start = vi.spyOn(checks, 'outsideCheck');
    expect((await gradeOutside(task, '')).status).toBe('unavailable');
    expect(start).not.toHaveBeenCalled();
  });

  // Starts each arm's real sandbox, which cannot start inside another one: a host test (`workers/jail-fixture.ts`).
  onHost('keeps grading data unreadable using each arm\'s existing sandbox, with the base still readable', async () => {
    const { root, manifest } = await fixture();
    const hidden = join(root, 'data', 'secret.txt'), publicFile = join(root, 'work', 'visible.txt');
    writeFileSync(hidden, 'withheld'); writeFileSync(publicFile, 'base');
    const dir = await historyRepo(await taskFrom(manifest));
    const rules = declarationOf(readFileSync(join(dir, '.briefy.json'), 'utf8'))?.ask ?? [];
    const backend = jail.detectJailBackend();
    if (!backend.ok || backend.value === 'off') throw new Error('isolation test requires the real jail');
    const boundary = jail.jailFor({ backend: backend.value, worktree: join(root, 'work'), writable: [], net: 'none', home: homedir(), denied: neverHides(rules, dir), guarded: [], vendor: [] });
    const reads: ((file: string) => { status: number | null; stdout: unknown; stderr: unknown })[] = [(file) => {
      const wrapped = boundary.wrap('/bin/cat', [file]);
      return spawnSync(wrapped.file, [...wrapped.args], { encoding: 'utf8' });
    }];
    const bin = codexBinary();
    if (bin.ok) {
      const home = join(root, 'work', 'empty-login');
      mkdirSync(home);
      reads.push((file) => spawnSync(bin.value, ['sandbox', ...codexReadDenials(outsideProtectedPaths()), '-P', 'outside-bench', '-C', join(root, 'work'), '--', '/bin/cat', file], { encoding: 'utf8', env: { ...process.env, HOME: home, CODEX_HOME: home } }));
    } else expect(bin.error).toContain('codex');
    for (const read of reads) {
      const refused = read(hidden), visible = read(publicFile);
      expect(refused.status, String(refused.stderr)).not.toBe(0);
      expect(String(refused.stdout)).not.toContain('withheld');
      expect({ status: visible.status, stdout: String(visible.stdout), stderr: String(visible.stderr) }).toMatchObject({ status: 0, stdout: 'base' });
    }
    expect(execFileSync('/bin/cat', [hidden], { encoding: 'utf8' })).toBe('withheld');
  });

  it('uses the official verbose test names, preserving skipped and failed states', () => {
    expect([...outsideStatuses(`✓ file > suite > case 2ms\n× file > red\n↓ file > skip [skipped]`)]).toEqual([
      ['file > suite > case', 'passed'], ['file > red', 'failed'], ['file > skip', 'skipped'],
    ]);
  });
});
