// E162's arms: the tool a task runs through (the rivals bench, 2026-10-02). Briefy (`arm-briefy.ts`) is the subject;
// each rival gets the same line on the same fixture and is judged by the same hidden oracle: the first CLI run plainly,
// headless (`arm-cli.ts`), the baseline the rivals run underneath, and Agent Orchestrator (`arm-ao.ts`). BENCH_TOOL
// picks one (briefy unset). A new rival is one file exporting `arm` and one line in ARMS. Real tools, real quota: on
// demand, never in CI.
import { existsSync } from 'node:fs';
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Result } from '../../core/result.js';
import { cloned } from '../../workers/deps.js';
import { gitIn } from '../../workers/fixture.js';
import { OWN_FILES } from '../../workers/own-files.js';
import type { RunSaid } from '../../workers/print-run.js';
import type { Mechanisms, Pin } from './briefy-settings.js';
import type { Evidence } from './usage-tokens.js';
import type { TaskTiming } from './task-timing.js';
import type { Runtime } from './runtime.js';
import type { Experience } from './at-once-observation.js';
import type { TaskRows } from './what-happened.js';

/** What a task hands an arm: the fixture (its work starts from `main`), a name for this run, and the line — after
 *  `before`, said in a session of its own, where the ladder's L4 has one (`ladder-bank.ts`). */
export type Job = { readonly repo: string; readonly id: string; readonly line: string; readonly before?: string; readonly readDenied?: readonly string[]; readonly signal?: AbortSignal; readonly home?: string; readonly onSession?: (phase: 'start' | 'end', at: number) => void };

/** What the tool said (`workers/print-run.ts` RunSaid: done, tokens, dollars, touches, models, error) and where the
 *  work is. Done is Briefy's verifier accepting it, or a rival's run ending on its own claiming success — not failed,
 *  killed, stuck on a person, or out of time. */
export type Outcome = RunSaid & {
  /** The branch of the fixture that holds the work as the tool left it, or null when there is none. */
  readonly branch: string | null;
  readonly experience?: Experience;
  /** From the line handed over to the tool's word. */
  readonly seconds: number;
  /** Briefy's runner result, which an impossible task is judged on; null for a rival, which has no such ending. */
  readonly result: Result<unknown, string> | null;
  /** The builder's reads before its first edit (`first-edit.ts`), counted off Briefy's bus; a rival reports none. */
  readonly reads?: number | null;
  /** Through the chat (`door-chat.ts`): how many tasks and goals the line filed, and the seconds of each stage. */
  readonly filed?: number;
  readonly stages?: Readonly<Record<string, number>>;
  readonly taskTokens?: number | null;
  readonly taskTimes?: readonly TaskTiming[];
  readonly workerRuntimes?: readonly Runtime[] | null;
  readonly knownTokens?: number | null;
  readonly usageIssues?: readonly string[];
  readonly legacyTokens?: number | null;
  readonly effort?: string;
  readonly ownCalls?: boolean;
  readonly pins?: readonly Pin[];
  /** Briefy's mechanism switches as the run had them (`briefy-settings.ts MECHANISMS`); a rival has none. */
  readonly mechanisms?: Mechanisms;
  readonly door?: string;
  /** The tool's own version where it says one (`arm-cli.ts`); absent or null where nothing read it. */
  readonly version?: string | null;
  /** How `effort` is known (`what-happened.ts effortFrom`); absent where nothing said. */
  readonly effortFrom?: string;
  /** The review dial a Briefy door ran with (`briefy-settings.ts benchModes`); absent for a tool with no review step. */
  readonly review?: 'on' | 'off';
  /** The runner door's own store rows for the task, handed over as they are (`what-happened.ts`). */
  readonly taskRows?: TaskRows;
} & Partial<Evidence>;

/** **An arm that cannot run is not a failed task.** Thrown before a line reaches a worker; the bench stops on its one
 *  sentence instead of scoring every task a fail (2026-11-15: a chat-door arm wrote eight FAIL rows in 1 to 5 s each). */
export class ArmRefused extends Error {}

export type Arm = { readonly run: (job: Job) => Promise<Outcome> };

/** By BENCH_TOOL. Loaded on demand, so a rival's run never boots Briefy. */
const ARMS: Readonly<Record<string, () => Promise<{ readonly arm: Arm }>>> = {
  briefy: () => import('./arm-briefy.js'),
  cli: () => import('./arm-cli.js'),
  codex: () => import('./arm-cli.js'),
  ao: () => import('./arm-ao.js'),
};

