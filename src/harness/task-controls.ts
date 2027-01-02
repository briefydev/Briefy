// What a client may do with one attachment's tasks (`TaskControls`): the same table with a pool or without one. Out of
// `boot.ts`, which is at its line cap, so a folder's controls can be built again when it grows into a repo
// (`attach-body.ts`).
import { err, ok, type Result } from '../core/result.js';
import { isGoalId } from '../core/goal.js';
import { asMode } from '../core/intent.js';
import { toldWords, type EventBus, type TellBy } from '../core/events.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js'; import { pausedByUser, refusedResume, stopToClear } from '../memory/held.js';
import { movedSince } from './lands-on.js';
import { BY_YOU, type TaskControls } from '../tools/types.js'; import { pausedOnRow } from './legs.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { NOT_A_PROJECT } from '../workers/worktree.js';
import { screenControls } from './screen.js';
import { moveTask, rowSaved } from './task-row.js';
import { QUEUED } from '../core/limits.js';
import { tellGoal } from './tell-anywhere.js';
import { greyedClis, roomControls } from './room-controls.js';
import { roomAdapters } from '../workers/index.js';
import { switchDoor } from './switch-door.js';
import { slotWaiter } from './restart.js';
import { keepStart, lostStart, notResumed, resumableRow, resumeOn } from './goal-waits.js';
import { BY_A_RESTART } from '../core/words.js';
import { resumeWithWords } from './task-stop.js';
import { reviewRead } from './findings.js';
import { KEYS } from '../providers/keys.js';
import { tableRows, type RoleRow } from './roles.js';
import { assignmentInput, type Placement } from './assign.js';
import type { Goals } from './goals.js';
import type { Review } from './review.js';
import type { Disposition } from './disposition.js';
import type { Loop } from './learned.js';
import type { Effort } from './effort-dial.js';
import type { SuggestMode } from './suggest-mode.js';
import type { Profile } from './modes.js';
import type { ShadowStatus } from './shadow.js';
import type { RoleDeps, Workers } from './booted.js';

/** `dial` is the live holder for what boots after the controls do: the profile knob and the goal runner. */
export type Dial = { profile: Profile; /** Whether the user set it at this machine's own terminal, and no other client has moved it since. */ here: boolean; /** How often it was moved, or switched on from elsewhere, since the boot. */ moves: number; /** The effort chosen here, or null for none. */ effort: Effort | null; goals: Goals | null; review: Review | null; disposition: Disposition | null; loop: Loop | null };

type TaskDeps = { readonly store: Store; readonly bus: EventBus; readonly dial: Dial; readonly noPool: string; readonly folder: string; /** '' on a bare folder: nothing can be planned there, whichever door the line came through. */ readonly repo: string; readonly roles: RoleDeps; /** What this machine has signed in, pool or no pool: what the no-pool role table is answered from. */ readonly installed: () => readonly WorkerAdapter[]; readonly onNoPool: (taskId: string) => void; readonly setProfile: TaskControls['setProfile']; readonly setEffort: TaskControls['setEffort']; readonly setFast: (word: string) => Promise<string>; /** The `/suggest` word (task row 96). */ readonly suggestMode: () => SuggestMode; readonly setSuggestMode: (m: SuggestMode) => Promise<void>; readonly shadow: () => ShadowStatus; readonly confirmFullAuto: TaskControls['confirmFullAuto']; /** A tell this repo's runner refused, given to the project the task is in. */ readonly tellAnywhere: (taskId: string, text: string, said: Result<string, string>, by?: TellBy) => Result<string, string> };

/** A resume asked while Briefy stops: its run would be refused, so nothing of it is kept. */
const STOPPING = 'Briefy is stopping; /resume it again once Briefy is back';
/** A start Briefy's own stop refused, said on its row. `queued · ` and no `/resume`, so neither line names a way back
 *  (`core/board.ts namesWayBack`). It promises a start when Briefy is back only where the boot's own test carries the
 *  row back (`restart.ts slotWaiter`); any other row is its owner's at the boot, or waits there with its reason. */
