// The git a worker's commands resolve, read in the shells Briefy prepares for it.
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { errorSaidBy } from '../core/git-output.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { commandIn, onPathAsync } from '../providers/cli-bins.js';
import type { CommandShell } from './open-launch.js';
import { commandPath, prepareWorkerShells, spawnEnv } from './env.js';
import { execOff } from './spawn-off.js';
import type { TerminalEnvironment } from './terminal-env.js';

/** Existing callers keep the string error; acquisition can distinguish an absent executable from a broken Git. */
export type WorkerGitResult = Result<{ readonly file: string; readonly version: string; /** What `asks` answered, or why it could not. */ readonly unasked?: string | null }, string> & { readonly missing?: 'git' };

/** How long a git asked about itself may take to answer. */
export const GIT_PROBE_MS = 5000;

type InShell = { readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly prepared: boolean; /** Login startup runs first. */ readonly login?: true };
/** Only an unprepared shell's spawn failure retries: installed Git failures and prepared launchers stay errors. */
const ranInShell = async (shell: string, line: string, { cwd, env, prepared, login }: InShell): ReturnType<typeof execOff> => {
  const args = [login === true ? '-lc' : '-c', line], options = { cwd, env, timeout: GIT_PROBE_MS };
  const result = await tryCatch(() => execOff(shell, args, options));
  if (result.ok) return result.value;
  if (prepared || shell === '/bin/sh' || !('code' in result.error) || result.error.code !== 'ENOENT') throw result.error;
  return execOff('/bin/sh', args, options);
};

type WorkerShell = { readonly shell: CommandShell; /** Runs a line, with `more` in its environment, as that shell runs a worker's command. */ readonly run: (line: string, more?: Readonly<Record<string, string>>) => ReturnType<typeof execOff> };
/** A worker's environment, and each shell a CLI may hand its commands to; none on Windows, where git is started directly. */
export type WorkerShells = { readonly env: Readonly<Record<string, string>>; readonly each: readonly WorkerShell[] };
/** The shell `SHELL` names where it is a bash or a zsh, else each of those on the PATH, one of which a CLI then takes. */
const namedShell = async (env: InShell['env']): Promise<readonly string[]> => {
  const own = env['SHELL'] ?? '';
  if (['bash', 'zsh'].includes(basename(own)) && (await tryCatch(() => access(own))).ok) return [own];
  return (await Promise.all(['bash', 'zsh'].map((name) => onPathAsync(name, { ...env, PATH: commandPath(env) })))).filter((file) => file !== null);
};
const shellsFor = async (o: InShell): Promise<readonly WorkerShell[]> => {
  if (process.platform === 'win32') return [];
  const inOne = (shell: CommandShell) => (file: string): WorkerShell => ({ shell, run: (line, more) => ranInShell(file, line, { ...o, env: { ...o.env, ...more } }) });
  return [inOne('/bin/sh')('/bin/sh'), ...(await namedShell(o.env)).map(inOne('$SHELL'))];
};
/** The version of the git each shell resolves at login, which must be `file`. */
const versionIn = async (file: string, o: InShell, dir?: string): Promise<string> => {
  if (process.platform === 'win32') return (await execOff(file, ['--version'], { cwd: o.cwd, env: o.env, timeout: GIT_PROBE_MS })).stdout.trim();
  let version = '';
  for (const name of dir === undefined ? [o.env['SHELL'] ?? '/bin/sh'] : ['bash', 'zsh'].map((each) => join(dir, each))) {
    const lines = (await ranInShell(name, 'git --version && command -v git', { ...o, login: true })).stdout.trim().split('\n');
    if (lines.at(-1) !== file) throw new Error(`worker shell ${name} resolves git to ${String(lines.at(-1))} instead of ${file}`);
    version = lines[0] ?? '';
  }
  return version;
};

/** What `ask` answers. Where it throws, its git or its shell gave no answer: it is asked once more, and then why is the answer. */
export const answered = async (ask: () => Promise<string | null>): Promise<string | null> => {
  const first = await tryCatch(ask), last = first.ok ? first : await tryCatch(ask);
  return last.ok ? last.value : last.error.message;
};

/** The same prepared environment as a worker, including login startup, without a model or an account.
 *  Doctor reports every failure; an absent Git alone does not veto a worker lease. `asks` is asked about that git in the shells a worker's commands run in. */
export const workerGit = async (cwd: string, asks?: (git: string, shells: WorkerShells) => Promise<string | null>): Promise<WorkerGitResult> => {
  const result = await tryCatch(async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'briefy-git-'));
    try {
      const prepared = await prepareWorkerShells(scratch), { shells: dir } = prepared, env = spawnEnv({ port: 0, jail: { scratch, ...prepared } });
      const file = await onPathAsync('git', { ...env, PATH: commandPath(env) });
      if (file === null) return null;
      const o = { cwd, env, prepared: dir !== undefined }, version = await versionIn(file, o, dir);
      if (asks === undefined) return { file, version };
      return { file, version, unasked: await answered(async () => asks(file, { env, each: await shellsFor(o) })) };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  if (!result.ok) return err(`git unavailable to workers: ${errorSaidBy(result.error).replace(/\s+/gu, ' ').trim()}`);
  return result.value === null ? { ...err('git unavailable to workers: git is not on the daemon PATH'), missing: 'git' } : ok(result.value);
};

/** What `asks` answers of the git an open worker's commands find: on the PATH, with the variables of the terminal its task
 *  was typed in, and in each shell they may run in, where Briefy prepares none. Its folder is not made yet: it is a
 *  checkout of `cwd`. */
export const terminalUnasked = async (cwd: string, terminal: TerminalEnvironment, asks: (git: string, shells: WorkerShells) => Promise<string | null>): Promise<string | null> =>
  answered(async () => {
    const env = spawnEnv({ port: 0, terminal }), file = await commandIn(cwd, 'git', env);
    return file === null ? 'there is no git on the PATH of the terminal it was typed in' : asks(file, { env, each: await shellsFor({ cwd, env, prepared: false }) });
  });
