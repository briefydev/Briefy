// **The hooks folder a push asks from, where git runs no hook set in config** (`push-ask.ts`): `core.hooksPath` names it
// for one run (`git help config`), and each of its files passes on to the repository's own hook of that name.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, chmod, constants, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { pidThere } from '../pid.js';
import { GIT_PROBE_MS } from '../workers/worker-git.js';

const PRE_PUSH = 'pre-push';
/** The hooks git runs by name, as its own list has them (`githooks(5)`) at 2.53, the last release that runs none set in
 *  config. Not `fsmonitor-watchman`, which is run by its path, nor `push-to-checkout`: git updates the checkout itself
 *  only where no such hook is there. */
const NAMES = ['applypatch-msg', 'commit-msg', 'p4-changelist', 'p4-post-changelist', 'p4-pre-submit', 'p4-prepare-changelist', 'post-applypatch', 'post-checkout', 'post-commit', 'post-merge', 'post-receive', 'post-rewrite', 'post-update', 'pre-applypatch', 'pre-auto-gc', 'pre-commit', 'pre-merge-commit', PRE_PUSH, 'pre-rebase', 'pre-receive', 'prepare-commit-msg', 'proc-receive', 'sendemail-validate', 'update'] as const;
/** Run at every change of a ref or of the index, a hundred times in a short rebase: there only for a repository that has
 *  one of its own. */
const OFTEN = ['post-index-change', 'reference-transaction'] as const;
type Name = (typeof NAMES)[number] | (typeof OFTEN)[number];

/** Where the pre-push file finds what asks. */
const ASKS = 'briefy.push', HOOKS_PATH = 'core.hooksPath';
/** The pairs that point git at `dir`, whose pre-push runs `command`. The files tell Briefy's folder by the key before it. */
export const folderPairs = (dir: string, command: string): readonly (readonly [string, string])[] => [[ASKS, command], [HOOKS_PATH, dir]];

const isOften = (name: Name): boolean => OFTEN.some((each) => each === name);
/** The repository's own hook, as `own`: git is asked where its hooks are with every pair of Briefy's that names a folder
 *  taken for another key, and all other settings as they stand. Where git cannot say, a push or a commit stops on git's own
 *  reason; a repository git is still making has nowhere to say, and changes its first refs all the same. */
const ownHook = (name: Name): string => `n=0 ask= own= was=
while [ "$n" -lt "\${GIT_CONFIG_COUNT:-0}" ]; do
  eval "key=\\$GIT_CONFIG_KEY_$n"
  case "$was $key" in
    *' ${ASKS}') eval "ask=\\$GIT_CONFIG_VALUE_$n" ;;
    '${ASKS} ${HOOKS_PATH}') own="$own GIT_CONFIG_KEY_$n=briefy.passed" ;;
  esac
  was=$key n=$((n + 1))
done
own=$(eval "$own git rev-parse --git-path hooks"${isOften(name) ? ' 2>/dev/null) || exit 0' : ') || exit 1'}
own=$own/\${0##*/}`;
const NONE = '[ -f "$own" ] && [ -x "$own" ] || exit 0';
const LFS: ReadonlySet<string> = new Set(['post-checkout', 'post-commit', 'post-merge', PRE_PUSH]);
/** Git LFS installs these hooks by itself as it comes to a repository, and leaves a hooks folder that has them as it is. Where
 *  the repository has none, the file runs what Git LFS would have installed. Its filter may be set for the whole machine; that
 *  it has come to this repository is the key it writes there, or, before Git LFS 3.0, its folder. */
const lfsHook = (name: Name): string => `if [ ! -e "$own" ] && git config filter.lfs.process >/dev/null && { git config lfs.repositoryformatversion >/dev/null || [ -d "$(git rev-parse --git-common-dir)/lfs" ]; }; then
  command -v git-lfs >/dev/null 2>&1 || { printf '\\n%s\\n\\n' "This repository is configured for Git LFS but 'git-lfs' was not found on your path." >&2; exit 2; }
  passed() { git lfs ${name} "$@"; }
else
  ${NONE}
fi`;
const passesOn = (name: Name): string => `passed() { "$own" "$@"; }\n${LFS.has(name) ? lfsHook(name) : NONE}`;
/** Asked as a hook set in config is: the arguments and stdin git gives, and a push that goes on only where it succeeds. */
const pushes = `sent=$(cat; echo .) sent=\${sent%.}
[ -n "$ask" ] && printf %s "$sent" | eval "$ask \\"\\$@\\"" || exit 1
${passesOn(PRE_PUSH)}
printf %s "$sent" 2>/dev/null | passed "$@"`;
const fileOf = (name: Name): string => `#!/bin/sh\n${ownHook(name)}\n${name === PRE_PUSH ? pushes : `${passesOn(name)}\npassed "$@"`}\n`;

type Files = ReadonlyMap<string, string>;
const filesFor = (own: readonly Name[]): Files => new Map([...NAMES, ...own].map((name) => [name, fileOf(name)]));

