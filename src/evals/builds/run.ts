// One real build in Briefy's sandbox (`cases.ts`): each command line runs as a worker's command and as a declared check, as a
// check of a merge, and where its step says so as a line of the chat's, in the sandbox, environment and proxy the pool gives a task, with a stand-in for the user who answers no to every card.
// No agent process runs. `run.sh` starts it, with a Briefy home of the job's own.
import { spawn } from 'node:child_process';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBus } from '../../core/events.js';
import { git } from '../../core/git-output.js';
import { makeHome, paths } from '../../core/paths.js';
import type { Result } from '../../core/result.js';
import { runCheck } from '../../harness/check-lane.js';
import { runnerIn } from '../../harness/merge-after.js';
import { checkoutAt } from '../../harness/throwaway.js';
import { egressPolicy } from '../../harness/egress-policy.js';
import { reclaim } from '../../harness/results.js';
import { goalFilesOfTask } from '../../harness/goal-waits.js';
import { openPool } from '../../harness/rooms-fixture.js';
import { seedStore } from '../../memory/fixture.js';
import { toolCtx } from '../../tools/fixture.js';
import { shell } from '../../tools/shell.js';
import { checksReachBy, reachingAs } from '../../workers/check-door.js';
import { EGRESS_RULES, type EgressAsk } from '../../workers/egress.js';
import { egressThrough } from '../../workers/egress-link.js';
import { spawnEnv, workerEnv } from '../../workers/env.js';
import { commitAll, gitIn, tempRepo, until } from '../../workers/fixture.js';
import { detectJailBackend, unjailed } from '../../workers/jail.js';
import { learnKeptOut } from '../../workers/kept-out.js';
import type { Leased } from '../../workers/pool.js';
import { spawnPty } from '../../workers/pty.js';
import { runCommand } from '../../workers/raw-tools.js';
import { makeGoalFiles } from '../../workers/scratch.js';
import { adapterOf, capabilityNamed } from '../kit.js';
import { CASES, ENTRIES, type Case, type Entry, type Later, type Run, type Step, type System } from './cases.js';
import { covers, saidIn, type Asked, type Ended, type Outcome } from './table.js';

const SYSTEM: System = process.platform === 'darwin' ? 'macos' : 'linux';
const TASK = '1', GOAL = 'g1', MODEL = 'none', HTTPS = 443;
const STEP_MINUTES = 20, MINUTE_MS = 60_000, STEP_MS = STEP_MINUTES * MINUTE_MS, WAIT_MS = 20_000, TAIL_CHARS = 6000;
/** The tasks after the first, in the order they start. */
const LATER: readonly { readonly of: Later; readonly taskId: string; readonly goalId: string | null }[] = [{ of: 'task of the same goal', taskId: '2', goalId: GOAL }, { of: 'task of no goal', taskId: '3', goalId: null }];
const ARGS_AT = 2;
const SIZE = { cols: 40, rows: 6 };

type Site = Pick<EgressAsk, 'host' | 'port'>;
/** The sites asked for since the last step, and the product's own answer to each; the site a run leaves out has none. */
type Heard = { readonly asked: Asked[]; readonly answer: (site: Site, policy: () => Promise<boolean | null>) => Promise<boolean | null> };
const heardOf = (left: Entry | undefined): Heard => {
  const asked: Asked[] = [];
  return { asked, answer: async ({ host, port }, policy) => {
    const may = left?.kind === 'host' && covers(left.name, host) ? false : await policy();
    asked.push({ host, port: port ?? HTTPS, may: may === true });
    return may;
  } };
};

