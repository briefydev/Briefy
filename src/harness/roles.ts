// A model per role: the one place that decides which model each role is. Assignment ranks by it, the review files
// against it, the supervisor's call opens on it. Every role is answerable: with nothing set, each row says which rule
// decided it, and everything follows the model you chose. A second vendor is crossed only by choice.
import { ROLE_LABEL, ROLES, type Role } from '../core/roles.js';
import { collide, identityOf, sameModel, splitIdentity, workerOfCliRow, workerOfFront, type Identity } from '../workers/adapter.js';
import { shortOfIdentity } from '../providers/models.js';
import { DEFAULT_WORKER_MODEL, lineWanted, newestOfLine, type ModelLine, type WorkerModel } from './worker-model.js';

export { ROLES, type Role };

/** Which role a task's mode is answered by: a review reads, everything else writes. */
export const roleOfMode = (mode: string): Role => (mode === 'review' ? 'reviewer' : 'worker');

/** The two namespaces a role's model lives in: a front candidate (`<family>:<model>`) for the roles
 *  that make one call from the daemon, a worker identity (`<adapter>:<model>`) for the ones that spawn. */
export const spawns = (role: Role): boolean => role === 'worker' || role === 'reviewer';

/** What each role is actually for, and therefore what a good default for it optimises. The property is the
 *  reason a detected default is defensible rather than arbitrary. */
const WANTS: Readonly<Record<Role, string>> = {
  front: 'latency — it answers you while you type',
  supervisor: 'cheap and structured — it frames and plans, it does not build',
  worker: 'capability — it writes the code',
  reviewer: 'difference — it must not be the model it reviews',
};

/** The role that must not be the mind whose work it bounds, and what it is doing when it does not differ: the reviewer
 *  reads the diff the writer produced, and the grader is a different mind that has not seen the doer's reasoning. */
const INDEPENDENT: Readonly<Partial<Record<Role, string>>> = {
  reviewer: 'reviews itself',
};

/** Must this role differ from the mind it is set against? */
const mustDiffer = (role: Role): boolean => INDEPENDENT[role] !== undefined;

/** The rules that can decide a role, strongest first. Named because the row says which one decided (16.5a). */
export const PRECEDENCE = ['pinned to this task', 'chosen for this role', 'pinned for this repo', 'follows the model you chose', 'measured in this repo', 'detected default'] as const;
/** The rules that are your word, not Briefy's (task row 125): only these may put work on your API key. */
export const YOURS: ReadonlySet<string> = new Set(PRECEDENCE.slice(0, PRECEDENCE.indexOf('measured in this repo')));
/** The rules where the user named this role's model itself, not the chat's model it follows. */ export const PICKED: ReadonlySet<string> = new Set(PRECEDENCE.slice(0, PRECEDENCE.indexOf('follows the model you chose')));
type Decided = (typeof PRECEDENCE)[number] | 'fell back' | 'key off' | 'signed out';
/** The rules that say your choice is not what runs, and why. */
export const LOST_BY: ReadonlySet<string> = new Set<Decided>(['fell back', 'key off', 'signed out']);

export type RoleRow = {
  readonly role: Role;
  /** What will actually answer for this role — an identity or a front candidate — or '' when the machine has nothing that can. */
  readonly model: string;
  /** Which rule of the precedence decided it. */
  readonly by: Decided;
  /** Why, in a developer's words — the property the choice serves, or the fallback's reason. */
  readonly why: string;
  /** The worker model's line, where it reached this row (`lined`) — absent where the row stays on the precedence's model. */
  readonly line?: ModelLine;
  /** A family with no other model: the role runs on the writer's own model, whatever the writer names. */ readonly alone?: true;
};

