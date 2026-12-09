// A running task moved to another model, with the effort it runs at (task row 50; the owner, 2026-10-03: "change the
// model to a different provider, or different model of same provider … extremely fast and smoothly without breaking
// anything", and "set effort as well at the same time"). Two paths, the fast one first:
//   - **the same session**: the adapter takes another model live (`Worker.retarget`) — its next call is the new
//     model's, every turn before it kept, nothing interrupted. Measured 2026-10-03: the stream session's `setModel` 0.9 s with the
//     conversation kept; Codex's thread resumed on another model and effort answered from every turn before it.
//   - **a rotation**: another adapter, or a model the vendor's client refused — the leg is interrupted, the session
//     writes its checkpoint, and the next worker starts on the handoff (`tasks.ts rotate`), on the model named.
// The effort chosen stays with the task: every leg after is tuned to it, over the dial, until a switch says `''`.
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import type { SwitchTo } from '../core/rpc.js';
import { shortOf } from '../providers/models.js';
import { identityOf, type AdapterId, type Worker } from '../workers/adapter.js';
import type { Leased } from '../workers/pool.js';
import type { Store, TaskPatch, TaskRow } from '../memory/store.js';
import { routingRow } from './task-routing.js';
import type { TaskWatch } from './watch.js';

/** A rotation a switch asked for: the adapter, and the model named — absent keeps the rule `pool.rotate` has. */
export type Wanted = { readonly adapter: AdapterId; readonly model?: string };
/** A switch whose adapter the door has found among the offered (`switch-door.ts`). */
export type SwitchOn = Omit<SwitchTo, 'adapter'> & { readonly adapter: AdapterId };

/** What a switch reads of a lease: its worker's live controls, the adapter, the model. */
type Held = Pick<Leased, 'adapter' | 'model'> & { readonly worker: Pick<Worker, 'id' | 'tune' | 'retarget'> };
/** What a switch reads of a task's progress at the leg's end. */
type Going<L> = { readonly taskId: string; readonly lease: L; readonly effort?: string | undefined; readonly watch?: TaskWatch };
/** A move already pending, as the row saves it: the adapter, and the model named or `''`. `read` once the leg's end has
 *  taken it from `switches` (`tasks.ts proceed`) and the rotation onto it is under way: only the row holds it then. */
type Waiting = { readonly adapter: string; readonly model: string; readonly read: boolean };

type Deps<L extends Held> = {
  readonly store?: Pick<Store, 'task' | 'updateTask'>;
  readonly bus: EventBus;
  readonly active: Map<string, L>;
  readonly switches: Map<string, Wanted>;
  readonly told: Map<string, string[]>;
  /** A pause or a switch is refused while the tester writes; null where it is not. */
  readonly blocked: (taskId: string) => Result<string, string> | null;
  readonly allowsModel?: ((taskId: string, model: string | null, adapter?: AdapterId) => boolean) | undefined;
  /** Interrupts the leg, saying `verb`, or says the task is not running. */
  readonly interrupt: (taskId: string, verb: string) => Result<string, string>;
  readonly board: (taskId: string, patch: { readonly model: string }) => void;
};

export type Switcher<L extends Held> = {
  readonly switch: (taskId: string, to: SwitchOn) => Promise<Result<string, string>>;
  /** Recovery may move only this session: a refusal must never rotate onto another login. */
  readonly retarget: (taskId: string, to: SwitchOn) => Promise<Result<string, string>>;
  /** The task's progress with what a switch changed mid-leg: the model its live session moved to, and the effort. */
  readonly held: <P extends Going<L>>(p: P) => P;
};

const named = (model: string | null, effort: string): string => `${model === null ? 'its own model' : shortOf(model)}${effort === '' ? '' : ` · ${effort}`}`;

/** What a rotation writes of the model on the task's row: the one it named; none, on another adapter, clears the one
 *  before's — a switch to another provider used to leave the last model's name on the row. */
export const modelOnRow = (next: Pick<Leased, 'adapter' | 'model'>, was: AdapterId): { readonly model?: string } => (next.model !== null ? { model: next.model } : next.adapter === was ? {} : { model: '' });

/** Whether the switch can be taken on the session the task holds: the same adapter, and a model it keeps or can move to. */
const takesLive = (lease: Held, to: SwitchOn): boolean => to.adapter === lease.adapter && (to.model === undefined || to.model === lease.model || lease.worker.retarget !== undefined);
const switchModel = (lease: Held, to: SwitchOn): string | null => to.model ?? (to.adapter === lease.adapter ? lease.model : null);

