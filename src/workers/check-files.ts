// **A declared check's own files**: the scripts, config and specs that make the check what the project approved —
// the `own` globs `.briefy.json` lists, the files its command runs (its program where the shell reads it as a file, or
// the file a runtime is given, behind assignments and wrappers such as `env`), the config a runner or runtime it runs
// reads by itself (`CONFIG`), and for a package script it runs, the files its definition runs the same way and the
// manifest where the work changed that definition, a workspace's or a makefile's the same way. Config any other tool
// finds on its own is named in `own`. A task's gate reads its checkout's untracked files beside its commits, and a
// chat's turn those the turn wrote (`untrackedIn`); a merge runs in a fresh checkout, which holds none.
// A check whose own files a task changed runs as the task left them and again with them as
// the landing branch has them, in a throwaway checkout, and is red where either is: a worker cannot pass it by
// rewriting the check or weakening a spec, nor slip a broken program past a check whose command runs it. The change
// itself is named on the verdict, on the merge line and to the reviewer. In a project that has not started on the landing
// branch, the check is the first task's to write (`pinnedOrFirst`).
// What those files import (`check-loads.ts`) may be the check's or the program it tests, and only the project can say
// which, in `own`. So a changed one never holds the work: the task's gate runs the check once more with it as the base
// has it, and says so where that is red. The config a test or lint runner finds by itself (`check-configs.ts`) is treated
// the same: a task may change it rightly, or to leave out the test it fails.
import { posix } from 'node:path';
import { inSeries } from '../core/series.js'; import { ledWith } from '../core/check-words.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { configsRead, sectionOf, type ConfigRead } from './check-configs.js';
import { loadedAmong, pathsAt, textsAt, type Loaded } from './check-loads.js';
import { daemonGit, LISTING_BYTES } from './daemon-git.js';
import { ownPaths } from './worktree.js';
import { asideIn, includedAsYours } from './worktree-include.js';

/** A glob as a pattern: `**` across folders, `*` and `?` inside one. */
export const globOf = (glob: string): RegExp => {
  const source = glob.replace(/[.+^${}()|[\]\\]/gu, String.raw`\$&`).replace(/\*\*\/|\*\*|\*|\?/gu, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? m);
  return new RegExp(`^${source}$`, 'u');
};

/** A word read from the folder `dir` as a path from the checkout's top: none for a quote, an absolute path or one that
 *  climbs out. */
const pathOf = (word: string, dir: string): readonly string[] => {
  const path = posix.join(dir, word);
  return /^[\w./-]+$/u.test(word) && !word.startsWith('/') && !path.startsWith('..') && !path.endsWith('/') && path !== '.' ? [path] : [];
};

/** A runtime whose operand is the file it runs, as each says of itself (`node --help`, `bash --help`, `python3 --help`,
 *  `bun --help`, `deno run --help`): the verb its file follows where one stands first, and the flags after which no
 *  operand is a file it runs (code given inline, a module by name, tests it only reads, a syntax check), as long
 *  names and as short letters, which a cluster such as `-ec` may hold. */
type Runtime = { readonly verbs: readonly string[]; readonly long: readonly string[]; readonly short: readonly string[] };
const RUNTIMES: ReadonlyMap<string, Runtime> = new Map([
  ['node', { verbs: [], long: ['--eval', '--print', '--check', '--test', '--run'], short: ['e', 'p', 'c'] }],
  ['sh', { verbs: [], long: [], short: ['c', 's'] }],
  ['bash', { verbs: [], long: [], short: ['c', 's'] }],
  ['python3', { verbs: [], long: [], short: ['c', 'm'] }],
  ['bun', { verbs: ['run'], long: ['--eval', '--print'], short: ['e', 'p'] }],
  ['deno', { verbs: ['run'], long: [], short: [] }],
  ['tsx', { verbs: ['watch'], long: ['--eval', '--print', '--check', '--test'], short: ['e', 'p', 'c'] }],
  ['ts-node', { verbs: [], long: ['--eval', '--print'], short: ['e', 'p'] }],
  // Its operands are targets, and the makefile `-f` names stands where a flag's value may.
  ['make', { verbs: [], long: [], short: [] }],
]);
/** The makefiles make looks for where no `-f` names one (GNU make manual, "What Name to Give Your Makefile"). */
const MAKEFILES: readonly string[] = ['GNUmakefile', 'makefile', 'Makefile'];
/** **The config a program reads by itself where a check runs it**, by the lookup each documents: npm's per-project
 *  `.npmrc`, at the project's root beside `package.json` (`npm help npmrc`, "Per-project config file"), which `npx`, npm's
 *  `exec`, reads too; bun's `$cwd/bunfig.toml` and `$cwd/tsconfig.json`, which `--config` and `--tsconfig-override` name
 *  as their defaults, and the `.env` files it loads unless `--no-env-file` (`bun --help`); deno's `deno.json` or
 *  `deno.jsonc`, found unless `--no-config` (`deno run --help`). node reads none unless a flag names it (`node --help`).
 *  yarn's `.yarnrc.yml`, or `.yarnrc` and `.npmrc` before version 2; pnpm's `.npmrc`, `pnpm-workspace.yaml` and
 *  `.pnpmfile.cjs`; tsx's and ts-node's `tsconfig.json`. */