export type RoleInput = {
  /** Explicit per-role choices for this repo, as saved. */
  readonly chosen: Readonly<Partial<Record<Role, string>>>;
  /** The adapter this task is pinned to, if any ('' = none). */
  readonly taskPin: string;
  /** The repo's worker pin, if any ('' = none). */
  readonly repoPin: string;
  /** What this repo has measured: adapters that have finished work here, best first. */
  readonly measured: readonly string[];
  /** Every worker adapter installed and signed in on this machine, in declaration order, with its models. */
  /** `billed`: it runs on your API key (task row 125) — never a default Briefy picks, only one you do. */
  readonly adapters: readonly { readonly id: string; readonly models: readonly string[]; readonly billed?: boolean }[];
  /** Every front candidate this machine can run. */
  readonly fronts: readonly string[];
  /** Who is answering the developer right now — the front's own candidate; '' when nobody is signed in. */
  readonly front: string;
  /** The worker that stands for a chat whose own login runs no task (`providers/keys.ts planWorkerOf`): never one on a key. */
  readonly follows?: string | null;
  /** The workers whose API key you switched off (`providers/keys.ts parkedWorkers`): a choice on one waits for `/key on`. */
  readonly parked?: readonly string[];
  /** The workers waiting on a sign-in inside Briefy (`workers/index.ts signedOutWorkers`), absent from `adapters`. */
  readonly signedOut?: readonly { readonly id: string; readonly signIn: string }[];
  /** The repo's worker model (`worker-model.ts`), absent read as `auto`. */
  readonly workerModel?: WorkerModel;
};

type Installed = { readonly id: string; readonly models: readonly string[]; readonly billed?: boolean };

const adapterOf = (i: RoleInput, id: string): Installed | undefined => i.adapters.find((a) => a.id === id);

/** Is this still something the machine has? A choice that names a model that is no longer installed is not a
 *  choice any more, and the row must say so rather than silently answer on something else (16.5b). A model the
 *  adapter lists nothing like is a typo, not a choice (R20 review); an adapter that lists none takes any name. */
const installed = (i: RoleInput, role: Role, model: string): boolean => {
  if (!spawns(role)) return i.fronts.includes(model);
  const id = splitIdentity(model);
  const a = adapterOf(i, id.adapter);
  return a !== undefined && (id.model === '' || a.models.length === 0 || a.models.some((m) => sameModel(m, id.model)));
};

/** The worker of the installed CLI answering chat, whose row names no model; null for every other chat. */
const cliWorker = (i: RoleInput): string | null => workerOfCliRow(i.front, '') ?? i.follows ?? null;

/** The family behind the model answering chat, as a worker: the one rule when nothing is chosen. A CLI's own row names no model. */
const family = (i: RoleInput): Installed | undefined => {
  const worker = i.front === '' ? null : (workerOfFront(i.front) ?? cliWorker(i));
  return worker === null ? undefined : adapterOf(i, splitIdentity(worker).adapter);
};

/** The model answering you, as a worker's model — '' when nobody is signed in, or the login will not name one. */
const answering = (i: RoleInput): string => splitIdentity(workerOfFront(i.front) ?? '').model;

/** What a role runs on one adapter, and whether that is the model answering you: that model where the adapter runs
 *  it, else none named, so the CLI runs the model its own settings name. */
const onAdapter = (i: RoleInput, id: string): { readonly model: string | null; readonly followed: boolean } => {
  const a = adapterOf(i, id);
  if (a === undefined) return { model: null, followed: false };
  const wanted = answering(i);
  const declared = wanted !== '' && (a.models.length === 0 || a.models.some((m) => sameModel(m, wanted)));
  return declared ? { model: wanted, followed: true } : { model: null, followed: false };
};

/** The identity a worker row names for one adapter: never the bare adapter while the machine can say more. */
const named = (i: RoleInput, id: string): string => identityOf(id, onAdapter(i, id).model);

/** The model a worker would run on this adapter right now. The pool warms its spares on it, so the spare the
 *  next task takes is already the one this table would name and the start stays at 0 ms (R1) — without it,
 *  naming the model would close and respawn a spare on every single task. **The worker's own choice first**, where it
 *  is on this adapter and still installed: warmed on the model answering you instead, every spare was closed and
 *  respawned once a task named the chosen one (proof run 12). */
export const workerModelOn = (i: RoleInput, id: string): string | null => {
  const chosen = i.chosen.worker ?? '';
  const named = splitIdentity(chosen);
  return named.adapter === id && named.model !== '' && installed(i, 'worker', chosen) ? named.model : (lineOn(i, 'worker', id)?.model ?? onAdapter(i, id).model);
};

