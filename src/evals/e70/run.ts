// E70 — a model per role (M16 16.5). Four things in this system talk to a model. The first cut of this table was
// a display: the role table printed sensible rows while assignment kept its own rule and every review of a task on
// the chosen vendor went to the other one (the owner, 2026-09-02, plan.md 25.18).
//
// So the gate is the wire, not the table. Pure cases first: a machine where nothing has been set still answers
// for every role, each naming the rule that decided it; everything follows the model you chose; the reviewer
// stays in the family that wrote the work and differs by model; a family with one model says it reviews itself;
// a choice crosses vendors, and a choice the machine lost says so. Then the booted daemon: a review filed on a
// finished task starts on the reviewer the table names — asserted on `task.started`, never on printed text.
import { collapses, PRECEDENCE, roleRows, ROLES, spawns, type RoleInput } from '../../harness/roles.js';
import { ADAPTER_IDS, familyOfAdapter, identityOf, sameModel, splitIdentity, type AdapterId } from '../../workers/adapter.js';
import type { Booted } from '../../harness/boot.js';
import { adapterOf, allPass, bootScriptedMany, capabilityNamed, claimed, OK_COLUMN, ratio, reportWith, runEval, runOne, sampleOf, untilEvent, write, type Claim, type WorkerAdapter, type WorkerEvent } from '../kit.js';

type Metrics = { readonly rows: number; readonly named: number };

/** Two adapter ids, taken from the live list rather than written out: R18 keeps vendor names to src/workers and
 *  src/providers, and a gate about *roles* does not need to know which vendor is which anyway. */
const [ONE = 'codex', TWO = 'raw-openai'] = ADAPTER_IDS;

/** The candidate answering chat, as the front names it: the family's sign-in and a model. */
const frontOn = (id: AdapterId, model: string): string => `${familyOfAdapter(id) ?? id}:${model}`;

const ONE_MODELS = ['one-strong', 'one-small'] as const;
const TWO_MODELS = ['two-only'] as const;

/** A machine with one vendor signed in, one model on it, nothing whatsoever configured — the case that must still work. */
const FRESH: RoleInput = { chosen: {}, taskPin: '', repoPin: '', measured: [], adapters: [{ id: TWO, models: TWO_MODELS }], fronts: [frontOn(TWO, TWO_MODELS[0])], front: frontOn(TWO, TWO_MODELS[0]) };

/** One vendor signed in with **four** models on it and nothing configured — the machine a plan login actually
 *  is, and the one no fixture here had. `FRESH` gives its adapter a single model, so the case where a family
 *  has several and the row must pick the one answering you could never run, and `e70-follows-choice` asserted
 *  the bare adapter id as the right answer. The gate held the defect in place (2026-09-04). One line: jscpd
 *  needs three to call two fixtures a clone. */
const FOUR = ['four-strong', 'four-mid', 'four-small', 'four-tiny'] as const;
const ONE_LOGIN: RoleInput = { chosen: {}, taskPin: '', repoPin: '', measured: [], adapters: [{ id: ONE, models: FOUR }], fronts: [frontOn(ONE, FOUR[1])], front: frontOn(ONE, FOUR[1]) };

/** Two vendors, the developer chose the first one for chat, and the second has finished more work here. */
const CHOSE_ONE: RoleInput = { chosen: {}, taskPin: '', repoPin: '', measured: [TWO, ONE], adapters: [{ id: ONE, models: ONE_MODELS }, { id: TWO, models: TWO_MODELS }], fronts: [frontOn(ONE, ONE_MODELS[1]), frontOn(TWO, TWO_MODELS[0])], front: frontOn(ONE, ONE_MODELS[1]) };

const rowOf = (i: RoleInput, role: (typeof ROLES)[number], against?: string): string => roleRows(i, against).find((r) => r.role === role)?.model ?? '';

