// A model per role (M16 16.5). Four things in this system talk to a model, and this table is the one place
// that decides which model each one is: assignment ranks by it, the review files against it, the supervisor's
// call opens on it. It was a table nobody read once — `/models` printed five sensible rows while assignment kept
// its own rule and every review of a task on the chosen vendor went to the other one (the owner, 2026-09-02, plan.md 25.18).
//
// The point is not that every role must be configured. It is that every role must be *answerable*: a machine
// where nothing has been set still gets four sensible rows, each saying which rule decided it, and one rule
// when nothing is chosen — everything follows the model you chose. A second vendor is crossed only by choice.
import { ROLE_LABEL, ROLES, type Role } from '../core/roles.js';
import { collide, identityOf, sameModel, splitIdentity, workerOfFront, type Identity } from '../workers/adapter.js';
import { bareModel, datedOutputPrice, shortOfIdentity } from '../providers/models.js';
import type { Size } from './arbiter.js';
import { DEFAULT_WORKER_MODEL, lineWanted, newestOfLine, type ModelLine, type WorkerModel } from './worker-model.js';

export { ROLES, type Role };

/** Which role a task's mode is answered by: a review reads, everything else writes. */
export const roleOfMode = (mode: string): Role => (mode === 'review' ? 'reviewer' : 'worker');

/** The two namespaces a role's model lives in: a front candidate (`<family>:<model>`) for the roles
 *  that make one call from the daemon, a worker identity (`<adapter>:<model>`) for the ones that spawn. */
export const spawns = (role: Role): boolean => role === 'worker' || role === 'reviewer' || role === 'tester';

/** What each role is actually for, and therefore what a good default for it optimises. The property is the
 *  reason a detected default is defensible rather than arbitrary. */
const WANTS: Readonly<Record<Role, string>> = {
  front: 'latency — it answers you while you type',
  supervisor: 'cheap and structured — it frames and plans, it does not build',
  tester: 'difference — it writes the acceptance tests, and it must not be the mind that then makes them pass',
  worker: 'capability — it writes the code',
  reviewer: 'difference — it must not be the model it reviews',
};

/** The two roles that must not be the mind whose work they bound, and what each of them is doing when it
 *  differs. One rule, asked twice (R7, P10): the reviewer reads the diff the writer produced, and the tester
 *  writes the tests the writer must then pass — in both the grader is a different mind that has not seen the
 *  doer's reasoning, and "different" means the same thing in both. */
const INDEPENDENT: Readonly<Partial<Record<Role, string>>> = {
  tester: 'writes its own tests',
  reviewer: 'reviews itself',
};

/** Must this role differ from the mind it is set against? */
const mustDiffer = (role: Role): boolean => INDEPENDENT[role] !== undefined;

/** The rules that can decide a role, strongest first. Named because the row says which one decided (16.5a). */
export const PRECEDENCE = ['pinned to this task', 'chosen for this role', 'pinned for this repo', 'follows the model you chose', 'measured in this repo', 'detected default'] as const;
/** The rules that are your word, not Briefy's (task row 125): only these may put work on your API key. */
export const YOURS: ReadonlySet<string> = new Set(PRECEDENCE.slice(0, PRECEDENCE.indexOf('measured in this repo')));
type Decided = (typeof PRECEDENCE)[number] | 'fell back' | 'key off';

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
  /** **What runs on smaller tasks, where it is not this row's model** (`withSizes`): the table asked about no task names
   *  big or unsized work, while a task asks with its size. Absent where every size runs this row's model. */
  readonly sizes?: readonly SizedModel[];
};

/** A task size below big, and the model a role runs on it. */
export type SizedModel = { readonly size: Exclude<Size, 'large'>; readonly model: string };
/** The sizes below big that `auto` sorts work by (`worker-model.ts lineWanted`). */
const SMALLER: readonly SizedModel['size'][] = ['small', 'trivial'];
const SIZE_WORD: Readonly<Record<string, string>> = { small: 'small', trivial: 'tiny' };
/** A row's `sizes` in everyday words — `small tasks run sonnet-5-5 · tiny tasks run haiku-5-5` — one way for every
 *  surface that says them (the doctor, the picker). */