/** Did you choose this adapter for the role and leave the model to the line (`/role worker <key adapter>`)? */
const chosenBare = (i: RoleInput, role: Role, id: string): boolean => {
  const c = splitIdentity(i.chosen[role] ?? '');
  return c.adapter === id && c.model === '';
};

/** **The worker model's line on one adapter** (`worker-model.ts`), and why — null where it does not reach: a role it
 *  does not set, an adapter that bills your key unless you chose it for the role without a model, or one listing none. */
const lineOn = (i: RoleInput, role: Role, id: string): { readonly model: string; readonly line: ModelLine; readonly why: string } | null => {
  const a = adapterOf(i, id);
  if ((role !== 'worker' && role !== 'reviewer') || a === undefined || (a.billed === true && !chosenBare(i, role, id))) return null;
  const want = lineWanted(i.workerModel ?? DEFAULT_WORKER_MODEL);
  if (want === null) return null;
  const model = newestOfLine(a.models, want.line);
  return model === null ? null : { model, line: want.line, why: want.why };
};

/** A row that names an adapter and no model, named as far as the machine can say: a worker on the model answering
 *  you, a role that must differ on that adapter's first model that is not its writer's. */
const filled = (i: RoleInput, row: RoleRow, against: string): RoleRow => {
  const { adapter, model } = splitIdentity(row.model);
  if (model !== '') return row;
  if (row.role === 'worker') return { ...row, model: named(i, adapter) };
  const on = adapterOf(i, adapter);
  const apart = mustDiffer(row.role) && on !== undefined ? apartIn(on, splitIdentity(against)) : null;
  return apart === null ? row : { ...row, model: identityOf(adapter, apart.model) };
};

/** A worker or reviewer row on the worker model's line, where you picked one. A model you chose for the role outranks
 *  it — an adapter you chose without one does not — and a reviewer keeps its own row where the line would have it read
 *  its own writer's model: independence comes first. */
const lined = (i: RoleInput, row: RoleRow, against: string): RoleRow => {
  const { adapter, model } = splitIdentity(row.model);
  if (row.model === '' || (row.by === 'chosen for this role' && model !== '')) return row;
  const on = lineOn(i, row.role, adapter);
  if (on === null) return filled(i, row, against);
  if (row.role === 'reviewer' && collide(against, identityOf(adapter, on.model))) return filled(i, row, against);
  return { ...row, model: identityOf(adapter, on.model), why: `${row.why} · ${on.why}`, line: on.line };
};

/** The model a role runs on an adapter *its own row did not name*. Assignment walks every adapter — a quota
 *  demotion, the no-start walk — and every one of those placements used to carry no model at all, so the row
 *  said one thing and the spawn did another with nothing on screen to say so. A reviewer still differs from
 *  what it reviews; everything else follows the worker's rule for that adapter. */
export const modelForRole = (i: RoleInput, o: { readonly role: Role; readonly adapter: string; readonly against: string }): string | null => {
  if (!mustDiffer(o.role)) return workerModelOn(i, o.adapter);
  const on = lineOn(i, o.role, o.adapter)?.model;
  if (on !== undefined && !collide(o.against, identityOf(o.adapter, on))) return on;
  const a = adapterOf(i, o.adapter);
  const wrote = splitIdentity(o.against);
  const others = (a?.models ?? []).filter((m) => wrote.adapter !== o.adapter || !sameModel(m, wrote.model));
  return others[0] ?? workerModelOn(i, o.adapter);
};

/** The half of a row's `why` that says whether it is on the model answering you. */
const onWhy = (i: RoleInput, id: string): string =>
  onAdapter(i, id).followed ? 'on the model answering you' : `on the model its CLI is set to${cliWorker(i) === id ? '' : ' — the model answering you does not run here'}`;

/** Why a worker row names nothing on a machine whose every worker bills an API key. */
const KEY_ONLY = 'none chosen, and an API key runs only a worker you choose — /role worker <model> chooses one';

/** The worker: the strongest rule that names something installed. The family sits above what was measured: your
 *  choice is newer than what happened before it. */
