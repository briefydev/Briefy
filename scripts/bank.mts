// The varied bank (owner, 2026-12-05): Briefy against the plain CLI on twelve small tasks of different shapes — empty
// folders, small repos, a folder that is not a repo, Node, Python, Go, a page, docs, a bug, a refactor, three asks in
// one line, a vague line, data files under test/, a `make check` project — instead of one person's walks.
// Each task is a folder in scripts/bank/<id>/: `task.json` (the line as a person types it, and `git`: `repo` makes
// the start a git repo on `main`, `none` leaves it a plain folder), `start/` (absent: the folder starts empty), and
// `check.sh <work> <start>`, the hidden acceptance check, exit 0 or 1. Neither side is shown the check: it runs after,
// from here, on the folder the side left.
//
// Both sides are driven the way the 4 December race drove them (E162's arms): Briefy through its real runner door,
// full-auto, review on, in a private BRIEFY_HOME (`src/evals/e162/arm-briefy.ts`); the plain CLI headless on the same
// line and model (`src/evals/e162/arm-cli.ts cliSession`), but in the copied folder itself, so a folder that is not a
// repo stays one. Per task the two run side by side, each in a fresh copy of the start.
//
// Scored per side: finished (the side's own word), hidden check on the folder as left (landed) and, for Briefy, at
// the commit its work ended on; review verdict and merge (Briefy's store); questions asked; Briefy's own stops
// (task.failed and task.paused events); stalled (not finished and nobody was asked); tokens; wall seconds.
//
//   bun scripts/bank.mts --dry [--only a,b]   build every folder, print what would run, prove each hidden check fails
//                                              on its unchanged start; no model call
//   BANK_MODEL=<model id> bun scripts/bank.mts [--only a,b] [--sides briefy] [--effort medium] [--minutes 30] [--out dir]
//                                              the real bank: PAID, run only on the owner's named word
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const BANK = join(dirname(fileURLToPath(import.meta.url)), 'bank');
const SIDES = ['briefy', 'cli'] as const;
type Side = (typeof SIDES)[number];
type Task = { readonly id: string; readonly what: string; readonly git: 'repo' | 'none'; readonly prompt: string; readonly start: string; readonly check: string };

const CHECK_MS = 300_000;
const MINUTE_MS = 60_000;
const TAIL = 600;

const tasks = (only: readonly string[]): readonly Task[] => readdirSync(BANK, { withFileTypes: true })
  .filter((d) => d.isDirectory() && (only.length === 0 || only.includes(d.name)))
  .map((d) => {
    const raw = JSON.parse(readFileSync(join(BANK, d.name, 'task.json'), 'utf8')) as { what: string; git: string; prompt: string };
    if (raw.git !== 'repo' && raw.git !== 'none') throw new Error(`${d.name}: git must be repo or none`);
    return { id: d.name, what: raw.what, git: raw.git, prompt: raw.prompt, start: join(BANK, d.name, 'start'), check: join(BANK, d.name, 'check.sh') };
  });

const git = (cwd: string, args: readonly string[]): void => {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.email=bank@local', '-c', 'user.name=bank', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${r.stderr}`);
};

/** A fresh copy of the start: its files (none for an empty start), a repo on `main` with one commit where it is one. */
const build = (t: Task, dir: string): void => {
  mkdirSync(dir, { recursive: true });
  if (existsSync(t.start)) cpSync(t.start, dir, { recursive: true });
  if (t.git === 'none') return;
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'start']);
};

const filesIn = (dir: string): readonly string[] =>
  (readdirSync(dir, { recursive: true, encoding: 'utf8' })).filter((p) => !p.startsWith('.git')).sort();

/** The hidden check on a folder: exit 0 passes. What it said is kept, its tail only. */
const check = (t: Task, work: string): { readonly pass: boolean; readonly said: string } => {
  const r = spawnSync('sh', [t.check, work, t.start], { encoding: 'utf8', timeout: CHECK_MS });
  return { pass: r.status === 0, said: `${r.stdout}${r.stderr}`.trim().slice(-TAIL) };
};