const STOPPED_START = `${QUEUED}Briefy was stopping; this task starts when Briefy is back`;
const STOPPED_UNSTARTED = `${QUEUED}Briefy was stopping; this task did not start`;
const stoppedStart = (o: { readonly store: Store; readonly bus: EventBus }, taskId: string): void => {
  const row = taskIn(o.store, taskId);
  if (row?.state !== 'queued' || row.workerId !== null) return;
  const line = slotWaiter(o.store, { ...row, lastAction: STOPPED_START }) ? STOPPED_START : STOPPED_UNSTARTED;
  rowSaved(o.bus, taskId, moveTask(o, taskId, { lastAction: line }, { type: 'task.alert', kind: 'no-start', detail: line, why: line }));
};
/** What the plan dial does to a resumed task, said in the resume's own answer, so the chat promises nothing the dial
 *  forbids (`modes.ts underPlan`). */
export const UNDER_PLAN = 'the dial is on plan, so it runs read only: its edits are refused until the dial moves off plan';

/** Whether a task the chat files waits on a card before it starts on a key paid per call. A plan's CLI on a key asks at
 *  its own start instead, and only where the user did not choose it (`key-ask.ts`). */
const keyStart = (first: Placement | undefined): boolean => first?.billed === true && !KEYS.some((k) => k.plan.adapter === first.adapter);

