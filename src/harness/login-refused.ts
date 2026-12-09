// **A login or a key the vendor refused is not the work failing** (#180, #181 and #183, 2026-10-13: one refused API key,
// three tasks failed the same way, each a fresh start the key could never pass). When its selected route is refused, the task pauses with the fix in its words — paste a working key, or sign in again — and
// `/resume` takes it up. Nothing moves it to another way of paying by itself: plan or key is the owner's choice.
import { attempt, err, tryCatch, type Result } from '../core/result.js';
import type { Report } from '../workers/report.js';
import { NO_WORKER, type Placement } from './assign.js';
import type { Quota } from './quota.js';
import { loginFailed } from './front-session.js';
import { pausedBy, pausedOutcome, waiting, type Progress, type TaskRunnerOptions } from './legs.js';
import { apiLimits, KEYS, spentPlanIn } from '../providers/keys.js';
import type { Asker } from './ask.js';
import { roleLogins, type LoginRow } from '../providers/native-chat.js';
import type { AuthStatus } from '../providers/auth.js';
import { holdsPlan, planStatus } from '../providers/chatgpt-plan.js';
import { asAdapterId, type WorkerAdapter } from '../workers/adapter.js';
import { roleOfMode } from './roles.js';
import { attributionOf, markOf } from './root-cause.js';
import { waitFor } from '../core/wait.js';
import type { Store, TaskRow } from '../memory/store.js';
import { asMode, type Mode } from '../core/intent.js';
import type { Stamped } from '../core/events.js';
import { pausedByOwner } from './park.js';
import { goalShut } from './goal-waits.js';

const SAID_CHARS = 120;

/** Why an adapter produced nothing, in our words when we know them: a lapsed login is not a vendor's error dump, it is
 *  one fact with one fix (R27, the owner: "my model is selected — why is another one prompting?"). `codex → raw-ollama
 *  · couldn't start`: the pair the conversation draws (UITodo C). The vendor's own exit text is trimmed here, at the
 *  source, and rides `why` to the transcript alone. */
export const noStart = (adapter: string, next: string, error: string): { readonly detail: string; readonly why: string } =>
  loginFailed(error) ? { detail: `${adapter} → ${next} · not signed in — its login lapsed`, why: '' } : { detail: `${adapter} → ${next} · couldn't start`, why: error };

/** A refusal at start or mid-task pauses with its fix; anything else stands — and so
 *  does a machine with no worker at all, whose own words already say how to add one (`assign.ts NO_WORKER`). */
export const refusedLogin = (last: Result<Report, string>, quota = false): Result<Report, string> => {
  if (last.ok || last.error === NO_WORKER) return last;
  if (quota || spentPlanIn(last.error) !== undefined) return err(pausedOutcome('— the selected route refused more usage; choose another login or plan explicitly, or /resume after its limit resets'));
  if (!loginFailed(last.error)) return last;
  const said = (last.error.split('\n')[0] ?? '').trim().slice(0, SAID_CHARS);
  return err(pausedOutcome(`— the vendor refused its login (“${said}”): paste a working key with /key, or sign in again`));
};

/** A refusal is the owner's decision. Answering acknowledges the hold; it never chooses a new billing route. */
const askRefused = (asker: Pick<Asker, 'ask' | 'pending'>, signature: string, why: string): string => {
  const id = `route-refused:${markOf(signature)}`;
  if (!asker.pending().some((q) => q.questionId === id)) {
    void asker.ask(`${why}\n\nAffected tasks are held on their selected routes. Resolve the diagnostic above, then check again. Briefy keeps the selected login and billing route.`, ['Check again', 'Keep paused'], { id, kind: 'question', stopsWithTurn: id, kept: true });
  }
  return id;
};

/** The same hold before spawning and after any refusal, including one after useful work. */
const quotaRefused = (quota: Quota, adapter: Placement['adapter'], last: Result<Report, string> | undefined): boolean =>
  last === undefined ? quota.load(adapter) === Number.POSITIVE_INFINITY : !last.ok && quota.refused(adapter, last.error);

