// The git a worker's commands resolve, read in the shells Briefy prepares for it.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorSaidBy } from '../core/git-output.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { onPathAsync } from '../providers/cli-bins.js';
import { commandPath, prepareWorkerShells, spawnEnv } from './env.js';
import { execOff } from './spawn-off.js';

/** Existing callers keep the string error; acquisition can distinguish an absent executable from a broken Git. */
export type WorkerGitResult = Result<{ readonly file: string; readonly version: string; /** What `asks` answered, or why it could not. */ readonly unasked?: string | null }, string> & { readonly missing?: 'git' };

/** How long a git asked about itself may take to answer. */
export const GIT_PROBE_MS = 5000;

/** Only an unprepared shell's spawn failure retries: installed Git failures and prepared launchers stay errors. */
const ranInShell = async (shell: string, line: string, o: { readonly cwd: string; readonly env: Record<string, string>; readonly prepared: boolean }): ReturnType<typeof execOff> => {
  const run = { file: shell, args: ['-lc', line] };
  const options = { cwd: o.cwd, env: o.env, timeout: GIT_PROBE_MS };
  const result = await tryCatch(() => execOff(run.file, run.args, options));
  if (result.ok) return result.value;
  if (o.prepared || shell === '/bin/sh' || !('code' in result.error) || result.error.code !== 'ENOENT') throw result.error;
  return execOff('/bin/sh', run.args, options);
};

type WorkerShell = { readonly name: string; /** Runs a line, with `more` in its environment, as that shell runs a worker's: login startup included. */ readonly run: (line: string, more?: Readonly<Record<string, string>>) => ReturnType<typeof execOff> };
/** A worker's environment, and the shells Briefy prepares for it; none on Windows, where git is started directly. */
export type WorkerShells = { readonly env: Readonly<Record<string, string>>; readonly each: readonly WorkerShell[] };

const shellNames = (env: Readonly<Record<string, string>>, dir?: string): readonly string[] => {
  if (process.platform === 'win32') return [];
  return dir === undefined ? [env['SHELL'] ?? '/bin/sh'] : ['bash', 'zsh'].map((name) => join(dir, name));
};
/** The version of the git each shell resolves, which must be `file`. */
const versionIn = async (each: readonly WorkerShell[], file: string): Promise<string> => {
  let version = '';
  for (const { name, run } of each) {
    const lines = (await run('git --version && command -v git')).stdout.trim().split('\n');
    if (lines.at(-1) !== file) throw new Error(`worker shell ${name} resolves git to ${String(lines.at(-1))} instead of ${file}`);
    version = lines[0] ?? '';
  }
  return version;
};

/** The same prepared environment as a worker, including login startup, without a model or an account.
 *  Doctor reports every failure; an absent Git alone does not veto a worker lease. `asks` is asked about that git in the same shells. */
export const workerGit = async (cwd: string, asks?: (git: string, shells: WorkerShells) => Promise<string | null>): Promise<WorkerGitResult> => {
  const result = await tryCatch(async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'briefy-git-'));
    try {
      const prepared = await prepareWorkerShells(scratch), { shells: dir } = prepared, env = spawnEnv({ port: 0, jail: { scratch, ...prepared } });
      const file = await onPathAsync('git', { ...env, PATH: commandPath(env) });
      if (file === null) return null;
      const each = shellNames(env, dir).map((name): WorkerShell => ({ name, run: (line, more) => ranInShell(name, line, { cwd, env: { ...env, ...more }, prepared: dir !== undefined }) }));
      const version = each.length === 0 ? (await execOff(file, ['--version'], { cwd, env, timeout: GIT_PROBE_MS })).stdout.trim() : await versionIn(each, file);
      if (asks === undefined) return { file, version };
      const unasked = await tryCatch(() => asks(file, { env, each }));
      return { file, version, unasked: unasked.ok ? unasked.value : unasked.error.message };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  if (!result.ok) return err(`git unavailable to workers: ${errorSaidBy(result.error).replace(/\s+/gu, ' ').trim()}`);
  return result.value === null ? { ...err('git unavailable to workers: git is not on the daemon PATH'), missing: 'git' } : ok(result.value);
};