export const taskControls = (workers: Workers, d: TaskDeps): TaskControls => {
  const { store, bus, dial, noPool } = d;
  // Without a pool the table still answers from the adapters the machine has: the one fact missing is the pool.
  // Whether the run could start at all is known now, and asked before any word is kept or stop cleared; nobody waits for
  // the run itself. The words go to the task as a tell does, above the line its brief resumes on (`answers.ts ownersWord`).
  const refusedNow = (w: NonNullable<Workers>, taskId: string, row: TaskRow): string | null => {
    const stopping = w.runner.admits(taskId, asMode(row.mode));
    return stopping !== null ? notResumed(taskId, stopping === BY_A_RESTART ? STOPPING : stopping) : lostStart(store, row) ?? dial.review?.filedStarting(taskId) ?? null;
  };
  const resumeNow: TaskControls['resumeNow'] = (taskId, settled = '', by, ownerResume) => {
    if (!workers) return err(noPool);
    const found = workers.runner.resumable(taskId), refused = found.ok ? refusedNow(workers, taskId, found.value) : null;
    const allowed = resumeWithWords({ store, bus }, refused === null ? found : err(refused), { text: settled, by, ownerResume });
    return allowed.ok ? resumeOn({ runner: workers.runner, relaunch: dial.goals?.relaunch, refile: (id, cleared) => dial.review?.resumeFiled(id, cleared) ?? null }, taskId, settled, stopToClear(allowed.value)) : allowed;
  };
  const bare = (against?: string): readonly RoleRow[] => tableRows(assignmentInput({ ...d.roles, adapters: d.installed, outcomes: () => new Map() }), against);
  return {
  roles: (against) => workers?.assign.roles(against) ?? bare(against),
  // `/tell g1 …` keeps your words on the goal (`tell-anywhere.ts tellGoal`); `/tell 3 …` reaches the task wherever it runs.
  tell: (taskId, text, by) => (isGoalId(taskId) ? tellGoal({ store, bus, repo: d.repo }, taskId, typeof by === 'object' ? toldWords({ text, ...by }) : text, by) : d.tellAnywhere(taskId, text, workers ? workers.runner.tell(taskId, text, by) : err(noPool), by)),
  ...screenControls(workers ? workers.runner.screen : null, noPool),
  attach: (taskId) => (workers ? workers.runner.attach(taskId) : err(noPool)),
  detach: (taskId) => (workers ? workers.runner.detach(taskId) : err(noPool)), holding: () => [...(workers?.runner.holding() ?? []), ...(workers?.rooms.holding() ?? [])],
  // `/pause g1` pauses a goal and holds its queued tasks until `/resume g1` (S197); `/pause 3` pauses a task, queued or running.
  leaveForUpdate: (taskId) => workers?.runner.leaveForUpdate(taskId) ?? Promise.resolve(), pause: (taskId, why, by) => (isGoalId(taskId) ? (dial.goals?.pause(taskId, by) ?? err('no goal runner yet')) : !workers ? err(noPool) : by === 'user' ? pausedByUser(store, taskId, { pause: () => workers.runner.pause(taskId, why), onRow: () => pausedOnRow({ store, bus }, taskId, why ?? BY_YOU) }) : workers.runner.pause(taskId, why)), pausing: (taskId) => workers?.runner.pausing(taskId) === true, first: (taskId) => (workers ? workers.runner.first(taskId) : err(noPool)), hold: (taskId, why) => workers?.runner.hold(taskId, why) ?? false,
  // `/kill g1` stops a goal; `/kill 3` stops a task. Both tell the truth about what stopped (M11.5).
  kill: (id, door) => (isGoalId(id) ? (dial.goals?.kill(id) ?? err('no goal runner yet')) : workers ? workers.runner.kill(id, door) : err(noPool)),
  ...roomControls(workers?.rooms ?? null, noPool, () => (d.repo === '' ? greyedClis(roomAdapters(d.installed()).filter((a) => a.room?.onPath?.() !== false)) : [])),
  // A goal on a bare folder is a plan whose every task fails on the spot.
  plan: (line, plan, owner, from) => (d.repo === '' ? err(NOT_A_PROJECT) : (dial.goals?.plan(line, plan, owner ?? line, from) ?? err('the goal runner is not ready yet'))), join: (goalId, brief, mode, after) => dial.goals?.join(goalId, brief, mode, after) ?? err('the goal runner is not ready yet'), recheck: (goalId) => dial.goals?.recheck(goalId) ?? err('the goal runner is not ready yet'),
  pin: (target, adapter) => workers?.assign.pin(target, adapter) ?? err(noPool),
  pins: () => workers?.assign.pins() ?? {},
  // A review on record is read, not bought again, with a pool or without one: `again` is the only way to spend.
  review: async (taskId, again) => (await reviewRead(store, d.repo, taskId, again)) ?? dial.review?.review(taskId) ?? err(noPool),
  reviewMode: () => dial.review?.reviewMode() ?? 'off', reviewing: (taskId) => dial.review?.reviewing(taskId) ?? false,
  setReviewMode: (m) => dial.review?.setReviewMode(m) ?? Promise.resolve(),
  effort: () => dial.effort, setEffort: d.setEffort, setFast: d.setFast,
  suggestMode: d.suggestMode, setSuggestMode: d.setSuggestMode,
  profile: () => dial.profile, dialledHere: () => dial.here, dialMoves: () => dial.moves, setProfile: d.setProfile,
  shadow: d.shadow, confirmFullAuto: d.confirmFullAuto,
  capabilities: async () => ({ browser: (await workers?.browser()) ?? false }),
  billedStart: (mode) => keyStart(workers?.assign.rank({ taskId: '', mode })[0]),
  warm: () => {
    void workers?.pool.warm();
  },
  start: (taskId, line, mode, opts) => {
    if (workers) {
      // Where it starts is kept before anything can refuse it, so a start refused as Briefy stops is taken up from there.
      void keepStart({ store, repo: d.repo }, taskIn(store, taskId), opts?.from);
      if (workers.runner.admits(taskId, mode) === BY_A_RESTART) { stoppedStart({ store, bus }, taskId); return; }
      void workers.runner.run(taskId, line, mode, opts ?? {}).then((ran) => { if (!ran.ok && ran.error === BY_A_RESTART) stoppedStart({ store, bus }, taskId); });
      return;
    }
    // The row is written before the event, or the task reads as waiting instead of failed.
    const saved = moveTask({ store, bus }, taskId, { state: 'failed', fromStates: ['queued'], summary: noPool }, { type: 'task.failed', message: noPool, repo: d.folder });
    if (!rowSaved(bus, taskId, saved)) return;
    // Asking for work in a folder that is not a repo is the moment to offer one.
    d.onNoPool(taskId);
  },
  adapters: () => (workers?.ids() ?? []), notHere: () => (workers ? null : { why: noPool, installed: d.installed().map((a) => a.capability.id) }),
  ...switchDoor(workers, noPool),
  refusedResume: (taskId, ownerResume) => { const found = workers && !isGoalId(taskId) ? resumableRow({ store }, taskId, taskIn(store, taskId)) : err(''), refused = found.ok && (found.value.state === 'paused' || !workers?.runner.running(taskId)) ? refusedResume(store, found.value, ownerResume) : null; return typeof refused === 'string' ? null : refused; }, resumeNow, resume: async (taskId, settled = '', by, ownerResume) => {
    if (isGoalId(taskId)) return dial.goals?.unpause(taskId, ownerResume) ?? err('no goal runner yet');
    const resumed = resumeNow(taskId, settled, by, ownerResume);
    if (!resumed.ok) return resumed;
    const said = `${resumed.value.said}${await movedSince(d.repo, taskIn(store, taskId), { from: resumed.value.from, by })}`;
    return ok(dial.profile === 'plan' ? `${said} · ${UNDER_PLAN}` : said);
  },
  };
};
