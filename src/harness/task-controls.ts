// What a client may do with one attachment's tasks (`TaskControls`): the same table with a pool or without one. Out of
// `boot.ts`, which is at its line cap, so a folder's controls can be built again when it grows into a repo
// (`attach-body.ts`).
import { err, ok, type Result } from '../core/result.js';
import { isGoalId } from '../core/goal.js';
import type { EventBus } from '../core/events.js';
import type { OwnCallsWord } from '../core/config.js';
import type { Store } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { NOT_A_PROJECT } from '../workers/worktree.js';
import { screenControls } from './screen.js';
import { rowSaved } from './row-news.js';
import { tellGoal } from './tell-anywhere.js';
import { greyedClis, roomControls } from './room-controls.js';
import { roomAdapters } from '../workers/index.js';
import { switchDoor } from './switch-door.js';
import { admitResume, resumeOn } from './goal-waits.js';
import { reviewRead } from './findings.js';
import { tableRows, type RoleRow } from './roles.js';
import type { Goals } from './goals.js';
import type { Review } from './review.js';
import type { Disposition } from './disposition.js';
import type { Loop } from './learned.js';
import type { Effort } from './effort-dial.js';
import type { TestsMode } from './tests-mode.js';
import type { SuggestMode } from './suggest-mode.js';
import type { Profile } from './modes.js';
import type { ShadowStatus } from './shadow.js';
import type { RoleDeps, Workers } from './booted.js';

/** `dial` is the live holder for what boots after the controls do: the profile knob and the goal runner. */
export type Dial = { profile: Profile; effort: Effort; goals: Goals | null; review: Review | null; disposition: Disposition | null; loop: Loop | null };

type TaskDeps = { readonly store: Store; readonly bus: EventBus; readonly dial: Dial; readonly noPool: string; readonly folder: string; /** '' on a bare folder: nothing can be planned there, whichever door the line came through. */ readonly repo: string; readonly roles: RoleDeps; /** What this machine has signed in, pool or no pool: what the no-pool role table is answered from. */ readonly installed: () => readonly WorkerAdapter[]; readonly onNoPool: (taskId: string) => void; readonly setProfile: (p: Profile) => void; readonly setEffort: TaskControls['setEffort']; readonly setFast: (word: string) => Promise<string>; /** The `/tests` word (task row 60): read live, kept in the config. */ readonly testsMode: () => TestsMode; readonly setTestsMode: (m: TestsMode) => Promise<void>; /** The `/suggest` word (task row 96). */ readonly suggestMode: () => SuggestMode; readonly setSuggestMode: (m: SuggestMode) => Promise<void>; readonly ownCalls: () => boolean; readonly setOwnCalls: (said: OwnCallsWord) => Promise<void>; readonly shadow: () => ShadowStatus; readonly confirmFullAuto: () => Promise<Result<string, string>>; /** A tell this repo's runner refused, given to the project the task is in. */ readonly tellAnywhere: (taskId: string, text: string, said: Result<string, string>, by?: 'briefy') => Result<string, string> };

/** **What the plan dial does to a resumed task, said where it resumes** (the walk, 2026-11-30): the chat said "the end card
 *  is going onto the Short", resumed #2 under plan, and learnt only a turn later that plan refused every edit
 *  (`modes.ts underPlan`). The resume's own answer carries the fact, so the chat promises nothing the dial forbids. */
export const UNDER_PLAN = 'the dial is on plan, so it runs read only: its edits are refused until the dial moves off plan';