const CONFIG: ReadonlyMap<string, readonly string[]> = new Map([['npm', ['.npmrc']], ['npx', ['.npmrc']], ['bun', ['bunfig.toml', 'tsconfig.json', '.env', '.env.*']], ['deno', ['deno.json', 'deno.jsonc']],
  ['bunx', ['bunfig.toml']], ['yarn', ['.yarnrc.yml', '.yarnrc', '.npmrc']], ['pnpm', ['.npmrc', 'pnpm-workspace.yaml', '.pnpmfile.cjs']], ['tsx', ['tsconfig.json']], ['ts-node', ['tsconfig.json']], ['make', MAKEFILES]]);
/** Programs that run the rest of their words as a command, after flags and NAME=value words of their own: `env`,
 *  `nice`, `nohup`, `time` and `exec` as POSIX gives them, `cross-env`, and `npx` and `bunx`. */
const WRAPPERS: ReadonlySet<string> = new Set(['env', 'cross-env', 'nice', 'nohup', 'time', 'exec', 'npx', 'bunx']);

/** How a program runs a package script (`npm run --help`, `npm test --help`, `bun --help`, `bun run --help`, `pnpm run
 *  --help`, `yarn run --help`, `node --help`): by a word after the runner, or after its `flag`, up to `--` — after `run`
 *  or one of its aliases, alone as `npm test`, bare as `bun lint`, or several after `--parallel` — and its own `aliases`
 *  of `test`. Every word there that is no flag is read as a name it may run: one that is a verb, a flag's value (`npm run
 *  -w pkg lint`) or an argument can only add a name. */
type Runner = { readonly aliases: ReadonlyMap<string, string>; readonly flag?: string };
const RUNNERS: ReadonlyMap<string, Runner> = new Map<string, Runner>([
  ['npm', { aliases: new Map([['t', 'test'], ['tst', 'test']]) }],
  ['pnpm', { aliases: new Map([['t', 'test'], ['tst', 'test']]) }],
  ['yarn', { aliases: new Map() }],
  ['bun', { aliases: new Map() }],
  ['node', { aliases: new Map(), flag: '--run' }],
]);

const isFlag = (word: string): boolean => word.startsWith('-');
/** A word as the program reading it takes it: a flag that carries its value after `=` is the flag, then the value. */
const unjoined = (word: string): readonly string[] => (isFlag(word) && word.includes('=') ? [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)] : [word]);
/** A command line's simple commands, each as its words: the shell ends one at each of its control operators. */
const commandsOf = (line: string): readonly (readonly string[])[] => line.split(/&&|\|\||[;|&]/u).map((command) => command.trim().split(/\s+/u).flatMap(unjoined).filter((word) => word !== ''));
/** A NAME=value word, which the shell reads as an assignment before a command's name. */
const isAssignment = (word: string): boolean => /^[A-Za-z_]\w*=/u.test(word);

/** **Where a program's operand may stand**, at or after `from`: the first word that is no flag and not `skip`, and,
 *  where a flag stands right before it, so that it may be that flag's value, the next such word too, and so on. None
 *  after a flag `stop` says ends what it runs. */
const operandsAt = (words: readonly string[], from: number, o: { readonly skip: (word: string) => boolean; readonly stop: (flag: string) => boolean }): readonly number[] => {
  const at: number[] = [];
  let valued = false;
  for (const [i, word] of words.entries()) {
    if (i < from) continue;
    if (isFlag(word) && o.stop(word)) return at;
    if (isFlag(word) || o.skip(word)) { valued = isFlag(word) && word !== '--'; continue; }
    at.push(i);
    if (!valued) return at;
    valued = false;
  }
  return at;
};
const never = (): boolean => false;

/** Where a simple command's programs stand: its first word past the assignments before it; where that is a wrapper, the
 *  program it runs in turn too; and where it is a package manager, which runs an installed program by name (`npm exec
 *  tsx x.ts`, `yarn tsx x.ts`), each runtime named after it. */
const startsOf = (words: readonly string[], from = 0): readonly number[] => {
  const first = words.findIndex((word, at) => at >= from && !isAssignment(word));
  if (first < 0) return [];
  const program = words[first] ?? '', runner = RUNNERS.get(program);
  if (WRAPPERS.has(program)) return [first, ...operandsAt(words, first + 1, { skip: isAssignment, stop: never }).flatMap((at) => startsOf(words, at))];
  return [first, ...(runner === undefined || runner.flag !== undefined ? [] : words.flatMap((word, at) => (at > first && RUNTIMES.has(word) ? [at] : [])))];
};

/** Whether a runtime's flag ends what it runs from a file: one of its long names, or a cluster holding a short letter. */
const stopsAt = (runtime: Runtime, flag: string): boolean =>
  flag.startsWith('--') ? runtime.long.includes(flag) : runtime.short.some((letter) => flag.slice(1).includes(letter));
/** The operands of a runtime at `from` that may be the file it runs, past the verb its file follows. */
const runtimeOperands = (words: readonly string[], from: number, runtime: Runtime): readonly number[] => {
  const at = operandsAt(words, from, { skip: never, stop: (flag) => stopsAt(runtime, flag) }), verb = at.find((i) => runtime.verbs.includes(words[i] ?? ''));
  return verb === undefined ? at : [...at.filter((i) => i !== verb), ...runtimeOperands(words, verb + 1, { ...runtime, verbs: [] })];
};

/** The repo paths a program at `start` runs as a file: itself where the shell reads it as one — a `/` in it, never a
 *  name looked up on PATH — or the file a runtime is given to run, with what a flag before it may have taken. None for
 *  what a program only reads, such as the sources a linter is given. */