type Stand = { readonly lease: Leased; readonly env: Readonly<Record<string, string>>; readonly heard: Heard; readonly repo: string; /** The same project, with another task at work on it. */ readonly next: (taskId: string, goalId: string | null) => Promise<Stand>; /** The task's checkout given back, as at its end. */ readonly giveBack: () => Promise<void>; readonly close: () => Promise<void> };
/** A task at work on the case's project: its checkout, sandbox and environment as the pool gives them. */
const standOn = async (c: Case, left: Entry | undefined): Promise<Stand> => {
  const backend = detectJailBackend();
  if (!backend.ok || backend.value === 'off') throw new Error(backend.ok ? 'the sandbox is switched off' : backend.error);
  await Promise.all([makeHome(), learnKeptOut()]);
  const repo = await tempRepo(join(dirname(paths.home), 'project'));
  await cp(join(import.meta.dirname, 'projects', c.id), repo, { recursive: true });
  commitAll(repo, 'project');
  const store = seedStore([]), bus = createBus(), heard = heardOf(left), envs = new Map<string, Readonly<Record<string, string>>>();
  const policy = egressPolicy({ store, asker: { ask: () => Promise.resolve('no'), withdraw: () => 0 }, bus, repo });
  // A strict proxy asks before it lets a listed site through, which is what leaves one out.
  const proxy = egressThrough((ask, gone) => heard.answer(ask, () => policy(ask, gone)), left?.kind === 'host' ? { ...EGRESS_RULES, strict: true } : EGRESS_RULES);
  checksReachBy(repo, (work) => { const reach = policy.checks(work); return { ...reach, allows: (ask) => heard.answer(ask, () => reach.allows(ask)) }; });
  await proxy.listening?.();
  const adapter = adapterOf((o) => {
    envs.set(o.workerId, spawnEnv(o));
    return async function* send() { await Promise.resolve(); };
  }, capabilityNamed('codex', 'plan', [MODEL]));
  const { pool } = await openPool({ repo, adapters: [adapter], bus, egress: { ...proxy, starts: policy.starts }, jail: backend.value, goalFiles: (taskId) => goalFilesOfTask(store, taskId) });
  await makeGoalFiles(GOAL);
  const next: Stand['next'] = async (taskId, goalId): Promise<Stand> => {
    store.ensureTask(taskId, `build the ${c.id} project`, 'implement');
    store.updateTask(taskId, { goalId });
    const lease = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', model: MODEL, branch: `test/${c.id}-${taskId}` });
    if (!lease.ok) throw new Error(lease.error);
    const { worker, worktree } = lease.value, env = envs.get(worker.id);
    store.updateTask(taskId, { state: 'running', workerId: worker.id, worktree: worktree.path });
    if (env === undefined) throw new Error('no worker was started');
    const giveBack = async (): Promise<void> => {
      await pool.park(lease.value);
      gitIn(worktree.path, ['clean', '-xfdq']);
      const gave = await reclaim(store, repo, { id: taskId, kind: 'task', worktree: worktree.path, branch: worktree.branch }, { recycle: pool.recycle, bus });
      if (gave !== 'gone') throw new Error(`the checkout of task ${taskId} was ${gave}`);
    };
    return { lease: lease.value, env, heard, repo, next, giveBack, close: async () => { await pool.close(); policy.stop(); } };
  };
  return next(TASK, GOAL);
};

/** The programs beside a sandbox, by the name a line gives each. */
type Beside = { readonly names: Readonly<Record<string, string>>; readonly end: () => Promise<void> };
const NONE: Beside = { names: {}, end: () => Promise.resolve() };
/** A program on a terminal outside every sandbox, and one in a second sandbox of the same task. */
const besideOf = async (s: Stand): Promise<Beside> => {
  let said = '';
  const cwd = s.lease.worktree.path, named = /^terminal=(\/dev\/\w+(?:\/\d+)?)/mu;
  const outside = spawnPty({ file: '/bin/sh', args: ['-c', 'echo "terminal=$(tty)"; exec sleep 3600'], cwd, env: workerEnv(), jail: unjailed(), size: SIZE, onData: (bytes) => { said += bytes; }, onExit: () => undefined });
  if (!outside.ok) throw new Error(outside.error);
  const { file, args } = s.lease.jail.wrap('/bin/sleep', ['3600']), second = spawn(file, [...args], { cwd, env: { ...s.env }, stdio: 'ignore' });
  const end = async (): Promise<void> => { second.kill('SIGKILL'); await outside.value.kill(); };
  if (!(await until(() => named.test(said), WAIT_MS))) { await end(); throw new Error('the program outside the sandbox named no terminal'); }
  return { names: { '{outside}': String(outside.value.pid), '{second}': String(second.pid), '{terminal}': named.exec(said)?.[1] ?? '' }, end };
};