const CASES: readonly Claim[] = [
  {
    id: 'e70-fresh',
    what: 'a machine with nothing configured still answers for all four roles',
    ok: () => {
      const rows = roleRows(FRESH);
      return rows.length === ROLES.length && rows.every((r) => r.model !== '' && r.why !== '');
    },
    detail: () => roleRows(FRESH).map((r) => `${r.role}=${r.model}`).join(' '),
  },
  {
    id: 'e70-says-why',
    what: 'every row names a rule from the written precedence, and says why in words',
    ok: () => roleRows(CHOSE_ONE).every((r) => (r.by === 'fell back' || PRECEDENCE.some((p) => p === r.by)) && r.why !== ''),
    detail: () => roleRows(CHOSE_ONE).map((r) => `${r.role}:${r.by}`).join(' · '),
  },
  {
    id: 'e70-follows-choice',
    what: 'the worker follows the model you chose, above what has finished more work here',
    ok: () => {
      // The row names the *model*, not the vendor: the front is on ONE_MODELS[1] and so is the worker. Until
      // 2026-09-04 this asserted the bare adapter id — the gate held the defect in place (plan.md 25.x).
      const worker = roleRows(CHOSE_ONE).find((r) => r.role === 'worker');
      return worker?.model === identityOf(ONE, ONE_MODELS[1]) && worker.by === 'follows the model you chose';
    },
    detail: () => roleRows(CHOSE_ONE).find((r) => r.role === 'worker')?.why ?? '',
  },
  {
    id: 'e70-measured',
    what: 'with nothing chosen, the worker follows what has actually finished work in this repo',
    ok: () => {
      // No front to follow, so the measured adapter answers on the strongest model it declares.
      const worker = roleRows({ ...CHOSE_ONE, front: '' }).find((r) => r.role === 'worker');
      return worker?.model === identityOf(TWO, TWO_MODELS[0]) && worker.by === 'measured in this repo';
    },
    detail: () => roleRows({ ...CHOSE_ONE, front: '' }).find((r) => r.role === 'worker')?.why ?? '',
  },
  {
    id: 'e70-explicit-wins',
    what: 'an explicit choice outranks everything below it',
    ok: () => {
      const worker = roleRows({ ...CHOSE_ONE, chosen: { worker: TWO }, repoPin: ONE }).find((r) => r.role === 'worker');
      return worker?.model === TWO && worker.by === 'chosen for this role';
    },
    detail: () => 'chosen for this role beats the repo pin and the model you chose',
  },
  {
    id: 'e70-uninstalled',
    what: 'a choice the machine no longer has falls back and says so',
    ok: () => {
      const gone = roleRows({ ...FRESH, chosen: { reviewer: ONE } }).find((r) => r.role === 'reviewer');
      return gone?.by === 'fell back' && gone.why.includes(ONE) && gone.model !== ONE;
    },
    detail: () => roleRows({ ...FRESH, chosen: { reviewer: ONE } }).find((r) => r.role === 'reviewer')?.why ?? '',
  },
  {
    // The thing a reviewer must differ from is what it *reviews* — the identity that wrote it, model and all —
    // and it stays in that family: the first vendor's other model, never the second vendor.
    id: 'e70-reviewer-in-family',
    what: 'the reviewer is the same family as the writer, on a different model',
    ok: () => rowOf(CHOSE_ONE, 'reviewer', identityOf(ONE, ONE_MODELS[0])) === identityOf(ONE, ONE_MODELS[1]) && rowOf(CHOSE_ONE, 'reviewer', identityOf(ONE, ONE_MODELS[1])) === identityOf(ONE, ONE_MODELS[0]),
    detail: () => `wrote ${identityOf(ONE, ONE_MODELS[0])} → reviewed by ${rowOf(CHOSE_ONE, 'reviewer', identityOf(ONE, ONE_MODELS[0]))}`,
  },
  {
    id: 'e70-dated-id',
    what: 'a vendor that dates the id it served is still the same model, so the reviewer differs from it',
    ok: () => rowOf(CHOSE_ONE, 'reviewer', identityOf(ONE, `${ONE_MODELS[0]}-20260901`)) === identityOf(ONE, ONE_MODELS[1]),
    detail: () => rowOf(CHOSE_ONE, 'reviewer', identityOf(ONE, `${ONE_MODELS[0]}-20260901`)),
  },
  {
    id: 'e70-one-login',
    what: 'one login with four models: every role names a model, and the worker names the one answering you',
    ok: () => {
      const rows = roleRows(ONE_LOGIN);
      const worker = rows.find((r) => r.role === 'worker');
      // Not the vendor's own default tier, and not a bare adapter: the model the developer is talking to.
      const named = rows.filter((r) => spawns(r.role)).every((r) => splitIdentity(r.model).model !== '');
      return worker?.model === identityOf(ONE, FOUR[1]) && named;
    },
    detail: () => roleRows(ONE_LOGIN).map((r) => `${r.role}=${r.model}`).join(' '),
  },
  {
    id: 'e70-one-login-review',
    what: 'four models on one login is an independent review: the reviewer is another of them, and nothing collapses',
    ok: () => {
      const wrote = identityOf(ONE, FOUR[1]);
      const reads = rowOf(ONE_LOGIN, 'reviewer', wrote);
      return splitIdentity(reads).adapter === ONE && !sameModel(splitIdentity(reads).model, FOUR[1]) && collapses(roleRows(ONE_LOGIN, wrote)).length === 0;
    },
    detail: () => `wrote ${identityOf(ONE, FOUR[1])} → reviewed by ${rowOf(ONE_LOGIN, 'reviewer', identityOf(ONE, FOUR[1]))}`,
  },
  {
    id: 'e70-collapse-said',
    what: 'a family with one model reviews itself, and the table says so instead of crossing vendors',
    // A family with one model names that model when it reviews itself; a bare adapter there hid the overlap
    // from `collide` and withheld the warning on the one machine that needed it.
    ok: () => collapses(roleRows(FRESH)).length > 0 && rowOf(CHOSE_ONE, 'reviewer', TWO) === identityOf(TWO, TWO_MODELS[0]) && collapses(roleRows(CHOSE_ONE)).length === 0,
    detail: () => `one model collapses=${collapses(roleRows(FRESH)).join('+')} · reviewer of ${TWO} is ${rowOf(CHOSE_ONE, 'reviewer', TWO)}`,
  },
  {
    id: 'e70-choice-crosses',
    what: 'a chosen reviewer crosses to the other vendor, and only a choice does',
    ok: () => rowOf({ ...CHOSE_ONE, chosen: { reviewer: identityOf(TWO, TWO_MODELS[0]) } }, 'reviewer', ONE) === identityOf(TWO, TWO_MODELS[0]),
    detail: () => rowOf({ ...CHOSE_ONE, chosen: { reviewer: identityOf(TWO, TWO_MODELS[0]) } }, 'reviewer', ONE),
  },
  {
    id: 'e70-supervisor',
    what: 'the supervisor is the front unless chosen, and a choice must be a candidate the machine has',
    ok: () => rowOf(CHOSE_ONE, 'supervisor') === CHOSE_ONE.front && rowOf({ ...CHOSE_ONE, chosen: { supervisor: frontOn(TWO, TWO_MODELS[0]) } }, 'supervisor') === frontOn(TWO, TWO_MODELS[0]) && roleRows({ ...CHOSE_ONE, chosen: { supervisor: 'nowhere:none' } }).find((r) => r.role === 'supervisor')?.by === 'fell back',
    detail: () => rowOf({ ...CHOSE_ONE, chosen: { supervisor: frontOn(TWO, TWO_MODELS[0]) } }, 'supervisor'),
  },
];