const fileRun = (words: readonly string[], start: number, dir: string): readonly string[] => {
  const program = words[start] ?? '', runtime = RUNTIMES.get(program);
  if (runtime === undefined) return program.includes('/') ? pathOf(program, dir) : [];
  return runtimeOperands(words, start + 1, runtime).flatMap((at) => pathOf(words[at] ?? '', dir));
};
/** The repo paths a command line run in the folder `dir` runs as files, and the config its programs read by themselves,
 *  as globs. */
const filesRun = (line: string, dir = ''): readonly string[] => commandsOf(line).flatMap((words) => startsOf(words).flatMap((at) => [...fileRun(words, at, dir), ...(CONFIG.get(words[at] ?? '') ?? []).map((name) => posix.join(dir, name))]));

/** The config the runners of `lines`, run in the folder `dir`, find by themselves (`check-configs.ts`). */
const configsOf = (lines: readonly string[], dir = ''): readonly ConfigRead[] => lines.flatMap(commandsOf).flatMap((words) => configsRead(words, dir));

/** What a check's own files are read from: its `own` globs and its command lines. */
type Made = { readonly own?: readonly string[] | undefined; readonly run: string; readonly full?: string | undefined; readonly scoped?: string | undefined; readonly wider?: string | undefined; readonly select?: string | undefined };
const withOwn = (c: Made, more: readonly string[]): Made => ({ ...c, own: [...(c.own ?? []), ...more] });
const linesOf = (c: Made): readonly string[] => [c.run, c.full, c.scoped, c.wider, c.select].flatMap((line) => (line === undefined ? [] : [line]));

/** A check's own files, as globs: its `own`, and the files its command lines run (`filesRun`) — `scripts/tsc.sh
 *  --noEmit` owns `scripts/tsc.sh` though `own` does not list it. */
const ownGlobs = (c: Made): readonly string[] => [...(c.own ?? []), ...linesOf(c).flatMap((line) => filesRun(line))];

const MANIFEST = 'package.json';
/** The most of a manifest read: past it, the manifest is the check's own whole, as one whose scripts cannot be read. */
const MANIFEST_BYTES = 1_048_576;

/** The scripts a runner at `at` may run: every word after it, or after its `flag`, that is no flag, up to `--`. */
const namesAt = (words: readonly string[], at: number): readonly string[] => {
  const runner = RUNNERS.get(words[at] ?? ''), end = words.indexOf('--', at), from = runner?.flag === undefined ? at : words.indexOf(runner.flag, at);
  if (runner === undefined || from < 0) return [];
  return words.slice(from + 1, end < 0 ? words.length : end).filter((word) => !isFlag(word)).map((word) => runner.aliases.get(word) ?? word);
};
/** The package scripts a line runs by name: `npm run -s lint` runs `lint`, `npm test` runs `test`, `bun lint` `lint`. */
const scriptsNamed = (line: string): readonly string[] => commandsOf(line).flatMap((words) => startsOf(words).flatMap((at) => namesAt(words, at)));

/** A manifest's name and the scripts it defines; null where it does not parse. */
type Manifest = { readonly name: unknown; readonly scripts: ReadonlyMap<string, string> };
const manifestOf = (text: string): Manifest | null => {
  const parsed = attempt((): unknown => JSON.parse(text));
  if (!parsed.ok || !isObject(parsed.value)) return null;
  const scripts = parsed.value['scripts'];
  return { name: parsed.value['name'], scripts: new Map(Object.entries(isObject(scripts) ? scripts : {}).flatMap(([name, line]): [string, string][] => (typeof line === 'string' ? [[name, line]] : []))) };
};
/** The scripts a commit's or a tree's manifest at `path` defines; null where it has none git can show whole, or it does
 *  not parse. */
const scriptsAt = async (cwd: string, ref: string, path: string): Promise<ReadonlyMap<string, string> | null> => {
  const shown = await daemonGit(cwd, ['cat-file', 'blob', `${ref}:${path}`], { raw: true, maxBuffer: MANIFEST_BYTES });
  return shown.ok ? manifestOf(shown.value)?.scripts ?? null : null;
};

/** Every package script `lines` run, as `scripts` defines it: each one named, its `pre` and `post` scripts, which both
 *  runners run around it, and those their own definitions name in turn, each once. One not defined is kept undefined,
 *  so a definition added changes what runs. */
const runsOf = (lines: readonly string[], scripts: ReadonlyMap<string, string>): ReadonlyMap<string, string | undefined> => {
  const ran = new Map<string, string | undefined>();
  const visit = (line: string): void => {
    for (const one of scriptsNamed(line).flatMap((name) => [`pre${name}`, name, `post${name}`]).filter((name) => !ran.has(name))) {
      ran.set(one, scripts.get(one));
      visit(scripts.get(one) ?? '');
    }
  };
  lines.forEach(visit);
  return ran;
};
const sameRuns = (a: ReadonlyMap<string, string | undefined>, b: ReadonlyMap<string, string | undefined>): boolean => a.size === b.size && [...a].every(([name, line]) => b.has(name) && b.get(name) === line);

/** Where a check's package scripts are read: `from`, the commit its own files are laid from, and `to`, the commit or
 *  tree the work stands at, asked only where the work changed the manifest. */
export type ScriptsAt = { readonly cwd: string; readonly from: string; readonly to: () => Promise<string | null> };

/** The package scripts a check's lines run from the manifest `path`, as `from` defines them (null: it could not be
 *  read), the files those definitions run (`filesRun`) and the config their runners find (`configsOf`). */
