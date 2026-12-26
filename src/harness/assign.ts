// Which model takes a task, and why (A6, pain 4; 16.5): the role table decides *what* should answer — the
// worker for work, the reviewer for a review — and one comparator over demotions decides what actually can:
// the vendor's word on quota first, then the role's adapter, then your cost policy, then measured load, then
// the order the adapters were declared. Nothing is ever excluded: a demoted adapter still takes the task when
// it is the only one that can. Pins, the model you chose and what this repo has measured all live in the role
// table, so the reason on the row and `/models` cannot disagree — they did, for a day (plan.md 25.18).
import { clearRole } from '../core/commands.js';
import type { Mode } from '../core/intent.js';
import { err, ok, type Result } from '../core/result.js';
import { asAdapterId, identityOf, isRawAdapter, listOf, splitIdentity, type AdapterId, type AdapterList, type WorkerAdapter } from '../workers/adapter.js';
import { LIGHT_NOTE, lightFits, type RepoPolicy } from './light.js';
import { parkedWorkers, planWorkerOf, sameKey } from '../providers/keys.js';
import type { Quota } from './quota.js';
import { LOST_BY, modelForRole, roleOfMode, roleRows, tableRows, workerModelOn, YOURS, type Role, type RoleInput, type RoleRow } from './roles.js';
import type { WorkerModel } from './worker-model.js';
import type { Outcomes } from '../memory/task-state.js';
import type { Store } from '../memory/store.js';
import type { Heard } from '../memory/work-origin.js';
import type { TaskControls } from '../tools/types.js';
import { createTaskPins, savedRoute } from './task-routing.js';
import { fitDiscovered } from './discovery.js';
export type { Outcomes } from '../memory/task-state.js';

/** What a task says when nothing here can run it (task row 109): a daemon boots its pool with no login yet, so a key given
 *  while it runs is a worker at once — and until then, this is the task's own answer. **True with a key on, too**
 *  (2026-11-27): a key runs only what you put on it (`yours` below), so a machine whose chat is a CLI that runs no worker
 *  ended every task on "no API key — `/key` gives Briefy your API key" with its key kept and on. And a machine signed
 *  in to Codex alone chats on that CLI's own login, which runs no task: the one step that lets it is named. */
export const NO_WORKER = 'no worker can run this: no CLI login is ready, and no role is set to an API key — `/key` gives Briefy your API key, `/model` puts the worker on one of its models, `/chatgpt sign in` lets Codex run tasks on your ChatGPT plan, `briefy doctor` names every other way';

/** **Whether a task filed here now has a worker to run on**, as `front.list` says it (`tasks`): the ranking a filed task
 *  gets, asked for one nobody has named yet. Said with a pool; nothing without one, and the client keeps its own rule
 *  (`ui/capsule.ts briefyReady`). */
export const tasksHere = (o: { readonly assign: Pick<Assign, 'rank'> | null }): { readonly tasks?: boolean } =>
  (o.assign !== null ? { tasks: o.assign.rank({ taskId: '', mode: 'implement' }).length > 0 } : {});

/** balanced: headroom decides · fastest: the quickest to boot · plan-only: a paid path is the last resort, never
 *  a surprise on the bill. (There was a fourth, `cheapest`, which ranked identically to plan-only in every case —
 *  two names for one behaviour is a lie about what the dial does, R20 review.) */
export type Policy = 'balanced' | 'fastest' | 'plan-only';

/** Not exported since `/policy` was cut (pass 4 §1): what a repo may declare is read by `asPolicy`, and the
 *  list itself had one other reader — the command that offered it. */
const POLICIES: readonly Policy[] = ['balanced', 'fastest', 'plan-only'];

export const asPolicy = (text: string): Policy | null => POLICIES.find((p) => p === text) ?? null;

/** `against`: the identity that wrote what this task reads — a review never runs on the model it reviews (A3),
 *  and the reviewer role is defined against it, model and all (A11). */
export type AssignTask = { readonly taskId: string; readonly mode: Mode; readonly against?: string; /** The spec this task was filed with, as the row holds it: what the light placement measures its scope from (P16). Absent is a task nobody scoped, and nothing is inferred from that. */ readonly spec?: string };

