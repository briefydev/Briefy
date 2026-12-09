// E162's chat door (`BENCH_DOOR=chat`, the ladder's way in for Briefy; the owner, 2026-10-14: test it the way it is
// used). The runner door (`arm-briefy.ts runOne`) hands the line straight to a worker and so skips everything a person
// meets first: the chat deciding whether the line is work at all, the spec and its questions, the start card, a goal's
// plan. Here the line is typed into the chat, and the run is over when nothing is queued, running or verifying and the
// board has been quiet a while — the review, its fix and the landing included, as the owner gets them.
//
// The dial is the owner's own (full-auto, profile.changed 2026-10-12/14), or the default a new install has
// (`BENCH_DIAL=default`) to see the cards a person would meet. A stand-in owner answers every card with its first
// option at once and counts it: a touch is a card that would have waited for a person. Where the work is: main when it
// landed there (or the chat changed the checkout itself), else the goal's branch, else the first task's.
import type { RunSaid } from '../../workers/print-run.js';
import type { Stamped } from '../../core/events.js';
import { err, ok, type Result } from '../../core/result.js';
import { sleep } from '../../core/time.js';
import type { Booted } from '../../harness/boot.js';
import { filedKind } from '../../memory/kinds.js';
import { taskRows, type GoalRow, type TaskRow } from '../../memory/store.js';
import { DEFAULT_TESTS } from '../../harness/tests-mode.js';
import { gitIn, headSha } from '../../workers/fixture.js';
import { readsBefore } from '../first-edit.js';
import { observed, write } from '../kit.js';
import { mustBoot, unattended } from '../scripted.js';
import { ArmRefused, RIVAL_MS, snapshot } from './arms.js';
import { benchLogin, benchModes, prepareBriefy, usageDuring, workerMasking } from './briefy-settings.js';
import { usageSample, usageStatus } from './summary.js';
import { joinEvidence, plus, usageEvidence, type Evidence } from './usage-tokens.js';
import type { Outcome } from './arms.js';
import { paths } from '../../core/paths.js';
import { modelsDuring } from './usage-models.js';
import { taskTimings, type TaskTiming } from './task-timing.js';
import { runtimeDuring, type Runtime } from './runtime.js';
import { correctionCount, storyDuring } from './what-happened.js';

const DIAL = process.env['BENCH_DIAL'] === 'default' ? 'default' : 'full-auto';
const LIVE_TASK: ReadonlySet<string> = new Set(['queued', 'running', 'verifying']);
const LIVE_GOAL: ReadonlySet<string> = new Set(['planning', 'running']);
/** How long the board must be still before a run is over: a review is filed seconds after its task is done. */
const QUIET_MS = 30_000;
const POLL_MS = 2000;
const SECOND_MS = 1000;

/** The door a Briefy sample went in by, the chat's dial, and whether it ran on the eval home's store or a fresh one:
 *  two Briefy arms that differ here are not one workload (`summary.ts mismatches`). */
const doorWord = (door: 'runner' | 'chat'): string =>
  `${door === 'chat' ? `chat ${DIAL}` : 'runner'} · ${process.env['BENCH_STORE'] === 'home' ? 'home' : 'fresh'} store`;
/** What a Briefy sample says of its run beside its spend: the controls `prepareBriefy` left, and its door. */
type Prepared = Awaited<ReturnType<typeof prepareBriefy>>;
export const briefySaid = (s: Prepared, door: 'runner' | 'chat', usage: Pick<ReturnType<typeof usageDuring>, 'rows' | 'issues'>): Pick<Outcome, 'ownCalls' | 'pins' | 'effort' | 'effortFrom' | 'mechanisms' | 'door' | 'review'> =>
  ({ ownCalls: s.ownCalls, pins: s.pins, effort: s.effort, effortFrom: 'setting', mechanisms: { ...s.mechanisms, masking: workerMasking(usage.issues.length === 0 ? usage.rows : null, { enabled: s.mechanisms.masking !== 'off' }) }, door: doorWord(door), review: benchModes().review });

/** Both E162 doors use the eval home's own store only when requested; L4 keeps its fallback otherwise. */
export const benchStore = (fallback = ':memory:'): string => {
  const word = process.env['BENCH_STORE'];
  if (word === undefined) return fallback;
  if (word !== 'home') throw new Error('BENCH_STORE must be home or unset');
  return paths.db;
};

/** A boot on the fixture, on the store a session keeps (a file for L4's two sessions), at the run's dial. The tester
 *  as the owner has it, off (the default, `tests-mode.ts`): the evals' `on` gave the baseline a tester the owner never
 *  runs, on four medium tasks and every hard one (2026-10-14). */