/** **An arm taken out stays a refusal** (2026-11-16): a run that still names one stops on its sentence before any
 *  fixture is made, and never runs another arm in its place. `direct` was the one-request build (#205): Briefy found
 *  the code with git and sent one prompt with no tools. The architecture plan keeps the chosen agent's own session
 *  and tool loop, and a worker that can always search the whole repository, so the owner had it removed. */
const REMOVED: Readonly<Record<string, string>> = {
  direct: 'the one-request arm was removed: it is not part of the architecture',
};

/** BENCH_TOOL as a run names it, refused at once where it names a removed arm (`run.ts` reads it before any work). */
export const benchTool = (tool: string): string => {
  const why = REMOVED[tool];
  if (why !== undefined) throw new Error(why);
  return tool;
};

export const armOf = async (tool: string): Promise<Arm> => {
  const load = ARMS[benchTool(tool)];
  if (load === undefined) throw new Error(`no arm "${tool}": one of ${Object.keys(ARMS).join(', ')}`);
  return (await load()).arm;
};

const MINUTE_MS = 60_000;
const DEFAULT_MINUTES = 120;
/** How long a rival may run before it is stopped and counted not done (BENCH_TIMEOUT_MIN): Briefy's longest history
 *  run took 94 minutes (2026-10-01), so the rivals get more than that. */
export const RIVAL_MS = Number(process.env['BENCH_TIMEOUT_MIN'] ?? DEFAULT_MINUTES) * MINUTE_MS;
/** The model a rival is told to use (BENCH_MODEL); unset, each runs on its own default. Briefy picks its own. */
export const RIVAL_MODEL = process.env['BENCH_MODEL'] ?? '';
/** **A rival's agent never reaches the developer's own Briefy** (task row 82): it runs with their HOME and the scrubbed
 *  env, which has no BRIEFY_HOME, so anything of this repo it runs on a history snapshot — `bun test` on 2026-10-03 —
 *  wrote into the real `~/.briefy` (74 checkouts). It is handed a home in the bench's own temp dir instead. */
export const RIVAL_BRIEFY_HOME = join(tmpdir(), 'rival-briefy-home');

/** A fresh checkout gets the fixture's own install: a copy-on-write clone where supported, an ordinary copy otherwise.
 *  Follow a linked install at its root, preserving the package links inside it and keeping each checkout writable. */
export const NODE_MODULES = 'node_modules';
export const withInstall = async (repo: string, dir: string): Promise<void> => {
  const from = join(repo, NODE_MODULES), to = join(dir, NODE_MODULES);
  if (!existsSync(from)) return;
  if (await cloned(from, to)) return;
  try {
    await cp(await realpath(from), to, { recursive: true, verbatimSymlinks: true });
  } catch (error) {
    await rm(to, { recursive: true, force: true });
    throw error;
  }
};

/** The work exactly as the tool left it — commits, edits and new files alike (what is ignored stays out) — committed
 *  on its checkout's branch, so the oracle reads it there. A rival is never told to commit: the line is the same for
 *  every arm, and the plain CLI and AO's workers leave their work uncommitted (both proven 2026-10-03). No hook runs:
 *  a worker that ran the history fixture's `prepare` script turned on its `.githooks`, whose commit-msg hook refused
 *  this message, and AO's run on h-72cae24d was lost (2026-10-03). */
export const snapshot = (dir: string): void => {
  // Briefy's own files are never the work (`own-files.ts`), whichever tool left one in the checkout.
  const work = ['--', '.', ...OWN_FILES.map((f) => `:!${f}`)];
  if (gitIn(dir, ['status', '--porcelain', ...work]) === '') return;
  gitIn(dir, ['add', '-A', ...work]);
  gitIn(dir, ['-c', 'core.hooksPath=/dev/null', '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'bench: the work as left']);
};

/** A fresh worktree of the fixture on the task's own branch, with the fixture's install, for as long as `work` runs:
 *  where a rival that works in the checkout itself does it (`arm-cli.ts`). */
export const inWorktree = async (o: Pick<Job, 'repo' | 'id'> & { readonly prefix: string }, work: (dir: string, branch: string) => Promise<Outcome>): Promise<Outcome> => {
  const branch = `bench/${o.id}`;
  const dir = await mkdtemp(join(tmpdir(), o.prefix));
  gitIn(o.repo, ['worktree', 'add', '-q', '-b', branch, dir, 'main']);
  try {
    await withInstall(o.repo, dir);
    return await work(dir, branch);
  } finally {
    gitIn(o.repo, ['worktree', 'remove', '--force', dir]);
    await rm(dir, { recursive: true, force: true });
  }
};

const SECOND_MS = 1000;
export const secondsSince = (started: number): number => (performance.now() - started) / SECOND_MS;
