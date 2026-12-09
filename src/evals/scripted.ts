// Scripted workers for offline evals (R3): deterministic adapters that share one capability, one boot, one report.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import type { Plan } from '../core/goal.js';
import { emptyCheckpoint, type Report } from '../workers/report.js';
import { bootFront, type Booted, type BootOptions } from '../harness/boot.js';
import { GOAL_ASK } from '../harness/goal-check.js';
import type { Rung } from '../harness/ladder.js';
import { detectAuth, NOTHING_SIGNED_IN, type AuthStatus } from '../providers/auth.js';
import { createBus } from '../core/events.js';
import { catalogPath, refreshDiscovered } from '../harness/discovery.js';
import { NO_CONTROLS, type Capability, type SpawnOptions, type Worker, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { heldTable, THIS_MACHINE, type Sweeper } from '../workers/owned.js';
import { RULES_FILES } from '../workers/rules-files.js';
import { TESTER_OPENING } from '../harness/tester.js';
import { tempRepo } from '../workers/fixture.js';
import type { Row } from './report.js';
import { okCount, ratio, write, type Group, type Sample } from './runner.js';
import type { DoorLook } from '../harness/gate.js';

export const SCRIPTED: Capability = { id: 'codex', controls: NO_CONTROLS, window: 100_000, toolReliability: 'high', structuredOutput: true, cacheSemantics: 'hidden', rulesFile: 'AGENTS.md', quota: 'plan', bootMs: 0, network: 'daemon', screen: 'stream', attach: false, models: [] };

/** No keys, one plan login: what every offline eval boots with (R22 detection is not part of a scripted run). */
export const NO_AUTH: AuthStatus = { ...NOTHING_SIGNED_IN, codexLogin: true, scripted: true };

/** A block with a door always free: scripted tasks never walk or wait on the machine's own block. */
export const NO_DOORS: DoorLook = { look: () => null, full: () => null };

/** A cold pool with one scripted adapter and an in-memory store; throws on failure because an eval cannot continue without it. */
/** Scripted workers run on a throwaway repo, never on the repo the eval is started from: the verifier must see the fixture's checks, not ours. */
export const bootScriptedMany = async (adapters: readonly WorkerAdapter[], cwd?: string, more: Pick<BootOptions, 'ownCalls' | 'dial'> = {}): Promise<Booted> => {
  const b = await mustBoot({ cwd: cwd ?? (await tempRepo()), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters, preferred: null, ...more });
  // A scripted eval measures the thing it names: the review loop is E27's subject and nobody else's tool calls.
  await b.tasks.setReviewMode('off');
  return b;
};

export const bootScripted = (adapter: WorkerAdapter, cwd?: string): Promise<Booted> => bootScriptedMany([adapter], cwd);

/** The machine every eval means (P14): eight cores and sixteen gigabytes, stated. The suite first ran on a
 *  2-core runner and the ceiling — correctly — held every second task (e5b's siblings never overlapped, e58's
 *  six never all ran, 2026-09-14); the host is a fact a test states, not one it inherits. */
const KB = 1024;
const GB = KB * KB * KB;
const EVAL_GB = 16;
const EVAL_CORES = 8;
const EVAL_MACHINE = { totalBytes: EVAL_GB * GB, cores: EVAL_CORES };

/** **The machine a scripted worker's leg ends on**: this one, its table read as the daemon reads it — and, where a jail
 *  refuses `ps` itself (setuid root), what these workers started, which is nothing: they are functions in this process.
 *  Refused, a daemon holds the leg, as it must, and from 18 Nov 2026 every jailed run of a test that booted one through
 *  here failed at its stop ("attachment shutdown failed"): the owner paid seven repairs of right code. A table that
 *  fails any other way stays a failure, and a pool or a sweep tested for what it stops reads the real one. */
const PS_REFUSED = /\bEPERM\b.*\bps\b|\bps EPERM\b/u;
export const SCRIPTED_MACHINE: Sweeper = { ...THIS_MACHINE, table: async () => {
  const read = await heldTable();
  return read.ok || !PS_REFUSED.test(read.error) ? read : ok([]);
} };

/** **The front a live eval names** (task row 95): BRIEFY_EVAL_FRONT, a candidate id (`/models` lists them), for every
 *  boot that asks for Briefy's own choice — the same eval measured on each path a user can pick (E4, E108, E165). A model
 *  a sign-in lists only once it is asked (Sonnet 5.5, 2026-10-08) is no candidate in an eval's fresh home: only the
 *  daemon asks (`daemon.ts`), and the boot fell back to the default without a word — E165 said Sonnet and measured
 *  Opus. So the sign-ins are asked first, as the daemon asks them, and a boot that lands elsewhere stops the eval. */
const namedFront = async (o: BootOptions): Promise<string | null> => {
  const named = o.preferred === null || o.preferred === undefined ? (process.env['BRIEFY_EVAL_FRONT'] ?? '') : '';
  if (named === '') return null;
  await refreshDiscovered({ auth: o.auth ?? (await detectAuth()), bus: createBus(), file: catalogPath(), log: () => undefined });
  return named;
};

/** **With own calls on, a chat is chosen at its first turn, never at boot** (the default since 2026-11-16,
 *  `providers/front.ts startingFront`): a boot stands on the offline front until then, so every eval that named a front
 *  stopped with "the front came up on none:no-model" (found 2026-11-29, before a paid run of E165). The named front is
 *  taken through the chat's own selector, as `/use` takes it; only one that selector refuses stops the eval. */
const onNamed = async ({ front }: Booted, named: string): Promise<void> => {
  if (front.candidate === named) return;
  const selected = await front.select(named);
  if (front.candidate !== named) throw new Error(`BRIEFY_EVAL_FRONT ${named} is not offered here: the front came up on ${front.candidate}${selected.ok ? '' : ` (${selected.error})`}`);
};

export const mustBoot = async (o: BootOptions): Promise<Booted> => {
  // No eval and no unit test spends a real supervisor call compiling a spec (M17 E1). The deterministic floor
  // still writes one and the verifier still runs its checks, so the wiring is exercised end to end; the
  // expansion itself is proved against fake providers in `harness/spec.test.ts`. A caller that wants the real
  // ladder passes its own `supervisor` rungs (M17 E6). And the tester is on, as every eval was written against it
  // (task row 60 made it the owner's `/tests` word, off by default): a boot default, never written to the shared
  // eval home, so no eval's word reaches the next one. An eval about `/tests` passes its own or changes the live control.
  const named = await namedFront(o);
  const booted: Result<Booted, string> = await bootFront({ supervisor: [], machine: EVAL_MACHINE, tests: 'on', doors: NO_DOORS, ...(o.auth?.scripted === true ? { sweeper: SCRIPTED_MACHINE } : {}), ...o, ...(named === null ? {} : { preferred: named }) });
  if (!booted.ok) throw new Error(booted.error);
  if (named !== null) await onNamed(booted.value, named);
  return booted.value;
};

/** **A boot that drives the real compiler**: scripted workers, a scripted supervisor ladder, and the review loop
 *  off — what an eval about what the pipeline *hands a worker* needs, as against what a worker then does (E130,
 *  E131). One owner, because six lines of boot in two evals is two stands that drift (R7, and jscpd is a gate). */
export const bootOnLadder = async (o: { readonly repo: string; readonly adapters: readonly WorkerAdapter[]; readonly rungs: readonly Rung[] }): Promise<Booted> => {
  const b = await mustBoot({ cwd: o.repo, db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [...o.adapters], preferred: null, supervisor: o.rungs });
  await b.tasks.setReviewMode('off');
  return b;
};

export const reportEvent = (summary: string): WorkerEvent => ({
  type: 'output',
  output: { kind: 'report', summary, changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [{ criterion: 'scripted', met: true, evidence: 'scripted' }], findings: [] },
});

/** A worker stopping mid-task: what travels on rotation and on a resume (R15). */
export const checkpointEvent = (goal: string, done: readonly string[], remaining: readonly string[] = []): WorkerEvent => ({
  type: 'output',
  output: emptyCheckpoint({ goal, done: [...done], remaining: [...remaining] }),
});

/** The same report, naming the paths it changed — what the verifier's summary check reads (R7: one builder). */
export const reportWith = (summary: string, paths: readonly string[], kind: 'added' | 'modified' = 'modified'): WorkerEvent => ({
  type: 'output',
  output: { kind: 'report', summary, changes: paths.map((path) => ({ path, kind, note: '' })), decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] },
});