type Scripted = { readonly path: string; readonly lines: readonly string[]; readonly was: ReadonlyMap<string, string | undefined> | null; readonly files: readonly string[]; readonly configs: readonly ConfigRead[] };
const scriptedAt = async (lines: readonly string[], at: ScriptsAt, path: string): Promise<Scripted> => {
  const defined = await scriptsAt(at.cwd, at.from, path), was = defined === null ? null : runsOf(lines, defined);
  const ran = [...(was?.values() ?? [])].filter((line) => line !== undefined), dir = posix.dirname(path);
  return { path, lines, was, files: ran.flatMap((line) => filesRun(line, dir)), configs: configsOf(ran, dir) };
};

/** **The manifests of the packages a line names beside its runner**, by folder or by name: `npm run -w app lint`, `yarn
 *  workspace app lint`, `pnpm --filter app lint`, `cd packages/app && npm test`. Only one git holds below the root. */
const workspacesOf = async (lines: readonly string[], at: ScriptsAt): Promise<readonly string[]> => {
  const below = [...(await pathsAt(at.cwd, at.from))].filter((path) => path !== MANIFEST && posix.basename(path) === MANIFEST);
  const words = new Set(lines.flatMap(commandsOf).flat().filter((word) => !isFlag(word)).flatMap((word) => [word, posix.join(word, '.')]));
  return [...(await textsAt(at.cwd, at.from, below))].flatMap(([path, text]) => { const name = manifestOf(text)?.name; return words.has(posix.dirname(path)) || (typeof name === 'string' && words.has(name)) ? [path] : []; });
};

/** The command lines of the makefiles `lines` run, every target's: make's grammar begins each with a tab, and the marks
 *  before a command (`@`, `-`, `+`) are make's own. */
const recipesOf = async (lines: readonly string[], at: ScriptsAt): Promise<readonly string[]> => {
  const makes = lines.flatMap(commandsOf).flatMap((words) => startsOf(words).flatMap((start) => (words[start] === 'make' ? [...MAKEFILES, ...fileRun(words, start, '')] : [])));
  const held = makes.length === 0 ? null : await pathsAt(at.cwd, at.from);
  const texts = held === null ? new Map<string, string>() : await textsAt(at.cwd, at.from, [...new Set(makes)].filter((path) => held.has(path)));
  return [...texts.values()].flatMap((text) => text.replaceAll('\\\n', ' ').split('\n')).flatMap((line) => (line.startsWith('\t') ? [line.trim().replace(/^[@+-]+/u, '')] : []));
};

/** What a check's lines run beyond their own words: its makefiles' command lines, and the package scripts both name; and
 *  the config every runner among them all finds. */
const beyond = async (lines: readonly string[], at: ScriptsAt): Promise<{ readonly scripted: readonly Scripted[]; readonly files: readonly string[]; readonly configs: readonly ConfigRead[] }> => {
  const names = (some: readonly string[]): boolean => some.some((line) => scriptsNamed(line).length > 0);
  const first = names(lines) ? [...((await scriptedAt(lines, at, MANIFEST)).was?.values() ?? [])].filter((line) => line !== undefined) : [];
  const recipes = await recipesOf([...lines, ...first], at), all = [...lines, ...recipes];
  const scripted = names(all) ? await inSeries([MANIFEST, ...await workspacesOf([...all, ...first], at)], (path) => scriptedAt(all, at, path)) : [];
  return { scripted, files: [...recipes.flatMap((line) => filesRun(line)), ...scripted.flatMap((s) => s.files)], configs: [...configsOf(all), ...scripted.flatMap((s) => s.configs)] };
};

/** Whether the work changed what a check's package scripts run: their definitions as `to` has them against `from`'s.
 *  A manifest either side cannot show is a change, so the check runs on `from`'s. */
const scriptsChanged = async (s: Scripted, at: ScriptsAt): Promise<boolean> => {
  const to = s.was === null ? null : await at.to();
  const now = to === null ? null : await scriptsAt(at.cwd, to, s.path);
  return s.was === null || now === null || !sameRuns(s.was, runsOf(s.lines, now));
};

/** **The paths of `touched` that are a check's own files** (`ownOf`), and of the package scripts it runs (`scriptsNamed`):
 *  the files their definitions run as `from` has them — `node scripts/x.mjs` owns `scripts/x.mjs`, `eslint src/a.ts`
 *  owns nothing — and the manifest where the work changed a definition the check runs. `touched` is asked with the globs it is read against, and only
 *  for a check that has own files; null where it could not say. */
export const ownChangedAt = async (c: Made, at: ScriptsAt, touched: (globs: readonly string[]) => Promise<readonly string[] | null>): Promise<readonly string[] | null> => {
  const { scripted, files } = await beyond(linesOf(c), at), globs = ownGlobs(withOwn(c, [...files, ...scripted.map((s) => s.path)]));
  const paths = globs.length === 0 ? [] : await touched(globs);
  if (paths === null) return null;
  const manifests = await inSeries(scripted.filter((s) => paths.includes(s.path)), async (s) => ((await scriptsChanged(s, at)) ? [s.path] : []));
  return ownOf(withOwn(c, [...files, ...manifests.flat()]), paths);
};

/** The patterns `globs` make as one: a path is asked of it once, however many they are. */
const anyOf = (globs: readonly string[]): RegExp => (globs.length === 0 ? /(?!)/u : new RegExp(globs.map((glob) => globOf(glob).source).join('|'), 'u'));
const isWild = (glob: string): boolean => /[*?]/u.test(glob);