const routeRefused = (o: { readonly pick: Pick<Placement, 'adapter'> | undefined; readonly last?: Result<Report, string>; readonly stopped: boolean; readonly quota: Quota }): Result<Report, string> | null => {
  if (o.stopped || o.pick === undefined) return null;
  const last = o.last ?? err('the selected route has refused usage');
  if (last.ok) return null;
  if (pausedBy(last.error) !== null) return null;
  const quota = quotaRefused(o.quota, o.pick.adapter, o.last);
  if (o.last === undefined && !quota) return null;
  const cap = apiLimits.get(o.pick.adapter);
  if (cap !== null) return err(pausedOutcome(`— ${apiLimits.said(cap)}`));
  const held = refusedLogin(last, quota);
  if (held === last) return null;
  return held;
};

type HeldRoute = { readonly pick: Placement; readonly mode: Mode; readonly outcome: string; readonly card: string; readonly quota: boolean };
type Alert = Extract<Stamped, { type: 'task.alert' }>;
const restoredRoute = (e: Alert, row: TaskRow): HeldRoute => {
  const kept = e.routeHold;
  const adapter = asAdapterId(kept?.adapter ?? '');
  if (kept === undefined || adapter === null || asMode(row.mode) !== row.mode || pausedBy(kept.outcome) === null || e.wait?.kind !== 'card') throw new Error(`invalid incident route for task #${row.id}`);
  const { model, billed, outcome, quota } = kept;
  return { pick: { adapter, model, ...(billed === undefined ? {} : { billed }) }, mode: asMode(row.mode), outcome, quota, card: e.wait.on };
};
const forgetCard = (records: Map<string, HeldRoute>, card: string, kept?: (id: string) => void): void => {
  for (const [id, route] of records) if (route.card === card) { records.delete(id); kept?.(id); }
};
const replayHold = (records: Map<string, HeldRoute>, candidates: ReadonlyMap<string, TaskRow>, e: Stamped): void => {
  if (e.type === 'question.answered') {
    if (e.answer === 'Keep paused') forgetCard(records, e.questionId);
    return;
  }
  if (e.type === 'task.resumed') { records.delete(e.taskId); return; }
  if (e.type !== 'task.alert') return;
  if (e.wait?.kind === 'held') { records.delete(e.taskId); return; }
  const row = candidates.get(e.taskId);
  if (row !== undefined && e.routeHold !== undefined) records.set(e.taskId, restoredRoute(e, row));
};
const recordedHolds = (store: Store): ReadonlyMap<string, HeldRoute> => {
  const rows = store.tasks();
  if (!rows.ok) throw rows.error;
  const candidates = new Map(rows.value.filter((r) => r.state === 'paused' && r.room === '').map((r) => [r.id, r]));
  const records = new Map<string, HeldRoute>(), pageSize = 2000;
  let seq = 0;
  while (candidates.size > 0) {
    const page = store.recent(['task.alert', 'task.resumed', 'question.answered'], pageSize, undefined, { seq, order: 'oldest' });
    if (!page.ok) throw page.error;
    for (const e of page.value) replayHold(records, candidates, e);
    const last = page.value.at(-1);
    if (page.value.length < pageSize || last === undefined) break;
    seq = last.seq + 1;
  }
  return records;
};
type HoldOptions = Pick<TaskRunnerOptions, 'store' | 'bus' | 'asker' | 'quota' | 'login' | 'loginEvents'> & {
  readonly current: (taskId: string, mode: Mode) => Placement | undefined;
  readonly resume: (taskId: string, outcome: string) => Promise<void>;
  readonly killed?: (taskId: string) => boolean;
  readonly idle?: (taskId: string) => Promise<unknown> | undefined;
};
type RefusalCheck = { readonly taskId: string; readonly pick: Placement | undefined; readonly mode: Mode; readonly last?: Result<Report, string>; readonly killed?: boolean };
type PlacedCheck = RefusalCheck & { readonly pick: Placement };
type Refusal = Result<Report, string> | null;
type RouteRefusals = {
  /** A start with no diagnostic or refusal reaches the slot queue in the same turn. */
  readonly check: (input: RefusalCheck) => Promise<Refusal> | null;
  readonly recheck: (card?: string) => Promise<void>;
  /** After checkout and goal recovery, rebuild the recorded incident holds and use the same diagnostic gate. */
  readonly restore: () => void;
  readonly stop: () => void;
};