export const sizesSaid = (sizes: readonly { readonly size: string; readonly model: string }[]): string =>
  sizes.map((s) => `${SIZE_WORD[s.size] ?? s.size} tasks run ${shortOfIdentity(s.model)}`).join(' · ');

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
  /** The workers whose API key you switched off (task row 109, `providers/keys.ts parkedWorkers`): a choice on one waits for
   *  `/key on`, and the row says that rather than "not installed". */
  readonly parked?: readonly string[];
  /** The repo's worker model (`worker-model.ts`), absent read as `auto`; and the task's size and whether it is a fix
   *  round, which is what `auto` decides by — absent where no task is asked about (the table, a warm spare). */
  readonly workerModel?: WorkerModel;
  readonly size?: Size | null;
  readonly fix?: boolean;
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

/** The family behind the model answering chat, as a worker: the one rule when nothing is chosen. */
const family = (i: RoleInput): Installed | undefined => {
  const worker = i.front === '' ? null : workerOfFront(i.front);
  return worker === null ? undefined : adapterOf(i, splitIdentity(worker).adapter);
};

/** The model answering you, as a worker's model — '' when nobody is signed in, or the login will not name one. */
const answering = (i: RoleInput): string => splitIdentity(workerOfFront(i.front) ?? '').model;

/** What a role actually runs on one adapter, and whether that is the model answering you.
 *
 *  Every branch of the worker row used to end at the bare adapter, and the model the developer picked was
 *  computed one line earlier and thrown away — so `/models` said "follows the model you chose" while the spawn
 *  went out with no `--model` at all and the vendor's own default wrote the code. An adapter that does not
 *  declare the front's model (a raw-API model the CLI never had) answers on its strongest instead, and the row
 *  says which of the two happened rather than naming something the spawn would refuse. */