export const taskControls = (workers: Workers, d: TaskDeps): TaskControls => {
  const { store, bus, dial, noPool } = d;
  // Without a pool the table still answers, **from the adapters the machine has**. It was answered from none: a
  // pick for a spawning role in a bare folder came back `fell back — not installed any more`, with no model on
  // the row and nothing lit in the picker (the owner's V_test, 2026-09-21) — a pool the folder cannot boot read
  // as a machine with nothing on it. The one fact that is missing here is the pool, and `start` says so.
  const bare = (against?: string): readonly RoleRow[] => tableRows({ chosen: d.roles.chosen(), taskPin: '', repoPin: '', measured: [], adapters: d.installed().map((a) => ({ id: a.capability.id, models: a.capability.models, ...(a.capability.quota === 'api' ? { billed: true } : {}) })), fronts: d.roles.fronts(), front: d.roles.front(), workerModel: d.roles.workerModel() }, against);
  return {
  roles: (against) => workers?.assign.roles(against) ?? bare(against),
  // `/tell g1 …` keeps your words on the goal (`tell-anywhere.ts tellGoal`); `/tell 3 …` reaches the task wherever it runs.
  tell: (taskId, text, by) => (isGoalId(taskId) ? tellGoal({ store, bus, repo: d.repo }, taskId, text, by) : d.tellAnywhere(taskId, text, workers ? workers.runner.tell(taskId, text, by) : err(noPool), by)),
  ...screenControls(workers ? workers.runner.screen : null, noPool),
  attach: (taskId) => (workers ? workers.runner.attach(taskId) : err(noPool)),
  detach: (taskId) => (workers ? workers.runner.detach(taskId) : err(noPool)), holding: () => [...(workers?.runner.holding() ?? []), ...(workers?.rooms.holding() ?? [])],
  // `/pause g1` pauses a goal and holds its queued tasks until `/resume g1` (S197); `/pause 3` pauses a task, queued or running.
  leaveForUpdate: (taskId) => workers?.runner.leaveForUpdate(taskId) ?? Promise.resolve(), pause: (taskId, why) => (isGoalId(taskId) ? (dial.goals?.pause(taskId) ?? err('no goal runner yet')) : workers ? workers.runner.pause(taskId, why) : err(noPool)), first: (taskId) => (workers ? workers.runner.first(taskId) : err(noPool)), hold: (taskId, why) => workers?.runner.hold(taskId, why) ?? false,
  // `/kill g1` stops a goal; `/kill 3` stops a task. Both tell the truth about what stopped (M11.5).
  kill: (id, door) => (isGoalId(id) ? (dial.goals?.kill(id) ?? err('no goal runner yet')) : workers ? workers.runner.kill(id, door) : err(noPool)),
  ...roomControls(workers?.rooms ?? null, noPool, () => (d.repo === '' ? greyedClis(roomAdapters(d.installed()).filter((a) => a.room?.onPath?.() !== false)) : [])),
  // The composer's line meets the git question in `delegated`; `/plan`, the `goal.plan` wire and the delegate
  // tool reach here directly, and a goal on a bare folder is a plan whose every task fails on the spot.
  plan: (line, owner, parent) => (d.repo === '' ? err(NOT_A_PROJECT) : (dial.goals?.plan(line, owner ?? line, parent) ?? err('the planner is not ready yet'))), join: (goalId, brief, mode, after) => dial.goals?.join(goalId, brief, mode, after) ?? err('the goal runner is not ready yet'), recheck: (goalId) => dial.goals?.recheck(goalId) ?? err('the goal runner is not ready yet'),
  pin: (target, adapter) => workers?.assign.pin(target, adapter) ?? err(noPool),
  pins: () => workers?.assign.pins() ?? {},
  // **A review already on record is read, not bought again** (2026-09-22 drive, row 2): `/review 6` filed a
  // second paid review over three `must-fix` sitting in the store. Reading needs no pool, so it answers above
  // the loop — a repo whose adapters have gone can still read what was found. `again` is the only way to spend.
  review: async (taskId, again) => (await reviewRead(store, d.repo, taskId, again)) ?? dial.review?.review(taskId) ?? err(noPool),
  reviewMode: () => dial.review?.reviewMode() ?? 'off', reviewing: (taskId) => dial.review?.reviewing(taskId) ?? false,
  setReviewMode: (m) => dial.review?.setReviewMode(m) ?? Promise.resolve(),
  effort: () => dial.effort, setEffort: d.setEffort, setFast: d.setFast,
  testsMode: d.testsMode, setTestsMode: d.setTestsMode, suggestMode: d.suggestMode, setSuggestMode: d.setSuggestMode, ownCalls: d.ownCalls, setOwnCalls: d.setOwnCalls,
  profile: () => dial.profile, setProfile: d.setProfile,
  shadow: d.shadow, confirmFullAuto: d.confirmFullAuto,
  capabilities: async () => ({ browser: (await workers?.browser()) ?? false }),
  billedStart: (mode) => workers?.assign.rank({ taskId: '', mode })[0]?.billed === true,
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
    const saved = store.writeRowEvent({ kind: 'task', id: taskId, patch: { state: 'failed', fromStates: ['queued'], summary: noPool } }, { type: 'task.failed', taskId, message: noPool, repo: d.folder, at: Date.now() }, bus.inject);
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
    const allowed = admitResume({ store, bus }, workers.runner.resumable(taskId), { text: settled, by, ownerResume });
    if (!allowed.ok) return Promise.resolve(err(allowed.error));
    // Said to the task as a tell is, so the brief it resumes on carries them above its line (`answers.ts ownersWord`,
    // S97): #279's "Take your option (a), I authorise it" rode only the handoff, below "never edit a test".
    const resumed = resumeOn({ runner: workers.runner, relaunch: dial.goals?.relaunch, refile: (id) => dial.review?.resumeFiled(id) ?? null }, taskId, settled, allowed.value.owed);
    return Promise.resolve(ok(dial.profile === 'plan' ? `${resumed} · ${UNDER_PLAN}` : resumed));
  },
  };
};
