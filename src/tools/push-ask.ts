// **A push asks at git's own signal** (`githooks(5)`, pre-push): a hook added to the line's git by runtime config pairs
// (`git help config`, hook.<name>.command, or a hooks folder where git has none: `push-hooks.ts`), run beside the
// repository's own hooks, so a push from a script, an alias or another program asks as a typed `git push` does. Asked over
// the workers' hook channel (`workers/hooks.ts`).
import { access, constants, lstat, mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { withAbort } from '../core/abort.js';
import { shownAddress } from '../core/git-address.js';
import { errorSaidBy } from '../core/git-output.js';
import { repoRoot } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { insidePath, sameKey } from '../core/same-path.js';
import { quoted } from '../core/shell.js';
import { configEnv } from '../harness/git-shut.js';
import { workerEnv } from '../workers/env.js';
import { answersOf, commandFor, watchHooks, type Answerer, type HookDialect } from '../workers/hooks.js';
import { ownTemp } from '../workers/own-temp.js';
import { CONFIG_HOOKS_FROM, GIT_PROBE_MS, type Way, type WorkerShells } from '../workers/worker-git.js';
import { folderPairs, hooksFolder, triedIn } from './push-hooks.js';

const PUSH = z.object({ at: z.string().min(1), remote: z.string().nullable(), url: z.string().nullable(), to: z.string().min(1), refs: z.array(z.string()) });
/** One push as git hands it to the hook: the folder git runs it in, the remote's name, its address, and a line per ref
 *  it sends (`<local ref> <local sha> <remote ref> <remote sha>`). `url` and `remote` are as they are shown, null where they
 *  cannot be (`shownAddress`); `to`, the address as git has it, is said nowhere. */
export type Push = z.infer<typeof PUSH>;
/** What the hook writes: each argument and its stdin in base64, so any byte a folder or an address holds stays its own. */
const SENT = z.object({ at: z.string(), remote: z.string(), url: z.string(), refs: z.string() });
const ALLOW = 'allow';
/** The push read as the tool call it is; anything else stays as it came, unreadable, and so refused. */
const DIALECT: HookDialect = {
  seen: true,
  read: (_event, raw) => {
    const sent = SENT.safeParse(raw);
    if (!sent.success) return raw;
    const said = (part: keyof z.infer<typeof SENT>): string => Buffer.from(sent.data[part], 'base64').toString('utf8'), url = said('url');
    return { hook_event_name: 'PreToolUse', tool_name: 'git push', tool_input: { at: said('at'), remote: shownAddress(said('remote')), url: shownAddress(url), to: url, refs: said('refs').split('\n').filter((r) => r !== '') } };
  },
  // Anything but an allow is why the push did not go, which the hook says to git's own output.
  answer: (a) => (a.permissionDecision === ALLOW ? ALLOW : a.permissionDecisionReason ?? a.permissionDecision),
};

/** What a push says that a program left running makes, once its run is closed or Briefy has ended. */
const GONE = 'not pushed: the Briefy run that started this has ended, so nobody can be asked. Push again from the chat or from your own terminal.';
type Asked = Pick<Answerer, 'pid' | 'seenS'>;
/** This process, which reads a request well within the time. */
const HERE: Asked = { pid: process.pid, seenS: 5 };
/** The hook git runs. A function, so the arguments git appends (`sh -c '<command> "$@"'`) reach it; it succeeds only on
 *  an allow, so a request taken, unread or unanswered stops the push, and any other answer is printed as the reason. */
const hookCommand = (dir: string, asked: Asked): string =>
  `e() { base64 | tr -d '\\n'; }; f() { r=$(e); printf '{"at":"%s","remote":"%s","url":"%s","refs":"%s"}' "$(printf %s "$PWD" | e)" "$(printf %s "$1" | e)" "$(printf %s "$2" | e)" "$r" | { o=$(${commandFor(dir, 'PreToolUse', { ...asked, gone: GONE })}); [ "$o" = ${ALLOW} ] || { printf '%s\\n' "$o" >&2; false; }; }; }; f`;

/** The card's reason: what is sent, and where, and the refs it replaces commits at (`named-push.ts replacedBy`). */
export const pushSaid = (p: Push, replaced: readonly string[] = []): string => {
  const sent = p.refs.map((line) => { const [from = '', , to = ''] = line.split(' '); return from === to ? to : `${from} to ${to}`; }).join(', ');
  const at = p.url ?? 'an address that cannot be shown', where = p.remote === p.url || p.remote === null ? at : `${p.remote} (${at})`;
  return `it publishes: git sends ${sent} to ${where}${replaced.length === 0 ? '' : `, and replaces commits on the remote at ${replaced.join(', ')}`}`;
};

/** A hook in git's config that runs at every push. git reads the last value of each key, and the environment's after the files'. */
const pushHook = (command: string): readonly (readonly [string, string])[] =>
  [['hook.briefy-push.event', 'pre-push'], ['hook.briefy-push.command', command], ['hook.briefy-push.enabled', 'true'], ['hook.pre-push.enabled', 'true']];
type Pairs = ReturnType<typeof pushHook>;
const after = (env: NodeJS.ProcessEnv, pairs: Pairs): Readonly<Record<string, string>> => configEnv(pairs, Number(env['GIT_CONFIG_COUNT'] ?? '0'));

export type Run = { /** What the run's environment is laid over. */ readonly env?: NodeJS.ProcessEnv; /** Whom its pushes ask, where that is not this process as it is. */ readonly asked?: Asked; /** `SessionReads.asksUnder`. */ readonly under?: string | undefined } & ({ /** The folder it starts in. */ readonly folder: string; /** How its git asks, where the caller knows. */ readonly way?: Way } | { readonly folder?: undefined; readonly way: 'config' });
/** The pairs that have a run's git come to `command` at a push: by the hooks folder too where the git was seen to ask in
 *  neither way, or not in time, since every git runs the hooks of its folder. */
const pointed = async (command: string, { env = workerEnv(), folder, way }: Run): Promise<{ readonly pairs: Pairs; readonly close?: () => Promise<void> }> => {
  if (folder === undefined) return { pairs: pushHook(command) };
  const gits = await gitsOn({ env, folder }), known = way === undefined ? await wayOf(gits[0], env) : ok(way);
  if (known.ok && known.value === 'config') return { pairs: pushHook(command) };
  const { dir, close } = await hooksFolder({ git: gits.find(({ fixed }) => fixed)?.file ?? null, env, folder });
  return { pairs: folderPairs(dir, command), close };
};

const PUSHES = 'briefy-push-';
/** How long a hook has to read its last answer, and how often that is looked at. */
const LAST_MS = 1000, LOOK_MS = 50;
/** Each request left in `dir` is a hook that still waits: it takes its own away once it has its answer. */
const answeredIn = async (dir: string): Promise<void> => {
  const until = Date.now() + LAST_MS;
  while (Date.now() < until && (await readdir(dir)).length > 0) await sleep(LOOK_MS);
};

/** Write access for anyone but the owner. */
const OTHERS_WRITE = 0o022;
/** The folder `under` names in the temp folder of the session's own variables, made where it is missing. Null where it is not
 *  a folder of the user's that they alone write. */
const underTemp = async (env: NodeJS.ProcessEnv, under: string): Promise<string | null> => {
  const temp = [env['TMPDIR'], env['TMP'], env['TEMP'], '/tmp'].find((named) => named !== undefined && named !== '') ?? '';
  if (!isAbsolute(temp)) return null;
  const at = join(temp, under);
  await tryCatch(() => mkdir(at, { mode: 0o700 }));
  const is = await lstat(at);
  return is.isDirectory() && is.uid === process.getuid?.() && (is.mode & OTHERS_WRITE) === 0 ? at : null;
};
/** A new folder for one run's requests: in `under`, where the run's own sandbox writes that, else Briefy's own (`own-temp.ts`). */
const requestsIn = async (env: NodeJS.ProcessEnv, under: string | undefined): Promise<string> => {
  const made = under === undefined ? null : await tryCatch(async () => { const at = await underTemp(env, under); return at === null ? null : mkdtemp(join(at, PUSHES)); });
  return made?.ok === true && made.value !== null ? made.value : ownTemp('push');
};

/** Null to let a push go, else why not. `signal`: git stopped waiting for the answer. */
export type Decide = (push: Push, signal?: AbortSignal) => Promise<string | null>;
/** **Every push of one run that sends something, decided as git starts it**: `decide` answers null to let it go, else why
 *  not. `env` for the run, its pairs numbered after those of the environment it is laid over; `close` once it has ended.
 *  A push that waits then is refused with the reason, and one after that at once: its request folder, `dir`, is gone. */
export const pushAsks = async (decide: Decide, run: Run): Promise<{ readonly env: Readonly<Record<string, string>>; readonly pairs: Pairs; readonly dir: string; readonly close: () => Promise<void> }> => {
  const env = run.env ?? workerEnv(), dir = join(await requestsIn(env, run.under), 'asks');
  const { pairs, close } = await pointed(hookCommand(dir, run.asked ?? HERE), run);
  const ended = new AbortController(), isOver = (): boolean => ended.signal.aborted;
  /** A card that cannot be raised, its turn over, is a no: never a push that goes on unasked. */
  const decided: Decide = async (push, signal) => {
    // Nothing is asked once the run is over: no one would read the answer, or the failure.
    if (isOver()) return GONE;
    const asked = await tryCatch(() => withAbort(decide(push, AbortSignal.any([ended.signal, ...(signal === undefined ? [] : [signal])])), ended.signal));
    if (asked.ok) return asked.value;
    return isOver() ? GONE : `not pushed: ${asked.error.message}`;
  };
  const watch = watchHooks(dir, async (hook, _at, waiting) => {
    const push = hook.hook_event_name === 'PreToolUse' ? PUSH.safeParse(hook.tool_input) : null;
    // Git runs its hook with no ref where the remote has all of them already: nothing is sent, so nothing is asked.
    if (push?.success === true && push.data.refs.length === 0) return { permissionDecision: 'allow' };
    const why = push?.success === true ? await decided(push.data, waiting?.signal) : 'not pushed: git’s request could not be read';
    return why === null ? { permissionDecision: 'allow' } : { permissionDecision: 'deny', permissionDecisionReason: why };
  }, 'pass', DIALECT);
  return {
    env: after(env, pairs),
    pairs,
    dir,
    close: async () => {
      ended.abort();
      await tryCatch(() => answeredIn(dir));
      watch.close();
      // The requests' folder first: a hook that finds it gone says that its run has ended.
      await rm(dirname(dir), { recursive: true, force: true });
      await Promise.all([rm(answersOf(dir), { recursive: true, force: true }), close?.()]);
    },
  };
};

const isThere = (file: string): Promise<boolean> => access(file).then(() => true, () => false);

/** What points git at one repository, which the probe's own takes the place of. */
const ELSEWHERE: ReadonlySet<string> = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE']);
const NOBODY = { GIT_AUTHOR_NAME: 'briefy', GIT_AUTHOR_EMAIL: 'briefy@localhost', GIT_COMMITTER_NAME: 'briefy', GIT_COMMITTER_EMAIL: 'briefy@localhost' };
const HOOK_OF: Readonly<Record<Way, string>> = { config: `set in config (git help config: hook.<name>.command, from git ${CONFIG_HOOKS_FROM})`, folder: 'in a hooks folder (git help config: core.hooksPath)' };

type Try = { readonly run: (...args: readonly string[]) => Promise<string>; readonly dir: string };
/** Has git come to its pre-push once. The folder's is run by a push of an empty commit from the probe's repository to
 *  itself: `git hook run` is no older than git 2.36. */
const TRY: Readonly<Record<Way, (o: Try) => Promise<unknown>>> = {
  config: ({ run }) => run('hook', 'run', 'pre-push'),
  folder: async ({ run, dir }) => {
    await triedIn(dir);
    const tree = await run('hash-object', '-t', 'tree', '-w', '/dev/null');
    return run('push', '-q', '.', `${await run('commit-tree', tree, '-m', 'briefy')}:refs/heads/asked`);
  },
};

/** Runs `git` with these arguments: directly, where none is given. */
type Runs = (git: string, args: readonly string[], o: { readonly env: NodeJS.ProcessEnv; readonly signal: AbortSignal }) => Promise<{ readonly stdout: string }>;
const directly: Runs = promisify(execFile);
type Probe = { readonly git: string; readonly env: NodeJS.ProcessEnv; readonly ways: readonly Way[]; /** The one limit on all it is asked. */ readonly late: AbortSignal; readonly started: Runs };
/** The first of `ways` in which `git` asks: the push hook, set as `pushAsks` sets it, is run in an empty repository. The
 *  files of git's config are left out: the environment's pairs come after them. */
const triedWays = async ({ git, env, ways, late, started }: Probe): Promise<Way | null> => {
  const at = await ownTemp('hooks'), mark = join(at, 'ran'), dir = join(at, 'asks'), command = `f() { : > ${quoted(mark)}; false; }; f`;
  const base = { ...Object.fromEntries(Object.entries(env).filter(([name]) => !ELSEWHERE.has(name))), ...NOBODY, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file' };
  const runs = (pairs: Pairs): Try['run'] => async (...args) => (await started(git, ['-C', at, ...args], { env: { ...base, ...after(env, pairs) }, signal: late })).stdout.trim().split('\n').at(-1) ?? '';
  try {
    await runs([])('init', '-q');
    let failed: Error | null = null;
    for (const way of ways) {
      const ran = await tryCatch(() => TRY[way]({ run: runs(way === 'config' ? pushHook(command) : folderPairs(dir, command)), dir }));
      // The hook refuses, and so may another the environment sets: that it ran is what counts.
      if (await isThere(mark)) return way;
      if (!ran.ok) failed = ran.error;
    }
    if (failed !== null) throw failed;
    return null;
  } finally {
    await rm(at, { recursive: true, force: true });
  }
};

const gitsOwn = (env: NodeJS.ProcessEnv): readonly (readonly [string, string | undefined])[] => Object.entries(env).filter(([name]) => name.startsWith('GIT_'));
/** What was found, for each git, its version and git's own part of the environment. */
const foundWays = new Map<string, Way>();
const SO_UNASKED = ', so outside the sandbox a push a script or alias makes could be neither read for secrets nor asked about';
/** Why `git` was seen to ask in none of `ways`. */
const noWay = (git: string, version: string, ways: readonly Way[], why: string): string =>
  `${git}${version === '' ? '' : `, ${version},`} did not run a hook ${ways.map((way) => HOOK_OF[way]).join(' or one ')}${why === '' ? '' : ` — ${why}`}${SO_UNASKED}`;
/** What `git --version` says; none of one started in a shell, whose startup may say something of its own. */
const versionOf = async ({ git, env, late, started }: Probe): Promise<string> => {
  if (started !== directly) return '';
  const read = await tryCatch(() => started(git, ['--version'], { env, signal: late }));
  return read.ok ? read.value.stdout.trim() : '';
};
const waysOnce = async (probe: Probe, version: string): Promise<Way | null> => {
  if (version === '') return triedWays(probe);
  const key = JSON.stringify([probe.git, version, probe.ways, gitsOwn(probe.env)]), way = foundWays.get(key) ?? await triedWays(probe);
  if (way !== null) foundWays.set(key, way);
  return way;
};
type Asking = { /** For all it is asked. */ readonly limit?: number; readonly started?: Runs };
/** Whether what failed ran and refused, which leaves its exit's number. */
const ranOf = (error: Error): boolean => 'code' in error && typeof error.code === 'number';
/** The first of `ways` in which `git` asks at a push of a run in `env`, or why it would ask at none. Thrown where the git, or
 *  the shell it was asked in, gave no answer: it was too slow, or it did not start. */
const probed = async (git: string, env: NodeJS.ProcessEnv, ways: readonly Way[], { limit = GIT_PROBE_MS, started = directly }: Asking): Promise<Result<Way, string>> => {
  const late = AbortSignal.timeout(limit), probe = { git, env, ways, late, started }, version = await versionOf(probe);
  const tried = await tryCatch(() => waysOnce(probe, version));
  if (tried.ok) return tried.value === null ? err(noWay(git, version, ways, '')) : ok(tried.value);
  const why = noWay(git, version, ways, late.aborted ? 'it did not answer in time' : errorSaidBy(tried.error));
  if (!late.aborted && ranOf(tried.error)) return err(why);
  throw new Error(why);
};
/** **How `git` asks at a push** of a run in `env`, the first of `ways` it has, or why it would ask at none. */
export const pushWay = async (git: string, env: NodeJS.ProcessEnv = workerEnv(), ways: readonly Way[] = ['config', 'folder'], asking: Asking = {}): Promise<Result<Way, string>> => {
  const said = await tryCatch(() => probed(git, env, ways, asking));
  return said.ok ? said.value : err(said.error.message);
};

const realOf = async (file: string): Promise<string> => { const real = await tryCatch(() => realpath(file)); return real.ok ? real.value : file; };
const canRun = async (file: string): Promise<boolean> => { const read = await tryCatch(async () => { await access(file, constants.X_OK); return stat(file); }); return read.ok && read.value.isFile(); };

type From = { readonly env: NodeJS.ProcessEnv; /** The folder the user is in. */ readonly folder: string };
/** `fixed`: its PATH entry names one folder wherever a run starts. */
type OnPath = { readonly file: string; readonly real: string; readonly fixed: boolean };
/** Every git on the PATH, in its order, as a shell started in `folder` finds them: an empty entry is that folder, and a
 *  relative one is read from it. None is started. */
const gitsOn = async ({ env, folder }: From): Promise<readonly OnPath[]> => {
  const looked = await Promise.all((env['PATH']?.split(delimiter) ?? []).map(async (entry): Promise<readonly OnPath[]> => {
    const fixed = isAbsolute(entry), file = `${fixed ? entry : entry === '' ? folder : `${folder}/${entry}`}/git`;
    return await canRun(file) ? [{ file, real: await realOf(file), fixed }] : [];
  }));
  return looked.flat();
};
const unchecked = (file: string): string => `${file} was not checked for whether it asks at a push, since it is in the project or its PATH entry is a relative one`;
/** How the first git found asks at a push, or why it would at none (`pushWay`). */
const wayOf = async (first: OnPath | undefined, env: NodeJS.ProcessEnv): Promise<Result<Way, string>> => {
  if (first === undefined) return err(`no git was found on the PATH${SO_UNASKED}`);
  return first.fixed ? pushWay(first.file, env) : err(`${unchecked(first.file)}${SO_UNASKED}`);
};
/** The same of the git that a run in `folder` finds first. */
export const firstWay = async (from: From): Promise<Result<Way, string>> => wayOf((await gitsOn(from))[0], from.env);

/** The same of a worker's commands, in each shell given: a shell's startup may change git's environment, and which git
 *  answers to its name. One way for all of them, or why one would ask in neither. Thrown where none says so and one gave no
 *  answer. */
export const workersWay = async (git: string, { env, each }: WorkerShells, limit = GIT_PROBE_MS, among: readonly Way[] = ['config', 'folder']): Promise<Result<Way, string>> => {
  const inShell = (shell: WorkerShells['each'][number]): Runs => (file, args, o) => withAbort(shell.run([file, ...args].map(quoted).join(' '), Object.fromEntries(Object.entries(o.env).filter((e): e is [string, string] => e[1] !== undefined))), o.signal);
  const asked = each.length === 0 ? [{ name: git, started: directly }] : each.flatMap((shell) => [git, 'git'].map((name) => ({ name, started: inShell(shell) })));
  /** The first of `ways` each of them has: where they differ, the one every git has is asked of them all. */
  const common = async (ways: readonly Way[]): Promise<Result<Way, string>> => {
    const said = await Promise.allSettled(asked.map(({ name, started }) => probed(name, env, ways, { limit, started })));
    const read = said.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : [])), none = read.find((way) => !way.ok);
    if (none !== undefined) return none;
    const lost = said.find((one) => one.status === 'rejected');
    if (lost !== undefined) throw lost.reason;
    const found = new Set(read.flatMap((way) => (way.ok ? [way.value] : [])));
    return found.size > 1 ? common(['folder']) : ok(found.has('folder') ? 'folder' : 'config');
  };
  return common(among);
};