const worker = (i: RoleInput): RoleRow => {
  const row = (model: string, by: Decided, why: string): RoleRow => ({ role: 'worker', model, by, why });
  if (i.repoPin !== '' && adapterOf(i, i.repoPin)) return row(named(i, i.repoPin), 'pinned for this repo', `the repo pin speaks for every worker — ${onWhy(i, i.repoPin)}`);
  const fam = family(i);
  if (fam) return row(named(i, fam.id), 'follows the model you chose', `the family answering you, ${onWhy(i, fam.id)}`);
  // A measurement is Briefy's word, never yours, so it never names an adapter that bills your key (task row 125).
  const measured = i.measured.find((m) => {
    const a = adapterOf(i, m);
    return a !== undefined && a.billed !== true;
  });
  if (measured !== undefined) return row(named(i, measured), 'measured in this repo', `it finishes the most of what it is given here — ${onWhy(i, measured)}`);
  // Nothing named: assignment lets headroom decide among what bills no key; every surface names that writer
  // (`tableRows`). Where every adapter bills a key, none takes work you did not give it (task row 125).
  return row('', 'detected default', i.adapters.length === 0 ? WANTS.worker : KEY_ONLY);
};

/** The models in this family that are not the writer's. A writer whose model is unknown (its vendor does not
 *  say) is answered by the family's first model only when the family has a second one: with one model there is
 *  nothing to differ by, and saying otherwise is a lie. */
const othersIn = (fam: Installed, wrote: Identity): readonly string[] =>
  wrote.adapter !== fam.id ? fam.models : fam.models.filter((m) => (wrote.model === '' ? fam.models.length > 1 : !sameModel(m, wrote.model)));

/** The model an independent role takes in this family, and the half of its row's why that says how — or null when the
 *  family has nothing that is not the writer's. */
const apartIn = (fam: Installed, wrote: Identity): { readonly model: string; readonly how: string } | null => {
  const model = othersIn(fam, wrote)[0];
  if (model === undefined) return null;
  return { model, how: wrote.model === '' && wrote.adapter === fam.id ? "the family's first model; the writer's model was not reported, so independence is judged per task" : "the same family's other model" };
};

/** A role that must be independent differs from **the mind whose work it bounds** — the identity that wrote it,
 *  model and all (A11) — and stays in that identity's family: the strongest model there that is not the
 *  writer's. A family with one model grades itself, and the row says so instead of quietly crossing to another
 *  vendor.
 *
 *  `against` is the writer's identity. */
const independent = (i: RoleInput, role: Role, against: string): RoleRow => {
  const doing = INDEPENDENT[role] ?? '';
  const wrote = splitIdentity(against);
  const fam = adapterOf(i, wrote.adapter) ?? family(i) ?? i.adapters[0];
  if (fam === undefined) return { role, model: '', by: 'detected default', why: WANTS[role] };
  const pick = apartIn(fam, wrote);
  if (pick !== null) return { role, model: identityOf(fam.id, pick.model), by: 'follows the model you chose', why: `${WANTS[role]} — ${pick.how}` };
  // One model in the family: it grades itself. Name that model rather than the bare adapter, or `collide` cannot
  // see the overlap it exists to report and `/models` withholds the warning on the machine that needs it most.
  return { role, model: identityOf(fam.id, fam.models[0] ?? (wrote.adapter === fam.id ? wrote.model : null)), by: 'follows the model you chose', alone: true, why: `the same model as the worker, so it ${doing} — not independent; /role ${role} <adapter:model> crosses` };
};

const decided = (i: RoleInput, role: Role, against: string): RoleRow => {
  switch (role) {
    case 'front':
      return { role, model: i.front, by: 'chosen for this role', why: 'the picker (/model) — /use changes it' };
    case 'supervisor':
      return { role, model: i.front, by: 'follows the model you chose', why: WANTS.supervisor };
    case 'worker':
      return worker(i);
    case 'reviewer':
      return independent(i, role, against);
  }
};

/** One role, decided. The most specific word wins: a pin on *this task* outranks a repo-wide role choice. A choice
 *  is honoured when the machine still has it, and named as lost when it does not. */
const rowFor = (i: RoleInput, role: Role, against: string): RoleRow => lined(i, ruled(i, role, against), against);