/** One thing to spawn: the adapter, and the model the role named on it — null for the adapter's own tier.
 *  `light` is set on the one placement Briefy's own worker was put in front for (P16), and on no other: the
 *  runner reads it to know whose report it is holding when the verifier refuses one, and the row reads it for
 *  its second line. A raw adapter that merely won on quota carries nothing, because it is not the same fact.
 *  `billed` is set on a placement whose adapter bills a key (`quota: 'api'`): the one the day's dollars hold (S115). */
export type Placement = { readonly adapter: AdapterId; readonly model: string | null; readonly light?: true; readonly billed?: true };

export type Assign = {
  /** Eligible routes, best first: another login or subscription is never a fallback for a refused route. */
  readonly rank: (task: AssignTask) => readonly Placement[];
  /** Waited for before `rank`, and only where this task's row would fall back for a pick the kept list lacks: the
   *  daemon's one ask of the sign-ins about that pick (`discovery.ts fitDiscovered`), once and bounded by its ceilings. */
  readonly fitted: (task: AssignTask) => Promise<void>;
  /** This task's role row where it lost your choice and names another model to run on, else null (`plan-move.ts`). */
  readonly lost?: (task: AssignTask) => RoleRow | null;
  /** A filed session's original source, including exclusions that must survive a restart. */
  readonly filed?: (taskId: string) => { readonly from?: string | undefined; readonly against?: string | undefined } | undefined;
  /** Model overrides, including capacity recovery and live switches, obey the same assignment constraint. */
  readonly allowsModel?: (taskId: string, model: string | null, adapter?: AdapterId) => boolean;
  /** Why this adapter is on this task, in one line for the row. */
  readonly reason: (id: AdapterId, task: AssignTask) => string;
  /** The role table as it stands — for `/models`, and for a review to name its reviewer (16.5). */
  readonly roles: (against?: string) => readonly RoleRow[];
  /** The model a worker would run on this adapter now: what the pool warms a spare on (R1). */
  readonly modelOn: (adapter: AdapterId) => string | null;
  readonly policy: () => Policy;
  readonly setPolicy: (p: Policy) => Promise<void>;
  /** Pin a task id or `repo` to one adapter; an empty adapter clears the pin. */
  readonly pin: (target: string, adapter: string) => Result<string, string>;
  readonly pins: () => Readonly<Record<string, string>>;
};

/** The developer's per-role choices for this repo, the candidate answering chat and every candidate the machine has
 *  — read live, never cached, because `/use` and `/role` change them mid-session. The repo's worker model
 *  (`worker-model.ts`) is read the same way: absent is `auto`. */
export type RoleReads = {
  readonly chosen: () => Readonly<Partial<Record<Role, string>>>;
  readonly front: () => string;
  readonly fronts: () => readonly string[];
  readonly workerModel?: () => WorkerModel;
  /** The workers waiting on a sign-in inside Briefy (`roles.ts RoleInput.signedOut`). */
  readonly signedOut?: () => RoleInput['signedOut'];
};

export type AssignOptions = RoleReads & {
  /** The daemon's task rows. Standalone ranking tables keep their pins in memory. */
  readonly store?: Pick<Store, 'task' | 'tasks' | 'updateTask'>;
  /** Read again at every use on the daemon (task row 109): a key given while it runs is a worker for the next task. */
  readonly adapters: AdapterList;
  readonly quota: Quota;
  /** This repo's finished tasks per adapter, read fresh when a reason is asked for — not once at boot, or it
   *  would answer with what was true when the daemon started. */
  readonly outcomes: () => Outcomes;
  /** The developer's saved choices for *this repo*; `save` persists them for the next daemon (R22). */
  readonly saved: { readonly policy: Policy; readonly pin: string };
  /** How heavy a worker this repo wants (P16), from its own `.briefy.json`. Read at boot, like the repo itself:
   *  the declaration is committed, so it changes when the checkout does. Not the cost policy above it. */
  readonly repoPolicy: () => RepoPolicy;
  readonly save: (patch: { readonly policy?: Policy; readonly pin?: string }) => Promise<void>;
};

const REPO = 'repo';
/** A pin as its sender asks it: a task's is the CLI and model it starts on next, a direction to that task; the repo's is a setting. */
export const pinHeard = (heard: Heard, tasks: Pick<TaskControls, 'pin'>): TaskControls['pin'] => (target, adapter) =>
  (target === REPO ? tasks.pin(target, adapter) : heard(target, () => tasks.pin(target, adapter)));
const BOOT_SCALE = 10_000;
/** plan-only puts a paid path behind everything else that could run. */
const PAID: Readonly<Record<Policy, number>> = { balanced: 0, fastest: 0, 'plan-only': 1 };