/** The hidden check at a commit of a repo, in a throwaway worktree: where Briefy's work ended when it did not land. */
const checkAt = (t: Task, repo: string, at: string): { readonly pass: boolean; readonly said: string } | null => {
  const dir = mkdtempSync(join(tmpdir(), 'bank-at-'));
  rmSync(dir, { recursive: true });
  try {
    git(repo, ['worktree', 'add', '-q', '--detach', dir, at]);
  } catch {
    return null;
  }
  try {
    return check(t, dir);
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: repo });
    rmSync(dir, { recursive: true, force: true });
  }
};

// ---- one side of one task, in its own process (its own BRIEFY_HOME, read once when Briefy's modules load) ----

type Said = {
  readonly done: boolean; readonly tokens: number | null; readonly seconds: number; readonly questions: number; readonly error: string;
  readonly branch: string | null; readonly review: string | null; readonly merged: number | null; readonly stops: number | null; readonly models: readonly string[];
};

const STOP_TYPES = ['task.failed', 'task.paused', 'task.merged'];

const cliSide = async (t: Task, dir: string): Promise<Said> => {
  const started = performance.now();
  const { cliSession } = await import('../src/evals/e162/arm-cli.js');
  const { RIVAL_BRIEFY_HOME, RIVAL_MODEL, RIVAL_MS } = await import('../src/evals/e162/arms.js');
  const { benchModes } = await import('../src/evals/e162/briefy-settings.js');
  const { effort } = benchModes();
  const said = await cliSession({ cwd: dir, line: t.prompt, model: RIVAL_MODEL, timeoutMs: RIVAL_MS, home: RIVAL_BRIEFY_HOME, observe: true, permissionMode: 'auto', ...(effort === undefined ? {} : { effort }) });
  const seconds = Math.round((performance.now() - started) / 1000);
  return { done: said.done, tokens: said.tokens, seconds, questions: said.touches, error: said.error, branch: null, review: null, merged: null, stops: null, models: said.models };
};

/** Briefy's own stop and merge events. The home is this run's alone, so every event in its store is this task's. */
const storeCounts = async (): Promise<{ readonly merged: number | null; readonly stops: number | null }> => {
  const { openStore } = await import('../src/memory/store.js');
  const { paths } = await import('../src/core/paths.js');
  const store = openStore(paths.db, undefined, { reading: true });
  if (!store.ok) return { merged: null, stops: null };
  const seen = store.value.recent(STOP_TYPES, 10_000);
  store.value.close();
  if (!seen.ok) return { merged: null, stops: null };
  const count = (types: readonly string[]): number => seen.value.filter((e) => types.includes(e.type)).length;
  return { merged: count(['task.merged']), stops: count(['task.failed', 'task.paused']) };
};

const briefySide = async (t: Task, dir: string): Promise<Said> => {
  const { arm } = await import('../src/evals/e162/arm-briefy.js');
  const { finalReview } = await import('../src/evals/e162/outcomes.js');
  const out = await arm.run({ repo: dir, id: t.id, line: t.prompt });
  const tokens = out.tokens ?? out.knownTokens ?? null;
  return {
    done: out.done, tokens, seconds: Math.round(out.seconds), questions: out.touches, error: out.error, branch: out.branch,
    review: finalReview(out.taskRows?.review?.final), ...(await storeCounts()), models: out.models,
  };
};

const runSide = (side: Side, t: Task, dir: string): Promise<Said> => (side === 'cli' ? cliSide(t, dir) : briefySide(t, dir));