export const booted = async (repo: string, db: string): Promise<Booted> => {
  const b = await mustBoot({ cwd: repo, db: benchStore(db), workers: 'cold', preferred: null, tests: DEFAULT_TESTS, ...benchLogin() });
  if (!b.runner) throw new Error('no worker available: log into a worker CLI first');
  if (DIAL === 'full-auto') await unattended(b);
  // The dial is saved in the eval home: one an earlier run left would stand in for BENCH_REVIEW (`benchModes`).
  await b.tasks.setReviewMode(benchModes().review);
  return b;
};

/** The stand-in owner: every card answered with its first option (Enter on a card with none), each one counted. */
export const standIn = (b: Booted): (() => number) => {
  let touches = 0;
  b.bus.subscribe((e) => {
    if (e.type !== 'question.asked') return;
    touches += 1;
    write(`    card ${String(touches)}: ${e.text.split('\n')[0] ?? ''}`);
    b.asker.answer(e.questionId, e.options[0] ?? '');
  });
  return () => touches;
};

/** What counts as the board moving: a task, a goal, a card, a fact written, a chat turn ending. A session stopped before
 *  its memory is written loses the rule L4 is about. */
const moves = (e: Stamped): boolean => ['task.', 'goal.', 'question.', 'memory.'].some((p) => e.type.startsWith(p)) || e.type === 'turn.done';

/** When the run's work last moved, never before `floor` (the chat's reply): the seconds a run is charged end there, not
 *  at the end of the quiet the bench waits out to be sure. */
export const lastMove = (seen: readonly Stamped[], floor: number): number => Math.max(floor, seen.findLast(moves)?.at ?? 0);

/** A task queued, running or verifying, or a goal planning or running. */
const boardLive = (b: Pick<Booted, 'store'>): boolean => {
  const tasks = b.store.tasks();
  const goals = b.store.goals();
  return (tasks.ok ? tasks.value : []).some((r) => LIVE_TASK.has(r.state)) || (goals.ok ? goals.value : []).some((g) => LIVE_GOAL.has(g.state));
};

/** Nothing live on the board, nothing `busy` says is still going, and nothing said of a task or goal for QUIET_MS — or
 *  the clock ran out (false). */
export const settled = async (b: Pick<Booted, 'store'>, seen: readonly Stamped[], until: number, busy: () => boolean = () => false): Promise<boolean> => {
  for (;;) {
    const live = boardLive(b) || busy();
    const last = seen.findLast(moves)?.at ?? 0;
    if (!live && Date.now() - last >= QUIET_MS) return true;
    if (Date.now() > until) return false;
    await sleep(POLL_MS);
  }
};

/** Whether git says yes — quietly: a branch that is gone is an answer, not an error to print. */
const holds = (repo: string, args: readonly string[]): boolean => {
  try {
    gitIn(repo, args);
    return true;
  } catch {
    return false;
  }
};
const there = (repo: string, branch: string): boolean => holds(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);

const byId = (x: TaskRow, y: TaskRow): number => Number(x.id) - Number(y.id);
/** The first task the line filed for work (a review or its fix comes later), or null. */
const firstTask = (b: Booted): TaskRow | null => taskRows(b.store).filter((r) => r.mode === 'implement').sort(byId)[0] ?? null;
const firstGoal = (b: Pick<Booted, 'store'>): GoalRow | null => {
  const goals = b.store.goals();
  return goals.ok ? (goals.value[0] ?? null) : null;
};

/** Where the work is: main once it moved — whatever landed there, the chat's own change, a merged task or goal, or the
 *  winner of two attempts (`race.ts`), which need not be the first — else the goal's branch or the first task's, where
 *  it is still there (full-auto removes a branch it landed: the baseline's shout, 2026-10-14). */
export const workBranch = (b: Booted, repo: string, base: string): string | null => {
  if (headSha(repo) !== base) return 'main';
  const branch = firstGoal(b)?.branch ?? firstTask(b)?.branch ?? null;
  return branch !== null && there(repo, branch) ? branch : null;
};

/** When a task's event of this type first (or last) came, or null where it never did. */
const whenOf =
  (seen: readonly Stamped[], id: string | null, pick: 'first' | 'last') =>
  (type: string): number | null => {
    const hits = seen.filter((e) => e.type === type && 'taskId' in e && e.taskId === id);
    return (pick === 'first' ? hits[0] : hits.at(-1))?.at ?? null;
  };
const span = (a: number | null, z: number | null): number => (a === null || z === null ? 0 : Math.max(0, z - a) / SECOND_MS);

/** Seconds per stage of the first task the line filed, read off the bus: the chat's turn, the spec, the wait for a worker,
 *  the work with its checks, and what came after (review, fix, landing) until the board settled. */