const ruled = (i: RoleInput, role: Role, against: string): RoleRow => {
  if (role === 'worker' && i.taskPin !== '' && adapterOf(i, i.taskPin)) return { role, model: named(i, i.taskPin), by: 'pinned to this task', why: `you pinned this task — the most specific word wins, ${onWhy(i, i.taskPin)}` };
  const chosen = role === 'front' ? '' : (i.chosen[role] ?? '');
  if (chosen === '') return decided(i, role, against);
  return installed(i, role, chosen) ? { role, model: chosen, by: 'chosen for this role', why: `you chose it for ${role}` } : { ...decided(i, role, against), ...lostAs(i, chosen) };
};

/** Why a choice the machine does not have now is not run: its key is off, it waits on a sign-in, or it is gone. */
const lostAs = (i: RoleInput, chosen: string): Pick<RoleRow, 'by' | 'why'> => {
  const { adapter } = splitIdentity(chosen);
  const out = (i.signedOut ?? []).find((s) => s.id === adapter);
  if ((i.parked ?? []).includes(adapter)) return { by: 'key off', why: `${chosen} runs on your API key, which is switched off — /key on brings it back` };
  return out === undefined ? { by: 'fell back', why: `${chosen} is not installed any more` } : { by: 'signed out', why: `${chosen} is not signed in inside Briefy — ${out.signIn} signs it in` };
};

/** Every role, decided. `against` is the identity a review reads — the task's actual writer, model and all —
 *  and defaults to the worker row, which is what the table shows before any task has run. */
export const roleRows = (i: RoleInput, against?: string): readonly RoleRow[] => {
  const own = rowFor(i, 'worker', '').model;
  const wrote = against ?? (own === '' ? unnamedWriter(i) : own);
  return ROLES.map((role) => rowFor(i, role, wrote));
};

/** **Who writes where the worker row names nothing**: the first adapter that bills no key, on its line — where
 *  assignment sends such a task (`assign.ts normalRank`) — so the reviewer is kept apart from that writer. '' where
 *  every adapter bills a key. */
export const unnamedWriter = (i: RoleInput): string => {
  const a = i.adapters.find((x) => x.billed !== true);
  return a === undefined ? '' : identityOf(a.id, workerModelOn(i, a.id));
};

/** Why a worker row that named nothing names the writer it does (`tableRows`). */
const NONE_CHOSEN = 'none chosen, so tasks go to the first worker signed in here';

/** A worker row that names nothing, said as the writer such a task goes to (`unnamedWriter`), on the line that put it
 *  there — the row unchanged where every adapter bills a key. */
const unnamedWorker = (i: RoleInput, row: RoleRow): RoleRow => {
  const model = unnamedWriter(i);
  if (model === '') return row;
  const line = lineOn(i, 'worker', splitIdentity(model).adapter)?.line;
  return { ...row, model, why: NONE_CHOSEN, ...(line === undefined ? {} : { line }) };
};

/** **The table every surface reads** — the picker, `/model`, `/models`, `/role`, the doctor: a worker row that names
 *  nothing is said as the writer its tasks go to (`unnamedWorker`). Assignment reads `roleRows` itself: a row that
 *  names nothing still lets headroom choose between that writer's route and a local model (`assign.ts normalRank`). */
export const tableRows = (i: RoleInput, against?: string): readonly RoleRow[] =>
  roleRows(i, against).map((r) => (r.role === 'worker' && r.model === '' ? unnamedWorker(i, r) : r));

/** A model by the short name the picker shows; the chat's stand-in where none answers, an installed CLI's own row
 *  (`<family>:cli`, its login's model), and an adapter named alone, which runs its own default, in words. */
const nameOf = (model: string): string => {
  if (model.startsWith('none:')) return 'none chosen yet';
  if (model.endsWith(':cli')) return 'its installed CLI';
  return model.includes(':') ? shortOfIdentity(model) : 'its own default model';
};
/** A row's model in everyday words. */
export const modelSaid = (row: Pick<RoleRow, 'model'>): string => nameOf(row.model);

/** The one reason a row runs what it runs, in a newcomer's words. A fallback's own words already say what was lost
 *  and how to get it back. */