/** No model call: load the side's modules as the real run does, and ask the plain CLI its version. */
const probeSide = async (side: Side): Promise<string> => {
  if (side === 'briefy') {
    await import('../src/evals/e162/arm-briefy.js');
    const { benchModes } = await import('../src/evals/e162/briefy-settings.js');
    return `arm-briefy loaded, modes ${JSON.stringify(benchModes())}`;
  }
  await import('../src/evals/e162/arm-cli.js');
  const { printRunVersion } = await import('../src/workers/print-run.js');
  return `arm-cli loaded, the plain CLI says version ${(await printRunVersion()) ?? 'unknown'}`;
};

// ---- the bank ----

/** The side's environment, as race-1204.sh built it: vendor variables of the developer's own session scrubbed (named
 *  by the adapter list, so this file need not spell them), a private BRIEFY_HOME, the same model and effort both sides. */
const sideEnv = async (side: Side, home: string, o: { readonly model: string; readonly effort: string; readonly minutes: number }): Promise<NodeJS.ProcessEnv> => {
  const { ADAPTER_IDS } = await import('../src/workers/adapter.js');
  const [own = ''] = ADAPTER_IDS;
  const prefixes = ['AI_AGENT', ...ADAPTER_IDS.filter((id) => id === own || id.startsWith('raw-')).map((id) => (id.replace(/^raw-/u, '').split('-')[0] ?? '').toUpperCase())].filter((p) => p !== '');
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !prefixes.some((p) => k.startsWith(p))));
  const roles = ['worker', 'reviewer', 'tester'].map((r) => `${r}=${own}:${o.model}`).join(',');
  return {
    ...env, BRIEFY_HOME: home, BENCH_EFFORT: o.effort, BENCH_TIMEOUT_MIN: String(o.minutes), BENCH_TOOL: side, BENCH_ARM: `bank-${side}`,
    ...(side === 'briefy' ? { BENCH_DOOR: 'runner', BENCH_STORE: 'home', BENCH_OWN_CALLS: 'on', BENCH_ROLES: roles } : { BENCH_MODEL: o.model }),
  };
};

const self = fileURLToPath(import.meta.url);

/** One side in its own process; killed at the hard cap (twice the side's time, as Briefy's review wait may add one). */
const child = (args: readonly string[], env: NodeJS.ProcessEnv, log: string, capMs: number): Promise<number | null> => new Promise((resolve) => {
  const out = createWriteStream(log);
  const p = spawn(process.execPath, [self, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: capMs, killSignal: 'SIGKILL' });
  p.stdout.pipe(out, { end: false });
  p.stderr.pipe(out, { end: false });
  p.on('close', (code) => { out.end(); resolve(code); });
});

type Row = Said & {
  readonly task: string; readonly side: Side; readonly hidden: boolean; readonly hiddenAtWork: boolean | null; readonly stalled: boolean;
  readonly gitAdded: boolean | null; readonly checkSaid: string; readonly dir: string;
};

const NONE: Said = { done: false, tokens: null, seconds: 0, questions: 0, error: 'the side wrote no result (crashed or killed at the hard cap)', branch: null, review: null, merged: null, stops: null, models: [] };

const cell = (v: unknown): string => (v === null || v === undefined ? '?' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v));
const table = (rows: readonly (readonly string[])[]): string => {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ')).join('\n');
};

const summary = (rows: readonly Row[]): string => {
  const head = ['task', 'side', 'finished', 'hidden', 'at-work', 'review', 'merged', 'stalled', 'stops', 'asked', 'tokens', 'seconds'];
  const body = rows.map((r) => [r.task, r.side, cell(r.done), cell(r.hidden), cell(r.hiddenAtWork), cell(r.review), cell(r.merged), cell(r.stalled), cell(r.stops), cell(r.questions), cell(r.tokens), cell(r.seconds)]);
  const total = SIDES.map((s) => {
    const of = rows.filter((r) => r.side === s);
    const sum = (f: (r: Row) => number | null): string => { const k = of.map(f).filter((n) => n !== null); return k.length === of.length ? String(k.reduce((a, b) => a + b, 0)) : `${String(k.reduce((a, b) => a + b, 0))}+?`; };
    const n = (f: (r: Row) => boolean): string => `${String(of.filter(f).length)}/${String(of.length)}`;
    return ['ALL', s, n((r) => r.done), n((r) => r.hidden), n((r) => r.hiddenAtWork === true || r.hidden), n((r) => r.review === 'accepted'), sum((r) => r.merged === null ? null : Math.min(1, r.merged)), n((r) => r.stalled), sum((r) => r.stops), sum((r) => r.questions), sum((r) => r.tokens), sum((r) => r.seconds)];
  });
  return table([head, ...body, ...total]);
};