/** The paths of `touched` that are config a check's runners find: a file of their own, or one other tools share where
 *  what a runner reads there differs between the base and the work. A side that cannot be read counts as changed. */
const configsChanged = async (reads: readonly ConfigRead[], at: ScriptsAt, touched: readonly string[]): Promise<readonly string[]> => {
  const whole = anyOf(reads.filter(({ keys }) => keys.length === 0).map(({ glob }) => glob));
  const shared = reads.filter(({ keys }) => keys.length > 0).map(({ glob, keys }) => ({ pattern: globOf(glob), keys })), asked = touched.filter((path) => !whole.test(path) && shared.some(({ pattern }) => pattern.test(path)));
  const to = asked.length === 0 ? null : await at.to();
  const textsIn = async (ref: string): Promise<ReadonlyMap<string, string>> => { const held = await pathsAt(at.cwd, ref); return textsAt(at.cwd, ref, asked.filter((path) => held.has(path))); };
  const [was, now] = to === null ? [new Map<string, string>(), null] : [await textsIn(at.from), await textsIn(to)];
  const differs = (path: string): boolean => now === null || shared.some(({ pattern, keys }) => pattern.test(path) && sectionOf(path, was.get(path), keys) !== sectionOf(path, now.get(path), keys));
  return touched.filter((path) => whole.test(path) || (asked.includes(path) && differs(path)));
};

/** **The changed files that shape a check and are not its own**: the config its runners find by themselves
 *  (`check-configs.ts`), and of `touched` what that config and the check's own files load (`check-loads.ts`), from each
 *  file it runs and each `own` names without a wildcard, which may take the tests and sources it reads. `untracked` says
 *  what the checkout holds beside the commits, asked only where a runner looks first: a file of that name further down
 *  may be an install's. */
export const loadedChangedAt = async (c: Made, at: ScriptsAt, touched: readonly string[] | null, o: { readonly untracked?: (globs: readonly string[]) => Promise<readonly string[] | null>; readonly most?: number } = {}): Promise<Loaded> => {
  if (touched === null) return { paths: [] };
  const { files, configs } = await beyond(linesOf(c), at), globs = ownGlobs(withOwn(c, files)), own = anyOf(globs);
  const near = configs.filter(({ glob, keys }) => keys.length === 0 && !isWild(glob)).map(({ glob }) => glob);
  const left = near.length === 0 ? [] : await o.untracked?.([...new Set(near)]) ?? [];
  const among = [...new Set([...touched, ...left])].filter((path) => !own.test(path));
  if (among.length === 0) return { paths: [] };
  const changed = new Set(await configsChanged(configs, at, among));
  const seeds = anyOf([...globs.filter((glob) => !isWild(glob)), ...configs.filter(({ keys }) => keys.length === 0).map(({ glob }) => glob)]);
  const { paths, cut } = await loadedAmong({ cwd: at.cwd, ref: at.from }, seeds, among.filter((path) => !changed.has(path)), o.most);
  return { paths: among.filter((path) => changed.has(path) || paths.includes(path)), ...(cut === undefined ? {} : { cut }) };
};

/** The paths of `touched` that are a check's own files: what a task changed of them. Null where git did not say what
 *  changed, `touched` null, and the check has own files. */
export const ownOf = (c: Made, touched: readonly string[] | null): readonly string[] | null => {
  const globs = ownGlobs(c).map(globOf);
  if (globs.length === 0) return [];
  return touched === null ? null : touched.filter((path) => globs.some((g) => g.test(path)));
};

/** A glob as a git pathspec that takes at least what `globOf` does: git's own glob magic where the two read it alike —
 *  each `**` alone, or between a `/` and the glob's ends — and, from any other `**` on, all of the folder above it, which
 *  git reads as one `*`. A `[`, `]` or `\` is plain in a glob and git's to escape. */
const pathspecOf = (glob: string): string => {
  const loose = [...glob.matchAll(/\*\*+/gu)].find((m) => m[0] !== '**' || !/(?:^|\/)$/u.test(glob.slice(0, m.index)) || !/^(?:\/|$)/u.test(glob.slice(m.index + m[0].length)));
  const read = loose === undefined ? glob : `${glob.slice(0, glob.lastIndexOf('/', loose.index) + 1)}**`;
  return `:(top,glob)${read.replace(/[[\]\\]/gu, String.raw`\$&`)}`;
};

/** **What a checkout holds that git does not track, under a check's own globs**, ignored files too: a file a worker
 *  left beside its commits that a runner still reads where it runs, such as an ignored `.env` bun loads. What Briefy
 *  put there is aside: its own files and the installs it links (`asideIn`), and a copy `.worktreeinclude`
 *  made that still holds your file (`worktree-include.ts includedAsYours`). Git walks only where the globs reach, and
 *  only the paths they take cross from the process thread (`LISTING_BYTES`). Null where git could not say. */
export const untrackedIn = (cwd: string, repo: string | undefined) => async (globs: readonly string[]): Promise<readonly string[] | null> => {
  const own = await asideIn(cwd), aside = own.map((name) => `--exclude=/${name}`);
  const left = await daemonGit(cwd, ['ls-files', '-z', '--others', '--full-name', ...aside, '--', ...globs.map(pathspecOf)], { raw: true, maxBuffer: LISTING_BYTES, keep: globs.map((g) => globOf(g).source).join('|') });
  if (!left.ok) return null;
  const paths = left.value.split('\0').filter((path) => path !== ''), yours = paths.length === 0 || repo === undefined ? [] : await includedAsYours(repo, cwd, paths);
  // A name of Briefy's with a glob's characters in it is no exclude of git's.
  return paths.filter((path) => !yours.includes(path) && !own.includes(path));
};

