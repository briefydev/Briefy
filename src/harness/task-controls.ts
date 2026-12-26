// What a client may do with one attachment's tasks (`TaskControls`): the same table with a pool or without one. Out of
// `boot.ts`, which is at its line cap, so a folder's controls can be built again when it grows into a repo
// (`attach-body.ts`).
import { err, ok, type Result } from '../core/result.js';
import { isGoalId } from '../core/goal.js';
import { toldWords, type EventBus, type TellBy } from '../core/events.js';
import type { Store } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { NOT_A_PROJECT } from '../workers/worktree.js';
import { screenControls } from './screen.js';
import { moveTask, rowSaved } from './task-row.js';
import { tellGoal } from './tell-anywhere.js';
import { greyedClis, roomControls } from './room-controls.js';
import { roomAdapters } from '../workers/index.js';
import { switchDoor } from './switch-door.js';
import { resumeOn } from './goal-waits.js';
import { resumeWithWords } from './task-stop.js';
import { reviewRead } from './findings.js';
import { KEYS } from '../providers/keys.js';
import type { Mode } from '../core/intent.js';
import { roleOfMode, tableRows, type RoleRow } from './roles.js';
import { assignmentInput } from './assign.js';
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

/** **What the plan dial does to a resumed task, said where it resumes** (the walk, 2026-11-30): the chat said "the end card
 *  is going onto the Short", resumed #2 under plan, and learnt only a turn later that plan refused every edit
 *  (`modes.ts underPlan`). The resume's own answer carries the fact, so the chat promises nothing the dial forbids. */
export const UNDER_PLAN = 'the dial is on plan, so it runs read only: its edits are refused until the dial moves off plan';

/** Whether a task the chat files would start on a key paid per call. Codex runs on the plan or on the key under one name:
 *  a user who chose it, and saw what pays, is asked nothing more; a worker that only follows the chat is. */
const keyStart = (assign: NonNullable<Workers>['assign'], mode: Mode): boolean => {
  const first = assign.rank({ taskId: '', mode })[0], by = assign.roles().find((r) => r.role === roleOfMode(mode))?.by;
  return first?.billed === true && (by === 'follows the model you chose' || !KEYS.some((k) => k.plan.adapter === first.adapter));
};