/** Each side's modules load in a child with that side's environment, and nothing more: no model call. */
const probed = async (root: string): Promise<boolean> => {
  for (const side of SIDES) {
    const env = await sideEnv(side, join(root, `probe-${side}`), { model: '<BANK_MODEL>', effort: 'medium', minutes: 30 });
    const r = spawnSync(process.execPath, [self, '--probe', side], { env, encoding: 'utf8', timeout: MINUTE_MS });
    const ok = r.status === 0;
    console.log(`  probe ${side}: ${ok ? r.stdout.trim().split('\n').at(-1) ?? '' : `FAILED ${r.stderr.trim().slice(-TAIL)}`}`);
    if (!ok) return false;
  }
  return true;
};

/** One task's two copies built and compared, and its hidden check run on the unchanged start, where it must fail. */
const dryTask = (t: Task, root: string): boolean => {
  const [a = '', b = ''] = SIDES.map((s) => join(root, t.id, s));
  build(t, a);
  build(t, b);
  const same = JSON.stringify(filesIn(a)) === JSON.stringify(filesIn(b));
  const c = check(t, a);
  const start = existsSync(t.start) ? `${String(filesIn(a).length)} start files` : 'empty';
  console.log(`\n${t.id} — ${t.what} (${t.git === 'repo' ? 'git repo' : 'not a repo'}, ${start})`);
  console.log(`  line: ${t.prompt}`);
  console.log(`  would run: briefy runner door, full-auto, in ${a}; the plain CLI headless in ${b}`);
  console.log(`  copies identical: ${same ? 'yes' : 'NO'} · hidden check on the unchanged start: ${c.pass ? 'PASSED (the check proves nothing)' : 'fails, as it must'}`);
  console.log(`  check said: ${c.said.split('\n')[0] ?? ''}`);
  return same && !c.pass;
};

const dry = async (list: readonly Task[]): Promise<number> => {
  const root = mkdtempSync('/tmp/bank-dry-');
  console.log(`bank dry run: ${String(list.length)} tasks, folders under ${root}; no model call`);
  if (!(await probed(root))) return 1;
  const good = list.filter((t) => dryTask(t, root)).length;
  console.log(`\n${String(good)}/${String(list.length)} tasks wired: copies identical and the hidden check fails on the start`);
  rmSync(root, { recursive: true, force: true });
  return good === list.length ? 0 : 1;
};

type Settings = { readonly model: string; readonly effort: string; readonly minutes: number; readonly out: string };

/** Briefy's work where it ended: passing in the folder counts; else the commit it ended on, in a repo; else unknown. */
const workPasses = (t: Task, dir: string, branch: string | null, landed: boolean): boolean | null => {
  if (landed) return true;
  if (branch === null || t.git !== 'repo') return null;
  return checkAt(t, dir, branch)?.pass ?? null;
};

