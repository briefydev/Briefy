// **A declared check's own files**: the scripts, config and specs that make the check what the project approved —
// the `own` globs `.briefy.json` lists, the files its command runs (its program where the shell reads it as a file, or
// the file a runtime is given), and for a package script it runs, the files its definition runs the same way and the
// manifest where the work changed that definition. A check whose own files a task changed runs with them as the landing
// branch has them, in a throwaway checkout, so a worker cannot pass it by rewriting the check or weakening a spec, and
// the change itself is named on the verdict, on the merge line and to the reviewer.
import { posix } from 'node:path';
import { attempt, err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { daemonGit } from './daemon-git.js';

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

/** Programs whose first operand is the file they run, after the verb listed where one stands first, as each says of
 *  itself: `node [options] [script.js]`, `bash [option] script-file` (and `sh`), `python3 [option] [file]`, `bun run
 *  <file or script>` or `bun <file>`, `deno run <file>`. Read only with no flag before it: a flag can make the operand
 *  something else, such as the tests `node --test` reads or the code `sh -c` runs. */
const RUNTIMES: ReadonlyMap<string, readonly string[]> = new Map([['node', []], ['sh', []], ['bash', []], ['python3', []], ['bun', ['run']], ['deno', ['run']]]);

/** A command line's simple commands, each as its words: the shell ends one at each of its control operators. */
const commandsOf = (line: string): readonly (readonly string[])[] => line.split(/&&|\|\||[;|&]/u).map((command) => command.trim().split(/\s+/u).filter((word) => word !== ''));

/** The first word at or after `from` that is no flag, or -1. */
const wordAfter = (words: readonly string[], from: number): number => words.findIndex((word, at) => at >= from && !word.startsWith('-'));

/** The repo path a simple command runs as a file: its program where the shell reads it as one — a `/` in it, never a
 *  name looked up on PATH — or the file a runtime is given to run. None for anything else: a name, an assignment, a
 *  quote, or what a program only reads, such as the sources a linter is given. */
const fileRun = (words: readonly string[]): readonly string[] => {
  const program = words[0] ?? '', verbs = RUNTIMES.get(program);
  if (verbs === undefined) return program.includes('/') ? pathOf(program) : [];
  const after = words.slice(1), operand = (verbs.includes(after[0] ?? '') ? after.slice(1) : after)[0] ?? '';
  return operand.startsWith('-') ? [] : pathOf(operand);
};
/** The repo paths a command line runs as files, one for each of its simple commands at most. */
const filesRun = (line: string): readonly string[] => commandsOf(line).flatMap(fileRun);

/** What a check's own files are read from: its `own` globs and its command lines. */
type Made = { readonly own?: readonly string[] | undefined; readonly run: string; readonly full?: string | undefined; readonly scoped?: string | undefined; readonly wider?: string | undefined; readonly select?: string | undefined };
const withOwn = (c: Made, more: readonly string[]): Made => ({ ...c, own: [...(c.own ?? []), ...more] });
const linesOf = (c: Made): readonly string[] => [c.run, c.full, c.scoped, c.wider, c.select].flatMap((line) => (line === undefined ? [] : [line]));

/** A check's own files, as globs: its `own`, and the files its command lines run (`filesRun`) — `scripts/tsc.sh
 *  --noEmit` owns `scripts/tsc.sh` though `own` does not list it. */
const ownGlobs = (c: Made): readonly string[] => [...(c.own ?? []), ...linesOf(c).flatMap(filesRun)];

/** How npm and bun run a package script (`npm run --help`, `npm test --help`, `bun --help`, `bun run --help`): the
 *  commands after which its name comes, those that run one script of their own name, `bare` where any other word in
 *  that place names a script (`bun lint`), and the flags after which every name that follows is run. Flags may stand
 *  before either. */
type Runner = { readonly run: readonly string[]; readonly alone: ReadonlyMap<string, string>; readonly bare: boolean; readonly many: readonly string[] };
const RUNNERS: ReadonlyMap<string, Runner> = new Map([
  ['npm', { run: ['run', 'run-script', 'rum', 'urn'], alone: new Map([['test', 'test'], ['tst', 'test'], ['t', 'test']]), bare: false, many: [] }],
  ['bun', { run: ['run'], alone: new Map<string, string>(), bare: true, many: ['--parallel', '--sequential'] }],
]);
const MANIFEST = 'package.json';
/** The most of a manifest read: past it, the manifest is the check's own whole, as one whose scripts cannot be read. */
const MANIFEST_BYTES = 1_048_576;

/** The scripts a simple command runs where its word at `at` is a runner: the one named after a run command, or every
 *  one after a flag that runs several; the one a command or, where bare names run, a word in its place stands for. */
const namesAt = (words: readonly string[], at: number): readonly string[] => {
  const runner = RUNNERS.get(words[at] ?? ''), verb = wordAfter(words, at + 1), word = words[verb];
  if (runner === undefined || word === undefined) return [];
  const alone = runner.bare ? word : runner.alone.get(word);
  if (!runner.run.includes(word)) return alone === undefined ? [] : [alone];
  const after = words.slice(verb + 1), names = after.filter((name) => !name.startsWith('-'));
  return after.some((flag) => runner.many.includes(flag)) ? names : names.slice(0, 1);
};
/** The package scripts a line runs by name: `npm run -s lint` runs `lint`, `npm test` runs `test`, `bun lint` `lint`. */
const scriptsNamed = (line: string): readonly string[] => commandsOf(line).flatMap((words) => words.flatMap((_, at) => namesAt(words, at)));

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

/** `ownChangedAt` for each of `checks`, one after another, git asked what changed once at most. */
export const ownChangedEach = async <C extends Made>(checks: readonly C[], at: ScriptsAt, touched: () => Promise<readonly string[] | null>): Promise<ReadonlyMap<C, readonly string[] | null>> => {
  let asked: Promise<readonly string[] | null> | undefined;
  const owned = new Map<C, readonly string[] | null>();
  for (const c of checks) owned.set(c, await ownChangedAt(c, at, () => (asked ??= touched())));
  return owned;
};

/** The most paths of one check its words name; the rest are counted, and the verdict's row keeps every one. */
const NAMED = 5;
const named = (paths: readonly string[]): string => `${paths.slice(0, NAMED).join(', ')}${paths.length > NAMED ? ` and ${String(paths.length - NAMED)} more` : ''}`;

/** A checkout made for one run and removed after (`harness/throwaway.ts checkoutAt`). */
export type Throwaway = { readonly dir: string; readonly drop: () => Promise<void> };

/** `paths` in the throwaway `dir` as `from` has them: each one git tracks there restored, and gone where `from` lacks it;
 *  one it does not track is new on top of what was cut, which `from` lacks too (`from` is what was cut, or what it was
 *  forked from), so it is removed. A file's name is never read as a pathspec pattern. */
const layFrom = async (dir: string, o: { readonly from: string; readonly paths: readonly string[] }): Promise<Result<unknown, Error>> => {
  const listed = await daemonGit(dir, ['--literal-pathspecs', 'ls-files', '-z', '--others', '--exclude-standard', '--', ...o.paths], { raw: true });
  if (!listed.ok) return listed;
  const fresh = new Set(listed.value.split('\0').filter((path) => path !== '')), known = o.paths.filter((path) => !fresh.has(path));
  const cleaned = fresh.size === 0 ? ok('') : await daemonGit(dir, ['--literal-pathspecs', 'clean', '-f', '-q', '--', ...fresh]);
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

/** **A check's row once it ran with its own files pinned**: the files named first. Its pass is a note, never proof of
 *  the tree as committed: it vouches for the check the project approved, and the change the task made to it is for a
 *  person to read. A red stays red. */
const pinnedRow = <C extends Row>(ran: C, paths: readonly string[]): Pinned<C> => {
  const said = `this task changed ${ran.name}'s own files (${named(paths)}), so it ran whole with them as the base has them`;
  return { ...ran, pinned: paths, ...(ran.ok ? { warning: true as const, evidence: `warning: ${said}\n${ran.evidence}` } : { evidence: `${said}\n${ran.evidence}` }) };
};

/** **A check run with the own files a task changed, `paths`, as `from` has them**, in the throwaway checkout `cut`
 *  makes of `ref` as `cwd` reads it: its row, or why it could not be run so — null where git did not say what the task
 *  changed. */
export const pinnedCheck = async <C extends Row>(o: { readonly name: string; readonly cwd: string; readonly ref: string; readonly from: string; readonly paths: readonly string[] | null; readonly cut: (sha: string) => Promise<Result<Throwaway, string>> }, run: (dir: string) => Promise<C>): Promise<Pinned<C> | Unlaid> => {
  if (o.paths === null) return unlaid(o.name, 'git did not say what the task changed');
  const at = await daemonGit(o.cwd, ['rev-parse', '--verify', '--end-of-options', `${o.ref}^{commit}`]);
  const r = at.ok ? await pinnedRun(() => o.cut(at.value), { from: o.from, paths: o.paths }, run) : err(at.error.message);
  return r.ok ? pinnedRow(r.value, o.paths) : unlaid(o.name, r.error);
};

/** What a verdict's rows say of check files the task changed, as the merge line's note and the reviewer read it: '' for none. */
export const pinnedNote = (checks: readonly { readonly name: string; readonly pinned?: readonly string[] | undefined }[]): string => {
  const said = checks.flatMap((c) => (c.pinned === undefined || c.pinned.length === 0 ? [] : [`${c.name}: ${named(c.pinned)}`]));
  return said.length === 0 ? '' : `this task changed files its declared checks run, and they ran as the base has them — ${said.join(' · ')}`;
};
