// E162's subject arm: the line through Briefy's real runner — builder, verifier, retries; the tester only where
// BENCH_TESTS=on, as the product's `/tests` default is off — on real adapters
// (whatever is signed in), unattended, in the eval's private BRIEFY_HOME. The review after a done runs as the product
// runs it, on, unless BENCH_REVIEW=off (`briefy-settings.ts benchModes`): the run is over when the review and every fix it
// asked for have settled, and the work is judged where the last fix landed. The ladder goes in by the chat instead
// (`BENCH_DOOR=chat`, `door-chat.ts`), the way the owner uses it.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readsBefore } from '../first-edit.js';
import { bootReal, observed, rowOf, runOne, write } from '../kit.js';
import { unattended } from '../scripted.js';
import { RIVAL_MS, secondsSince, type Arm } from './arms.js';
import { benchStore, briefySaid, lastMove, settled, viaChat } from './door-chat.js';
import { benchLogin, benchModes, prepareBriefy, usageDuring } from './briefy-settings.js';
import { usageSample, usageStatus } from './summary.js';
import { usageEvidence } from './usage-tokens.js';
import { paths } from '../../core/paths.js';
import { modelsDuring } from './usage-models.js';
import { taskTimings } from './task-timing.js';
import { runtimeDuring } from './runtime.js';
import { correctionCount, storyDuring } from './what-happened.js';
import type { Booted } from '../../harness/boot.js';
import type { Stamped } from '../../core/events.js';
import { fixesIn, landedOf, workOf } from '../../harness/fix-line.js';
import { DEFAULT_TESTS } from '../../harness/tests-mode.js';
import { taskRows } from '../../memory/store.js';
import { findingsOf } from '../../harness/findings.js';
import { reviewOfChain } from './outcomes.js';

const ROOM = 160;
const SECOND_MS = 1000;

/** `chat`: the line typed into the chat, as a person does (`door-chat.ts`, the ladder's door); unset, the runner's. */
const DOOR = process.env['BENCH_DOOR'] ?? 'runner';

/** Through the chat. Two sessions (L4) share a store on disk, as one daemon's restarts do; one keeps it in memory. */
const byChat: Arm['run'] = async ({ repo, line, before }) => {
  const db = before === undefined ? ':memory:' : join(await mkdtemp(join(tmpdir(), 'ladder-db-')), 'briefy.sqlite');
  return viaChat({ repo, line, db, ...(before === undefined ? {} : { before }) });
};

/** Sample names repeat across invocations; a durable store must file a new task for each fresh fixture. */
const taskIdFor = async (b: Booted, id: string, line: string): Promise<string> => {
  if (process.env['BENCH_STORE'] !== 'home') return id;
  const filed = b.store.addTask(line, 'implement');
  if (!filed.ok) { await b.stop(); throw filed.error; }
  return filed.value;
};

/** How the task ended and where its work is: the last fix that landed where the review filed any — a fix has a branch
 *  of its own, cut from what it fixes (`harness/fix-line.ts`) — else the task's own. */
export const endOf = (b: Booted, taskId: string): { readonly branch: string | null; readonly work: string; readonly state: string; readonly final: { readonly state: string; readonly blocking: number } | undefined; readonly fixes: readonly string[] } => {
  const fixes = fixesIn(taskRows(b.store), taskId);
  const row = rowOf(b, taskId), landed = landedOf(fixes);
  const fixed = workOf(landed);
  return { branch: fixed ?? workOf(row) ?? null, work: fixed === null ? taskId : landed?.id ?? taskId, state: row?.state ?? '', final: reviewOfChain(row ?? undefined, fixes, findingsOf(b.store, taskId)), fixes: fixes.map((f) => f.state) };
};

/** **The commit the work ended on, never its branch's name** (bench task h-d5b431b4, 2 and 3 December): the task merged,
 *  its branch was deleted with the merge, and the kept diff and the hidden check, both handed the name, read
 *  `bad revision` and graded the run unavailable. The newest done of the row that holds the work names the commit it
 *  checked (`completion.head`); a row with no such done (a failure, an older event) keeps the name, which is still there. */
export const endedOn = (seen: readonly Stamped[], work: string, branch: string | null): string | null => {
  if (branch === null) return null;
  const done = seen.findLast((e): e is Extract<Stamped, { type: 'task.done' }> => e.type === 'task.done' && e.taskId === work && e.completion !== undefined);
  return done?.completion?.head ?? branch;
};

type Reviewed = Pick<Booted, 'store'> & { readonly tasks: Pick<Booted['tasks'], 'reviewing'> };

/** Whether the task's review, or the re-check of a fix it asked for, is still being made (`harness/review.ts`). A review
 *  can run with no row of its own live on the board, so the board's stillness alone could end the run inside it. */
export const stillReviewing = (b: Reviewed, taskId: string): boolean =>
  [taskId, ...fixesIn(taskRows(b.store), taskId).map((f) => f.id)].some((id) => b.tasks.reviewing(id));