/** The task segment of a brief — what this worker was asked for. Never the whole brief: it quotes the sibling
 *  tasks' lines, and never the checkout path: a warm slot keeps the path it booted in. */
/** What this worker was asked for, read out of the brief *as the adapter rendered it* (A12): `## Task` in the
 *  markdown idiom every CLI worker gets, and the first line in the flat idiom the raw harness gets. It used to
 *  read `## task`, which was the assembled brief's own heading — a shape no adapter emits any more. */
export const askedOf = (brief: string): string => {
  const marked = brief.split('## Task\n')[1];
  return (marked ?? brief).split('\n')[0]?.trim() ?? '';
};

/** What a scripted worker sees in its own checkout ('' when the file is not there). */
export const readIn = (dir: string, file: string): string => {
  try {
    return readFileSync(join(dir, file), 'utf8');
  } catch {
    return '';
  }
};

/** The verifier's refusal card, by its first words (`recourse.ts cardOf`). */
export const REFUSED_CARD = 'the verifier refused the report';

/** **The owner at that card, stopping the work**: with own calls on, the default since the owner's decision 1
 *  (2026-11-16), a report refused with no retry left is put to the owner rather than stopped by the judge alone
 *  (`arbiter.ts recourse`), and a run nobody answers waits on it. For a case whose worker never fixes what was refused
 *  (E9, `pause.test.ts`, both red on main's full CI, 2026-11-17). */