/** `ownChangedAt` for each of `checks`, one after another: what the work committed, `touched`, asked once at most, and
 *  beside it what `untracked` says the checkout holds under each check's own globs. */
export const ownChangedEach = async <C extends Made>(checks: readonly C[], at: ScriptsAt, touched: () => Promise<readonly string[] | null>, untracked: (globs: readonly string[]) => Promise<readonly string[] | null> = () => Promise.resolve([])): Promise<ReadonlyMap<C, readonly string[] | null>> => {
  let asked: Promise<readonly string[] | null> | undefined;
  const owned = new Map<C, readonly string[] | null>();
  const either = async (globs: readonly string[]): Promise<readonly string[] | null> => {
    const [made, left] = await Promise.all([(asked ??= touched()), untracked(globs)]);
    return made === null || left === null ? null : [...made, ...left];
  };
  for (const c of checks) owned.set(c, await ownChangedAt(c, at, either));
  return owned;
};

/** The most paths of one check its words name; the rest are counted, and the verdict's row keeps every one. */
const NAMED = 5;
const named = (paths: readonly string[]): string => `${paths.slice(0, NAMED).join(', ')}${paths.length > NAMED ? ` and ${String(paths.length - NAMED)} more` : ''}`;

/** A checkout made for one run and removed after (`harness/throwaway.ts checkoutAt`). */
export type Throwaway = { readonly dir: string; readonly drop: () => Promise<void> };

/** Whether a package manager at `at` runs one package script and nothing more: `npm run build`, `npm test`. */
const runsScript = (words: readonly string[], at: number): boolean => {
  const runner = RUNNERS.get(words[at] ?? ''), [verb = '', name, ...more] = words.slice(at + 1).filter((word) => !isFlag(word));
  return runner !== undefined && more.length === 0 && (name === undefined ? words[at] !== 'bun' && (runner.aliases.get(verb) ?? verb) === 'test' : verb === 'run' || verb === 'run-script');
};
/** The files a check's command may run, where every part of it must pass: its programs, the manifest a package script is in,
 *  and the makefiles make looks for. None where a part may fail, since the rest may be a check that works without it. */
const programsOf = (line: string): readonly string[] =>
  /[;|&\n]/u.test(line.replaceAll('&&', '')) ? [] : commandsOf(line).flatMap((words) => startsOf(words).flatMap((at) => (words[at] === 'make' ? MAKEFILES : [...fileRun(words, at, ''), ...(runsScript(words, at) ? [MANIFEST] : [])])));

/** What a project holds before its first work: dotfiles, dot folders, and at the top the texts about it. */
const BEFORE_WORK = /^(?:\.|[^/]+\.md$|(?:licen[cs]e|copying)(?:\.[^/]*)?$)/iu;
/** The paths of a commit that holds nothing more than that, in lower case; null for a project that has started: any other
 *  file, a link or a submodule, or a commit git could not list. */
const unstarted = async (cwd: string, ref: string): Promise<readonly string[] | null> => {
  const out = await daemonGit(cwd, ['ls-tree', '-r', '-z', '--full-tree', ref], { raw: true, maxBuffer: LISTING_BYTES });
  const rows = out.ok ? out.value.split('\0').filter((row) => row !== '').map((row) => ({ file: row.startsWith('100'), path: row.slice(row.indexOf('\t') + 1) })) : [];
  return out.ok && rows.every(({ file, path }) => file && BEFORE_WORK.test(path)) ? rows.map(({ path }) => path.toLowerCase()) : null;
};

/** **Those of `paths` that are the first of a check**: where the project has not started at `from` (`unstarted`), the task
 *  wrote what the check's command runs, and the command names nothing `from` has, there was no check at work to hold the
 *  task to. All the own files `from` lacks then; none otherwise. */
const firstMade = async (o: Pick<Pinning, 'check' | 'cwd' | 'from'>, paths: readonly string[]): Promise<readonly string[]> => {
  const line = o.check.run.toLowerCase(), held = programsOf(o.check.run).some((path) => paths.includes(path)) ? await unstarted(o.cwd, o.from) : null;
  if (held === null || held.some((path) => line.includes(path.slice(0, path.includes('/') ? path.indexOf('/') : undefined)))) return [];
  return paths.filter((path) => !held.includes(path.toLowerCase()));
};

/** NUL-separated names git lists in `dir`, a file's name never read as a pathspec pattern. */
const listed = async (dir: string, args: readonly string[], paths: readonly string[]): Promise<Result<ReadonlySet<string>, Error>> => {
  const out = await daemonGit(dir, ['--literal-pathspecs', ...args, '--', ...paths], { raw: true });
  return out.ok ? ok(new Set(out.value.split('\0').filter((path) => path !== ''))) : out;
};

/** `paths` in the throwaway `dir` as `from` has them: each one git tracks there or `from` holds restored, and gone where
 *  `from` lacks it; one it does not track is new on top of what was cut, which `from` lacks too (`from` is what was cut,
 *  or what it was forked from), so it is removed. One neither holds, such as an ignored file a worker left in its own
 *  checkout, is already absent. */