/** Where a push would go unasked: `way` as `workersWay` has it of the workers' own `file`. Each line begins with the
 *  launch whose environment it was read in. */
export const gitsUnasked = async ({ file, way }: { readonly file: string; readonly way?: Result<Way, string> }, folder: string): Promise<readonly string[]> => {
  const chat = await pushWay(file, process.env), others = await othersUnasked({ env: process.env, folder, way: chat.ok ? chat.value : undefined });
  return [...[...(chat.ok ? [] : [chat.error]), ...others].map((said) => `In the chat’s commands: ${said}`), ...(way === undefined || way.ok ? [] : [`In a task’s commands: ${way.error}`])];
};

const APPLE_GIT = '/usr/bin/git';
/** Whether that one runs a git: on a Mac without the command line tools it opens their installer. `xcode-select` names the
 *  folder chosen for them whether or not it is there, so the git in it is looked for too. */
const appleGitRuns = async (env: NodeJS.ProcessEnv): Promise<boolean> => {
  if (process.platform !== 'darwin') return true;
  const tools = await tryCatch(() => promisify(execFile)('/usr/bin/xcode-select', ['-p'], { env, timeout: GIT_PROBE_MS }));
  return tools.ok && await isThere(join(tools.value.stdout.trim(), 'usr', 'bin', 'git'));
};