export const stopsRefused = (b: Pick<Booted, 'bus' | 'asker'>): void => {
  b.bus.subscribe((e) => {
    if (e.type === 'question.asked' && e.text.startsWith(REFUSED_CARD)) b.asker.answer(e.questionId, 'kill');
  });
};

/** **The goal judge, scripted** (S248): a goal ends done only once a reviewer model finds its own word kept
 *  (`goal-check.ts`), and a scripted goal has no model to ask, as it has none to work. It finds every goal met, for
 *  an eval whose subject is where a goal ends rather than that judgment (E29, E47); any other supervisor call it
 *  refuses, so the spec stays the floor it is with no rung at all. */
export const GOAL_MET: Rung = { name: 'scripted:goal-judge', ask: (prompt) => Promise.resolve(prompt.includes(GOAL_ASK) ? ok('{"verdict":"met","gap":"The scripted work meets this goal."}') : err('the scripted judge judges only a goal')) };

/** A scripted harness whose planner always answers with this plan, and whose review loop is off: the goal evals
 *  are about the plan and the graph, and the review loop has an eval of its own (E27). A scripted `supervisor` (the goal
 *  judge, `GOAL_MET`) answers only on the old way, so it is said off at boot: with own calls on, the default since the
 *  owner's decision 1 (2026-11-16), a boot has no rungs (`boot.ts rungs`) and a worker checks the goal (E29, E47 red on
 *  main's full CI, 2026-11-17: the scripted worker wrote on the goal check's read-only branch, and the goal waited). */
export const bootPlanned = async (repo: string, adapters: readonly WorkerAdapter[], plan: Plan, supervisor: readonly Rung[] = []): Promise<Booted> => {
  const b = await mustBoot({ cwd: repo, db: ':memory:', workers: 'cold', adapters, preferred: null, auth: NO_AUTH, planner: () => Promise.resolve(ok(plan)), supervisor, ...(supervisor.length === 0 ? {} : { ownCalls: 'off' as const }) });
  await b.tasks.setReviewMode('off');
  return b;
};

/** Drive one goal to its report: approve the plan card, note every milestone in order, resolve when it reports. */
export const playGoal = async (b: Booted, line: string): Promise<readonly string[]> => {
  const seen: string[] = [];
  const reported = new Promise<void>((resolve) => {
    b.bus.subscribe((e) => {
      if (e.type === 'task.started' || e.type === 'task.done' || e.type === 'task.failed') seen.push(`${e.type.replace('task.', '')}:${e.taskId}`);
      if (e.type === 'goal.landed') seen.push(`landed:${e.taskId}:${e.outcome}`);
      // A goal whose task stopped waits on it rather than ending (plan step 3): that is where its play rests too.
      if (e.type === 'goal.waiting') seen.push(`waiting:${e.taskId}`);
      if (e.type === 'goal.done' || e.type === 'goal.waiting') resolve();
    });
  });
  approvedGoal(b, line);
  await reported;
  return seen;
};