const compare = (a: readonly number[], b: readonly number[]): number => {
  for (const [i, key] of a.entries()) {
    const other = b[i] ?? 0;
    if (key !== other) return key - other;
  }
  return 0;
};

/** An adapter's success here, smoothed (Laplace: one success and one failure assumed before the first task): two of
 *  two is not read as better than nine of ten, and a count that only grows never outranks a rate. */
export const successRate = (seen: { readonly done: number; readonly failed: number }): number => (seen.done + PRIOR) / (seen.done + seen.failed + PRIOR + PRIOR);
/** The one success and one failure assumed before the first task. */
const PRIOR = 1;

/** Adapters that have finished work here, the likeliest to finish next first — the "measured" rung of the role
 *  precedence, below the pins and the family rule (`roles.ts PRECEDENCE`). More done breaks a tie. */
const measuredOrder = (outcomes: Outcomes): readonly string[] =>
  [...outcomes.entries()]
    .filter(([, seen]) => seen.done > 0)
    .sort((a, b) => successRate(b[1]) - successRate(a[1]) || b[1].done - a[1].done)
    .map(([id]) => id);

/** The role table's inputs, shared by live assignment and read-only diagnostics, which say themselves whether the ChatGPT
 *  plan is held (`plan`): only the daemon has the live answer. */
export const assignmentInput = (o: Pick<AssignOptions, 'chosen' | 'front' | 'fronts' | 'workerModel' | 'outcomes' | 'adapters' | 'signedOut'> & { readonly plan?: { readonly held: boolean } }, taskPin = '', repoPin = '', parked: readonly string[] = parkedWorkers()): RoleInput => ({
  chosen: o.chosen(), taskPin, repoPin, measured: measuredOrder(o.outcomes()),
  adapters: listOf(o.adapters).map((a) => ({ id: a.capability.id, models: a.capability.models, ...(a.capability.quota === 'api' ? { billed: true } : {}) })),
  fronts: o.fronts(), front: o.front(), follows: planWorkerOf(o.front(), o.plan), parked, signedOut: o.signedOut?.() ?? [],
  ...(o.workerModel === undefined ? {} : { workerModel: o.workerModel() }),
});

