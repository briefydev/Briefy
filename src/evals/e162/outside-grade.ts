// Local fallback for the pinned benchmark: replay the submitted diff, restore protected tests, then grade every name.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { detectJailBackend } from '../../workers/jail.js';
import { quoted } from '../../core/shell.js';
import { withoutAnsi } from '../../workers/filter.js';
import { git } from './history.js';
import { outsideBase } from './outside-repo.js';
import { outsideCheck } from './outside-check.js';
import { digest, outsideRecord, outsideRoot, type OutsideGrade, type OutsideRecord, type OutsideTask } from './outside-data.js';

const PROTOCOL = 'swe-bench-multilingual-local-vue-v1';
const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Vitest selects suite names joined by spaces; the verbose grader name additionally starts with its file. */
const commands = (row: OutsideRecord): readonly string[] => {
  const names = [...row.FAIL_TO_PASS, ...row.PASS_TO_PASS];
  return [...Map.groupBy(names, (name) => name.split(' > ')[0] ?? '')].map(([file, tests]) => {
    if (!/^packages\/.*\.spec\.ts$/u.test(file) || file.split('/').includes('..')) throw new Error(`invalid test file: ${file}`);
    const pattern = `^(?:${tests.map((name) => escapePattern(name.split(' > ').slice(1).join(' '))).join('|')})\\s*$`;
    return `node node_modules/vitest/vitest.mjs run ${quoted(file)} --reporter=verbose --maxWorkers=2 --minWorkers=1 -t ${quoted(pattern)}`;
  });
};

/** Same verbose symbols and test names as the pinned harness's parse_log_vitest; skipped names never pass. */
export const outsideStatuses = (output: string): ReadonlyMap<string, string> => {
  const statuses = new Map<string, string>();
  for (const line of withoutAnsi(output).split('\n')) {
    const match = /^\s*([✓×↓])\s(.+?)(?:\s(?:\d+\s*m?s?|\[skipped\]))?$/u.exec(line.trim());
    if (match?.[2] !== undefined) statuses.set(match[2], match[1] === '✓' ? 'passed' : match[1] === '×' ? 'failed' : 'skipped');
  }
  return statuses;
};

const required = (names: readonly string[], statuses: ReadonlyMap<string, string>): Record<string, string> =>
  Object.fromEntries(names.map((name) => [name, statuses.get(name) ?? 'missing']));

const apply = (dir: string, patch: string): void => {
  if (patch.trim() !== '') execFileSync('git', ['apply', '--binary', '-'], { cwd: dir, input: patch, stdio: 'pipe' });
};

const safeTestPath = (dir: string, file: string): void => {
  if (file.startsWith('/') || file.split('/').includes('..')) throw new Error(`invalid protected path: ${file}`);
  let path = dir;
  for (const part of file.split('/')) {
    path = join(path, part);
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error(`protected test follows a submitted symlink: ${file}`);
  }
};

/** The official eval script restores these files at base before applying its test patch. */
const protectedTests = (dir: string, patch: string): void => {
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/\S+$/gmu)].map((m) => m[1] ?? '');
  if (files.length === 0) throw new Error('protected test patch has no paths');
  for (const file of files) {
    safeTestPath(dir, file);
    rmSync(join(dir, file), { recursive: true, force: true });
    const tracked = git(['ls-tree', '--name-only', 'HEAD', '--', file], dir).trim();
    if (tracked !== '') execFileSync('git', ['checkout', 'HEAD', '--', file], { cwd: dir });
  }
  apply(dir, patch);
};

const diagnosticText = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const output = 'stdout' in error ? String(error.stdout) : '';
  const stderr = 'stderr' in error ? String(error.stderr) : '';
  return `${error.stack ?? error.message}\n${output}\n${stderr}`;
};

export const outsideUnavailable = (task: OutsideTask, error: unknown, submitted: string | null = null): OutsideGrade => {
  const folder = join(outsideRoot(), 'proof');
  mkdirSync(folder, { recursive: true });
  const diagnostic = join(folder, `${task.id}-${randomUUID()}.log`);
  writeFileSync(diagnostic, diagnosticText(error));
  return { instance: task.id, pins: task.benchmark, protocol: PROTOCOL, status: 'unavailable', submitted, diagnostic, failToPass: {}, passToPass: {} };
};

const gradeStatus = (statuses: readonly string[], exits: readonly (number | null)[]): OutsideGrade['status'] => {
  if (statuses.some((s) => s === 'missing') || exits.includes(null)) return 'unavailable';
  if (statuses.some((s) => s !== 'passed')) return 'failed';
  return exits.every((exit) => exit === 0) ? 'passed' : 'unavailable';
};

/** No answer patch is read here. The proof supplies it as a submission, exactly once per approved task. */
export const gradeOutside = async (task: OutsideTask, patch: string): Promise<OutsideGrade> => {
  const receipt = outsideUnavailable(task, 'grading has not run', digest(patch));
  let dir: string | undefined;
  const diagnostics: string[] = [];
  const exits: (number | null)[] = [];
  try {
    const backend = detectJailBackend();
    if (!backend.ok || backend.value === 'off') throw new Error('outside grading requires a real jail');
    const row = outsideRecord(task);
    dir = await outsideBase(task, 'grading');
    apply(dir, patch);
    protectedTests(dir, row.test_patch);
    for (const line of commands(row)) {
      const checked = await outsideCheck(dir, line);
      diagnostics.push(`$ ${line}\nexit=${String(checked.exit)}\n${checked.evidence}`);
      exits.push(checked.exit);
      if (checked.timedOut) throw new Error('listed tests could not finish');
    }
    const statuses = outsideStatuses(diagnostics.join('\n'));
    const failToPass = required(row.FAIL_TO_PASS, statuses), passToPass = required(row.PASS_TO_PASS, statuses);
    const all = [...Object.values(failToPass), ...Object.values(passToPass)];
    const status = gradeStatus(all, exits);
    return { ...receipt, status, failToPass, passToPass };
  } catch (error) {
    diagnostics.push(diagnosticText(error));
    return receipt;
  } finally {
    writeFileSync(receipt.diagnostic, diagnostics.join('\n'));
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
};

export const outsideOracle = async (repo: string, branch: string | null, task: OutsideTask): Promise<OutsideGrade> => {
  if (branch === null) return outsideUnavailable(task, 'no branch held submitted work');
  try {
    // The fixture has two local commits. Its second commit is the immutable start shared by both arms.
    const base = git(['rev-list', '--reverse', '--first-parent', 'main'], repo).trim().split('\n')[1];
    if (base === undefined) throw new Error('outside fixture has no prepared base');
    return await gradeOutside(task, git(['diff', '--binary', base, branch], repo));
  } catch (error) {
    return outsideUnavailable(task, error);
  }
};

export const outsideFailure = (grade: OutsideGrade): string => readFileSync(grade.diagnostic, 'utf8');