/** How many other gits are started at most. */
const OTHERS_MOST = 5;
const ANOTHER = 'Another git is on the PATH: ';
type Looked = From & { readonly runs?: typeof appleGitRuns; /** How the first git asks, which is how a run has the others asked. */ readonly way?: Way | undefined };
/** The gits on `env`'s PATH behind the first that would ask at no push, each with why, and those that were not checked: only
 *  a program of the machine's is started, never one the project may hold. */
export const othersUnasked = async ({ env, folder, runs = appleGitRuns, way = 'config' }: Looked): Promise<readonly string[]> => {
  const root = await repoRoot(folder), project = [folder, ...(root.ok && root.value !== '' ? [root.value] : [])];
  const [first, ...rest] = await gitsOn({ env, folder });
  const others = rest.filter(({ real }, i) => real !== first?.real && rest.findIndex((each) => each.real === real) === i);
  const ours = ({ file, real, fixed }: OnPath): boolean => !fixed || [file, real].map(dirname).some((dir) => project.some((at) => sameKey(dir, at) || insidePath(dir, at)));
  const isApples = ({ real }: OnPath): boolean => real === APPLE_GIT, apple = !others.some(isApples) || await runs(env);
  const theirs = others.filter((each) => !ours(each) && (apple || !isApples(each))), over = theirs.slice(OTHERS_MOST);
  const why = await Promise.all(theirs.slice(0, OTHERS_MOST).map(({ file }) => pushWay(file, env, [way])));
  return [
    ...why.flatMap((said) => (said.ok ? [] : [`${ANOTHER}${said.error}`])),
    ...others.filter(ours).map(({ file }) => `${ANOTHER}${unchecked(file)}`),
    ...(over.length === 0 ? [] : [`${String(OTHERS_MOST)} other gits on the PATH were checked for whether they ask at a push. These were not checked: ${over.map(({ file }) => file).join(', ')}`]),
  ];
};

const kept = new Map<string, Promise<readonly string[]>>();
/** The same, read once in the daemon's life for each folder, PATH and git's own part of the environment. */
export const othersKept = (o: Looked): Promise<readonly string[]> => {
  const key = JSON.stringify([o.folder, o.way, o.env['PATH'], gitsOwn(o.env)]);
  const looked = kept.get(key) ?? othersUnasked(o).catch((e: unknown) => { kept.delete(key); throw e; });
  kept.set(key, looked);
  return looked;
};
