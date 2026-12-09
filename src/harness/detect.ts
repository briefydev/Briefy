// What briefy sees without being told (M11.3; row 41, 2026-10-01): the checks a repo's own markers ask for, read
// from git at a ref — never from the checkout, which is the worker's to write (`checks.ts`) — and named only where this
// machine can run them (`runnable.ts`). The owner's Python repo (calc.py, then test_calc.py; no pytest here) went
// "done" with nothing run: three manifest names were all this knew of Python, and not one of them is a test. So each
// ecosystem is read by its own markers, a command is named only where it is the one answer — a wrong guess fails a
// green task, and a repo that runs something else declares it — and a runner that is not here is said as the miss it
// is, never named as a check that cannot pass.
import { firstFrom } from '../core/ahead.js';
import { attempt } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';
import type { DeclaredCheck } from './checks.js';
import { isTestFile } from './hollow.js';
import { runnable, type Can, type Runner } from './runnable.js';

type Tree = { readonly names: ReadonlySet<string>; readonly read: (file: string) => Promise<string | null>; /** Every file under the root, for a marker that is not at it. */ readonly all?: () => Promise<readonly string[]> };

/** The repo as it was at `ref`: the names at its root, and any file's text — from git, never from the checkout.
 *  `cwd` is a task's checkout as often as the repo, so the git that reads it is the pinned one (§1.51): a gate read
 *  through a `.git` the worker pointed elsewhere is a gate the worker wrote. */
export const treeAt = async (cwd: string, ref: string): Promise<Tree> => {
  const listed = await daemonGit(cwd, ['ls-tree', '--name-only', ref], { raw: true });
  const names = new Set(listed.ok ? listed.value.split('\n').filter((n) => n !== '') : []);
  const read = async (file: string): Promise<string | null> => {
    const r = await daemonGit(cwd, ['show', `${ref}:${file}`], { raw: true });
    return r.ok ? r.value : null;
  };
  const all = async (): Promise<readonly string[]> => {
    const r = await daemonGit(cwd, ['ls-tree', '-r', '--name-only', ref], { raw: true });
    return r.ok ? r.value.split('\n').filter((n) => n !== '') : [];
  };
  return { names, read, all };
};

/** A check a marker asks for, before this machine is asked whether it can run it: `run` is built from how this
 *  machine runs `runner` (`python3 -m pytest`), and `why` names what asked, for the line said when it cannot. */
type Wanted = { readonly name: string; readonly runner: Runner; readonly why: string; readonly run: (via: string) => string };

/** A manifest's `scripts`, by name — `package.json`'s and `composer.json`'s alike; none where it does not read. */
const scriptsOf = (text: string | null): ReadonlyMap<string, unknown> => {
  const parsed = text === null ? null : attempt((): unknown => JSON.parse(text));
  const doc: unknown = parsed?.ok === true ? parsed.value : null;
  const scripts: unknown = typeof doc === 'object' && doc !== null ? Object.fromEntries(Object.entries(doc))['scripts'] : null;
  return new Map(typeof scripts === 'object' && scripts !== null ? Object.entries(scripts) : []);
};

type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** How each manager runs one of the repo's scripts, and one of its binaries — run against npm, pnpm 9, yarn 1 and bun
 *  on this machine (2026-10-01): `yarn exec tsc -b` dropped the `-b`, and `yarn tsc -b` kept it. */
const MANAGERS: Readonly<Record<Manager, { readonly script: string; readonly bin: string }>> = {
  npm: { script: 'npm run -s', bin: 'npx' },
  pnpm: { script: 'pnpm run', bin: 'pnpm exec' },
  yarn: { script: 'yarn run', bin: 'yarn' },
  bun: { script: 'bun run', bin: 'bun x' },
};
const LOCKS: readonly (readonly [string, Manager])[] = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']];

/** The manager one lockfile names; npm, as it always was, where none does or two managers' lockfiles disagree. */
const managerOf = (names: ReadonlySet<string>): { readonly manager: Manager; readonly lock: string } => {
  const found = LOCKS.filter(([file]) => names.has(file));
  const one = new Set(found.map(([, m]) => m)).size === 1 ? found[0] : undefined;
  return one === undefined ? { manager: 'npm', lock: '' } : { manager: one[1], lock: one[0] };
};

const NPM_SCRIPTS = ['test', 'lint', 'typecheck'] as const;

/** **The types, where only the build checks them** (proof run 7, 2026-09-26): a Vite app's `build` is `tsc -b && vite
 *  build` and it has no `typecheck` script, so nothing checked a type — two pages that each changed `Order` merged
 *  into a main with two type errors, every gate green. The build's own `tsc` step is the check: the repo's command,
 *  not a guess, and without the bundle after it. */