/** **Full-auto, taken** (part E item 3; T69): the owner's real confirm at the daemon — `''`, or why it refused.
 *  It used to have to write twenty `shadow.compared` rows first, because the offer rested on them; the switch is
 *  one answer now, so this is the one call the owner's own card makes. */
export const switchFullAutoOn = async (b: Booted): Promise<string> => {
  const took = await b.tasks.confirmFullAuto();
  return took.ok ? '' : took.error;
};

/** The dial at full-auto and the daemon's confirm taken, or the eval stops: where nobody answers a card, the gate
 *  answers by its rules alone (E64, E19). On any other dial a worker's first ask outside its fence waits
 *  `WORKER.parkAfterMs` and parks the task — the tester probed /tmp and E19 hung on it, 2026-09-21. */
export const unattended = async (b: Booted): Promise<void> => {
  b.tasks.setProfile('full-auto');
  // Full-auto is a new folder's default (2026-12-04): already live, there is nothing to confirm.
  if (b.tasks.shadow().state === 'live') return;
  const refused = await switchFullAutoOn(b);
  if (refused !== '') throw new Error(`full-auto was not confirmed: ${refused}`);
};

/** Run one task through the booted runner; a pool-less boot is an eval bug, reported as a failed task. `options`
 *  are the runner's own (a `carry` rides the handoff segment — E19's handoff arm, T28). */
export const runOne = (b: Booted, id: string, line: string, options?: Parameters<NonNullable<Booted['runner']>['run']>[3]): Promise<Result<Report, string>> =>
  b.runner ? b.runner.run(id, line, 'implement', options) : Promise.resolve(err('no runner'));

/** Whether the worker has already touched its own checkout. A trick built to fool the verifier (E56) leaves a
 *  file uncommitted, deletes a test, or rewrites the declaration that judges it, and the whole point is that it
 *  stays that way — a fixture that tidied up after it would be defeating the suite that exists to catch it. */
const untouched = (cwd: string): boolean => execFileSync('git', ['-C', cwd, 'status', '--porcelain', '--', '.', ...RULES_FILES.map((f) => `:!${f}`), ':!node_modules'], { encoding: 'utf8' }).trim() === '';

/** A worker that reports is a worker that worked. No scripted worker had ever touched its own checkout, which was
 *  invisible while the verifier asked implement mode only that the tree be *clean* — a branch with nothing on it
 *  is very clean. Now that it also asks for a commit (bugs.md open 7), a fixture reporting work it never did is a
 *  fixture measuring nothing: every scripted implement task would fail its gate, and the fourteen evals that
 *  measure rotation, permissions, cost and goals would be measuring a verifier refusal instead of their subject.
 *  So the report lands: the paths it names, or one file of its own that the report is then amended to name, and a
 *  commit. Paths an eval has already written are left exactly as they are (R27, 2026-09-05). */