/** Boot supplies the same role doctor; injected adapters are stand-ins, never host login probes. */
export const workerLoginCheck = (o: { readonly adapters?: readonly WorkerAdapter[] }, auth: AuthStatus, deps: Pick<HoldOptions, 'store' | 'loginEvents'> & { readonly ownCalls: () => boolean }): Pick<TaskRunnerOptions, 'login' | 'loginEvents'> =>
  o.adapters === undefined ? { ...(deps.loginEvents === undefined ? {} : { loginEvents: deps.loginEvents }), login: async (pick, role) => {
    const rows = await roleLogins([{ role, model: `${pick.adapter}:${pick.model ?? ''}` }], auth, { held: holdsPlan(deps.store), signedIn: planStatus(deps.store).signedIn }, { ownCalls: deps.ownCalls(), freshSession: true });
    return rows[0] ?? { ready: false, line: `${role}: sign-in diagnostics returned no route` };
  } } : {};

export const workerRoute = (p: Pick<Progress, 'lease'>): Placement => ({
  adapter: p.lease.adapter, model: p.lease.model, ...(p.lease.worker.capability.quota === 'api' ? { billed: true } : {}),
});

/** Group models and API adapters that use the same key; keep private, installed and plan logins separate. */
const loginRoute = (pick: Placement): string => {
  const key = KEYS.find((k) => k.worker === pick.adapter || k.cli === pick.adapter);
  return key === undefined ? pick.adapter : `key:${key.vendor}`;
};
const sameRoute = (a: Placement, b: Placement | undefined): boolean =>
  a.adapter === b?.adapter && a.model === b.model && a.billed === b.billed;

/** Admission and refusals use the doctor's facts and the shared attribution decision. Recovery is driven by the
 *  existing settings/card events, never another poller; only holds we placed, still on that route, may resume. */