const stagesOf = (seen: readonly Stamped[], o: { readonly from: number; readonly end: number; readonly id: string | null }): Readonly<Record<string, number>> => {
  const first = whenOf(seen, o.id, 'first');
  const last = whenOf(seen, o.id, 'last');
  const created = first('task.created');
  const compiled = first('task.compiled') ?? created;
  const started = first('task.started');
  const ended = last('task.failed') ?? last('task.done');
  return { chat: span(o.from, created ?? o.end), spec: span(created, compiled), start: span(compiled, started), work: span(started, ended), after: span(ended, o.end) };
};

/** What the line left on the board: its first task and goal, how many it filed, whether the work ended done, and why not.
 *  Where it filed nothing and the checkout moved, the chat made the change itself: its turn ending is its word that the
 *  work is done — what a false done is counted against, as the plain CLI's own ending is. */
type Board = { readonly first: TaskRow | null; readonly filed: number; readonly done: boolean; readonly failure: string };
const boardOf = (b: Booted, seen: readonly Stamped[], o: { readonly itself: boolean }): Board => {
  const first = firstTask(b);
  const goal = firstGoal(b);
  const goals = b.store.goals();
  const failed = seen.findLast((e) => e.type === 'task.failed' && e.taskId === first?.id);
  const ended = goal?.state ?? first?.state ?? '';
  const filed = taskRows(b.store).filter((r) => r.mode === 'implement').length + (goals.ok ? goals.value.length : 0);
  return { first, filed, done: filed === 0 ? o.itself : ['done', 'merged'].includes(ended), failure: failed?.type === 'task.failed' ? failed.message : '' };
};
const why = (board: Board): string => {
  if (board.failure !== '') return board.failure;
  return board.first === null ? 'no task filed' : `ended ${board.first.state}`;
};

export type ChatRun = Outcome & Pick<RunSaid, 'tokens' | 'usd' | 'touches' | 'models' | 'error'> & {
  readonly done: boolean;
  readonly branch: string | null;
  readonly seconds: number;
  readonly result: Result<unknown, string>;
  readonly reads: number | null;
  readonly text: string;
  /** How many tasks and goals the line filed: an L0 line that asks for no change files none. */
  readonly filed: number;
  readonly stages: Readonly<Record<string, number>>;
};

/** What a person's own words leave in memory — a scan's project facts are the repo's, not theirs (`memory/kinds.ts`).
 *  L4 says it: a rule that passed with nothing kept was the model's own habit, not memory. */
/** Every kind the chat files (`memory/kinds.ts`): a decision said with no "because" is kept as a project fact. */
const keptOf = (b: Booted): number =>
  filedKind.options.reduce((n, kind) => {
    const kept = b.store.byKind(kind);
    return n + (kept.ok ? kept.value.length : 0);
  }, 0);

/** The session before (L4): the owner says a rule, and the daemon stops — as a person closes the screen and comes back. */
type Spend = Omit<ReturnType<typeof usageSample>, 'tokens' | 'legacyTokens' | 'taskTokens'> & Evidence & { readonly tokens: number | null; readonly legacyTokens: number | null; readonly taskTokens: number | null; readonly knownTokens?: number | null; readonly usageIssues?: readonly string[]; readonly taskTimes?: readonly TaskTiming[]; readonly workerRuntimes?: readonly Runtime[] | null };
const sessionBefore = async (repo: string, db: string, line: string): Promise<Spend> => {
  const first = observed(await booted(repo, db));
  write((await prepareBriefy(first.b)).line);
  standIn(first.b);
  const models = await modelsDuring(paths.home);
  const from = first.seen.length;
  const usage = usageDuring(first.b.store);
  const story = storyDuring(first.b.store);
  await first.b.front.run(line);
  await settled(first.b, first.seen, Date.now() + RIVAL_MS);
  const taskTimes = taskTimings(first.b.store, first.seen.slice(from), 'before');
  const workerRuntimes = runtimeDuring(first.b.store, first.seen.slice(from), 'before');
  const corrections = correctionCount(story());
  await first.b.stop();
  usage.restore();
  return { taskTimes, workerRuntimes, ...usageSample(usage.rows, null, first.seen.slice(from), await models(usage.rows)), ...usageEvidence(usage.rows, first.seen.slice(from), corrections), ...usageStatus(usage.rows, usage.issues) };
};

const sessionRuntimes = (earlier: Spend['workerRuntimes'], current: Spend['workerRuntimes']): NonNullable<Spend['workerRuntimes']> | null =>
  earlier === null || current === null ? null : [...(earlier ?? []), ...(current ?? [])];