/** Every identity a spawn was asked for: the model a role named has to reach the worker, not stop at the row. */
const spawned: string[] = [];

/** A worker that does nothing, under a chosen adapter id with the models a role can name. */
const named = (id: AdapterId, models: readonly string[]): WorkerAdapter =>
  adapterOf(
    (o) => {
      spawned.push(identityOf(id, o.model ?? null));
      return async function* send(): AsyncGenerator<WorkerEvent> {
        yield await Promise.resolve(reportWith('did nothing at all', []));
      };
    },
    capabilityNamed(id, 'plan', models),
  );

const settled = (b: Booted, taskId: string): Promise<void> => untilEvent(b, (e) => (e.type === 'task.done' || e.type === 'task.failed') && e.taskId === taskId);

const idOf = (text: string): string => /task #(\S+)/u.exec(text)?.[1] ?? '';

// F-e28/A6/A9, task row 125, audit 2026-10-22: the pure table and original
// pinned API-worker "on the row" move to harness/assign.test.ts. Here e70-wiring
// additionally keeps the chosen worker's reason from the real task.started
// event, alongside its adapter and spawned model. E28 stays pending S-e70
// and host proof; none of E70's original role or focus fixtures is removed.
type Started = ReadonlyMap<string, { readonly adapter: string; readonly reason: string }>;

/** The wire, not the table: a review filed on a finished task starts on the reviewer the table names. The
 *  scripted boot signs in as the second vendor's front, so the worker follows that family; its one model means
 *  the review stays there and says so; a chosen reviewer moves the next review to the first vendor. */
/** A review of the task, filed now and waited for: the adapter it started on. `again` because this asks twice
 *  of the same task, and the second ask would otherwise read the review the first one left (row 2): what is
 *  measured here is where a **new** review starts, so it is asked for by the word that buys one. */
const reviewedOn = async (b: Booted, started: Started): Promise<string> => {
  const filed = await b.tasks.review('e70-w', true);
  const id = filed.ok ? idOf(filed.value) : '';
  if (id !== '') await settled(b, id);
  return started.get(id)?.adapter ?? 'nothing started';
};