export const createRouteRefusals = (o: HoldOptions): RouteRefusals => {
  const held = new Map<string, HeldRoute>();
  let stopped = false;
  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;
  const inactive = (id: string): boolean => stopped || o.killed?.(id) === true;
  const diagnose = async (pick: Placement, mode: Mode): Promise<LoginRow | undefined> => {
    const login = o.login;
    if (login === undefined) return undefined;
    const read = await tryCatch(() => login(pick, roleOfMode(mode)));
    return read.ok ? read.value : { ready: false, line: `sign-in diagnostics unavailable: ${read.error.message}` };
  };
  const hold = (input: PlacedCheck, outcome: string, diagnostic: LoginRow | undefined, quota = false): void => {
    const { taskId, pick, mode } = input;
    const route = loginRoute(pick);
    const decision = attributionOf({ message: outcome, incident: `${quota ? 'quota' : 'sign-in'}:${route}`, wait: quota ? waitFor.quota() : waitFor.vendor(route) });
    if (decision.kind !== 'outside') return;
    const detail = diagnostic === undefined ? `${roleOfMode(mode)}: ${pick.adapter}:${pick.model ?? ''} — ${outcome}` : `${diagnostic.line}\n${outcome}`;
    const card = askRefused(o.asker, decision.signature, detail);
    held.set(taskId, { pick, mode, outcome, card, quota });
    waiting(o, taskId, detail, { wait: waitFor.card(card), why: decision.signature, routeHold: { ...pick, outcome, quota } });
  };
  const stillHeld = (id: string, route: HeldRoute): boolean => {
    if (inactive(id) || held.get(id) !== route || !sameRoute(route.pick, o.current(id, route.mode))) return false;
    const read = o.store.task(id);
    if (!read.ok) throw read.error;
    const state = read.value;
    return state?.state === 'paused' && state.summary === route.outcome;
  };
  const needsHold = (route: HeldRoute, diagnostic: LoginRow | undefined): boolean =>
    diagnostic?.ready !== true || (route.quota && o.quota.load(route.pick.adapter) === Number.POSITIVE_INFINITY);
  const goalAllows = (id: string): boolean => {
    const row = o.store.task(id);
    if (!row.ok) throw row.error;
    if (row.value?.goalId === null || row.value === null) return true;
    const goal = o.store.goal(row.value.goalId);
    if (!goal.ok) throw goal.error;
    return goalShut(goal.value) === null && (goal.value === null || !pausedByOwner(goal.value));
  };
  const eligible = (id: string, route: HeldRoute): boolean => {
    if (stillHeld(id, route)) return goalAllows(id);
    held.delete(id);
    return false;
  };
  const recoverOne = async (id: string, route: HeldRoute): Promise<void> => {
    await o.idle?.(id);
    if (!eligible(id, route)) return;
    const diagnostic = await diagnose(route.pick, route.mode);
    if (!eligible(id, route)) return;
    if (needsHold(route, diagnostic)) { hold({ taskId: id, ...route }, route.outcome, diagnostic, route.quota); return; }
    held.delete(id);
    void tryCatch(() => o.resume(id, route.outcome)).then((resumed) => {
      if (!resumed.ok && !inactive(id)) waiting(o, id, `sign-in recovered; resume failed: ${resumed.error.message}`, { wait: waitFor.held('') });
    });
  };
  const recover = async (card?: string): Promise<void> => {
    if (stopped || o.login === undefined) return;
    const cards = new Set([...held.values()].map((r) => r.card));
    for (const [id, route] of [...held]) {
      if (card === undefined || route.card === card) await recoverOne(id, route);
    }
    for (const id of cards) if (![...held.values()].some((r) => r.card === id)) o.asker.withdraw(id);
  };
  const refresh = (card?: string): Promise<void> => {
    if (refreshing !== null) { refreshAgain = true; return refreshing; }
    refreshing = recover(card).finally(() => {
      refreshing = null;
      if (!refreshAgain || stopped) return;
      refreshAgain = false;
      return refresh();
    });
    return refreshing;
  };
  const recheck = (card?: string): void => {
    void tryCatch(() => refresh(card)).then((r) => { if (!r.ok) o.bus.emit({ type: 'task.alert', taskId: '', kind: 'no-start', detail: `sign-in recovery failed: ${r.error.message}` }); });
  };
  let restored = false;
  const restore = (): void => {
    if (stopped || restored) return;
    const read = attempt(() => {
      for (const [id, route] of recordedHolds(o.store)) {
        held.set(id, route);
        if (!stillHeld(id, route)) { held.delete(id); continue; }
        hold({ taskId: id, ...route }, route.outcome, undefined, route.quota);
      }
      restored = true;
    });
    if (!read.ok) o.bus.emit({ type: 'task.alert', taskId: '', kind: 'no-start', detail: `sign-in recovery failed: ${read.error.message}` });
    else recheck();
  };
  const quotaRecovered = (e: Extract<Stamped, { type: 'worker.quota' }>): boolean =>
    e.status !== 'rejected' && [...held.values()].some((r) => r.quota && r.pick.adapter === e.adapter);
  const answered = (e: Extract<Stamped, { type: 'question.answered' }>): void => {
    if (![...held.values()].some((r) => r.card === e.questionId)) return;
    if (e.answer === 'Check again') recheck(e.questionId);
    else if (e.answer === 'Keep paused') forgetCard(held, e.questionId, (id) => { waiting(o, id, 'kept paused by you', { wait: waitFor.held('') }); });
  };
  const off = (o.loginEvents ?? o.bus).subscribe((e) => {
    if (e.type === 'goal.resumed') { recheck(); return; }
    if (e.type === 'settings.changed') recheck();
    if (e.type === 'worker.quota' && quotaRecovered(e)) recheck();
    if (e.type === 'question.answered') answered(e);
  });
  const quotaIncident = (input: PlacedCheck): boolean => {
    if (input.last === undefined) return true;
    return (!input.last.ok && spentPlanIn(input.last.error) !== undefined) || o.quota.load(input.pick.adapter) === Number.POSITIVE_INFINITY;
  };
  const recordRefusal = async (input: PlacedCheck, refused: Result<Report, string>): Promise<Refusal> => {
    if (refused.ok || apiLimits.get(input.pick.adapter) !== null) return refused;
    const diagnostic = await diagnose(input.pick, input.mode);
    if (!inactive(input.taskId)) hold(input, refused.error, diagnostic, quotaIncident(input));
    return refused;
  };
  return {
    check: (input) => {
      const { taskId, pick, mode, last } = input;
      if (inactive(taskId) || input.killed === true || pick === undefined) return null;
      const placed = { ...input, pick };
      const refused = routeRefused({ pick, ...(last === undefined ? {} : { last }), stopped: false, quota: o.quota });
      if (refused !== null) return recordRefusal(placed, refused);
      if (last !== undefined || o.login === undefined) return null;
      return diagnose(pick, mode).then((diagnostic) => {
        if (inactive(taskId) || diagnostic === undefined || diagnostic.ready) return null;
        const outcome = pausedOutcome(`— ${diagnostic.line}`);
        hold(placed, outcome, diagnostic);
        return err(outcome);
      });
    },
    recheck: refresh, restore,
    stop: (): void => { stopped = true; off(); held.clear(); },
  };
};