/** L4 charges both sessions exactly once, with the first task's own share still separate. */
const sessionSpend = (earlier: Spend | null, current: Spend): Spend => {
  if (earlier === null) return current;
  return {
    ...joinEvidence(earlier, current),
    taskTimes: [...(earlier.taskTimes ?? []), ...(current.taskTimes ?? [])],
    workerRuntimes: sessionRuntimes(earlier.workerRuntimes, current.workerRuntimes),
    tokens: plus(earlier.tokens, current.tokens),
    legacyTokens: plus(earlier.legacyTokens, current.legacyTokens),
    taskTokens: plus(earlier.taskTokens, current.taskTokens),
    knownTokens: plus(earlier.knownTokens ?? null, current.knownTokens ?? null),
    usageIssues: [...(earlier.usageIssues ?? []), ...(current.usageIssues ?? [])],
    usd: earlier.usd === null || current.usd === null ? null : earlier.usd + current.usd,
    models: [...new Set([...earlier.models, ...current.models])],
  };
};

const sampleSession = async (rows: Parameters<typeof usageSample>[0], first: TaskRow | null, seen: readonly Stamped[], captured: { readonly models: Awaited<ReturnType<typeof modelsDuring>>; readonly issues: readonly string[]; readonly corrections: number | null }): Promise<Spend> =>
  ({ ...usageSample(rows, first?.id ?? null, seen, await captured.models(rows)), ...usageEvidence(rows, seen, captured.corrections), ...usageStatus(rows, captured.issues) });

/** **A chat that gave no answer and filed nothing on the arm's first line is the arm failing, not the task.** On
 *  2026-11-15 all eight rows of a chat-door arm failed in 1 to 5 s with 0 tokens: the stand-in owner had moved chat to
 *  an installed CLI, whose chat reaches Briefy's tools through a bridge process that dials the daemon (`clients/mcp.ts`),
 *  and this boot is in-process with no daemon listening (`scripted.ts` boots with no doors). Which chat a line gets is
 *  the product's choice at its first turn, so it is known only there: the bench stops on that first line, before any
 *  worker and before any row is scored. Once a chat has answered, a later line that fails is that task's fail. */
let answered = false;
export const refuseUnanswered = async (b: Pick<Booted, 'store' | 'stop'>, said: Result<unknown, string>): Promise<void> => {
  if (said.ok) {
    answered = true;
    return;
  }
  if (answered || taskRows(b.store).length > 0 || firstGoal(b) !== null) return;
  await b.stop();
  throw new ArmRefused(`BENCH_DOOR=chat cannot run this arm: its chat gave no answer to the first line and filed nothing (${said.error}); a chat run by an installed CLI needs a Briefy daemon, which the bench never starts.`);
};

/** One line through the chat, after `before` in a session of its own when there is one (L4). */
export const viaChat = async (o: { readonly repo: string; readonly line: string; readonly before?: string; readonly db: string }): Promise<ChatRun> => {
  const earlier = o.before === undefined ? null : await sessionBefore(o.repo, o.db, o.before);
  const { b, seen } = observed(await booted(o.repo, o.db));
  const settings = await prepareBriefy(b);
  write(settings.line);
  if (o.before !== undefined) write(`    kept from the session before: ${String(keptOf(b))} fact(s)`);
  const touches = standIn(b);
  const base = headSha(o.repo);
  const models = await modelsDuring(paths.home);
  const mark = seen.length;
  const usage = usageDuring(b.store);
  const story = storyDuring(b.store);
  const from = Date.now();
  const said = await b.front.run(o.line);
  await refuseUnanswered(b, said);
  const replied = Date.now();
  await settled(b, seen, from + RIVAL_MS);
  const end = lastMove(seen, replied);
  snapshot(o.repo);
  const board = boardOf(b, seen, { itself: said.ok && headSha(o.repo) !== base });
  const out = {
    done: board.done,
    branch: workBranch(b, o.repo, base),
    seconds: (end - from) / SECOND_MS,
    result: board.done ? ok(null) : err(why(board)),
    touches: touches(),
    error: said.ok ? board.failure : said.error,
    reads: board.first === null ? null : readsBefore(seen, board.first.id),
    text: said.ok ? said.value.text : '',
    filed: board.filed,
    stages: stagesOf(seen, { from, end, id: board.first?.id ?? null }),
  };
  const taskTimes = taskTimings(b.store, seen.slice(mark), 'current');
  const workerRuntimes = runtimeDuring(b.store, seen.slice(mark), 'current');
  const corrections = correctionCount(story());
  await b.stop();
  usage.restore();
  return { ...out, ...briefySaid(settings, 'chat', usage), ...sessionSpend(earlier, { ...await sampleSession(usage.rows, board.first, seen.slice(mark), { models, issues: usage.issues, corrections }), taskTimes, workerRuntimes }) };
};