export const taskControls = (workers: Workers, d: TaskDeps): TaskControls => {
  const { store, bus, dial, noPool } = d;
  // Without a pool the table still answers from the adapters the machine has: the one fact missing is the pool.
  const bare = (against?: string): readonly RoleRow[] => tableRows(assignmentInput({ ...d.roles, adapters: d.installed, outcomes: () => new Map() }), against);
  return {
  roles: (against) => workers?.assign.roles(against) ?? bare(against),
  // `/tell g1 …` keeps your words on the goal (`tell-anywhere.ts tellGoal`); `/tell 3 …` reaches the task wherever it runs.
  tell: (taskId, text, by) => (isGoalId(taskId) ? tellGoal({ store, bus, repo: d.repo }, taskId, typeof by === 'object' ? toldWords({ text, ...by }) : text, by) : d.tellAnywhere(taskId, text, workers ? workers.runner.tell(taskId, text, by) : err(noPool), by)),
  ...screenControls(workers ? workers.runner.screen : null, noPool),
  attach: (taskId) => (workers ? workers.runner.attach(taskId) : err(noPool)),
  detach: (taskId) => (workers ? workers.runner.detach(taskId) : err(noPool)), holding: () => [...(workers?.runner.holding() ?? []), ...(workers?.rooms.holding() ?? [])],
  // `/pause g1` pauses a goal and holds its queued tasks until `/resume g1` (S197); `/pause 3` pauses a task, queued or running.
  leaveForUpdate: (taskId) => workers?.runner.leaveForUpdate(taskId) ?? Promise.resolve(), pause: (taskId, why) => (isGoalId(taskId) ? (dial.goals?.pause(taskId) ?? err('no goal runner yet')) : workers ? workers.runner.pause(taskId, why) : err(noPool)), pausing: (taskId) => workers?.runner.pausing(taskId) === true, first: (taskId) => (workers ? workers.runner.first(taskId) : err(noPool)), hold: (taskId, why) => workers?.runner.hold(taskId, why) ?? false,
  // `/kill g1` stops a goal; `/kill 3` stops a task. Both tell the truth about what stopped (M11.5).
  kill: (id, door) => (isGoalId(id) ? (dial.goals?.kill(id) ?? err('no goal runner yet')) : workers ? workers.runner.kill(id, door) : err(noPool)),
  ...roomControls(workers?.rooms ?? null, noPool, () => (d.repo === '' ? greyedClis(roomAdapters(d.installed()).filter((a) => a.room?.onPath?.() !== false)) : [])),
  // A goal on a bare folder is a plan whose every task fails on the spot.
  plan: (line, plan, owner, from) => (d.repo === '' ? err(NOT_A_PROJECT) : (dial.goals?.plan(line, plan, owner ?? line, from) ?? err('the goal runner is not ready yet'))), join: (goalId, brief, mode, after) => dial.goals?.join(goalId, brief, mode, after) ?? err('the goal runner is not ready yet'), recheck: (goalId) => dial.goals?.recheck(goalId) ?? err('the goal runner is not ready yet'),
  pin: (target, adapter) => workers?.assign.pin(target, adapter) ?? err(noPool),
  pins: () => workers?.assign.pins() ?? {},
  // **A review already on record is read, not bought again** (2026-09-22 drive, row 2): `/review 6` filed a
  // second paid review over three `must-fix` sitting in the store. Reading needs no pool, so it answers above
  // the loop — a repo whose adapters have gone can still read what was found. `again` is the only way to spend.
  review: async (taskId, again) => (await reviewRead(store, d.repo, taskId, again)) ?? dial.review?.review(taskId) ?? err(noPool),
  reviewMode: () => dial.review?.reviewMode() ?? 'off', reviewing: (taskId) => dial.review?.reviewing(taskId) ?? false,
  setReviewMode: (m) => dial.review?.setReviewMode(m) ?? Promise.resolve(),
  effort: () => dial.effort, setEffort: d.setEffort, setFast: d.setFast,
  suggestMode: d.suggestMode, setSuggestMode: d.setSuggestMode,
  profile: () => dial.profile, dialledHere: () => dial.here, dialMoves: () => dial.moves, setProfile: d.setProfile,
  shadow: d.shadow, confirmFullAuto: d.confirmFullAuto,
  capabilities: async () => ({ browser: (await workers?.browser()) ?? false }),
  billedStart: (mode) => workers !== null && keyStart(workers.assign, mode),
  warm: () => {
    void workers?.pool.warm();
  },
  start: (taskId, line, mode, opts) => {
    if (workers) {
      void workers.runner.run(taskId, line, mode, opts ?? {});
      return;
    }
    // The row is written before the event, or the task sits at its schema default — `queued`, no adapter —
    // and reads as waiting forever instead of failed (§13: task #5 in the owner's own store).
    const saved = moveTask({ store, bus }, taskId, { state: 'failed', fromStates: ['queued'], summary: noPool }, { type: 'task.failed', message: noPool, repo: d.folder });
    if (!rowSaved(bus, taskId, saved)) return;
    // The row still fails, exactly as before — but asking for work in a folder that is not a repo is the moment
    // the offer is *about*, so it is raised here rather than leaving a dead end with a sentence on it.
    d.onNoPool(taskId);
  },
  adapters: () => (workers?.ids() ?? []), notHere: () => (workers ? null : { why: noPool, installed: d.installed().map((a) => a.capability.id) }),
  ...switchDoor(workers, noPool),
  resume: (taskId, settled = '', by, ownerResume) => {
    if (isGoalId(taskId)) return Promise.resolve(dial.goals?.unpause(taskId) ?? err('no goal runner yet')); if (!workers) return Promise.resolve(err(noPool));
    // The run takes minutes and nobody waits for it, but whether it could start at all is known now — saying
    // "resumes from its last checkpoint" about a task that does not exist is the bug this replaces (§13).
    const allowed = resumeWithWords({ store, bus }, workers.runner.resumable(taskId), { text: settled, by, ownerResume });
    if (!allowed.ok) return Promise.resolve(err(allowed.error));
    // Said to the task as a tell is, so the brief it resumes on carries them above its line (`answers.ts ownersWord`,
    // S97): #279's "Take your option (a), I authorise it" rode only the handoff, below "never edit a test".
    const resumed = resumeOn({ runner: workers.runner, relaunch: dial.goals?.relaunch, refile: (id) => dial.review?.resumeFiled(id) ?? null }, taskId, settled);
    return Promise.resolve(ok(dial.profile === 'plan' ? `${resumed} · ${UNDER_PLAN}` : resumed));
  },
  };
};