const layFrom = async (dir: string, o: { readonly from: string; readonly paths: readonly string[] }): Promise<Result<unknown, Error>> => {
  // Asked about no path, git answers about every one.
  if (o.paths.length === 0) return ok('');
  const [fresh, cut, kept] = await Promise.all([listed(dir, ['ls-files', '-z', '--others', '--exclude-standard'], o.paths), listed(dir, ['ls-files', '-z'], o.paths), listed(dir, ['ls-tree', '-r', '-z', '--name-only', o.from], o.paths)]);
  if (!fresh.ok || !cut.ok || !kept.ok) return !fresh.ok ? fresh : !cut.ok ? cut : kept;
  const known = o.paths.filter((path) => !fresh.value.has(path) && (cut.value.has(path) || kept.value.has(path)));
  const cleaned = fresh.value.size === 0 ? ok('') : await daemonGit(dir, ['--literal-pathspecs', 'clean', '-f', '-q', '--', ...fresh.value]);
  if (!cleaned.ok || known.length === 0) return cleaned;
  return daemonGit(dir, ['--literal-pathspecs', 'restore', `--source=${o.from}`, '--worktree', '--', ...known]);
};

/** Every file in the throwaway `dir` as `from` has it, but what Briefy put there. */
const layWhole = async (dir: string, from: string): Promise<Result<unknown, Error>> => {
  const laid = await daemonGit(dir, ['restore', `--source=${from}`, '--staged', '--worktree', '--', '.']);
  return laid.ok ? daemonGit(dir, ['clean', '-f', '-d', '-q', ...(await ownPaths(dir)).map((name) => `--exclude=/${name}`)]) : laid;
};

/** **`run` in a throwaway checkout, `cut`, with `paths` as the commit `from` has them**, or every file where
 *  `paths` is null: laid there through git — a path `from` lacks is gone for the run — then run, then dropped. No
 *  checkout anyone works in is written, so however the run ends, the daemon dying in it too, none is left changed. Git's
 *  own words where it could not cut or lay the files, and then nothing ran. */
const pinnedRun = async <T>(cut: () => Promise<Result<Throwaway, string>>, o: { readonly from: string; readonly paths: readonly string[] | null }, run: (dir: string) => Promise<T>): Promise<Result<T, string>> => {
  const out = await cut();
  if (!out.ok) return out;
  try {
    const { paths } = o, laid = paths === null ? await layWhole(out.value.dir, o.from) : await layFrom(out.value.dir, { ...o, paths });
    return laid.ok ? ok(await run(out.value.dir)) : err(laid.error.message);
  } finally {
    await out.value.drop();
  }
};

type Row = { readonly name: string; readonly ok: boolean; readonly evidence: string };
type Pinned<C extends Row> = C & { readonly pinned: readonly string[]; readonly warning?: true };
/** A check whose own files could not be laid: no result, and nothing it vouches for (`verify-scope.ts unselected`). */
type Unlaid = { readonly name: string; readonly ok: false; readonly unrun: true; readonly notChecked: true; readonly evidence: string };
const unlaid = (name: string, why: string): Unlaid => ({ name, ok: false, unrun: true, notChecked: true, evidence: `not run: its own files, which this task changed, could not be laid as the base has them — ${why}` });

/** **A check's row once it ran with its own files pinned**, after it passed as the task left them: the files named
 *  first. Its pass is a note, never proof of the tree as committed: it vouches for the check the project approved, and
 *  the change the task made to it is for a person to read. A red stays red. */
const pinnedRow = <C extends Row>(ran: C, paths: readonly string[]): Pinned<C> => {
  const said = `this task changed ${ran.name}'s own files (${named(paths)}), so after it passed as the task left them it ran whole with them as the base has them`;
  return { ...(ran.ok ? { ...ran, warning: true as const, evidence: `warning: ${said}\n${ran.evidence}` } : ledWith(ran, `${said}\n`)), pinned: paths };
};
/** A check red as the task left its own files: its own row, the files named first. Its command may run the very
 *  program the task changed, such as `bun src/cli.ts --version`, which only this run reads as the task wrote it. */
const leftRed = <C extends Row>(ran: C, paths: readonly string[]): C => ledWith(ran, `this task changed ${ran.name}'s own files (${named(paths)}), and as it left them the check failed\n`);

/** How a row says its command runs a file the base does not have yet, first on its evidence: `pinnedNote` finds it there. */
const FIRST = 'warning: the base does not have what this check runs';
/** A row that passed with the own files the base does not have, `first`, as the task made them: no person approved them. */
const firstRow = <C extends Row>(ran: C, first: readonly string[], paths: readonly string[]): Pinned<C> => {
  const rest = paths.filter((path) => !first.includes(path)), but = rest.length === 0 ? '' : `, with its other own files (${named(rest)}) as the base has them`;
  return { ...ran, pinned: paths, warning: true, evidence: `${FIRST}, which this task wrote in ${named(first)}, so nobody approved it before: it fails on the base and passes as this task made it${but}\n${ran.evidence}` };
};

/** How a row says its program loads a module the task changed, first on its evidence: `pinnedNote` finds it there. */
const LOADED = 'warning: this task changed what this check’s program loads';
/** A row that passed, once the check ran again with what its program loads as the base has it: as it was where that
 *  passed too, else with that said first, for a person to read. It never turns the row red. */
const loadedRow = <C extends Row>(row: C, paths: readonly string[], again: Result<Row, string>): C | (C & { readonly warning: true }) => {
  if (again.ok && again.value.ok) return row;
  const why = again.ok ? `with it as the base has it the check fails\n${again.value.evidence}` : `it could not be run with it as the base has it — ${again.error}`;
  return { ...row, warning: true, evidence: `${LOADED} (${named(paths)}), and ${why}\n· as the task left it:\n${row.evidence}` };
};

