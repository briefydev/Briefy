// What a change needs checked, in seconds (`src/test-near.ts` says why): the merge gate's lint and tests, and a
// room's quiet check after a turn (`.briefy.json`).
//
//   bun scripts/near.mts test                   the nearest test files within a time budget, capped by BRIEFY_NEAR_MAX
//   bun scripts/near.mts test <test file…>      those test files, run the same way (the gate's red files again, alone)
//   bun scripts/near.mts related <changed file…>  the nearest test files to those, at most BRIEFY_NEAR_MAX (a wider pass)
//   bun scripts/near.mts select [--daemon-loop] <changed file…> picked tests and omitted count as JSON (`.briefy.json`)
//   bun scripts/near.mts lint                   eslint on the changed files
//   bun scripts/near.mts evals <e…>             those evals, when the change reaches what they draw (S105: `screens`)
//   bun scripts/near.mts policy                 the test rule on the whole repo: the CI evals' cap, reasons and headers
//   bun scripts/near.mts suite [--shard=i/n] [file…]  the whole suite, the browser lane after the rest, two at a time (`npm test`); one of n CI jobs with --shard
//   bun scripts/near.mts suspects <from> <to> <red test file…>   the merges in from..to whose change reaches them
//   bun scripts/near.mts culprits [--direct] <base> <red test file…> -- <name> <sha>…   the merge queue's entries whose change
//                                reaches them (--direct: only one that changed a test or a file it imports)
//
// The change is the checkout as it stands against where it left dev or main, whichever is nearer: committed, uncommitted
// and new files alike, as a room's check runs on a checkout mid-task. On a branch's own tip that is the commit's first
// parent — a merge commit's change is what it brought. BRIEFY_NEAR_BASE names another base.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { browserLane, culpritsOf, durationLogs, evalsReached, importersOf, JAIL_LOG, nearTests, reaching, suspects, testDurations } from '../src/test-near.js';
import { evalHeads, policyBreaks } from '../src/test-policy.js';
import { insideJail } from '../src/workers/jail-fixture.js';
import { checkLimitMs, declarationOf } from '../src/harness/checks.js';
import { SPEED } from '../src/core/limits.js';

// git's stderr kept: a base that is not here (`origin/dev` in a clone without it) is `tried`'s to shrug off, and its
// `fatal:` line was the last thing a check's evidence said.
const git = (...args: readonly string[]): string => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tried = (...args: readonly string[]): string => {
  try {
    return git(...args);
  } catch {
    return '';
  }
};
const lines = (text: string): readonly string[] => text.split('\n').filter((l) => l !== '');

/** The nearer fork, never dev's first (2026-10-27: dev stopped on 10-20, 1272 commits behind main, and every check
 *  counted 1285 files as changed and ran 14 tests of them, nearly at random). */
const base = (): string => {
  const named = process.env['BRIEFY_NEAR_BASE'] ?? '';
  if (named !== '') return named;
  const head = git('rev-parse', 'HEAD');
  const forks = ['origin/dev', 'origin/main'].map((r) => tried('merge-base', 'HEAD', r)).filter((b) => b !== '');
  const since = (fork: string): number => Number(tried('rev-list', '--count', `${fork}..HEAD`) || Infinity);
  const fork = forks.reduce((a, b) => (since(b) < since(a) ? b : a), forks[0] ?? '');
  return fork !== '' && fork !== head ? fork : tried('rev-parse', 'HEAD^1') || head;
};

const changedSince = (from: string): readonly string[] => [...new Set([...lines(git('diff', '--name-only', from)), ...lines(git('ls-files', '--others', '--exclude-standard'))])];
const tracked = (): readonly string[] => [...lines(git('ls-files', 'src', 'scripts', 'extension')), ...lines(git('ls-files', '--others', '--exclude-standard', 'src', 'scripts', 'extension'))];
const graphHere = () => {
  const files = tracked().filter((f) => existsSync(f));
  const known = new Set(files);
  return { graph: importersOf(files, (f) => readFileSync(f, 'utf8')), known: (f: string) => known.has(f) };
};