/** **The run is over when the review and its fixes are**: a review is filed once its task is done, and its fix after
 *  that. Waited out until no review is being made and the board has gone still (`door-chat.ts settled`), or until the
 *  arm's time runs out; charged up to the last move, not the quiet waited out to be sure. `settled` false: the deadline
 *  came first, and the work is judged where it stood then. */
export const reviewWait = async (b: Reviewed, seen: Parameters<typeof lastMove>[0], at: { readonly taskId: string; readonly doneAt: number }): Promise<{ readonly seconds: number; readonly settled: boolean }> => {
  const over = await settled(b, seen, at.doneAt + RIVAL_MS, () => stillReviewing(b, at.taskId));
  return { seconds: (lastMove(seen, at.doneAt) - at.doneAt) / SECOND_MS, settled: over };
};

type Waited = { readonly seconds: number; readonly settled: boolean };
/** The wait for the review and its fixes, said in the log where the deadline came first; null with the review off, and
 *  where the task did not report done: a review is filed on a done alone (`harness/review.ts`). */
const waitedFor = async (b: Booted, seen: Parameters<typeof lastMove>[0], at: { readonly id: string; readonly taskId: string; readonly doneAt: number; readonly review: 'on' | 'off'; readonly result: { readonly ok: boolean } }): Promise<Waited | null> => {
  if (at.review === 'off' || !at.result.ok) return null;
  const wait = await reviewWait(b, seen, at);
  if (!wait.settled) write(`  ${at.id} the review had not settled when the arm's time ran out: judged where its work stood`);
  return wait;
};

const byRunner: Arm['run'] = async ({ repo, id, line }) => {
  // **At the product's `/tests` default, as the chat door boots** (`door-chat.ts booted`; decision 24, 2026-11-16): the
  // evals' own `on` gave the 16 November arm a tester leg before every build (0.92M of its first 3.87M tokens) that the
  // owner's default never runs. BENCH_TESTS=on still turns it on, through `/tests` (`briefy-settings.ts prepareBriefy`).
  const { b, seen } = observed(await bootReal(repo, benchStore(), { ...benchLogin(), tests: DEFAULT_TESTS }));
  await unattended(b);
  const { review } = benchModes();
  // Set either way, never left as found: the dial is saved in the eval home (`harness/review.ts setReviewMode`), so the
  // 'off' an earlier run of this arm saved there would stand in for the product's own default, which is on.
  await b.tasks.setReviewMode(review);
  const settings = await prepareBriefy(b);
  write(settings.line);
  const taskId = await taskIdFor(b, id, line);
  const models = await modelsDuring(paths.home);
  const from = seen.length;
  const usage = usageDuring(b.store);
  const story = storyDuring(b.store);
  const started = performance.now();
  // **The task is announced as the real doors announce one** (`harness/main-watch.ts`, `room-branch.ts`): with no
  // `task.created` its time had no filing to count from, and `harness/task-time.ts timeSplit` gave `other` and `total`
  // as unknown (2026-11-16: 55.0 s in parts of a 57.35 s task, and no total to check them against).
  b.bus.emit({ type: 'task.created', taskId, brief: line, compiled: null });
  const r = await runOne(b, taskId, line);
  const toDone = secondsSince(started);
  const doneAt = Date.now();
  const wait = await waitedFor(b, seen, { id, taskId, doneAt, review, result: r });
  const end = endOf(b, taskId);
  const events = story();
  const taskTimes = taskTimings(b.store, seen.slice(from), 'current', [taskId]);
  const workerRuntimes = runtimeDuring(b.store, seen.slice(from), 'current');
  await b.stop();
  usage.restore();
  // A card raised once the line was handed over is a stop for a person; unattended, nobody answers it.
  const asked = seen.slice(from).flatMap((e) => (e.type === 'question.asked' ? [e.text] : []));
  for (const text of asked) write(`    card: ${text.slice(0, ROOM)}`);
  return {
    done: r.ok,
    branch: endedOn(seen.slice(from), end.work, end.branch),
    seconds: toDone + (wait?.seconds ?? 0),
    taskTimes,
    workerRuntimes,
    ...usageSample(usage.rows, taskId, seen.slice(from), await models(usage.rows)),
    ...usageEvidence(usage.rows, seen.slice(from), correctionCount(events)),
    ...usageStatus(usage.rows, usage.issues),
    ...briefySaid(settings, 'runner', usage),
    touches: asked.length,
    error: r.ok ? '' : r.error,
    result: r,
    reads: readsBefore(seen, taskId),
    taskRows: { taskId, usage: usage.issues.length === 0 ? usage.rows : null, events, review: wait === null ? null : { doneAt, ended: end.state, final: end.final, fixes: end.fixes, ...wait } },
  };
};

export const arm: Arm = { run: (job) => (DOOR === 'chat' ? byChat(job) : byRunner(job)) };