/** What a check with its own files pinned is run on: the work, `ref` as `cwd` reads it; its own files the work changed;
 *  the others its program loads; and the throwaway its pinned runs are made in. */
type Pinning = { readonly check: Made & { readonly name: string }; readonly cwd: string; readonly ref: string; readonly from: string; readonly paths: readonly string[] | null; readonly loaded?: () => Promise<Loaded>; readonly cut: (sha: string) => Promise<Result<Throwaway, string>> };
const laidIn = async <T>(o: Pinning, paths: readonly string[] | null, run: (dir: string) => Promise<T>): Promise<Result<T, string>> => {
  const at = await daemonGit(o.cwd, ['rev-parse', '--verify', '--end-of-options', `${paths === null ? o.from : o.ref}^{commit}`]);
  return at.ok ? pinnedRun(() => o.cut(at.value), { from: o.from, paths }, run) : err(at.error.message);
};
/** `row` once what its program loads was looked behind (`loadedRow`): one that is red already, or that covered nothing
 *  the task changed and so did not run, has no pass to look behind. Where the search for them was cut, its last line
 *  says so. */
const loadedToo = async <C extends Row>(o: Pinning, row: C, run: (dir: string) => Promise<Row>): Promise<C | (C & { readonly warning: true })> => {
  const { paths, cut }: Loaded = !row.ok || 'ungated' in row || 'unrun' in row ? { paths: [] } : await o.loaded?.() ?? { paths: [] };
  const said = paths.length === 0 ? row : loadedRow(row, paths, await laidIn(o, [...o.paths ?? [], ...paths], run));
  return cut === undefined ? said : { ...said, evidence: `${said.evidence}\n· not all this check’s program loads was read: it stops at ${String(cut)} modules and ${String(cut)} config files` };
};

/** What shows nothing of the check: it could not start, or hit its limit. `redOnBase`: a base may not start a script the first work wrote. */
const SHOWS_NOTHING = ['unrun', 'notChecked', 'timedOut'], isRed = (ran: Result<Row, string>): boolean => ran.ok && !ran.value.ok && !SHOWS_NOTHING.some((mark) => mark in ran.value), redOnBase = (ran: Result<Row, string>): boolean => isRed(ran) || (ran.ok && 'notChecked' in ran.value);

/** **A check run with its own files, `paths`, as the base has them, and once more where it could not pass so.** Where the
 *  project's first work wrote the check (`firstMade`), and it is red on the untouched base too, that run says nothing of the
 *  work. The own files the base has are then laid as it has them, those it lacks stay as the task made them, and this
 *  run decides. */
const pinnedOrFirst = async <C extends Row>(o: Pinning, paths: readonly string[], run: (dir: string) => Promise<C>): Promise<Pinned<C> | Unlaid | C> => {
  const own = await laidIn(o, paths, run), first = redOnBase(own) ? await firstMade(o, paths) : [];
  if (!own.ok) return unlaid(o.check.name, own.error);
  if (first.length === 0 || !redOnBase(await laidIn(o, null, run))) return loadedToo(o, pinnedRow(own.value, paths), run);
  const rest = paths.filter((path) => !first.includes(path)), again = await laidIn(o, rest, run);
  if (!again.ok) return unlaid(o.check.name, again.error);
  if (!again.value.ok) return rest.length === 0 ? again.value : pinnedRow(again.value, rest);
  return firstRow(await loadedToo({ ...o, paths: rest }, again.value, run), first, paths);
};

/** **A check whose own files a task changed, `paths`**: run first as the task left them, `asLeft`, and where that passed,
 *  again with those files as `from` has them, in the throwaway checkout `cut` makes of `ref` as `cwd` reads it. Red
 *  where either run is, so it never vouches for less than either did alone, but for the check a project's first work wrote
 *  (`pinnedOrFirst`). Where both passed, once more with what its program loads, `loaded`, laid the same way beside them,
 *  which only adds words (`loadedRow`). Its row, or why it could not be run so — null where git did not say what the
 *  task changed. */
export const pinnedCheck = async <C extends Row>(o: Pinning & { readonly asLeft: () => Promise<C> }, run: (dir: string) => Promise<C>): Promise<Pinned<C> | Unlaid | C> => {
  if (o.paths === null) return unlaid(o.check.name, 'git did not say what the task changed');
  const left = await o.asLeft();
  if (o.paths.length === 0) return loadedToo(o, left, run);
  if (!left.ok) return leftRed(left, o.paths);
  return pinnedOrFirst(o, o.paths, run);
};

/** What a verdict's rows say of check files the task changed, as the merge line's note and the reviewer read it: '' for none. */
export const pinnedNote = (checks: readonly { readonly name: string; readonly pinned?: readonly string[] | undefined; readonly evidence?: string }[]): string => {
  const said = checks.flatMap((c) => (c.pinned === undefined || c.pinned.length === 0 || c.evidence?.startsWith(FIRST) === true ? [] : [`${c.name}: ${named(c.pinned)}`]));
  const loads = checks.flatMap(({ name, evidence = '' }) => evidence.split('\n').filter((line, i) => (i === 0 || (i === 1 && evidence.startsWith(FIRST))) && (line.startsWith(FIRST) || line.startsWith(LOADED))).map((line) => `${name}: ${line}`));
  return [...(said.length === 0 ? [] : [`this task changed files its declared checks run, and they ran as it left them and as the base has them — ${said.join(' · ')}`]), ...loads].join(' · ');
};