const run = (file: string, args: readonly string[]): never => {
  const r = spawnSync(file, args, { stdio: 'inherit' });
  process.exit(r.status ?? 1);
};

// **The config loaded in place** (S100, task #329): vite's default loader bundles `vitest.config.ts` into
// `node_modules/.vite-temp` first, a write the shell's read-only look refuses with EPERM before a test runs — and the
// EPERM line made the look a run-as-you card. The runner loader writes nothing (5 of 5 green with `.vite-temp` read-only).
const VITEST = ['--bun', 'node_modules/vitest/vitest.mjs', 'run', '--configLoader', 'runner'];

type Report = {
  readonly numPassedTests: number;
  readonly numFailedTests: number;
  readonly testResults: readonly { readonly name: string; readonly assertionResults: readonly { readonly status: string; readonly location?: { readonly line: number } }[] }[];
};
const callsInsideJail = (n: ts.Node): boolean =>
  (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'insideJail') || (ts.forEachChild(n, callsInsideJail) ?? false);
/** The lines of each call a test file makes through a mark of a test that needs the machine itself
 *  (`src/workers/jail-fixture.ts`): `onHost`, a `skipIf`/`runIf` whose condition calls `insideJail()` —
 *  `describe.skipIf(insideJail())`, `it.runIf(darwin && !insideJail())` — or a name bound to either
 *  (`const hostOnly = describe.skipIf(insideJail())`). Read from the syntax, not the text: a test is in one when it
 *  was declared inside that call, whatever its title or its describe's says, escapes and all. */
const hostCalls = (path: string): readonly (readonly [number, number])[] => {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const nodes: ts.Node[] = [];
  const walk = (n: ts.Node): void => {
    nodes.push(n);
    ts.forEachChild(n, walk);
  };
  walk(source);
  const names = new Set(['onHost']);
  const marks = (e: ts.Expression): boolean =>
    (ts.isIdentifier(e) && names.has(e.text)) ||
    (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ['skipIf', 'runIf'].includes(e.expression.name.text) && e.arguments.some(callsInsideJail)) ||
    ((ts.isPropertyAccessExpression(e) || ts.isCallExpression(e)) && marks(e.expression));
  // A name bound to a mark is one too, and so is a name bound to that.
  const bind = (): void => {
    const before = names.size;
    for (const n of nodes) if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined && marks(n.initializer)) names.add(n.name.text);
    if (names.size > before) bind();
  };
  bind();
  const line = (at: number): number => source.getLineAndCharacterOfPosition(at).line + 1;
  return nodes.filter((n) => ts.isCallExpression(n) && marks(n.expression)).map((n) => [line(n.getStart(source)), line(n.getEnd())] as const);
};
const hostOnlyIn = (file: Report['testResults'][number]): number => {
  const skipped = file.assertionResults.filter((t) => t.status === 'skipped');
  if (skipped.length === 0) return 0;
  const calls = hostCalls(file.name);
  return skipped.filter((t) => calls.some(([from, to]) => (t.location?.line ?? 0) >= from && (t.location?.line ?? 0) <= to)).length;
};
/** What a jailed run left out: its host-only tests skip there, and are neither run nor counted as run. */
const leftOut = (report: string): string => {
  if (!existsSync(report)) return 'near: no test report, so no count of the host-only tests the jail skipped';
  const r = JSON.parse(readFileSync(report, 'utf8')) as Report;
  const skipped = r.testResults.reduce((n, f) => n + hostOnlyIn(f), 0);
  return `near: ${String(r.numPassedTests + r.numFailedTests)} tests ran; ${String(skipped)} host-only tests (onHost, runIf(!insideJail())) skipped inside the jail and not counted: the full run on the host has them`;
};

/** Those test files run; inside a jail, said with the host-only tests it skipped. Its report goes under /tmp, the one
 *  place the read-only look writes. */
/** Workers the browser lane runs on, after the rest: two Chromes at a time, never ten. */
const LANE_WORKERS = 2;