export const createSwitcher = <L extends Held>(d: Deps<L>): Switcher<L> => {
  /** By worker id: the model its session was moved to, read into the task's lease at the leg's end. */
  const moved = new Map<string, string>();
  /** The live leg's watch must hear the move before the next usage, including within the same leg. */
  const watches = new WeakMap<Held['worker'], TaskWatch>();
  const efforts = new Map<string, string>();
  const effortOn = (taskId: string): string => efforts.get(taskId) ?? (d.store === undefined ? '' : routingRow(d.store, taskId)?.effort ?? '');
  const save = (taskId: string, patch: TaskPatch): Result<void, string> => {
    const saved = d.store?.updateTask(taskId, patch);
    return saved?.ok === false ? err(`task #${taskId}'s switch could not be saved: ${saved.error.message}`) : ok(undefined);
  };

  const effortFor = (taskId: string, to: SwitchOn): string => {
    if (to.effort === '') efforts.delete(taskId);
    else if (to.effort !== undefined) efforts.set(taskId, to.effort);
    return effortOn(taskId);
  };

  /** The worker the task holds, or why a switch is not taken now: the tester writing, or nothing running. */
  const leaseOf = (taskId: string): Result<L, string> => {
    const refused = d.blocked(taskId);
    if (refused !== null) return err(refused.ok ? refused.value : refused.error);
    const lease = d.active.get(taskId);
    return lease === undefined ? err(`task #${taskId} is not running`) : ok(lease);
  };

  /** The session's next call on `model` — or the vendor's refusal, which sends the switch to a rotation. */
  const moveModel = async (taskId: string, lease: L, model: string): Promise<Result<string, string>> => {
    if (d.allowsModel?.(taskId, model, lease.adapter) === false) return err('this model is excluded for the reviewer');
    if (lease.worker.retarget === undefined) return err('this worker cannot change model live');
    const set = await lease.worker.retarget(model);
    if (!set.ok) return set;
    moved.set(lease.worker.id, model);
    watches.get(lease.worker)?.retarget(model, lease.model);
    d.active.set(taskId, { ...lease, model });
    d.board(taskId, { model });
    return set;
  };

  /** The same adapter, live: the model moved where it differs, the effort set now. */
  const tune = async (lease: L, effort: string): Promise<void> => { await lease.worker.tune?.({ effort: effort === '' ? null : effort }); };
  const livePatch = (taskId: string, lease: L, model: string | null, effort: string): TaskPatch => {
    const row = d.store === undefined ? undefined : routingRow(d.store, taskId);
    return { adapter: lease.adapter, model: model ?? '', effort, switchAdapter: '', switchModel: '', ...((row?.taskPin ?? '') === '' ? {} : { taskPin: identityOf(lease.adapter, model) }) };
  };
  const live = async (taskId: string, lease: L, to: SwitchOn, effort: string): Promise<Result<string, string>> => {
    const model = to.model ?? lease.model;
    const set = model === null || model === lease.model ? ok(model ?? '') : await moveModel(taskId, lease, model);
    if (!set.ok) return set;
    const saved = save(taskId, livePatch(taskId, lease, model, effort));
    if (!saved.ok) return saved;
    d.switches.delete(taskId);
    if (to.effort !== undefined) await tune(lease, effort);
    d.bus.emit({ type: 'worker.retargeted', taskId, workerId: lease.worker.id, model: model ?? '', effort });
    return ok(`task #${taskId} is on ${named(model, effort)} from its next call — the same session, nothing redone`);
  };

  const told = (taskId: string, note: string | undefined): void => {
    const line = note?.trim() ?? '';
    if (line !== '') d.told.set(taskId, [...(d.told.get(taskId) ?? []), line]);
  };

  /** Another adapter, or a model this client would not take live: the leg cut, the checkpoint, and the next worker. */
  const pending = (to: SwitchOn, effort: string): TaskPatch => ({ switchAdapter: to.adapter, switchModel: to.model ?? '', effort });
  const restore = (taskId: string, before: TaskPatch = {}): Result<void, string> =>
    save(taskId, { switchAdapter: before.switchAdapter ?? '', switchModel: before.switchModel ?? '', effort: before.effort ?? '' });
  /** The switch a rotation took: its effort for every leg after, the move the leg's end reads, and its note. */
  const taken = (taskId: string, to: SwitchOn): void => {
    effortFor(taskId, to);
    d.switches.set(taskId, { adapter: to.adapter, ...(to.model === undefined ? {} : { model: to.model }) });
    told(taskId, to.note);
  };
  /** The move a switch before this one left waiting: in this run, or saved on the row until the next worker takes it
   *  (`consumeSwitch`); null when none is. */
  const waiting = (taskId: string, row: TaskRow | undefined): Waiting | null => {
    const was = d.switches.get(taskId);
    if (was !== undefined) return { adapter: was.adapter, model: was.model ?? '', read: false };
    return (row?.switchAdapter ?? '') === '' ? null : { adapter: row?.switchAdapter ?? '', model: row?.switchModel ?? '', read: true };
  };
  const atCheckpoint = (adapter: string, model: string | null, effort: string): string => `${adapter} · ${named(model, effort)} at its checkpoint`;
  /** A switch while a move is pending never cuts the leg again (S258): a second interrupt lands while the worker writes
   *  the first move's checkpoint and fails the task. The same move is already on its way; another takes its place —
   *  until the leg's end has read it: the rotation then holds its target, the next worker clears the row's
   *  (`consumeSwitch`), and an entry in `switches` would cut that worker's first leg unasked. */
  const again = (taskId: string, to: SwitchOn, effort: string, was: Waiting): Result<string, string> => {
    const where = atCheckpoint(to.adapter, to.model ?? null, effort);
    if (was.adapter === to.adapter && was.model === (to.model ?? '') && effort === effortOn(taskId)) return ok(`task #${taskId} is already moving to ${where}`);
    if (was.read) return err(`task #${taskId} is already moving to ${atCheckpoint(was.adapter, was.model === '' ? null : was.model, effortOn(taskId))} — switch again once it has started there`);
    const saved = save(taskId, pending(to, effort));
    if (!saved.ok) return saved;
    taken(taskId, to);
    return ok(`task #${taskId} now moves to ${where} instead — its move already on its way, the leg not cut again`);
  };
  const rotation = (taskId: string, to: SwitchOn, effort: string, why: string): Result<string, string> => {
    const before = d.store === undefined ? undefined : routingRow(d.store, taskId);
    const was = waiting(taskId, before);
    if (was !== null) return again(taskId, to, effort, was);
    const saved = save(taskId, pending(to, effort));
    if (!saved.ok) return saved;
    const asked = d.interrupt(taskId, `moves to ${atCheckpoint(to.adapter, to.model ?? null, effort)}${why}`);
    if (!asked.ok) {
      const restored = restore(taskId, before);
      return restored.ok ? asked : restored;
    }
    taken(taskId, to);
    return asked;
  };

  return {
    retarget: async (taskId, to) => {
      const lease = d.active.get(taskId);
      if (lease === undefined) return err(`task #${taskId} is not running`);
      if (d.allowsModel?.(taskId, switchModel(lease, to), to.adapter) === false) return err('this model is excluded for the reviewer');
      if (!takesLive(lease, to)) return err('this worker cannot change model live');
      const set = await live(taskId, lease, to, to.effort ?? effortOn(taskId));
      if (set.ok) effortFor(taskId, to);
      return set;
    },
    switch: async (taskId, to) => {
      const lease = leaseOf(taskId);
      if (!lease.ok) return lease;
      if (d.allowsModel?.(taskId, switchModel(lease.value, to), to.adapter) === false) return err('this model is excluded for the reviewer');
      const effort = to.effort ?? effortOn(taskId);
      const fast = takesLive(lease.value, to) ? await live(taskId, lease.value, to, effort) : null;
      if (fast?.ok !== true) return rotation(taskId, to, effort, fast === null ? '' : ` (${fast.error})`);
      effortFor(taskId, to);
      told(taskId, to.note);
      return fast;
    },
    held: (p) => {
      if (p.watch !== undefined) watches.set(p.lease.worker, p.watch);
      const model = moved.get(p.lease.worker.id);
      if (model !== undefined && model !== p.lease.model) p.watch?.retarget(model, p.lease.model);
      return { ...p, lease: model === undefined || model === p.lease.model ? p.lease : { ...p.lease, model }, effort: effortOn(p.taskId) || undefined };
    },
  };
};