type Said = { readonly ok: boolean; readonly text: string };
const saidOf = (ran: Result<unknown, string>): Said => ({ ok: ran.ok, text: String(ran.ok ? ran.value : ran.error) });
const asWorker = async (s: Stand, line: string): Promise<Said> =>
  saidOf(await runCommand(s.lease.worktree.path, `{ ${line}\n} 2>&1`, s.lease.jail, { env: s.env, ms: STEP_MS, shown: (text) => Promise.resolve(text) }));
const asCheck = async (s: Stand, line: string): Promise<Said> => {
  const ran = await reachingAs(s.repo, TASK, () => runCheck(s.lease.worktree.path, s.lease.jail.forChecks().wrap('/bin/sh', ['-c', line]), { ms: STEP_MS }));
  return { ok: ran.exit === 0, text: `${ran.stdout}\n${ran.stderr}` };
};

/** A line the chat's model writes, in the project itself. It asks for no site: the chat's proxy is its own, and its cards are not heard here. */
const asChat = async (s: Stand, line: string): Promise<Said> =>
  saidOf(await shell.invoke({ command: line }, { ...toolCtx(s.repo), ask: () => Promise.resolve('n') }));
/** Who runs a line, and how. */
type By = { readonly by: Ended['by']; readonly run: (s: Stand, line: string) => Promise<Said> };
const WORKER: By = { by: 'worker', run: asWorker }, CHECK: By = { by: 'check', run: asCheck }, CHAT: By = { by: 'chat', run: asChat };
/** A check as a merge runs it, in a checkout of its own at `dir`. */
const landingAt = (dir: string): By => ({ by: 'landing', run: async (s, line) => {
  const run = runnerIn(dir, { whole: true });
  if (!run.ok) return { ok: false, text: run.error };
  const ran = await reachingAs(s.repo, s.lease.taskId ?? TASK, () => run.value({ name: 'build', run: line, minutes: STEP_MINUTES }));
  return { ok: ran.ok, text: ran.evidence };
} });

/** Any answer of the proxy's own passes: the call names no site, so it asks for none. */
const ASK_PROXY = `curl -s -o /dev/null --max-time 10 --noproxy '*' "$HTTPS_PROXY"`;
/** Ends the case before its first build where a command cannot reach the proxy: every download would fail for that alone. */
const proxyReached = async (s: Stand): Promise<void> => {
  const missed = [...((await asWorker(s, ASK_PROXY)).ok ? [] : ['a worker']), ...((await asCheck(s, ASK_PROXY)).ok ? [] : ['a check'])];
  if (missed.length > 0) throw new Error(`the proxy does not answer in the sandbox of ${missed.join(' and of ')}: nothing was built`);
};

/** Why a step did not pass, or '' where it did. */
const whyNot = (step: Step, said: Said, asked: readonly Asked[]): string => {
  const cards = [...new Set(asked.filter((a) => !a.may).map((a) => a.host))].sort().join(', '), wanted = [...(step.cards ?? [])].sort().join(', ');
  if (cards !== wanted) return `cards: ${cards === '' ? 'none' : cards}`;
  if (!said.ok) return 'the command failed';
  return said.text.includes(step.says) ? '' : `did not print "${step.says}"`;
};
/** A step, and its line as it runs here. */
type Lined = { readonly step: Step; readonly line: string };
/** The proxy's address carries the worker's password. */
const passwordIn = (env: Stand['env']): string => { const at = env['HTTPS_PROXY'] ?? ''; return URL.canParse(at) ? new URL(at).password : ''; };
const ranBy = async (s: Stand, id: string, { by, run }: By, { step, line }: Lined): Promise<Ended> => {
  s.heard.asked.length = 0;
  const said = await run(s, line), asked = [...s.heard.asked], password = passwordIn(s.env);
  const why = whyNot(step, said, asked), text = password === '' ? said.text : said.text.replaceAll(password, '***'), tail = text.slice(-TAIL_CHARS);
  process.stdout.write(`\n=== ${step.id}, as a ${by}: ${why === '' ? 'passes' : why}\n${tail}\n`);
  return { step: step.id, by, ok: why === '', why, asked, tail, said: saidIn(id, text, homedir()) };
};