/** **The whole suite: every file but the browser lane's, then the lane's, two at a time** (`test-near.ts browserLane`).
 *  Given files of its own it runs those in one pass, as `npm test <file>` always did. A red in either pass is the suite's,
 *  and both passes run whatever the first said, so a full run names every red file. */
// `--shard=<i>/<n>`: one of n CI jobs side by side (`ci.yml tests`; a private repo's runner has 2 CPUs, so vitest runs
// one file at a time and the whole suite met the job's 40-min cap, 2026-11-07). vitest's own `--shard` cuts each pass
// the same way, and a cut holding no browser-lane file passes.
const SHARD = /^--shard=\d+\/\d+$/u;
const suite = (args: readonly string[]): never => {
  const shard = args.filter((a) => SHARD.test(a));
  const files = args.filter((a) => !SHARD.test(a));
  if (files.length > 0) return run('bun', [...VITEST, ...shard, ...files]);
  const lane = browserLane(tracked().filter((f) => existsSync(f)), (f) => readFileSync(f, 'utf8'));
  const rest = spawnSync('bun', [...VITEST, ...shard, ...lane.flatMap((f) => ['--exclude', f])], { stdio: 'inherit' });
  if (lane.length === 0) process.exit(rest.status ?? 1);
  const cut = shard.length === 0 ? [] : [...shard, '--passWithNoTests'];
  const browser = spawnSync('bun', [...VITEST, ...cut, `--maxWorkers=${String(LANE_WORKERS)}`, ...lane], { stdio: 'inherit' });
  process.exit(rest.status === 0 ? (browser.status ?? 1) : (rest.status ?? 1));
};

const tests = (files: readonly string[]): never => {
  if (!insideJail()) return run('bun', [...VITEST, ...files]);
  const dir = mkdtempSync('/tmp/briefy-near.');
  const report = join(dir, 'report.json');
  const r = spawnSync('bun', [...VITEST, '--reporter=default', '--reporter=json', `--outputFile.json=${report}`, '--includeTaskLocation', ...files], { stdio: 'inherit' });
  console.log(leftOut(report));
  rmSync(dir, { recursive: true, force: true });
  process.exit(r.status ?? 1);
};

/** Each file's newest timing across the logs `pattern` names; none where there are none to read. */
const newest = (pattern: RegExp): ReadonlyMap<string, number> => {
  const dir = durationLogs();
  try {
    const logs = readdirSync(dir).filter((f) => pattern.test(f)).map((f) => {
      const path = join(dir, f);
      return { path, modified: statSync(path).mtimeMs };
    });
    logs.sort((a, b) => b.modified - a.modified);
    const durations = new Map<string, number>();
    for (const log of logs) {
      for (const [file, ms] of testDurations(readFileSync(log.path, 'utf8'))) {
        durations.set(file, durations.get(file) ?? ms);
      }
    }
    return durations;
  } catch {
    return new Map();
  }
};

/** Each file's newest timing on the host, across primary full-run logs (evals and reruns excluded), and in a task's
 *  jail (`keepDurations`). Neither kept: estimates. */
const measured = (): { readonly host: ReadonlyMap<string, number>; readonly jail: ReadonlyMap<string, number> } => ({ host: newest(/^full-[\da-f]+\.log$/u), jail: newest(JAIL_LOG) });

// Full-run host timings omit collection and imports, and a worker's jail costs more (S261: 49 s in the jail for a file the
// host ran in seconds): a file's jail timing comes first, else its host one at the jail's ratio (`nearTests`). Keep the
// existing per-file estimate as a floor even for measured files; reserve a fifth of the declared limit for startup.
const ESTIMATE_MS = 16_666;
// The tests are one part of a task check, which the speed plan gives 3 min in all (`SPEED`): they get two thirds, the
// rest is their steady re-runs and the other checks. Four fifths of the 5-minute cap alone let them outrun the whole run:
// 14 files, e171's click test 162 s of them, in a 7.3-minute check (#2465, 2026-10-28).
const TASK_TESTS_MS = (SPEED.checksMinutes * 60_000 * 2) / 3;