const PLAIN_BY: Readonly<Record<string, string>> = { 'pinned to this task': 'you pinned this task to it', 'chosen for this role': 'you chose it', 'pinned for this repo': 'this repo is pinned to it', 'follows the model you chose': 'the same as your chat', 'measured in this repo': 'it has finished the most work here' };
const APART: Readonly<Partial<Record<Role, string>>> = { reviewer: "never the writer's model" }; /** Against a writer whose model is unknown until it reports one (`review.ts`): no promise of which model. */ const NOT_KNOWN = "the writer's model is not known yet, so it is kept apart per task";
/** **The one reason a role runs what it does, for every surface** — `/role`, `/model`, `/models`, and the picker and
 *  settings rows, which are sent it (`handlers.ts front.list`). '' where nothing was chosen: a reason is said where it
 *  is yours, or where something was lost. */
export const reasonOf = (row: RoleRow, rows: readonly RoleRow[]): string => {
  const apart = APART[row.role];
  if (row.why === NONE_CHOSEN) return '';
  if (LOST_BY.has(row.by)) return row.why;
  if (row.role === 'front') return '/use changes it';
  if (apart === undefined || row.by !== 'follows the model you chose') return PLAIN_BY[row.by] ?? row.why;
  return sameAsWriter(rows).includes(row.role) ? `the same model as the worker, so it ${INDEPENDENT[row.role] ?? ''} — /role ${row.role} <model> names another` : writerKnown(rows) ? apart : NOT_KNOWN;
};

/** What a role runs, and why (`reasonOf`): `reviewer: sonnet-5-5 — never the writer's model`. */
export const roleRunsSaid = (row: RoleRow, rows: readonly RoleRow[]): string => {
  const why = row.model === '' ? '' : reasonOf(row, rows);
  return `${ROLE_LABEL[row.role]}: ${row.model !== '' ? `${nameOf(row.model)}${why === '' ? '' : ` — ${why}`}` : row.why === KEY_ONLY ? KEY_ONLY : 'nothing signed in here can run it'}`;
};


/** The roles that must differ from the model that writes here and do not: a machine with one model, or a choice that made it so. Judged on
 *  the identities the table names; what a task *actually* ran is judged per task, by disposition (16.4). The roles come off `INDEPENDENT` (R7). */
export const collapses = (rows: readonly RoleRow[]): readonly Role[] => {
  const wrote = rows.find((r) => r.role === 'worker')?.model ?? '';
  // `collide`, the question the review loop and the take policy ask (R7), which tolerates a dated id. It fails closed
  // on a bare writer: right for a gate, and why what a surface says asks `sameAsWriter`.
  return rows.filter((r) => mustDiffer(r.role) && wrote !== '' && r.model !== '' && collide(wrote, r.model)).map((r) => r.role);
};
/** Whether the worker row names the writer's model, not only its CLI. */ export const writerKnown = (rows: readonly RoleRow[]): boolean => splitIdentity(rows.find((r) => r.role === 'worker')?.model ?? '').model !== '';
/** **The roles known to run on the writer's own model**, the question for what a surface says: both name the same model, or the family has no other. A gate asks `collapses`, which fails closed on an unknown writer. */
export const sameAsWriter = (rows: readonly RoleRow[]): readonly Role[] => collapses(rows).filter((role) => rows.find((r) => r.role === role)?.alone === true || writerKnown(rows));

/** What a pick says when it leaves the table collapsed — '' when it does not. Said after the choice rather than drawn beside it, because a pick
 *  that quietly left the review on the writer's own model is how "independent" turns into a word on a row nobody opened. An unknown writer is said as that. */
export const collapseWarning = (rows: readonly RoleRow[]): string => {
  const roles = sameAsWriter(rows), unsure = collapses(rows).filter((r) => !roles.includes(r)), writes = rows.find((r) => r.role === 'worker')?.model ?? '';
  if (roles.length === 0) return unsure.length === 0 ? '' : `${unsure.join(' and ')}: ${unsure.some((u) => PICKED.has(rows.find((r) => r.role === u)?.by ?? '')) ? "the writer's model is not known yet, so a review that lands on it is marked not independent" : NOT_KNOWN}`;
  return `${roles.join(' and ')} ${roles.length === 1 ? 'runs' : 'run'} on ${writes}, the model that writes — not independent; /role ${roles[0] ?? ''} <adapter:model> names another`;
};
