// E162's settings use the same controls as the owner, in scripts/evals.sh's private BRIEFY_HOME.
import { checkpointLimit, rotationOff } from '../../core/budgets.js';
import { asRole, type Role } from '../../core/roles.js';
import { paths } from '../../core/paths.js';
import type { Booted, BootOptions } from '../../harness/boot.js';
import { catalogPath, healDiscovered, loadDiscovered } from '../../harness/discovery.js';
import { asEffort, EFFORTS, type Effort } from '../../harness/effort.js';
import { asTestsMode, type TestsMode } from '../../harness/tests-mode.js';
import type { Store, UsageRow } from '../../memory/store.js';
import { asAdapterId, isRawAdapter, sameModel, splitIdentity } from '../../workers/adapter.js';
import { adapterOfRow } from '../../harness/key-spend.js';
import { lessonsHanded } from '../../memory/lesson.js';
import { maskingOn } from '../../workers/mask.js';
import { write } from '../runner.js';

export type Pin = { readonly role: Role; readonly identity: string };

/** Both doors opt into the existing native login before boot detects auth; unset adds no boot override. */
export const benchLogin = (env: NodeJS.ProcessEnv = process.env): Pick<BootOptions, 'nativeCodex'> => {
  const word = env['BENCH_CODEX_LOGIN'];
  if (word === undefined) return {};
  if (word !== 'native') throw new Error('BENCH_CODEX_LOGIN must be native or unset');
  return { nativeCodex: true };
};

const rolePins = (word: string | undefined): readonly Pin[] =>
  word === undefined || word === '' ? [] : word.split(',').map((assignment) => {
    const [name = '', identity = ''] = assignment.trim().split('=');
    const role = asRole(name);
    if (role === null || splitIdentity(identity).model === '') throw new Error(`invalid BENCH_ROLES assignment: ${assignment}`);
    return { role, identity };
  });

/** A setting that takes one of `words` or nothing: any other word stops the bench before a model runs. */
const oneOf = <W extends string>(env: NodeJS.ProcessEnv, name: string, words: readonly W[]): W | undefined => {
  const word = env[name];
  const known = words.find((w) => w === word);
  if (word !== undefined && known === undefined) throw new Error(`${name} must be ${words.join('|')} or unset`);
  return known;
};

/** The lean loop was removed (the owner, 2026-11-12: "the new architecture doesnt have lean mode"): an arm asked for it is
 *  refused before hand-over rather than run on the default path under a name that says otherwise. */
export const BENCH_LOOP_REMOVED = 'BENCH_LOOP was removed with the lean loop; unset it to run the default path';

/** `review` (BENCH_REVIEW=on|off): the review dial both Briefy doors run with. **Unset is the product's default, on**
 *  (`core/config.ts:34`, `review: z.string().default('on')`: every task you asked for is reviewed when it finishes): the
 *  plan judges arms matched on their acceptance checks, and the review is one. Until 2026-11-16 the runner door set it
 *  off, so no row could say what the reviewer catches or costs; `off` keeps that for a run that asks for it. */
export const benchModes = (env: NodeJS.ProcessEnv = process.env): { readonly tests: 'off' | 'on' | undefined; readonly effort: Effort | undefined; readonly review: 'on' | 'off' } => {
  const tests = env['BENCH_TESTS'] === undefined ? undefined : asTestsMode(env['BENCH_TESTS']);
  if (tests === null || tests === 'auto') throw new Error('BENCH_TESTS must be off|on or unset');
  if (env['BENCH_LOOP'] !== undefined) throw new Error(BENCH_LOOP_REMOVED);
  const effort = env['BENCH_EFFORT'] === undefined ? undefined : asEffort(env['BENCH_EFFORT']);
  if (effort === null) throw new Error(`BENCH_EFFORT must be ${EFFORTS.join('|')} or unset`);
  const review = oneOf(env, 'BENCH_REVIEW', ['on', 'off']) ?? 'on';
  return { tests, effort, review };
};

type Controls = Pick<Booted, 'auth' | 'bus'> & {
  readonly tasks: Pick<Booted['tasks'], 'setOwnCalls' | 'ownCalls' | 'roles' | 'effort' | 'setEffort' | 'testsMode' | 'setTestsMode' | 'reviewMode'>;
  readonly front: { readonly settings: Pick<Booted['front']['settings'], 'line'>; readonly candidate: string };
};

/** **The mechanism switches that exist today**, as a sample records them (removal tests: two Briefy arms that differ in
 *  one of these and nothing else). Each is read where the product reads it: the review and tester modes off the boot,
 *  the bench arms' variables as `repo-map.ts`, `planner.ts`, `brief.ts` and `page-look.ts` test them, and the rotation
 *  point `budgets.ts checkpointLimit` gives a window too large to cap it, or `off` (`rotationOff`); lesson retrieval
 *  (`lesson.ts lessonsHanded`) and old tool output masked on Briefy's own loop (`mask.ts maskingOn`) — these four read
 *  off this process's own environment, as the product reads them. Briefy's own calls are `ownCalls`. */
export const MECHANISMS = ['review', 'tests', 'repoMap', 'planMap', 'oneTurn', 'pageLook', 'rotateAt', 'lessons', 'masking'] as const;
export type Mechanisms = Readonly<Record<(typeof MECHANISMS)[number], string>>;
export const mechanismsOf = (tasks: Pick<Controls['tasks'], 'reviewMode' | 'testsMode'>, env: NodeJS.ProcessEnv = process.env): Mechanisms => ({
  review: tasks.reviewMode(),
  tests: tasks.testsMode(),
  repoMap: env['BRIEFY_REPO_MAP'] === '1' ? 'on' : 'off',
  planMap: env['BRIEFY_PLAN_MAP'] === '1' ? 'on' : 'off',
  oneTurn: env['BRIEFY_ONE_TURN'] === '1' ? 'on' : 'off',
  pageLook: env['BRIEFY_BEHAVIOUR'] === '1' ? 'on' : 'off',
  rotateAt: rotationOff() ? 'off' : String(checkpointLimit(Number.POSITIVE_INFINITY)),
  lessons: lessonsHanded() ? 'on' : 'off',
  masking: maskingOn() ? 'unknown' : 'off',
});