const TSC_HEAD = /^tsc(?:\s|$)/u;
/** The step before the build's first `&&`, read by hand: `tsc`, its flags, and no other operator in between. As one
 *  regex its `\s+`, `[^&|;]*` and `\s*` traded spaces with each other (the lint ratchet). */
const tscStep = (build: unknown): string | undefined => {
  if (typeof build !== 'string') return undefined;
  const at = build.indexOf('&&');
  const head = at < 0 ? '' : build.slice(0, at).trim();
  return TSC_HEAD.test(head) && !/[&|;]/u.test(head) ? head : undefined;
};

const fromPackage = async (t: Tree): Promise<readonly Wanted[]> => {
  const scripts = scriptsOf(await t.read('package.json'));
  const { manager, lock } = managerOf(t.names);
  const { script, bin } = MANAGERS[manager];
  const why = `package.json scripts${lock === '' ? '' : ` (${lock})`}`;
  const step = scripts.has('typecheck') ? undefined : tscStep(scripts.get('build'));
  return [
    ...NPM_SCRIPTS.filter((s) => scripts.has(s)).map((s) => ({ name: s, runner: manager, why, run: () => `${script} ${s}` })),
    ...(step === undefined ? [] : [{ name: 'typecheck', runner: manager, why, run: () => `${bin} ${step}` }]),
  ];
};

const PY_MANIFESTS = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'];
/** Pytest's own configuration where a repo keeps it: the file, and the section in it that is pytest's. */
const PY_CONFIG: readonly (readonly [string, string])[] = [['pyproject.toml', '[tool.pytest.ini_options]'], ['tox.ini', '[pytest]'], ['setup.cfg', '[tool:pytest]']];

const configured = async (t: Tree): Promise<string | undefined> => {
  for (const [file, section] of PY_CONFIG) if (t.names.has(file) && ((await t.read(file)) ?? '').includes(section)) return file;
  return undefined;
};

/** What says this repo's tests are pytest's, the surest first: a test file by the suite guard's own reading (`test_*.py`,
 *  `*_test.py`, `tests.py` — R7), pytest's config, a tests folder beside Python code; last a Python manifest alone,
 *  which pytest has always been run for here. Where pytest then collects nothing, it says so (exit 5, `verify.ts`). */
const pythonWhy = async (t: Tree): Promise<string | null> => {
  const names = [...t.names];
  const marked = names.find((n) => n.endsWith('.py') && isTestFile(n)) ?? ['pytest.ini', 'conftest.py'].find((n) => t.names.has(n)) ?? (await configured(t));
  if (marked !== undefined) return `tests found (${marked})`;
  const manifest = PY_MANIFESTS.find((n) => t.names.has(n));
  const folder = ['tests', 'test'].find((n) => t.names.has(n));
  if (folder !== undefined && (manifest !== undefined || names.some((n) => n.endsWith('.py')))) return `tests found (${folder}/)`;
  return manifest === undefined ? null : `Python tests (${manifest})`;
};

/** One ecosystem by the file at its root, where its own tool's test command is the one answer. `also`: what else must
 *  hold for that command to have anything to run. */
