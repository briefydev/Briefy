// **A declared check's own files**: the scripts, config and specs that make the check what the project approved —
// the `own` globs `.briefy.json` lists, the files its command runs (its program where the shell reads it as a file, or
// the file a runtime is given, behind assignments and wrappers such as `env`), the config a runner or runtime it runs
// reads by itself (`CONFIG`), and for a package script it runs, the files its definition runs the same way and the
// manifest where the work changed that definition. Config any other tool finds on its own, and what a file it runs
// imports, are named in `own`: a file a check runs may be the program it tests, so only the project can say which
// modules make the check. A task's gate reads its checkout's untracked files beside its commits (`untrackedIn`).
// A check whose own files a task changed runs as the task left them and again with them as
// the landing branch has them, in a throwaway checkout, and is red where either is: a worker cannot pass it by
// rewriting the check or weakening a spec, nor slip a broken program past a check whose command runs it. The change
// itself is named on the verdict, on the merge line and to the reviewer.
import { posix } from 'node:path';
import { attempt, err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { daemonGit, LISTING_BYTES } from './daemon-git.js';
import { ownPaths } from './worktree.js';
import { includedAsYours } from './worktree-include.js';

/** A glob as a pattern: `**` across folders, `*` and `?` inside one. */
export const globOf = (glob: string): RegExp => {
  const source = glob.replace(/[.+^${}()|[\]\\]/gu, String.raw`\$&`).replace(/\*\*\/|\*\*|\*|\?/gu, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? m);
  return new RegExp(`^${source}$`, 'u');
};

/** A word as a path inside the checkout, from its top: none for a quote, an absolute path or one that climbs out. */
const pathOf = (word: string): readonly string[] => {
  const path = posix.normalize(word);
  return /^[\w./-]+$/u.test(word) && !path.startsWith('/') && !path.startsWith('..') && !path.endsWith('/') && path !== '.' ? [path] : [];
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
]);
/** **The config a program reads by itself where a check runs it**, by the lookup each documents: npm's per-project
 *  `.npmrc`, at the project's root beside `package.json` (`npm help npmrc`, "Per-project config file"), which `npx`, npm's
 *  `exec`, reads too; bun's `$cwd/bunfig.toml` and `$cwd/tsconfig.json`, which `--config` and `--tsconfig-override` name
 *  as their defaults, and the `.env` files it loads unless `--no-env-file` (`bun --help`); deno's `deno.json` or
 *  `deno.jsonc`, found unless `--no-config` (`deno run --help`). node reads none unless a flag names it (`node --help`). */
const CONFIG: ReadonlyMap<string, readonly string[]> = new Map([['npm', ['.npmrc']], ['npx', ['.npmrc']], ['bun', ['bunfig.toml', 'tsconfig.json', '.env', '.env.*']], ['deno', ['deno.json', 'deno.jsonc']]]);
/** Programs that run the rest of their words as a command, after flags and NAME=value words of their own: `env`,
 *  `nice`, `nohup`, `time` and `exec` as POSIX gives them, and `cross-env`. */
const WRAPPERS: ReadonlySet<string> = new Set(['env', 'cross-env', 'nice', 'nohup', 'time', 'exec']);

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

/** Where a simple command's programs stand: its first word past the assignments before it, or, where that is a
 *  wrapper, the program it runs in turn. */