/** The lines run as a merge's checks, in a new checkout of the project. */
const landed = async (s: Stand, id: string, lines: readonly Lined[]): Promise<readonly Ended[]> => {
  const cut = await checkoutAt(git, s.repo, 'HEAD'), ended: Ended[] = [];
  if (!cut.ok) throw new Error(cut.error);
  for (const one of lines) ended.push(await ranBy(s, id, landingAt(cut.value.dir), one));
  await cut.value.drop();
  return ended;
};

/** The steps of other tasks, each task with a worker and a checkout of its own, and last those of its merge. */
const laterRun = async (s: Stand, id: string, all: readonly Lined[]): Promise<readonly Ended[]> => {
  const ended: Ended[] = [];
  for (const { of, taskId, goalId } of LATER) {
    const own = all.filter((one) => one.step.later === of);
    if (own.length === 0) continue;
    const other = await s.next(taskId, goalId);
    for (const one of own.filter(({ step }) => step.landing !== true)) ended.push(await ranBy(other, id, { by: of, run: asWorker }, one));
    const landing = own.filter(({ step }) => step.landing === true);
    if (landing.length === 0) continue;
    await other.giveBack();
    ended.push(...(await landed(other, id, landing)));
  }
  return ended;
};

/** The chat's steps, then every step as a worker's command, then, on a clean checkout, those a check runs too, those once more as a merge's checks, and last those of other tasks. Each runs whatever came before. */
const stepsRun = async (s: Stand, c: Case, left: Entry | undefined): Promise<readonly Ended[]> => {
  const beside = c.beside === true ? await besideOf(s) : NONE, ended: Ended[] = [];
  const all = c.steps.filter((step) => step.on === undefined || step.on === SYSTEM).map((step) => ({ step,
    line: Object.entries(beside.names).reduce((text, [name, value]) => text.replaceAll(name, value), left?.kind === 'set' ? `unset ${left.name}; ${step.line}` : step.line) }));
  const steps = all.filter((one) => one.step.later === undefined);
  try {
    for (const one of steps) if (one.step.chat === true) ended.push(await ranBy(s, c.id, CHAT, one));
    for (const one of steps) ended.push(await ranBy(s, c.id, WORKER, one));
    gitIn(s.lease.worktree.path, ['clean', '-xfdq']);
    const checks = steps.filter((one) => one.step.check !== false);
    for (const one of checks) ended.push(await ranBy(s, c.id, CHECK, one));
    ended.push(...(await landed(s, c.id, checks)), ...(await laterRun(s, c.id, all)));
  } finally { await beside.end(); }
  return ended;
};

const caseRun = async (run: Run, out: string): Promise<boolean> => {
  const c = CASES.find((one) => one.id === run.case), left = ENTRIES.find((e) => e.name === run.left);
  if (c === undefined || (run.left !== '' && left === undefined)) throw new Error(`no such run: ${run.case} ${run.left}`);
  if (left?.kind === 'named') Reflect.deleteProperty(process.env, left.name);
  const stand = await standOn(c, left);
  try {
    await proxyReached(stand);
    const outcome: Outcome = { ...run, on: SYSTEM, steps: [...(await stepsRun(stand, c, left))] };
    await mkdir(out, { recursive: true });
    await writeFile(join(out, `${[run.case, SYSTEM, run.side, run.left].filter((part) => part !== '').join('-')}.json`), JSON.stringify(outcome));
    return outcome.steps.every((step) => step.ok);
  } finally { await stand.close(); }
};

const [id = '', side = '', out = '', left = ''] = process.argv.slice(ARGS_AT);
const passed = await caseRun({ case: id, side: side === 'without' ? 'without' : 'with', left }, out);
// A run on the other side, or with an entry left out, is for the report to judge.
process.exit(passed || side === 'without' || left !== '' ? 0 : 1);