type Kit = { readonly marker: string; readonly name: string; readonly run: string; readonly runner: Runner; readonly what: string; readonly also?: (t: Tree) => Promise<boolean> };
const KITS: readonly Kit[] = [
  { marker: 'go.mod', name: 'go test', run: 'go test ./...', runner: 'go', what: 'Go' },
  { marker: 'Cargo.toml', name: 'cargo test', run: 'cargo test', runner: 'cargo', what: 'Rust' },
  { marker: 'mix.exs', name: 'mix test', run: 'mix test', runner: 'mix', what: 'Mix' },
  // With no test target `swift test` is an error ("no tests found", exit 1, measured): only a package with SwiftPM's folder.
  { marker: 'Package.swift', name: 'swift test', run: 'swift test', runner: 'swift', what: 'Swift', also: (t) => Promise.resolve(t.names.has('Tests')) },
  // The build's own step, named only where build.zig defines one.
  { marker: 'build.zig', name: 'zig build test', run: 'zig build test', runner: 'zig', what: 'Zig', also: async (t) => /\.step\(\s*"test"/u.test((await t.read('build.zig')) ?? '') },
];

const fromKits = async (t: Tree): Promise<readonly Wanted[]> => {
  const held = await Promise.all(KITS.map(async (k) => t.names.has(k.marker) && (await (k.also?.(t) ?? Promise.resolve(true)))));
  return KITS.filter((_, i) => held[i] === true).map((k) => ({ name: k.name, runner: k.runner, why: `${k.what} tests (${k.marker})`, run: () => k.run }));
};

const BUILDS = [
  { files: ['pom.xml'], tool: 'mvn', wrapper: 'mvnw', what: 'Maven' },
  { files: ['build.gradle', 'build.gradle.kts'], tool: 'gradle', wrapper: 'gradlew', what: 'Gradle' },
] as const;

/** Maven or Gradle — never both, which is no one command — through the wrapper the repo ships, which needs only java. */
const fromJava = (t: Tree): Wanted | null => {
  const found = BUILDS.flatMap((b) => b.files.filter((f) => t.names.has(f)).slice(0, 1).map((marker) => ({ ...b, marker })));
  const b = found.length === 1 ? found[0] : undefined;
  if (b === undefined) return null;
  const wrapped = t.names.has(b.wrapper);
  return { name: `${b.tool} test`, runner: wrapped ? 'java' : b.tool, why: `${b.what} tests (${wrapped ? b.wrapper : b.marker})`, run: () => (wrapped ? `./${b.wrapper} test` : `${b.tool} test`) };
};

/** One solution, or else one project, at the root: two is not one command. */
const fromDotnet = (t: Tree): Wanted | null => {
  const names = [...t.names];
  const solutions = names.filter((n) => n.endsWith('.sln'));
  const one = solutions.length > 0 ? solutions : names.filter((n) => /\.(?:cs|fs|vb)proj$/u.test(n));
  return one.length === 1 ? { name: 'dotnet test', runner: 'dotnet', why: `.NET tests (${one[0] ?? ''})`, run: () => 'dotnet test' } : null;
};

/** Bundler's own: RSpec where the specs are, else Rake's test task where the tests are. */
const fromRuby = (t: Tree): Wanted | null => {
  if (!t.names.has('Gemfile')) return null;
  const spec = ['.rspec', 'spec'].find((n) => t.names.has(n));
  if (spec !== undefined) return { name: 'rspec', runner: 'bundle', why: `RSpec specs (${spec})`, run: () => 'bundle exec rspec' };
  return t.names.has('Rakefile') && t.names.has('test') ? { name: 'rake test', runner: 'bundle', why: 'Rake tests (Rakefile)', run: () => 'bundle exec rake test' } : null;
};

/** The repo's own `composer test`, else PHPUnit where its config is. */
const fromPhp = async (t: Tree): Promise<Wanted | null> => {
  if (t.names.has('composer.json') && scriptsOf(await t.read('composer.json')).has('test')) return { name: 'composer test', runner: 'composer', why: 'composer tests (composer.json)', run: () => 'composer test' };
  const config = ['phpunit.xml', 'phpunit.xml.dist'].find((n) => t.names.has(n));
  return config === undefined ? null : { name: 'phpunit', runner: 'php', why: `PHPUnit tests (${config})`, run: () => 'vendor/bin/phpunit' };
};

/** Deno's default test files at the root: `{*_,*.,}test.{ts,tsx,mts,js,mjs,jsx}`. */
const DENO_TEST = /^(?:.*[._])?test\.(?:ts|tsx|mts|js|mjs|jsx)$/u;
const TASKS = /"tasks"\s*:\s*\{/gu;
const TEST_TASK = /"test"\s*:/gu;

/** Whether a Deno config's `tasks` names `test` before the brace that closes them, as `"tasks"\s*:\s*\{[^}]*"test"\s*:`
 *  reads it — read once (row 41): as that regex, a config of `"tasks": {` with no `}` was read on to its end from each. */
export const denoTests = (config: string): boolean => {
  const shut = firstFrom(config, '}');
  let test: RegExpExecArray | null | undefined;
  for (const tasks of config.matchAll(TASKS)) {
    const from = tasks.index + tasks[0].length;
    if (test === undefined || (test !== null && test.index < from)) {
      TEST_TASK.lastIndex = from;
      test = TEST_TASK.exec(config);
    }
    if (test !== null && (shut(from) < 0 || test.index < shut(from))) return true;
  }
  return false;
};

/** The `test` task the config declares — the repo's own command — else `deno test` only where it has a file to find. */
const fromDeno = async (t: Tree): Promise<Wanted | null> => {
  const config = ['deno.json', 'deno.jsonc'].find((n) => t.names.has(n));
  if (config === undefined) return null;
  const why = `Deno tests (${config})`;
  if (denoTests((await t.read(config)) ?? '')) return { name: 'deno task test', runner: 'deno', why, run: () => 'deno task test' };
  return [...t.names].some((n) => DENO_TEST.test(n)) ? { name: 'deno test', runner: 'deno', why, run: () => 'deno test' } : null;
};

const JS_TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const BUN_TEST = /from\s+['"]bun:test['"]|require\(\s*['"]bun:test['"]\s*\)/u;
const BUN_READS = 5;
/** **Bun's own tests, where no script names them** (the hand test, 2026-11-11): a fresh project with `x.test.ts` and no
 *  `package.json` had nothing detected, so nothing ran and its planned work could not be shown done. A test file that
 *  imports `bun:test` runs under `bun test` and nothing else — the one answer. A `test` script stays the repo's own word. */
const fromBun = async (t: Tree): Promise<Wanted | null> => {
  if (scriptsOf(await t.read('package.json')).has('test')) return null;
  const tests = ((await t.all?.()) ?? []).filter((n) => JS_TEST.test(n) && !n.includes('node_modules/')).slice(0, BUN_READS);
  for (const file of tests) if (BUN_TEST.test((await t.read(file)) ?? '')) return { name: 'bun test', runner: 'bun', why: `bun tests (${file})`, run: () => 'bun test' };
  return null;
};

/** A task runner's own target, named by the repo: make's `check` or `test`, a `test` recipe or task. Not a variable
 *  that happens to be called `test` (`test := …`). */
const TARGETS: readonly { readonly files: readonly string[]; readonly runner: Runner; readonly targets: readonly string[]; readonly line: (target: string) => RegExp }[] = [
  { files: ['Makefile'], runner: 'make', targets: ['check', 'test'], line: (target) => new RegExp(`^${target}:`, 'mu') },
  { files: ['justfile', 'Justfile', '.justfile'], runner: 'just', targets: ['test'], line: () => /^test\b[^:\n]*:(?!=)/mu },
  { files: ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml', 'taskfile.yaml'], runner: 'task', targets: ['test'], line: () => /^ {2}test:/mu },
];

const fromTargets = async (t: Tree): Promise<readonly Wanted[]> => {
  const found = await Promise.all(TARGETS.map(async (r) => {
    const file = r.files.find((f) => t.names.has(f));
    const text = file === undefined ? '' : ((await t.read(file)) ?? '');
    const target = r.targets.find((name) => r.line(name).test(text));
    return file === undefined || target === undefined ? [] : [{ name: `${r.runner} ${target}`, runner: r.runner, why: `${file} targets (${target})`, run: () => `${r.runner} ${target}` }];
  }));
  return found.flat();
};

const wantedIn = async (t: Tree): Promise<readonly Wanted[]> => {
  const [pkg, python, kits, php, deno, bun, targets] = await Promise.all([fromPackage(t), pythonWhy(t), fromKits(t), fromPhp(t), fromDeno(t), fromBun(t), fromTargets(t)]);
  const pytest: readonly Wanted[] = python === null ? [] : [{ name: 'pytest', runner: 'pytest', why: python, run: (via) => via }];
  return [...pkg, ...pytest, ...kits, ...[fromJava(t), fromDotnet(t), fromRuby(t), php, deno, bun].filter((w): w is Wanted => w !== null), ...targets];
};

/** The line a check that could not be named leaves instead: what asked for it, and what is missing here. */
const missed = (w: Wanted): string => `${w.why}, but ${w.runner} is not installed — nothing runs them`;

/** Each command once, whatever asked for it. */
const once = (checks: readonly DeclaredCheck[]): readonly DeclaredCheck[] => {
  const seen = new Set<string>();
  return checks.filter((c) => {
    if (seen.has(c.run)) return false;
    seen.add(c.run);
    return true;
  });
};

/** What the markers ask for: the checks this machine can run, and a line for each it cannot. */
type Detected = { readonly checks: readonly DeclaredCheck[]; readonly unrun: readonly string[] };

export const detect = async (t: Tree, can: Can = runnable): Promise<Detected> => {
  const wanted = await wantedIn(t);
  const vias = await Promise.all(wanted.map((w) => can(w.runner)));
  const named = wanted.flatMap((w, i) => {
    const via = vias[i] ?? null;
    return via === null ? [] : [{ name: w.name, run: w.run(via) }];
  });
  return { checks: once(named), unrun: [...new Set(wanted.filter((_, i) => (vias[i] ?? null) === null).map(missed))] };
};

/** What briefy can see without being told. Exported because `/checks` is asked "is the gate that judges my work
 *  the gate I think it is", and that cannot be answered by a list with one column: `declaredChecks` stops at the
 *  declaration and never reaches here, so a repo whose `.briefy.json` omits the test script briefy plainly sees
 *  had no way to be told so (pass 4 §2). Reading is all this does — nothing here writes. */
export const detectedIn = async (cwd: string, ref: string, can: Can = runnable): Promise<readonly DeclaredCheck[]> => (await detect(await treeAt(cwd, ref === '' ? 'HEAD' : ref), can)).checks;