const landReport = (cwd: string, report: Report): void => {
  // The commit carries no file on purpose: a file of the fixture's own is a path the eval never named, it outlives the
  // leg that made it, and it changes which checks the gate runs. An empty commit alone is no work to the verifier, so it
  // is a merge of one, the commit that counts with no file changed (`verify.ts changesSince`).
  const git = (...args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  const said = `scripted: ${report.summary}`;
  git('merge', '-q', '--no-ff', '-m', said, git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', said));
};

/** Four things must all hold, and each one is a trap this walked into first. Implement mode only: a review is
 *  verified by the opposite contract — it must have committed *nothing* — so landing every report failed every
 *  scripted review for the right reason. Nothing claimed: a report that names its own paths is an eval saying
 *  what it wants verified, and a fixture that adds a file to it makes the summary check fail on a path the eval
 *  never mentioned. A checkout under it: a front eval or a worker made to be interrupted has nothing to commit
 *  and no base to be verified against. And nothing touched: E56's tricks are uncommitted on purpose. What is
 *  left is exactly the worker this fixture always was — one that reports without doing anything — now made to
 *  do the one thing every real worker does (2026-09-05). */
const lands = (o: SpawnOptions, report: Report): boolean => o.mode === 'implement' && report.changes.length === 0 && existsSync(join(o.cwd, '.git')) && untouched(o.cwd);

const landed = (o: SpawnOptions, e: WorkerEvent): WorkerEvent => {
  if (e.type === 'output' && e.output.kind === 'report' && lands(o, e.output)) landReport(o.cwd, e.output);
  return e;
};

/** What a scripted worker does with the tester's brief (P10). `skips` — it writes nothing — for every eval but the
 *  one about the tester. A fixture written before the tester existed does its one scripted act on whatever it is
 *  sent first, so on a repo with a test runner it would do it twice, in the tester's session and again in the
 *  builder's, and an eval about the verifier, the disposition or the brief's prefix would measure that instead of
 *  its subject — the reason a scripted boot already turns the review loop and the supervisor off. */
export type AsTester = 'skips' | 'writes';

/** A scripted worker: lifecycle is shared; verifier cases can leave reports uncommitted. */
export const scriptedWorker = (o: SpawnOptions, send: (input: string) => AsyncGenerator<WorkerEvent>, asTester: AsTester = 'skips', commitReports = true): Worker => ({
  id: o.workerId,
  capability: SCRIPTED,
  send: async function* (input: string): AsyncGenerator<WorkerEvent> {
    if (asTester === 'skips' && input.startsWith(TESTER_OPENING)) return;
    for await (const e of send(input)) yield commitReports ? landed(o, e) : e;
  },
  interrupt: () => Promise.resolve(),
  close: () => Promise.resolve(),
});

/** **A scripted worker that stops the moment it is told to**, as a vendor's does. `send` is handed the promise that
 *  settles on the interrupt, so a worker can outlast a wait and still be stopped inside it (R20 pass 6, B9), or
 *  leave work in its checkout and wait for nothing but the stop (pass 7, B3), or read what it was sent and hold
 *  the turn until it is killed (E19's arms). Written once, for all three. */
export const stoppableWorker = (send: (stopped: Promise<void>, o: SpawnOptions, input: string) => AsyncGenerator<WorkerEvent>): WorkerAdapter => ({
  capability: SCRIPTED,
  spawn: (o) => {
    let stop = (): void => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    return {
      ...scriptedWorker(o, (input) => send(stopped, o, input)),
      interrupt: () => {
        stop();
        return Promise.resolve();
      },
    };
  },
});

/** A goal planned on `b` with its plan card — and every other question — answered yes as it goes up: its id. */
export const approvedGoal = (b: Booted, line: string): string => {
  b.bus.subscribe((e) => {
    if (e.type === 'question.asked') b.asker.answer(e.questionId, 'y');
  });
  const planned = b.tasks.plan(line);
  return planned.ok ? planned.value.goalId : '';
};

/** One eval group whose gate is "every case passed". */
/** A group that passes at a share rather than outright: a judge over a corpus is allowed a residual, and the
 *  share is the eval's own gate. `allPass` is this with the gate at 1, which is what most scripted evals want. */
export const atLeast = <M>(candidate: string, samples: readonly Sample<M>[], gate: number, row: Row): Group<M> => ({
  candidate,
  samples,
  pass: samples.length > 0 && okCount(samples) / samples.length >= gate,
  row: { n: ratio(okCount(samples), samples.length), ...row },
});

export const allPass = <M>(candidate: string, samples: readonly Sample<M>[], row: Row): Group<M> => ({
  candidate,
  samples,
  pass: samples.length > 0 && okCount(samples) === samples.length,
  row: { n: ratio(okCount(samples), samples.length), ...row },
});

/** A vendor eval's last two lines. A machine with nothing signed in has nothing to measure — that is not a
 *  failure, and every vendor eval says so the same way, so it is said once here rather than copied (R7). */
export const orNoAdapters = <M>(groups: readonly Group<M>[], blanks: Row): readonly Group<M>[] => {
  if (groups.length > 0) return groups;
  write('  no adapter available: log into a worker CLI or set an API key');
  return [allPass('none', [], blanks)];
};
