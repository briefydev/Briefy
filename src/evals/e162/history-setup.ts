// Outside snapshots use their own package manager, lockfile and test script. No packages come from Briefy.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { quoted } from '../../core/shell.js';
import { withoutAnsi } from '../../workers/filter.js';

const run = promisify(execFile);
const COMMAND_MS = 180_000;
const OUTPUT_CHARS = 12_000;
const manifest = z.object({
  packageManager: z.string().optional(),
  scripts: z.record(z.string(), z.string()).default({}),
});
const packageAt = (dir: string): z.infer<typeof manifest> =>
  manifest.parse(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')));

export type HistoryCheck = { readonly command: string; readonly ok: boolean; readonly evidence: string };

/** Preserve actual output, including setup failures; an exit code alone is not proof that an oracle ran. */
export const runHistoryCommand = async (dir: string, command: string): Promise<HistoryCheck> => {
  try {
    const { stdout, stderr } = await run('sh', ['-c', command], { cwd: dir, timeout: COMMAND_MS, maxBuffer: 16_000_000 });
    return { command, ok: true, evidence: withoutAnsi(`${stdout}\n${stderr}`).slice(-OUTPUT_CHARS) };
  } catch (error) {
    const result = z.object({ stdout: z.string().optional(), stderr: z.string().optional(), message: z.string() }).parse(error);
    return { command, ok: false, evidence: withoutAnsi(`${result.message}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`).slice(-OUTPUT_CHARS) };
  }
};

const managerOf = (dir: string): string => {
  const declared = packageAt(dir).packageManager;
  const inferred = existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm'
    : existsSync(join(dir, 'yarn.lock')) ? 'yarn'
    : ['bun.lock', 'bun.lockb'].some((lock) => existsSync(join(dir, lock))) ? 'bun' : 'npm';
  const name = declared?.split('@')[0] ?? inferred;
  if (name === 'npm') return 'npm';
  if (name !== 'pnpm' && name !== 'yarn') throw new Error(`unsupported package manager: ${declared ?? name}`);
  return `corepack ${name}`;
};

export const outsideInstallCommand = (dir: string): string => {
  const manager = managerOf(dir);
  if (manager === 'npm') return `npm ${existsSync(join(dir, 'package-lock.json')) ? 'ci' : 'install'} --no-audit --no-fund`;
  const bin = join(dir, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  return `corepack enable --install-directory ${quoted(bin)} ${manager.slice('corepack '.length)} && ${manager} install --frozen-lockfile`;
};

/** Prefer the repository entry point; fall back to a package when the root has no Vitest script (e.g. Valibot). */
const testPackage = (root: string, test: string): string => {
  if (/\bvitest\b/u.test(packageAt(root).scripts['test'] ?? '')) return root;
  let dir = dirname(join(root, test));
  for (;;) {
    if (existsSync(join(dir, 'package.json')) && /\bvitest\b/u.test(packageAt(dir).scripts['test'] ?? '')) return dir;
    if (dir === root) throw new Error(`no package.json Vitest test script for ${test}`);
    dir = dirname(dir);
  }
};
const CONFIG_FILES = ['vitest', 'vite'].flatMap((name) => ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `${name}.config.${ext}`));
/** Vitest searches upward beyond cwd. Pin configuration inside the snapshot, including projects using defaults. */
const ownConfig = (root: string, packageDir: string): string => {
  let dir = packageDir;
  for (;;) {
    const config = CONFIG_FILES.find((file) => existsSync(join(dir, file)));
    if (config !== undefined) return join(dir, config);
    if (dir === root) break;
    dir = dirname(dir);
  }
  const config = join(root, '.e162-vitest.config.mjs');
  writeFileSync(config, 'export default {};\n');
  return config;
};
const configArgument = (dir: string, root: string): string => {
  if (/\s(?:--config\b|-c\b)/u.test(packageAt(root).scripts['test'] ?? '')) return '';
  return ` --config ${quoted(relative(root, ownConfig(dir, root)))}`;
};

export const outsideTestCommand = (dir: string, tests: readonly string[]): string => {
  const groups = new Map<string, string[]>();
  for (const test of tests) {
    if (test.startsWith('/') || test.split('/').includes('..')) throw new Error(`invalid oracle path: ${test}`);
    const root = testPackage(dir, test);
    const files = groups.get(root) ?? [];
    files.push(relative(root, join(dir, test)));
    groups.set(root, files);
  }
  if (groups.size === 0) throw new Error('an outside test run needs named test files');
  const manager = managerOf(dir);
  return [...groups].map(([root, files]) => {
    const command = `${manager} run test${manager === 'npm' ? ' --' : ''} --run${configArgument(dir, root)} ${files.map(quoted).join(' ')}`;
    return root === dir ? command : `(cd ${quoted(relative(dir, root))} && ${command})`;
  }).join(' && ');
};

/** A visible smoke check comes only from the parent tree, never from the hidden oracle's file list. */
export const outsideVisibleChecks = (dir: string): { name: string; run: string }[] => {
  const test = readdirSync(dir, { recursive: true }).map(String).filter((file) =>
    !file.split('/').some((part) => part === '.git' || part === 'node_modules')
    && /(^|\/)src\/.*\.(test|spec)\.ts$/u.test(file)).sort()[0];
  return test === undefined ? [] : [{ name: 'test', run: outsideTestCommand(dir, [test]) }];
};