/** One side of one task: a fresh copy, the side in its own process, then the hidden check on what it left. */
const taskSide = async (t: Task, side: Side, o: Settings): Promise<Row> => {
  const dir = join(o.out, t.id, side);
  build(t, dir);
  const result = join(o.out, t.id, `${side}.json`);
  // Short, under /tmp: a worker's socket path inside the home must stay under 100 bytes (macOS).
  const home = mkdtempSync(`/tmp/bank-${side}-`);
  writeFileSync(join(o.out, t.id, `h-${side}.path`), home);
  const env = await sideEnv(side, home, o);
  await child(['--side', side, '--task', t.id, '--dir', dir, '--result', result], env, join(o.out, t.id, `${side}.log`), (2 * o.minutes + 5) * MINUTE_MS);
  const said: Said = existsSync(result) ? JSON.parse(readFileSync(result, 'utf8')) as Said : NONE;
  const c = check(t, dir);
  const atWork = side === 'briefy' ? workPasses(t, dir, said.branch, c.pass) : null;
  return {
    ...said, task: t.id, side, hidden: c.pass, hiddenAtWork: atWork,
    stalled: !said.done && said.questions === 0, gitAdded: t.git === 'none' ? existsSync(join(dir, '.git')) : null, checkSaid: c.said, dir,
  };
};

const real = async (list: readonly Task[], o: Settings, sides: readonly Side[] = SIDES): Promise<number> => {
  mkdirSync(o.out, { recursive: true });
  console.log(`bank: ${String(list.length)} tasks × ${sides.join(' and ')}, model ${o.model}, effort ${o.effort}, ${String(o.minutes)} min a side; results in ${o.out}`);
  const rows: Row[] = [];
  for (const t of list) {
    console.log(`${new Date().toISOString()} START ${t.id}`);
    const done = await Promise.all(sides.map((side) => taskSide(t, side, o)));
    rows.push(...done);
    for (const r of done) console.log(`${new Date().toISOString()} END ${t.id} ${r.side} finished=${cell(r.done)} hidden=${cell(r.hidden)} tokens=${cell(r.tokens)} s=${cell(r.seconds)}`);
    writeFileSync(join(o.out, 'results.json'), JSON.stringify({ model: o.model, effort: o.effort, minutes: o.minutes, rows }, null, 2));
  }
  const text = summary(rows);
  writeFileSync(join(o.out, 'table.txt'), `${text}\n`);
  console.log(`\n${text}\n\nresults: ${join(o.out, 'results.json')}`);
  return 0;
};

const { values } = parseArgs({ options: {
  dry: { type: 'boolean' }, only: { type: 'string' }, sides: { type: 'string' }, effort: { type: 'string' }, minutes: { type: 'string' }, out: { type: 'string' },
  probe: { type: 'string' }, side: { type: 'string' }, task: { type: 'string' }, dir: { type: 'string' }, result: { type: 'string' },
} });
const asSide = (word: string | undefined): Side => {
  const side = SIDES.find((s) => s === word);
  if (side === undefined) throw new Error(`side must be one of ${SIDES.join(', ')}`);
  return side;
};

if (values.probe !== undefined) {
  console.log(await probeSide(asSide(values.probe)));
  process.exit(0);
}
if (values.side !== undefined) {
  const [t] = tasks([values.task ?? '']);
  if (t === undefined || values.dir === undefined || values.result === undefined) throw new Error('--side needs --task, --dir and --result');
  const said = await runSide(asSide(values.side), t, values.dir).catch((e: unknown): Said => ({ ...NONE, error: String(e) }));
  writeFileSync(values.result, JSON.stringify(said, null, 2));
  process.exit(0);
}
const list = tasks(values.only?.split(',').map((s) => s.trim()) ?? []);
if (values.dry === true) process.exit(await dry(list));
const model = process.env['BANK_MODEL'] ?? '';
if (model === '') {
  console.error('the real bank is PAID: set BANK_MODEL to the model both sides use, and run it only on the owner\'s named word (--dry is free)');
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[-:]/gu, '').slice(0, 13);
process.exit(await real(list, { model, effort: values.effort ?? 'medium', minutes: Number(values.minutes ?? '30'), out: values.out ?? join('/tmp', `bank-${stamp}`) }, values.sides?.split(',').map((w) => asSide(w.trim())) ?? SIDES));