export const createAssign = (o: AssignOptions): Assign => {
  const taskPins = createTaskPins(o, (id) => workerModelOn(input(), id));
  const known = (): readonly string[] => listOf(o.adapters).map((a) => a.capability.id);
  /** An id only counts when this machine actually has that adapter: a stale pin in the config is not a pin. */
  const available = (text: string): AdapterId | null => {
    const id = asAdapterId(text);
    return id !== null && known().includes(id) ? id : null;
  };
  let policy: Policy = o.saved.policy;
  let repoPin: AdapterId | null = available(o.saved.pin);

  const input = (taskId = ''): RoleInput => assignmentInput(o, splitIdentity(taskPins.identity(taskId)).adapter, repoPin ?? '');

  /** The table as this task asks it, so the placement and the row name the same model. */
  const inputFor = (task: AssignTask): RoleInput => input(task.taskId);

  /** The row that answers for this task: its role, decided against what it reads. */
  const wantOf = (task: AssignTask): RoleRow => {
    const role = roleOfMode(task.mode);
    const rows = roleRows(inputFor(task), task.against);
    return rows.find((r) => r.role === role) ?? { role, model: '', by: 'detected default', why: '' };
  };

  /** The pick this task's role names, where its row falls back because the list lacks it (`roles.ts ruled`); else null. */
  const fallsBack = (task: AssignTask): string | null =>
    wantOf(task).by === 'fell back' ? (inputFor(task).chosen[roleOfMode(task.mode)] ?? null) : null;

  const policyKey = (a: WorkerAdapter): number =>
    policy === 'fastest' ? a.capability.bootMs / BOOT_SCALE : a.capability.quota === 'api' ? PAID[policy] : 0;

  /** Every demotion this adapter carries for this task, most important first; ties fall through to the next key.
   *  Quota ranks eligible routes; it never authorizes another login or subscription. */
  const keysOf = (a: WorkerAdapter, want: string, index: number): readonly number[] => {
    const load = o.quota.load(a.capability.id);
    return [load === Number.POSITIVE_INFINITY ? 1 : 0, want === a.capability.id ? 0 : 1, policyKey(a), load, index];
  };

  /** Briefy's own light worker in front of the vendor's, where the repo asks for `policy: light` (P16). Which raw
   *  adapter is the ranking's own answer — the first one it put up that is signed in here and has not been refused by
   *  its vendor — so quota, pins and the role table still decide *between* them; light only decides that one of
   *  them goes first. Any other policy, a review, anything reaching outward, or no raw adapter at all, and the order
   *  is left exactly as it was.
   *
   *  **A key never takes work by itself** (task row 109; the owner: "if i want to switch again from api to normal how are
   *  we cleanly differentiating"): light goes first on a path that costs nothing — a local model — or on the key the
   *  role itself names, never onto a key only because one is set, which put every small task on your bill. */
  const lightIn = (order: readonly Placement[], task: AssignTask, want: string): Placement | undefined => {
    if (!lightFits({ spec: task.spec ?? '', mode: task.mode, policy: o.repoPolicy() })) return undefined;
    const billed = (id: AdapterId): boolean => listOf(o.adapters).find((a) => a.capability.id === id)?.capability.quota === 'api';
    return order.find((p) => isRawAdapter(p.adapter) && o.quota.load(p.adapter) !== Number.POSITIVE_INFINITY && (p.adapter === want || sameKey(p.adapter, want) || !billed(p.adapter)));
  };

  const withLight = (order: readonly Placement[], task: AssignTask, want: string): readonly Placement[] => {
    const pick = lightIn(order, task, want);
    return pick === undefined ? order : [{ ...pick, light: true }, ...order.filter((p) => p !== pick)];
  };

  /** Keys once per adapter, never once per comparison: `load` walks the ledger, and this runs on the thread that
   *  is serving the front's stream (R1, R20 review). */
  const normalRank = (task: AssignTask): readonly Placement[] => {
    const wanted = wantOf(task);
    const want = splitIdentity(wanted.model);
    const route = want.adapter || (listOf(o.adapters).find((a) => a.capability.quota !== 'api')?.capability.id ?? '');
    const own = asAdapterId(route);
    const refused = own !== null && o.quota.load(own) === Number.POSITIVE_INFINITY;
    // **Your key runs only what you put on it** (task row 125; the owner: "its user's choice when to use api or max plan"):
    // an adapter that bills your API key is in the running only where you named it — never because your plan is out,
    // nor because it has headroom. Where nothing else can take the task, it waits and says so.
    // A worker on the same key as the one you named is yours too (task row 126): Briefy's light worker beside the vendor's CLI.
    const yours = (a: WorkerAdapter): boolean => a.capability.quota !== 'api' || ((a.capability.id === want.adapter || sameKey(a.capability.id, want.adapter)) && YOURS.has(wanted.by));
    // Quota cannot authorize another subscription. Only the same key or an unbilled local worker shares this route.
    const sameRoute = (a: WorkerAdapter): boolean => a.capability.id === route || (!refused && (sameKey(a.capability.id, route) || a.capability.id === 'raw-ollama'));
    // The table is asked for *every* adapter, not only the one the row named: the walk below this line is where
    // a task lands when the role's own adapter is out of quota or cannot start, and those placements used to
    // carry no model, so the spawn quietly took the vendor's default and no row ever said which model ran.
    const rows = inputFor(task);
    const role = roleOfMode(task.mode);
    const on = (id: AdapterId): string | null => (id === want.adapter && want.model !== '' ? want.model : modelForRole(rows, { role, adapter: id, against: task.against ?? '' }));
    const order = [...listOf(o.adapters).entries()]
      .filter(([, a]) => yours(a) && sameRoute(a))
      .map(([i, a]) => ({ a, keys: keysOf(a, want.adapter, i) }))
      .sort((x, y) => compare(x.keys, y.keys))
      .map(({ a }) => ({ adapter: a.capability.id, model: on(a.capability.id), ...(a.capability.quota === 'api' ? { billed: true as const } : {}) }));
    return withLight(order, task, want.adapter);
  };

  /** Saved work starts where it left off, with the normal walk behind it if that worker cannot start.
   *  A missing login leaves the table in charge; a restored light worker still carries its hand-back marker. */
  const ranked = (task: AssignTask): readonly Placement[] => {
    const order = normalRank(task);
    const route = splitIdentity(savedRoute(taskPins.row(task.taskId)));
    const adapter = available(route.adapter);
    if (adapter === null) return order;
    const worker = listOf(o.adapters).find((a) => a.capability.id === adapter);
    const pick: Placement = { adapter, model: route.model || null, ...(worker?.capability.quota === 'api' ? { billed: true } : {}) };
    return [...withLight([pick], task, adapter), ...order.filter((p) => p.adapter !== adapter)];
  };

  /** The measured half of the reason (A9): what this adapter has actually done in this repo. Silent until there
   *  is something to say — a reason that claims experience it does not have is worse than no reason. */
  const measuredClause = (outcomes: Outcomes, id: AdapterId): string => {
    const seen = outcomes.get(id);
    const total = (seen?.done ?? 0) + (seen?.failed ?? 0);
    return total === 0 ? '' : `${String(seen?.done ?? 0)}/${String(total)} done here`;
  };

  /** The role's own rule when this adapter is the one it named; when it is not, the row says what it wanted.
   *  A role that named nothing leaves the line to the quota — headroom decided, and its clause says so. */
  const roleClause = (id: AdapterId, want: RoleRow): string =>
    want.model === '' ? '' : splitIdentity(want.model).adapter === id ? `${want.role}: ${want.by}` : `${want.role} wanted ${want.model} — it could not take this`;
  const savedClause = (id: AdapterId, task: AssignTask): string => {
    const row = taskPins.row(task.taskId);
    const route = savedRoute(row);
    if (route === '') return '';
    if (splitIdentity(route).adapter !== id) return `${roleOfMode(task.mode)} wanted ${route} — it could not take this`;
    const by = (row?.switchAdapter ?? '') !== '' ? 'switch saved for its checkpoint' : (row?.taskPin ?? '') !== '' ? 'pinned to this task' : 'resumed on its recorded CLI and model';
    return `${roleOfMode(task.mode)}: ${by}`;
  };

  return {
    rank: ranked,
    fitted: async (task) => {
      const lost = fallsBack(task);
      if (lost !== null) await fitDiscovered([lost]);
    },
    // A lost choice is a move wherever a route will run that is not the one chosen; the row names the route that runs.
    lost: (task) => {
      const want = wantOf(task), first = ranked(task)[0], chose = splitIdentity(inputFor(task).chosen[roleOfMode(task.mode)] ?? '');
      if (!LOST_BY.has(want.by) || first === undefined) return null;
      const same = chose.adapter === first.adapter && (chose.model === '' || chose.model === (first.model ?? ''));
      return same ? null : { ...want, model: identityOf(first.adapter, first.model) };
    },
    reason: (id, task) => {
      const want = wantOf(task);
      // The light clause goes first because it is the decision: it is why this adapter is ahead of the one the
      // role named, and the row that says `light` says what earned it (R23).
      const first = ranked(task)[0];
      const lit = first?.light === true && first.adapter === id ? LIGHT_NOTE : '';
      const parts = [lit, savedClause(id, task) || roleClause(id, want), policy === 'balanced' ? '' : `policy ${policy}`, o.quota.reason(id), measuredClause(o.outcomes(), id)];
      return parts.filter((p) => p !== '').join(' · ');
    },
    roles: (against) => tableRows(input(), against),
    modelOn: (adapter) => workerModelOn(input(), adapter),
    policy: () => policy,
    setPolicy: async (next) => {
      policy = next;
      await o.save({ policy: next });
    },
    pin: (target, adapter) => {
      const where = target === REPO ? REPO : target.replace(/^#/u, '');
      if (where !== REPO) return taskPins.pin(where, adapter);
      const id = adapter === '' ? null : available(adapter);
      if (adapter !== '' && id === null) return err(`no such adapter: ${adapter} (have ${known().join(', ')})`);
      repoPin = id;
      // Not awaited: a failed write is said, never an unhandled rejection that crash.ts turns into exit 70.
      void o.save({ pin: adapter }).catch((e: unknown) => { process.stderr.write(`could not save this repo's pin: ${e instanceof Error ? e.message : String(e)}\n`); });
      // A repo pin sits below a role choice (a task pin sits above both): say so, or the pin promises a start
      // the table refuses (R20 review).
      const chosen = o.chosen().worker ?? '';
      return ok(id === null ? 'this repo is no longer pinned' : `this repo is pinned to ${adapter}${chosen === '' ? '' : ` — /role worker ${chosen} outranks it until ${clearRole('worker')}`}`);
    },
    pins: () => ({ ...taskPins.all(), ...(repoPin === null ? {} : { [REPO]: repoPin }) }),
  };
};