const startsOf = (words: readonly string[], from = 0): readonly number[] => {
  const first = words.findIndex((word, at) => at >= from && !isAssignment(word));
  if (first < 0) return [];
  return WRAPPERS.has(words[first] ?? '') ? operandsAt(words, first + 1, { skip: isAssignment, stop: never }).flatMap((at) => startsOf(words, at)) : [first];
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
const fileRun = (words: readonly string[], start: number): readonly string[] => {
  const program = words[start] ?? '', runtime = RUNTIMES.get(program);
  if (runtime === undefined) return program.includes('/') ? pathOf(program) : [];
  return runtimeOperands(words, start + 1, runtime).flatMap((at) => pathOf(words[at] ?? ''));
};
/** The repo paths a command line runs as files, and the config its programs read by themselves, as globs. */
const filesRun = (line: string): readonly string[] => commandsOf(line).flatMap((words) => startsOf(words).flatMap((at) => [...fileRun(words, at), ...(CONFIG.get(words[at] ?? '') ?? [])]));

/** What a check's own files are read from: its `own` globs and its command lines. */
type Made = { readonly own?: readonly string[] | undefined; readonly run: string; readonly full?: string | undefined; readonly scoped?: string | undefined; readonly wider?: string | undefined; readonly select?: string | undefined };
const withOwn = (c: Made, more: readonly string[]): Made => ({ ...c, own: [...(c.own ?? []), ...more] });
const linesOf = (c: Made): readonly string[] => [c.run, c.full, c.scoped, c.wider, c.select].flatMap((line) => (line === undefined ? [] : [line]));

/** A check's own files, as globs: its `own`, and the files its command lines run (`filesRun`) — `scripts/tsc.sh
 *  --noEmit` owns `scripts/tsc.sh` though `own` does not list it. */
const ownGlobs = (c: Made): readonly string[] => [...(c.own ?? []), ...linesOf(c).flatMap(filesRun)];

/** How npm and bun run a package script (`npm run --help`, `npm test --help`, `bun --help`, `bun run --help`): by a
 *  word after the runner, up to `--` — after `run` or one of its aliases, alone as `npm test`, bare as `bun lint`, or
 *  several after `--parallel` — and npm's own aliases of `test`. Every word there that is no flag is read as a name it
 *  may run: one that is a verb, a flag's value (`npm run -w pkg lint`) or an argument can only add a name. */
const RUNNERS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([['npm', new Map([['t', 'test'], ['tst', 'test']])], ['bun', new Map<string, string>()]]);
const MANIFEST = 'package.json';
/** The most of a manifest read: past it, the manifest is the check's own whole, as one whose scripts cannot be read. */
const MANIFEST_BYTES = 1_048_576;

/** The scripts a runner at `at` may run: every word after it that is no flag, up to `--`. */
const namesAt = (words: readonly string[], at: number): readonly string[] => {
  const aliases = RUNNERS.get(words[at] ?? ''), end = words.indexOf('--', at);
  if (aliases === undefined) return [];
  return words.slice(at + 1, end < 0 ? words.length : end).filter((word) => !isFlag(word)).map((word) => aliases.get(word) ?? word);
};
/** The package scripts a line runs by name: `npm run -s lint` runs `lint`, `npm test` runs `test`, `bun lint` `lint`. */
const scriptsNamed = (line: string): readonly string[] => commandsOf(line).flatMap((words) => startsOf(words).flatMap((at) => namesAt(words, at)));

/** The scripts a commit's or a tree's manifest defines; null where it has none git can show whole, or it does not parse. */
const scriptsAt = async (cwd: string, ref: string): Promise<ReadonlyMap<string, string> | null> => {
  const shown = await daemonGit(cwd, ['cat-file', 'blob', `${ref}:${MANIFEST}`], { raw: true, maxBuffer: MANIFEST_BYTES });
  const parsed = shown.ok ? attempt((): unknown => JSON.parse(shown.value)) : null;
  if (parsed?.ok !== true || !isObject(parsed.value)) return null;
  const scripts = parsed.value['scripts'];
  return new Map(Object.entries(isObject(scripts) ? scripts : {}).flatMap(([name, line]): [string, string][] => (typeof line === 'string' ? [[name, line]] : [])));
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

/** The package scripts a check's lines run, as `from` defines them (null: its manifest could not be read), and the
 *  files those definitions run (`filesRun`). */
type Scripted = { readonly lines: readonly string[]; readonly was: ReadonlyMap<string, string | undefined> | null; readonly files: readonly string[] };
const scriptedAt = async (lines: readonly string[], at: ScriptsAt): Promise<Scripted> => {
  const defined = await scriptsAt(at.cwd, at.from), was = defined === null ? null : runsOf(lines, defined);
  return { lines, was, files: [...(was?.values() ?? [])].flatMap((line) => (line === undefined ? [] : filesRun(line))) };
};

/** Whether the work changed what a check's package scripts run: their definitions as `to` has them against `from`'s.
 *  A manifest either side cannot show is a change, so the check runs on `from`'s. */
const scriptsChanged = async (s: Scripted, at: ScriptsAt): Promise<boolean> => {
  const to = s.was === null ? null : await at.to();
  const now = to === null ? null : await scriptsAt(at.cwd, to);
  return s.was === null || now === null || !sameRuns(s.was, runsOf(s.lines, now));
};

/** **The paths of `touched` that are a check's own files** (`ownOf`), and of the package scripts it runs (`scriptsNamed`):
 *  the files their definitions run as `from` has them — `node scripts/x.mjs` owns `scripts/x.mjs`, `eslint src/a.ts`
 *  owns nothing — and the manifest where the work changed a definition the check runs. `touched` is asked with the globs it is read against, and only
 *  for a check that has own files; null where it could not say. */
export const ownChangedAt = async (c: Made, at: ScriptsAt, touched: (globs: readonly string[]) => Promise<readonly string[] | null>): Promise<readonly string[] | null> => {
  const lines = linesOf(c), scripted = lines.some((line) => scriptsNamed(line).length > 0) ? await scriptedAt(lines, at) : null;
  const files = scripted?.files ?? [], globs = ownGlobs(withOwn(c, scripted === null ? [] : [...files, MANIFEST]));
  const paths = globs.length === 0 ? [] : await touched(globs);
  if (paths === null) return null;
  const manifest = scripted !== null && paths.includes(MANIFEST) && (await scriptsChanged(scripted, at)) ? [MANIFEST] : [];
  return ownOf(withOwn(c, [...files, ...manifest]), paths);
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
 *  put there is aside: its own files and the installs it links (`worktree.ts ownPaths`), and a copy `.worktreeinclude`
 *  made that still holds your file (`worktree-include.ts includedAsYours`). Git walks only where the globs reach, and
 *  only the paths they take cross from the process thread (`LISTING_BYTES`). Null where git could not say. */
export const untrackedIn = (cwd: string, repo: string | undefined) => async (globs: readonly string[]): Promise<readonly string[] | null> => {
  const aside = (await ownPaths(cwd)).map((name) => `--exclude=/${name}`);
  const left = await daemonGit(cwd, ['ls-files', '-z', '--others', '--full-name', ...aside, '--', ...globs.map(pathspecOf)], { raw: true, maxBuffer: LISTING_BYTES, keep: globs.map((g) => globOf(g).source).join('|') });
  if (!left.ok) return null;
  const paths = left.value.split('\0').filter((path) => path !== ''), yours = paths.length === 0 || repo === undefined ? [] : await includedAsYours(repo, cwd, paths);
  return paths.filter((path) => !yours.includes(path));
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
  const [fresh, cut, kept] = await Promise.all([listed(dir, ['ls-files', '-z', '--others', '--exclude-standard'], o.paths), listed(dir, ['ls-files', '-z'], o.paths), listed(dir, ['ls-tree', '-r', '-z', '--name-only', o.from], o.paths)]);
  if (!fresh.ok || !cut.ok || !kept.ok) return !fresh.ok ? fresh : !cut.ok ? cut : kept;
  const known = o.paths.filter((path) => !fresh.value.has(path) && (cut.value.has(path) || kept.value.has(path)));
  const cleaned = fresh.value.size === 0 ? ok('') : await daemonGit(dir, ['--literal-pathspecs', 'clean', '-f', '-q', '--', ...fresh.value]);
  if (!cleaned.ok || known.length === 0) return cleaned;
  return daemonGit(dir, ['--literal-pathspecs', 'restore', `--source=${o.from}`, '--worktree', '--', ...known]);
};

/** **`run` in a throwaway checkout, `cut`, with `paths` as the commit `from` has them**: laid there through git — a
 *  path `from` lacks is gone for the run — then run, then dropped. No checkout anyone works in is written, so however
 *  the run ends, the daemon dying in it too, none is left changed. Git's own words where it could not cut or lay the
 *  files, and then nothing ran. */
const pinnedRun = async <T>(cut: () => Promise<Result<Throwaway, string>>, o: { readonly from: string; readonly paths: readonly string[] }, run: (dir: string) => Promise<T>): Promise<Result<T, string>> => {
  const out = await cut();
  if (!out.ok) return out;
  try {
    const laid = await layFrom(out.value.dir, o);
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
  return { ...ran, pinned: paths, ...(ran.ok ? { warning: true as const, evidence: `warning: ${said}\n${ran.evidence}` } : { evidence: `${said}\n${ran.evidence}` }) };
};
/** A check red as the task left its own files: its own row, the files named first. Its command may run the very
 *  program the task changed, such as `bun src/cli.ts --version`, which only this run reads as the task wrote it. */
const leftRed = <C extends Row>(ran: C, paths: readonly string[]): C => ({ ...ran, evidence: `this task changed ${ran.name}'s own files (${named(paths)}), and as it left them the check failed\n${ran.evidence}` });

/** **A check whose own files a task changed, `paths`**: run first as the task left them, `asLeft`, and where that passed,
 *  again with those files as `from` has them, in the throwaway checkout `cut` makes of `ref` as `cwd` reads it. Red
 *  where either run is, so it never vouches for less than either did alone. Its row, or why it could not be run so —
 *  null where git did not say what the task changed. */
export const pinnedCheck = async <C extends Row>(o: { readonly name: string; readonly cwd: string; readonly ref: string; readonly from: string; readonly paths: readonly string[] | null; readonly cut: (sha: string) => Promise<Result<Throwaway, string>>; readonly asLeft: () => Promise<C> }, run: (dir: string) => Promise<C>): Promise<Pinned<C> | Unlaid | C> => {
  if (o.paths === null) return unlaid(o.name, 'git did not say what the task changed');
  const left = await o.asLeft();
  if (!left.ok) return leftRed(left, o.paths);
  const at = await daemonGit(o.cwd, ['rev-parse', '--verify', '--end-of-options', `${o.ref}^{commit}`]);
  const r = at.ok ? await pinnedRun(() => o.cut(at.value), { from: o.from, paths: o.paths }, run) : err(at.error.message);
  return r.ok ? pinnedRow(r.value, o.paths) : unlaid(o.name, r.error);
};

/** What a verdict's rows say of check files the task changed, as the merge line's note and the reviewer read it: '' for none. */
export const pinnedNote = (checks: readonly { readonly name: string; readonly pinned?: readonly string[] | undefined }[]): string => {
  const said = checks.flatMap((c) => (c.pinned === undefined || c.pinned.length === 0 ? [] : [`${c.name}: ${named(c.pinned)}`]));
  return said.length === 0 ? '' : `this task changed files its declared checks run, and they ran as it left them and as the base has them — ${said.join(' · ')}`;
};
