// The git a worker's commands resolve, read in the shells Briefy prepares for it.
import { access, rm } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { errorSaidBy } from '../core/git-output.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { commandIn, onPathAsync } from '../providers/cli-bins.js';
import type { CommandShell } from './open-launch.js';
import { commandPath, prepareWorkerShells, spawnEnv } from './env.js';
import { execOff } from './spawn-off.js';
import type { TerminalEnvironment } from './terminal-env.js';
import { ownTemp } from './own-temp.js';

/** How a git comes to ask at a push: by a hook set in its config, or by the pre-push of a hooks folder it is pointed at. */
export type Way = 'config' | 'folder';
/** The first release that runs a hook set in config. */
export const CONFIG_HOOKS_FROM = '2.54';
/** Reads how `git` asks at a push in all of these shells, or why it would not in one of them. */
export type ReadWay = (git: string, shells: WorkerShells) => Promise<Result<Way, string>>;

/** The same way, or why there is none: git asks from Briefy's hooks folder, which the CLI's own sandbox may keep it from
 *  reading. `boxed`: how that sandbox may be on, as a row says it, or undefined where it is off. */
export const pastSandbox = (way: Result<Way, string>, boxed: string | undefined): Result<Way, string> =>
  (way.ok && way.value === 'folder' && boxed !== undefined ? err(`on this git, a push is asked about from a folder of Briefy’s that the CLI’s own sandbox, ${boxed}, may keep git from reading. Git ${CONFIG_HOOKS_FROM} or later needs no such folder`) : way);

/** Existing callers keep the string error; acquisition can distinguish an absent executable from a broken Git. */
export type WorkerGitResult = Result<{ readonly file: string; readonly version: string; /** What `asks` answered, or why it could not. */ readonly way?: Result<Way, string> }, string> & { readonly missing?: 'git'; /** A login shell gave no answer in time, already asked twice. */ readonly slow?: true };

/** How long a git asked about itself may take to answer. */
export const GIT_PROBE_MS = 5000;
const MS_PER_S = 1000;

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
/** `own` where it is a shell a CLI takes, else each bash and zsh on the PATH, one of which it then takes. */
const takenShell = async (own: string, takes: readonly string[], env: InShell['env']): Promise<readonly string[]> => {
  if (takes.includes(basename(own)) && (await tryCatch(() => access(own))).ok) return [own];
  return (await Promise.all(['bash', 'zsh'].map((name) => onPathAsync(name, { ...env, PATH: commandPath(env) })))).filter((file) => file !== null);
};
/** Each shell a CLI may hand its commands to, started as `o` has it. */
export const shellsFor = async (o: InShell): Promise<readonly WorkerShell[]> => {
  if (process.platform === 'win32') return [];
  const inOne = (shell: CommandShell) => (file: string): WorkerShell => ({ shell, run: (line, more) => ranInShell(file, line, { ...o, env: { ...o.env, ...more } }) });
  const [named, account] = await Promise.all([takenShell(o.env['SHELL'] ?? '', ['bash', 'zsh'], o.env), takenShell(userInfo().shell ?? '', ['bash', 'zsh', 'sh'], o.env)]);
  return [inOne('/bin/sh')('/bin/sh'), ...named.map(inOne('$SHELL')), ...account.map(inOne('account'))];
};
/** Node's own kill at `timeout`. A cancel or an overflow fails without `killed`. */
const slow = (e: unknown): boolean => isObject(e) && e['killed'] === true;
/** A login shell that gave no answer in time is asked once more; any other failure is the answer at once. */
const atLogin = async (name: string, o: InShell): ReturnType<typeof execOff> => {
  const ask = () => ranInShell(name, 'git --version && command -v git', { ...o, login: true });
  const first = await tryCatch(ask);
  if (first.ok) return first.value;
  if (!slow(first.error)) throw first.error;
  const last = await tryCatch(ask);
  if (last.ok) return last.value;
  if (!slow(last.error)) throw last.error;
  // A prepared shell is a launcher in a folder that is gone by the time anyone reads this: name the shell it starts.
  const shell = o.prepared ? basename(name) : name;
  const said = `${shell} did not answer \`git --version\` within ${String(GIT_PROBE_MS / MS_PER_S)} s at login, asked twice. Its startup files may be slow: \`time ${shell} -lc true\` shows how long they take`;
  throw Object.assign(new Error(said), { slow: true });
};
/** The version of the git each shell resolves at login, which must be `file`. */
const versionIn = async (file: string, o: InShell, dir?: string): Promise<string> => {
  if (process.platform === 'win32') return (await execOff(file, ['--version'], { cwd: o.cwd, env: o.env, timeout: GIT_PROBE_MS })).stdout.trim();
  let version = '';
  for (const name of dir === undefined ? [o.env['SHELL'] ?? '/bin/sh'] : ['bash', 'zsh'].map((each) => join(dir, each))) {
    const lines = (await atLogin(name, o)).stdout.trim().split('\n');
    if (lines.at(-1) !== file) throw new Error(`worker shell ${name} resolves git to ${String(lines.at(-1))} instead of ${file}`);
    version = lines[0] ?? '';
  }
  return version;
};

/** What `ask` answers. Where it throws, its git or its shell gave no answer: it is asked once more, and then why is the answer. */
export const answered = async (ask: () => ReturnType<ReadWay>): ReturnType<ReadWay> => {
  const first = await tryCatch(ask), last = first.ok ? first : await tryCatch(ask);
  return last.ok ? last.value : err(last.error.message);
};

/** The same prepared environment as a worker, including login startup, without a model or an account.
 *  Doctor reports every failure; an absent Git alone does not veto a worker lease. `asks` is asked about that git in the shells a worker's commands run in. */
export const workerGit = async (cwd: string, asks?: ReadWay): Promise<WorkerGitResult> => {
  const result = await tryCatch(async () => {
    const scratch = await ownTemp('shells');
    try {
      const prepared = await prepareWorkerShells(scratch), { shells: dir } = prepared, env = spawnEnv({ port: 0, jail: { scratch, ...prepared } });
      const file = await onPathAsync('git', { ...env, PATH: commandPath(env) });
      if (file === null) return null;
      const o = { cwd, env, prepared: dir !== undefined }, version = await versionIn(file, o, dir);
      if (asks === undefined) return { file, version };
      return { file, version, way: await answered(async () => asks(file, { env, each: await shellsFor(o) })) };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  if (!result.ok) return { ...err(`git unavailable to workers: ${errorSaidBy(result.error).replace(/\s+/gu, ' ').trim()}`), ...(isObject(result.error) && result.error['slow'] === true ? { slow: true as const } : {}) };
  return result.value === null ? { ...err('git unavailable to workers: git is not on the daemon PATH'), missing: 'git' } : ok(result.value);
};

/** What `asks` answers of the git an open worker's commands find: on the PATH, with the variables of the terminal its task
 *  was typed in, and in each shell they may run in, where Briefy prepares none. Its folder is not made yet: it is a
 *  checkout of `cwd`. */
export const terminalWay = async (cwd: string, terminal: TerminalEnvironment, asks: ReadWay): ReturnType<ReadWay> =>
  answered(async () => {
    const env = spawnEnv({ port: 0, terminal }), file = await commandIn(cwd, 'git', env);
    return file === null ? err('there is no git on the PATH of the terminal it was typed in') : asks(file, { env, each: await shellsFor({ cwd, env, prepared: false }) });
  });