/** Briefy's output masking runs only in its own worker loop. Native CLI history belongs to that CLI. */
export const workerMasking = (rows: readonly UsageRow[] | null, { enabled }: { readonly enabled: boolean }): string => {
  if (!enabled) return 'off';
  const workers = rows?.filter((row) => row.path === 'worker').map((row) => asAdapterId(adapterOfRow(row))) ?? [];
  if (workers.length === 0 || workers.some((id) => id === null || id === 'dry-run')) return 'unknown';
  const raw = workers.map((id) => id !== null && isRawAdapter(id));
  return raw.every(Boolean) ? 'on' : raw.some(Boolean) ? 'mixed' : 'not-applicable';
};

const applyPin = async (b: Controls, pin: Pin): Promise<void> => {
  const said = await b.front.settings.line(`/role ${pin.role} ${pin.identity}`);
  if (!said.ok) throw new Error(said.error);
  const actual = pin.role === 'front' ? b.front.candidate : b.tasks.roles().find((r) => r.role === pin.role)?.model ?? '';
  const wanted = splitIdentity(pin.identity);
  const got = splitIdentity(actual);
  if (got.adapter !== wanted.adapter || !sameModel(got.model, wanted.model)) throw new Error(`BENCH_ROLES ${pin.role}=${pin.identity} resolved to ${actual || 'nothing'}: ${said.value}`);
};

/** Load this eval home's saved models before pinning roles, and ask the sign-ins again as the app does where that
 *  list is an hour old, came from another CLI binary, or lacks a pinned model (`discovery.ts healDiscovered`,
 *  2026-11-16: two runs stopped on a pin "not installed any more", and the home's file was written by hand).
 *  No setter runs for an unset knob: in particular, never write 'off' over the arm's existing switch. */
export const prepareBriefy = async (b: Controls, env: NodeJS.ProcessEnv = process.env): Promise<{ readonly ownCalls: boolean; readonly pins: readonly Pin[]; readonly tests: TestsMode; readonly effort: string; readonly mechanisms: Mechanisms; readonly line: string }> => {
  const pins = rolePins(env['BENCH_ROLES']);
  const wanted = benchModes(env);
  const kept = { auth: b.auth, bus: b.bus, log: write };
  await loadDiscovered(catalogPath(paths.home), kept);
  await healDiscovered({ ...kept, file: catalogPath(paths.home), wanted: pins.map((pin) => pin.identity) });
  if (env['BENCH_OWN_CALLS'] === 'on') await b.tasks.setOwnCalls('on');
  if (wanted.tests !== undefined) await b.tasks.setTestsMode(wanted.tests);
  if (wanted.effort !== undefined) await b.tasks.setEffort(wanted.effort, { askFast: false });
  for (const pin of pins) await applyPin(b, pin);
  const ownCalls = b.tasks.ownCalls();
  const tests = b.tasks.testsMode();
  const effort = b.tasks.effort();
  const roles = b.tasks.roles().map((x) => `${x.role}=${x.model === '' ? '-' : x.model} (${x.by})`).join(' · ');
  return { ownCalls, pins, tests, effort, mechanisms: mechanismsOf(b.tasks, env), line: `    roles: ${roles} · own-calls=${ownCalls ? 'on' : 'off'} · pinned=${pins.map((p) => `${p.role}=${p.identity}`).join(',') || 'none'} · tests=${tests} · effort=${effort}` };
};

/** Capture the durable ledger, including direct invocation/native writes and final shutdown observations. */
export const usageDuring = (store: Pick<Store, 'usageSnapshot'>): { readonly rows: readonly UsageRow[]; readonly issues: readonly string[]; readonly restore: () => void } => {
  const before = store.usageSnapshot();
  let saved: { readonly rows: readonly UsageRow[]; readonly issues: readonly string[] } | undefined;
  const read = () => {
    if (saved !== undefined) return saved;
    const after = store.usageSnapshot();
    if (!before.ok || !after.ok) return { rows: [], issues: ['durable usage snapshot could not be read'] };
    const prior = new Map(before.value.rows.map((row) => [row.id, row]));
    const issues = [...before.value.issues, ...after.value.issues];
    const current = new Set(after.value.rows.map((row) => row.id));
    if (before.value.rows.some((row) => !current.has(row.id))) issues.push('usage rows disappeared during capture');
    const rows = after.value.rows.flatMap((row) => {
      const old = prior.get(row.id);
      if (old === undefined) return [row];
      if (JSON.stringify(old) === JSON.stringify(row)) return [];
      if (row.at !== old.at || row.taskId !== old.taskId || row.workerId !== old.workerId || row.path !== old.path || row.role !== old.role) { issues.push('usage attribution changed during capture'); return []; }
      const counters = ['input', 'output', 'cacheRead', 'cacheWrite', 'costUsd'] as const;
      if (counters.some((key) => row[key] < old[key])) { issues.push('usage counters regressed during capture'); return []; }
      return [{ ...row, ...Object.fromEntries(counters.map((key) => [key, row[key] - old[key]])) }];
    });
    return { rows, issues };
  };
  return { get rows() { return read().rows; }, get issues() { return read().issues; }, restore: () => { saved = read(); } };
};