const onAdapter = (i: RoleInput, id: string): { readonly model: string | null; readonly followed: boolean } => {
  const a = adapterOf(i, id);
  if (a === undefined) return { model: null, followed: false };
  const wanted = answering(i);
  const declared = wanted !== '' && (a.models.length === 0 || a.models.some((m) => sameModel(m, wanted)));
  return declared ? { model: wanted, followed: true } : { model: a.models[0] ?? null, followed: false };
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
 *  does not set, an adapter that bills your key unless you chose that adapter for the role without a model (the
 *  setting moves work within what you chose, never onto a key by itself — the owner, 2026-10-18), or one that lists
 *  no model of that line. */
const lineOn = (i: RoleInput, role: Role, id: string): { readonly model: string; readonly line: ModelLine; readonly why: string } | null => {
  const a = adapterOf(i, id);
  if ((role !== 'worker' && role !== 'reviewer') || a === undefined || (a.billed === true && !chosenBare(i, role, id))) return null;
  const want = lineWanted(i.workerModel ?? DEFAULT_WORKER_MODEL, { role, size: i.size ?? null, fix: i.fix ?? false });
  const model = newestOfLine(a.models, want.line);
  return model === null ? null : { model, line: want.line, why: want.why };
};

/** A worker or reviewer row on the worker model's line. A model you chose for the role outranks it — an adapter you
 *  chose without one does not — and a reviewer keeps its own row where the line would have it read its own writer's
 *  model: independence comes first. */
const lined = (i: RoleInput, row: RoleRow, against: string): RoleRow => {
  const { adapter, model } = splitIdentity(row.model);
  const on = row.model === '' || (row.by === 'chosen for this role' && model !== '') ? null : lineOn(i, row.role, adapter);
  if (on === null || (row.role === 'reviewer' && collide(against, identityOf(adapter, on.model)))) return row;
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
  onAdapter(i, id).followed ? 'on the model answering you' : 'on its strongest — the model answering you does not run here';

/** Why a worker row names nothing on a machine whose every worker bills an API key. */
const KEY_ONLY = 'none chosen, and an API key runs only a worker you choose — /role worker <model> chooses one';

/** The worker: the strongest rule that names something installed. The family sits above what was measured: a
 *  measurement is what happened before you chose, and your choice is the newer word (the owner, 2026-09-02). */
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

/** The model an independent role takes in this family, kept apart from `besides` where another is left, and the
 *  half of its row's why that says how — or null when the family has nothing that is not the writer's. */
const apartIn = (fam: Installed, wrote: Identity, besides: string): { readonly model: string; readonly how: string } | null => {
  const others = othersIn(fam, wrote);
  const apart = others.filter((m) => besides === '' || !collide(identityOf(fam.id, m), besides));
  const model = apart[0] ?? others[0];
  if (model === undefined) return null;
  const how = wrote.model === '' && wrote.adapter === fam.id ? `the family's ${model === others[0] ? 'first' : 'next'} model; the writer's model was not reported, so independence is judged per task` : "the same family's other model";
  return { model, how: apart.length === 0 ? `${how}; it shares the tester’s model — the family has no third, so it reads tests its own model wrote` : how };
};

/** A role that must be independent differs from **the mind whose work it bounds** — the identity that wrote it,
 *  model and all (A11) — and stays in that identity's family: the strongest model there that is not the
 *  writer's. A family with one model grades itself, and the row says so instead of quietly crossing to another
 *  vendor.
 *
 *  **One rule, two callers** (R7, P10). It was the reviewer's alone; the tester needs exactly the same thing for
 *  exactly the same reason — the mind that writes the tests must not be the mind that then makes them pass, or
 *  the tests are written to the code that is about to be written. Nothing here is per-role but the words, so the
 *  two can never drift into disagreeing about what "a different mind" is.
 *
 *  `against` is what it is set against: the writer's identity for a reviewer, and for a tester the identity the
 *  builder will run on. `besides` is a second mind to keep apart from where the family has a model to spare —
 *  the tester's, for the reviewer (`decided`) — and never a reason to cross to another vendor. */
const independent = (i: RoleInput, role: Role, against: string, besides = ''): RoleRow => {
  const doing = INDEPENDENT[role] ?? '';
  const wrote = splitIdentity(against);
  const fam = adapterOf(i, wrote.adapter) ?? family(i) ?? i.adapters[0];
  if (fam === undefined) return { role, model: '', by: 'detected default', why: WANTS[role] };
  const pick = apartIn(fam, wrote, besides);
  if (pick !== null) return { role, model: identityOf(fam.id, pick.model), by: 'follows the model you chose', why: `${WANTS[role]} — ${pick.how}` };
  // One model in the family: it grades itself. Name that model rather than the bare adapter, or `collide` cannot
  // see the overlap it exists to report and `/models` withholds the warning on the machine that needs it most.
  return { role, model: identityOf(fam.id, fam.models[0] ?? (wrote.adapter === fam.id ? wrote.model : null)), by: 'follows the model you chose', why: `this family has one model, so it ${doing} — not independent; /role ${role} <adapter:model> crosses` };
};

/** **The reviewer keeps apart from the tester too, where the family has a third model** (§25.79 row 4, ruled
 *  2026-09-13). Both already differ from the builder; the question was whether they may be one another. They may
 *  not, when there is a choice: the reviewer reads the whole branch from its base, and the tester's tests are in
 *  that diff. What the tests are checked by mechanically — red at the tester's tip, untouched by the builder, green
 *  at the end — proves they *bind*; it cannot prove they test what the spec meant, and that judgement is the
 *  reviewer's alone. On the tester's model it is that model reading its own reading of the spec, which is the
 *  shape P10 removed one step earlier. Seen live: both on the same model on a family of four.
 *
 *  What it costs is said rather than hidden: on a family listed strongest first, the reviewer moves down one
 *  model. A family of two has no third, so the two share and the reviewer's row says so; a second vendor is still
 *  crossed only by choice. */
const testerOf = (i: RoleInput, against: string): string => rowFor(i, 'tester', against).model;

const decided = (i: RoleInput, role: Role, against: string): RoleRow => {
  switch (role) {
    case 'front':
      return { role, model: i.front, by: 'chosen for this role', why: 'the picker (/model) — /use changes it' };
    case 'supervisor':
      return { role, model: i.front, by: 'follows the model you chose', why: WANTS.supervisor };
    case 'worker':
      return worker(i);
    case 'tester':
      return independent(i, role, against);
    case 'reviewer':
      return independent(i, role, against, testerOf(i, against));
  }
};

/** One role, decided. The most specific word wins: a pin on *this task* outranks a repo-wide role choice, or
 *  `/pin` would promise a start the table refuses (R20 review). A choice is honoured when the machine still has
 *  it, and named as lost when it does not. */
const rowFor = (i: RoleInput, role: Role, against: string): RoleRow => lined(i, ruled(i, role, against), against);

const ruled = (i: RoleInput, role: Role, against: string): RoleRow => {
  if (role === 'worker' && i.taskPin !== '' && adapterOf(i, i.taskPin)) return { role, model: named(i, i.taskPin), by: 'pinned to this task', why: `you pinned this task — the most specific word wins, ${onWhy(i, i.taskPin)}` };
  const chosen = role === 'front' ? '' : (i.chosen[role] ?? '');
  if (chosen === '') return decided(i, role, against);
  if (installed(i, role, chosen)) return { role, model: chosen, by: 'chosen for this role', why: `you chose it for ${role}` };
  if ((i.parked ?? []).includes(splitIdentity(chosen).adapter)) return { ...decided(i, role, against), by: 'key off', why: `${chosen} runs on your API key, which is switched off — /key on brings it back` };
  return { ...decided(i, role, against), by: 'fell back', why: `${chosen} is not installed any more` };
};

/** Every role, decided. `against` is the identity a review reads — the task's actual writer, model and all —
 *  and defaults to the worker row, which is what the table shows before any task has run. */
export const roleRows = (i: RoleInput, against?: string, o: { readonly cheapTester?: boolean } = {}): readonly RoleRow[] => {
  const own = rowFor(i, 'worker', '').model;
  const wrote = against ?? (own === '' ? unnamedWriter(i) : own);
  const rows = ROLES.map((role) => {
    const row = rowFor(i, role, wrote);
    return role === 'tester' && o.cheapTester === true && row.by === 'follows the model you chose' ? cheaper(i, wrote, row) : row;
  });
  return against === undefined && (i.size ?? null) === null ? withSizes(i, rows) : rows;
};

/** **Who writes where the worker row names nothing**: the first adapter that bills no key, on its line — where
 *  assignment sends such a task (`assign.ts normalRank`) — so the tester and the reviewer are kept apart from that
 *  writer, as a task's own review is. Asked against no writer, they read the family's first models and named models no
 *  review of a first task ran on (first-time walk, 2026-11-28). '' where every adapter bills a key. */
export const unnamedWriter = (i: RoleInput): string => {
  const a = i.adapters.find((x) => x.billed !== true);
  return a === undefined ? '' : identityOf(a.id, workerModelOn(i, a.id));
};

/** Why a worker row that named nothing names the writer it does (`tableRows`). */
const NONE_CHOSEN = 'none chosen, so tasks go to the first worker signed in here';

/** A worker row that names nothing, said as the writer such a task goes to (`unnamedWriter`) at each size, on the line
 *  that put it there — the row unchanged where every adapter bills a key. */
const unnamedWorker = (i: RoleInput, row: RoleRow): RoleRow => {
  const model = unnamedWriter(i);
  if (model === '') return row;
  const sizes = SMALLER.flatMap((size) => {
    const on = unnamedWriter({ ...i, size });
    return on === model ? [] : [{ size, model: on }];
  });
  const line = lineOn(i, 'worker', splitIdentity(model).adapter)?.line;
  return { ...row, model, why: NONE_CHOSEN, ...(line === undefined ? {} : { line }), ...(sizes.length === 0 ? {} : { sizes }) };
};

/** **The table every surface reads** — the picker, `/model`, `/models`, `/role`, the doctor (walk 2, 2026-11-28): a worker
 *  row that names nothing is said as the writer its tasks go to (`unnamedWorker`). Left empty it read "nothing named —
 *  headroom decides among what is installed" on `/model`, lit no row on the picker's worker tab — so that tab listed no
 *  model at all — and the doctor alone named the model a task then ran on. Assignment reads `roleRows` itself: a row that
 *  names nothing still lets headroom choose between that writer's route and a local model (`assign.ts normalRank`). */
export const tableRows = (i: RoleInput, against?: string, o: { readonly cheapTester?: boolean } = {}): readonly RoleRow[] =>
  roleRows(i, against, o).map((r) => (r.role === 'worker' && r.model === '' ? unnamedWorker(i, r) : r));

/** A row's models in everyday words — `opus-5-5 big · sonnet-5-5 small · haiku-5-5 tiny` (walk 3, 2026-11-28: "on big
 *  tasks · … on small ones" ran one role past a row) — or the one model every size runs, each by the short name the
 *  picker shows (`shortOfIdentity`). */
const modelsSaid = (row: Pick<RoleRow, 'model' | 'sizes'>): string => {
  const one = nameOf(row.model);
  return row.sizes === undefined ? one : [`${one} big`, ...row.sizes.map((s) => `${shortOfIdentity(s.model)} ${SIZE_WORD[s.size] ?? s.size}`)].join(' · ');
};
/** A model by the short name the picker shows; the chat's stand-in where none answers, and an installed CLI's own row
 *  (`<family>:cli`, its login's model), in words. */
const nameOf = (model: string): string => (model.startsWith('none:') ? 'none chosen yet' : model.endsWith(':cli') ? 'its installed CLI' : shortOfIdentity(model));

/** The one reason a row runs what it runs, in a newcomer's words (walk 2, 2026-11-28: `/model` said "sonnet line —
 *  <adapter>:<vendor>-sonnet-5-5 · difference — it must not be the model it reviews — the same family's other model · auto:
 *  a review reads, so it runs on sonnet"). A fallback's own words already say what was lost and how to get it back. */
const PLAIN_BY: Readonly<Record<string, string>> = { 'pinned to this task': 'you pinned this task to it', 'chosen for this role': 'you chose it', 'pinned for this repo': 'this repo is pinned to it', 'follows the model you chose': 'the same as your chat', 'measured in this repo': 'it has finished the most work here' };
const APART: Readonly<Partial<Record<Role, string>>> = { tester: "never the writer's model", reviewer: "never the writer's model" };
/** The one reason, or '' where nothing was chosen and the row is simply what runs (walk 3: "— none chosen, so tasks go to
 *  the first worker signed in here" on every `/model`): a reason is said where it is yours, or where something was lost. */
const reasonOf = (row: RoleRow, rows: readonly RoleRow[]): string => {
  const apart = APART[row.role];
  if (row.why === NONE_CHOSEN) return '';
  if (row.by === 'fell back' || row.by === 'key off') return row.why;
  if (row.role === 'front') return '/use changes it';
  if (apart === undefined || row.by !== 'follows the model you chose') return PLAIN_BY[row.by] ?? row.why;
  return collapses(rows).includes(row.role) ? `this CLI has one model, so it ${INDEPENDENT[row.role] ?? ''} — /role ${row.role} <model> names another` : apart;
};

/** **What a role runs, and why, said once for every surface** (`/model`, `/models`, `/role`): `reviewer: sonnet-5-5 big ·
 *  opus-5 small — never the writer's model`. */
export const roleRunsSaid = (row: RoleRow, rows: readonly RoleRow[]): string => {
  const why = row.model === '' ? '' : reasonOf(row, rows);
  return `${ROLE_LABEL[row.role]}: ${row.model !== '' ? `${modelsSaid(row)}${why === '' ? '' : ` — ${why}`}` : row.why === KEY_ONLY ? KEY_ONLY : 'nothing signed in here can run it'}`;
};

/** The doctor's line under a role's route: the models it runs at each size, in the same words (`modelsSaid`). */
export const sizesUnder = (row: RoleRow): string => (row.sizes === undefined || row.model === '' ? '' : modelsSaid(row));

/** **The table asked about no task says what each size really runs** (first-time walk, 2026-11-28: doctor, `/models` and
 *  the spawn named three models for one role). Unsized work runs on the strongest line, so a row read off the table named
 *  opus while every small task ran sonnet, and its review the model kept apart from that one. The same table is asked
 *  again at each smaller size — the very question a task's spawn asks — and a row carries the sizes that differ. */
const withSizes = (i: RoleInput, rows: readonly RoleRow[]): readonly RoleRow[] => {
  const at = SMALLER.map((size) => ({ size, rows: roleRows({ ...i, size }) }));
  return rows.map((r) => {
    const sizes = at.flatMap(({ size, rows: sized }) => {
      const model = spawnedOn({ ...i, size }, sized, r.role);
      return model === '' || model === r.model ? [] : [{ size, model }];
    });
    return sizes.length === 0 ? r : { ...r, sizes };
  });
};

/** The identity a role's spawn runs off its row: the row's model, or — where the row names its adapter alone — the
 *  model assignment puts on that adapter (`assign.ts normalRank`, `modelForRole`), so a size never reads as a bare
 *  adapter no spawn runs. */
const spawnedOn = (i: RoleInput, rows: readonly RoleRow[], role: Role): string => {
  const model = rows.find((s) => s.role === role)?.model ?? '';
  const id = splitIdentity(model);
  if (!spawns(role) || model === '' || id.model !== '') return model;
  return identityOf(id.adapter, modelForRole(i, { role, adapter: id.adapter, against: rows.find((s) => s.role === 'worker')?.model ?? '' }));
};

/** **A small task's tester is the cheaper mind** (the owner, 2026-09-24: "use a cheaper"). The strongest model
 *  that is not the writer's cost 2–3× the builder on every task; on a small one the owner takes the cheaper one:
 *  the dearest model the dated table prices no higher than the writer's (R23 — a family's list is a try order,
 *  not a price order). A writer the table does not price, or a family with nothing cheaper, keeps the row. The
 *  drive's own warning stands: a weaker tester wrote an impossible test once, and the supervisor accepted over it. */
const cheaper = (i: RoleInput, wrote: string, row: RoleRow): RoleRow => {
  const id = splitIdentity(wrote);
  const cap = datedOutputPrice(bareModel(id.model));
  const fam = adapterOf(i, id.adapter);
  if (cap === null || fam === undefined) return row;
  const priced = othersIn(fam, id).flatMap((m) => {
    const p = datedOutputPrice(bareModel(m));
    return p === null || p > cap ? [] : [{ m, p }];
  });
  const pick = priced.sort((a, b) => b.p - a.p)[0];
  return pick === undefined ? row : { ...row, model: identityOf(fam.id, pick.m), why: `${WANTS.tester} — a small task: the family's model priced no higher than the writer's` };
};

/** The roles that must differ from the model that writes here and do not: a machine with one model, or a choice
 *  that made it so. Judged on the identities the table names; what a task *actually* ran is judged per task — by
 *  disposition for a review (16.4), and by the tester's leg for a tester (`tester.ts`).
 *
 *  **Every independent role, not the reviewer alone** (§25.79 row 2). This asked about the reviewer only, so a
 *  one-model family collapsed the tester onto the builder and the table said nothing — the very mind P10 keeps
 *  apart. The roles come off `INDEPENDENT`, the table that already says which roles must differ (R7). */
export const collapses = (rows: readonly RoleRow[]): readonly Role[] => {
  const wrote = rows.find((r) => r.role === 'worker')?.model ?? '';
  // `collide`, not string equality — the same question the review loop and the take policy already ask, so the
  // three cannot drift (R7). It also tolerates a vendor that dates the id it served, which `===` never did.
  // This only became correct once the worker row named a model: against a bare adapter `collide` fails closed
  // and would have called every machine collapsed.
  return rows.filter((r) => mustDiffer(r.role) && wrote !== '' && r.model !== '' && collide(wrote, r.model)).map((r) => r.role);
};

/** What a pick says when it leaves the table collapsed — '' when it does not. Said after the choice rather than
 *  drawn beside it, because a pick that quietly left the tests or the review on the writer's own model is how
 *  "independent" turns into a word on a row nobody opened. */
export const collapseWarning = (rows: readonly RoleRow[]): string => {
  const roles = collapses(rows);
  const writes = rows.find((r) => r.role === 'worker')?.model ?? '';
  return roles.length === 0 ? '' : `${roles.join(' and ')} ${roles.length === 1 ? 'runs' : 'run'} on ${writes}, the model that writes — not independent; /role ${roles[0] ?? ''} <adapter:model> names another`;
};