/** The family the scripted front signs in as (home), and the other vendor. */
const sides = (b: Booted): { readonly home: AdapterId; readonly other: AdapterId } => {
  const family = b.front.candidate.split(':')[0] ?? '';
  const home = ADAPTER_IDS.find((id) => familyOfAdapter(id) === family) ?? ONE;
  return { home, other: home === ONE ? TWO : ONE };
};

/** A chosen **worker** rides the same path a chosen reviewer does (§6, the owner: "run a task and see it start
 *  on the picked worker model"). The picker sends `role.set`, which is `chooseRole`; what has to hold is that
 *  the next task starts on that adapter *and* that the identity reaches the spawn rather than stopping at the
 *  row, which is what 16.5a found was not true of any placement the row itself did not name. */
const workerRides = async (b: Booted, started: Started, other: AdapterId): Promise<{ readonly on: string; readonly rode: boolean; readonly reason: string }> => {
  const wanted = identityOf(other, other === ONE ? ONE_MODELS[1] : TWO_MODELS[0]);
  await b.front.chooseRole('worker', wanted);
  const before = spawned.length;
  await runOne(b, 'e70-x', 'add a second endpoint');
  return { on: started.get('e70-x')?.adapter ?? '?', rode: spawned.slice(before).includes(wanted), reason: started.get('e70-x')?.reason ?? '' };
};

const wiringHolds = async (): Promise<{ readonly ok: boolean; readonly detail: string }> => {
  const b = await bootScriptedMany([named(ONE, ONE_MODELS), named(TWO, TWO_MODELS)]);
  const started = new Map<string, { readonly adapter: string; readonly reason: string }>();
  b.bus.subscribe((e) => {
    if (e.type === 'task.started') started.set(e.taskId, { adapter: e.adapter, reason: e.reason });
  });
  const { home, other } = sides(b);
  await runOne(b, 'e70-w', 'add a health endpoint');
  const worker = started.get('e70-w')?.adapter ?? '?';
  const first = await reviewedOn(b, started);
  const chosen = identityOf(other, other === ONE ? ONE_MODELS[0] : TWO_MODELS[0]);
  await b.front.chooseRole('reviewer', chosen);
  const second = await reviewedOn(b, started);
  const rides = await workerRides(b, started, other);
  // `/models` was cut (pass 4 §1) and the picker is where each role's row lives now. The **fact** is the same
  // one it draws: the role table says the worker role was chosen rather than fallen back to. Read off
  // `tasks.roles()`, which is exactly what the picker is built from — never a second reading of it (R7).
  const rows = b.tasks.roles();
  await b.stop();
  const table = rows.some((r) => r.role === 'worker' && r.by === 'chosen for this role');
  const rode = spawned.includes(chosen) && rides.rode;
  const reason = rides.reason.startsWith('worker: chosen for this role');
  const held = [worker === home, first === home, second === other, rides.on === other, table, rode, reason];
  return { ok: held.every(Boolean), detail: `worker ${worker} (family ${home}) · review ${first} · chosen review ${second} · chosen worker ${rides.on} · table ${table ? 'says so' : 'silent'} · the models ${rode ? 'reached the spawn' : 'stopped at the row'} · row reason ${rides.reason || '(missing)'}` };
};

await runEval<Metrics>({
  id: 'e70',
  casesPath: 'src/evals/sets/e70.jsonl',
  defaultLimit: CASES.length + 1,
  columns: [OK_COLUMN, { key: 'roles', label: 'roles answerable · rule named', align: 'right' }],
  footer: 'gate: four roles answer on a machine where nothing was configured, everything follows the model you chose, a review stays in its family on another model, a choice crosses — and a filed review starts where the table says',
  run: async () => {
    const samples = [...claimed('e70', 'roles', CASES, () => ({ rows: roleRows(FRESH).length, named: roleRows(FRESH).filter((r) => r.why !== '').length }))];
    const wired = await wiringHolds();
    write(`  wiring: ${wired.ok ? 'ok ' : 'BAD'} ${wired.detail}`);
    samples.push(sampleOf({ evalId: 'e70', candidate: 'roles', caseId: 'e70-wiring', ok: wired.ok, metrics: { rows: ROLES.length, named: wired.ok ? ROLES.length : 0 } }));
    return [allPass('roles', samples, { roles: ratio(samples.filter((x) => x.ok).length, samples.length) })];
  },
});