const READ_ONLY = 0o555, OWNER_ONLY = 0o700;
const holds = async (file: string, text: string): Promise<boolean> => {
  const read = await tryCatch(async () => { await access(file, constants.X_OK); return readFile(file, 'utf8'); });
  return read.ok && read.value === text;
};
/** `files` in `dir`, each whole or not there. */
const written = async (dir: string, files: Files): Promise<void> => {
  await mkdir(dir, { recursive: true, mode: OWNER_ONLY });
  await Promise.all([...files].map(async ([name, text]) => {
    const temp = `${dir}.${randomUUID()}`;
    await writeFile(temp, text, { flag: 'wx', mode: READ_ONLY });
    await rename(temp, join(dir, name));
  }));
};
/** …and nothing else in it. Read-only, so a program that installs hooks is refused by the system and replaces none. */
const laid = async (dir: string, files: Files): Promise<void> => {
  const names = await tryCatch(() => readdir(dir)), extra = (names.ok ? names.value : []).filter((name) => !files.has(name));
  const whole = async (): Promise<boolean> => (await Promise.all([...files].map(([name, text]) => holds(join(dir, name), text)))).every(Boolean);
  if (extra.length > 0 || !await whole()) {
    if (names.ok) await chmod(dir, OWNER_ONLY);
    await written(dir, files);
    await Promise.all(extra.map((name) => rm(join(dir, name), { recursive: true, force: true })));
    // Git passes over a hook file it cannot run.
    if (!await whole()) throw new Error(`the files of Briefy’s hooks folder ${dir} cannot be read back or run there, so git would not ask at a push`);
  }
  await chmod(dir, READ_ONLY);
};

type At = { /** The git that says where `folder`'s hooks are, or null where none may be started for it. */ readonly git: string | null; readonly env: NodeJS.ProcessEnv; readonly folder: string };
/** Which of the hooks run often the repository at `folder` has of its own; none where it is no repository or no git says. */
const oftenOwn = async ({ git, env, folder }: At): Promise<readonly Name[]> => {
  if (git === null) return [];
  const read = await tryCatch(() => promisify(execFile)(git, ['-C', folder, 'rev-parse', '--git-path', 'hooks'], { env, timeout: GIT_PROBE_MS }));
  if (!read.ok) return [];
  const hooks = resolve(folder, read.value.stdout.replace(/\n$/u, ''));
  const there = await Promise.all(OFTEN.map((name) => access(join(hooks, name), constants.X_OK).then(() => true, () => false)));
  return OFTEN.filter((_name, i) => there[i]);
};

/** How many runs of this process each folder serves now. */
const serving = new Map<string, number>();
/** Beside the folder, a file for each process that has runs from it, named by its pid. */
const markOf = (dir: string): string => `${dir}.${String(process.pid)}`;
/** Whether another process has runs from `dir`. The mark of a process that is gone goes, whichever folder it is of. */
const usedElsewhere = async (dir: string): Promise<boolean> => {
  const marks = (await readdir(paths.pushHooks)).map((name) => ({ name, pid: Number(name.split('.')[1]) })).filter(({ pid }) => Number.isInteger(pid) && pid !== process.pid);
  await Promise.all(marks.filter(({ pid }) => !pidThere(pid)).map(({ name }) => rm(join(paths.pushHooks, name), { force: true })));
  return marks.some(({ name, pid }) => name.startsWith(`${basename(dir)}.`) && pidThere(pid));
};
/** This process's last run from `dir` is over: the folder can be deleted as any other, unless another process has runs. */
const letGo = async (dir: string): Promise<void> => {
  await rm(markOf(dir), { force: true });
  if (await usedElsewhere(dir)) return;
  await chmod(dir, OWNER_ONLY);
  // One that marked it since may have made it read-only before that.
  if (await usedElsewhere(dir)) await chmod(dir, READ_ONLY);
};
export type HooksFolder = { readonly dir: string; /** The run is over. */ readonly close: () => Promise<void> };
/** The folder for a run in `at.folder`, named by what it holds, so every run of the same files shares one, in the daemon and
 *  in each process that holds sessions. Its files outlast the run and the process: what either left going still comes to its
 *  pre-push, which refuses once nobody answers it. Read-only only while a run has it, so Briefy's home can be deleted as any
 *  folder is. */
export const hooksFolder = async (at: At): Promise<HooksFolder> => {
  const files = filesFor(await oftenOwn(at));
  const dir = join(paths.pushHooks, createHash('sha256').update(JSON.stringify([...files])).digest('hex')), key = `push-hooks:${dir}`;
  const counted = (more: number): number => { const now = (serving.get(dir) ?? 0) + more; serving.set(dir, now); return now; };
  await oneAtATime(key, async () => {
    await mkdir(paths.pushHooks, { recursive: true, mode: OWNER_ONLY });
    // Marked first, so that a process that ends its last run now sees this one.
    await writeFile(markOf(dir), '');
    // Tried again: another process may have made it read-only while this one wrote.
    const made = (await tryCatch(() => laid(dir, files))).ok ? null : await tryCatch(() => laid(dir, files));
    if (made?.ok === false) {
      if (counted(0) === 0) await rm(markOf(dir), { force: true });
      throw made.error;
    }
    counted(1);
  });
  return {
    dir,
    close: () => oneAtATime(key, async () => {
      if (counted(-1) !== 0) return;
      // The folder may be gone, or no longer this process's to change: the run is over all the same.
      const gone = await tryCatch(() => letGo(dir));
      if (!gone.ok) log(`Briefy’s hooks folder ${dir} could not be let go: ${gone.error.message}`);
    }),
  };
};
/** The same files in `dir`, for a git tried once. */
export const triedIn = (dir: string): Promise<void> => written(dir, filesFor([]));