/** Task checks put the scanning tests first: the synchronous-call ratchet when a changed product .ts file reaches the
 *  daemon, and the test rule (onHost, onSocket) when a test file changed. Their file scans have no import edge to the
 *  files they read, so ordinary related-test selection cannot find them. */
export const taskTests = (...[changed, graph, known, budget]: Parameters<typeof nearTests>): ReturnType<typeof nearTests> => {
  const sources = changed.filter((f) => f.startsWith('src/') && f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const [daemon, rule] = ['src/daemon-loop.test.ts', 'src/test-policy.test.ts'];
  const watched = known(daemon) && reaching(sources, graph, ['src/daemon.ts']).length > 0;
  const ruled = known(rule) && changed.some((f) => /\.test\.tsx?$/u.test(f));
  return nearTests([...(watched ? [daemon] : []), ...(ruled ? [rule] : []), ...changed], graph, known, budget);
};

/** The nearest tests within the time budget and BRIEFY_NEAR_MAX, with the existing coverage message. */
const nearest = (changed: readonly string[], daemonLoop = true): { readonly picked: readonly string[]; readonly left: number; readonly leftOut: readonly string[]; readonly said: string } => {
  const { graph, known } = graphHere();
  const max = Number(process.env['BRIEFY_NEAR_MAX'] ?? 'Infinity');
  const declaration = existsSync('.briefy.json') ? declarationOf(readFileSync('.briefy.json', 'utf8')) : null;
  const check = declaration?.checks.find((c) => c.name === 'test');
  // BRIEFY_NEAR_MS: a pull request's quick check on CI (`ci.yml near`) has a budget of its own, wider than a task's.
  const ms = Number(process.env['BRIEFY_NEAR_MS'] ?? '') || Math.min(checkLimitMs(check ?? {}) * 0.8, TASK_TESTS_MS);
  const { host, jail } = measured();
  const choose = daemonLoop ? taskTests : nearTests;
  const { picked, left, leftOut } = choose(changed, graph, known, { max, ms, durations: host, jail, estimate: ESTIMATE_MS, floor: ESTIMATE_MS });
  const rest = left > 0 ? ` (${String(left)} more reach it: the full run has them)` : '';
  return { picked, left, leftOut, said: `near: ${String(picked.length)} test files for ${String(changed.length)} changed files${rest}` };
};

const test = (): never => {
  const { picked, said } = nearest(changedSince(base()));
  console.log(said);
  if (picked.length === 0) process.exit(0);
  return tests(picked);
};

/** **A check's wider pass** (S75, `.briefy.json`): the nearest tests to the files it was handed, to the same budget —
 *  `vitest related` followed every import, and one change to `checks.ts` reached 579 test files. Where none reaches
 *  them, vitest alone is handed the files as filters, so every line says in its own words that no test file was found:
 *  the verifier reads that as a pass that ran nothing (`nothing-ran.ts`), never as one that held. */
const related = (changed: readonly string[]): never => {
  const { picked, said } = nearest(changed);
  if (picked.length === 0) return run('bun', [...VITEST, ...changed]);
  console.log(said);
  return tests(picked);
};

/** **What `related` would run, said and not run** (`.briefy.json` `select`): the nearest tests and how many reachable
 *  tests the budget omitted. The verifier reports `left`; the merge queue's full run covers those files. */
const selected = (changed: readonly string[], daemonLoop: boolean): never => {
  const { picked, left, leftOut } = nearest(changed, daemonLoop);
  console.log(JSON.stringify({ picked, left, leftOut }));
  process.exit(0);
};

const LINTED = /\.(?:ts|tsx|mts|mjs|js)$/u;
const lint = (): never => {
  const files = changedSince(base()).filter((f) => LINTED.test(f) && existsSync(f));
  console.log(`near: lint ${String(files.length)} changed files`);
  if (files.length === 0) process.exit(0);
  return run('node', ['--max-old-space-size=4096', 'node_modules/eslint/bin/eslint.js', '--no-warn-ignored', ...files]);
};

/** Those evals, run only when a changed file reaches what they draw from (`evalsReached` says what that is). */
const evals = (names: readonly string[]): never => {
  const changed = changedSince(base());
  const reached = evalsReached(changed, graphHere().graph, names);
  if (reached.length === 0) {
    console.log(`near: evals ${names.join(' ')} — none of ${String(changed.length)} changed files reaches what they draw; not run`);
    process.exit(0);
  }
  console.log(`near: evals ${names.join(' ')} — ${String(reached.length)} of ${String(changed.length)} changed files reach what they draw (${reached.slice(0, 3).join(', ')}${reached.length > 3 ? ', …' : ''})`);
  // Each eval's home is one `evals.sh` makes and removes: a caller's BRIEFY_HOME would be kept, and never the owner's.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'BRIEFY_HOME'));
  // Its stderr into its stdout, in order: a check's evidence is stdout then stderr, and evals.sh's notice on stderr
  // would push each eval's last words — the screen and row that moved — out of the last 600 characters.
  const r = spawnSync(join(import.meta.dirname, 'evals.sh'), [...names], { stdio: ['inherit', 'inherit', 1], env });
  process.exit(r.status ?? 1);
};

/** A red round's entries whose own change — from where it left `base` — reaches a red test file (`gate.sh batch`). */
const culprits = (base: string, red: readonly string[], entries: readonly string[], most?: number): never => {
  const pairs = entries.flatMap((name, i) => (i % 2 === 0 ? [{ id: name, changed: lines(tried('diff', '--name-only', `${base}...${entries[i + 1] ?? ''}`)) }] : []));
  for (const id of culpritsOf(pairs, red, graphHere().graph, most)) console.log(id);
  process.exit(0);
};

const suspected = (from: string, to: string, red: readonly string[]): never => {
  const merges = lines(git('rev-list', '--first-parent', `${from}..${to}`)).map((id) => ({ id, changed: lines(tried('diff', '--name-only', `${id}^1`, id)) }));
  const { graph, known } = graphHere();
  for (const id of suspects(merges, red, graph, known)) console.log(git('log', '-1', '--format=%h %s', id));
  process.exit(0);
};

/** The test rule (`src/test-policy.ts`) on the whole repo, not the change: every set CI runs, every eval's header. */
const policy = (): never => {
  const broken = policyBreaks(readFileSync('scripts/evals.sh', 'utf8'), readFileSync('.github/workflows/ci.yml', 'utf8'), evalHeads('src/evals'));
  for (const b of broken) console.log(`policy: ${b}`);
  console.log(`near: policy ${broken.length === 0 ? 'kept' : `broken ${String(broken.length)} ways`}`);
  process.exit(broken.length === 0 ? 0 : 1);
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [verb = '', ...rest] = process.argv.slice(2);
  if (verb === 'test' && rest.length > 0) tests(rest);
  if (verb === 'test') test();
  if (verb === 'related' && rest.length > 0) related(rest);
  if (verb === 'select' && rest.length > 0) {
    const daemonLoop = rest[0] === '--daemon-loop';
    const changed = daemonLoop ? rest.slice(1) : rest;
    if (changed.length > 0) selected(changed, daemonLoop);
  }
  if (verb === 'lint') lint();
  if (verb === 'evals' && rest.length > 0) evals(rest);
  if (verb === 'suspects' && rest.length >= 3) suspected(rest[0] ?? '', rest[1] ?? '', rest.slice(2));
  if (verb === 'culprits' && rest.includes('--')) {
    const [base = '', ...red] = rest.slice(rest[0] === '--direct' ? 1 : 0, rest.indexOf('--'));
    culprits(base, red, rest.slice(rest.indexOf('--') + 1), rest[0] === '--direct' ? 1 : undefined);
  }
  if (verb === 'policy') policy();
  if (verb === 'suite') suite(rest);
  console.error('usage: bun scripts/near.mts test [<test file…>] | related <changed file…> | select [--daemon-loop] <changed file…> | lint | evals <e…> | policy | suite [--shard=i/n] [file…] | suspects <from> <to> <red test file…> | culprits [--direct] <base> <red test file…> -- <name> <sha>…');
  process.exit(2);
}
