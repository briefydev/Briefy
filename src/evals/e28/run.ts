// E28 — assignment (A6, §11l step 5): which model takes a task is a table you can read, not a mood. Headroom
// ranks eligible routes by default, a pin always wins, the cost policy demotes an API path without ever starving a task, and a
// review stays off the model it reviews. Your API key runs only what you gave it (task row 125): never for headroom,
// never because your plan said no. The reason the row shows is asserted, not admired.
import { createAssign, type Assign, type Outcomes, type Policy } from '../../harness/assign.js';
import type { Quota } from '../../harness/quota.js';
import { familyOfAdapter, NO_CONTROLS, type AdapterId, type Capability, type WorkerAdapter } from '../../workers/adapter.js';
import { OK_COLUMN, adapterOf, allPass, bootScriptedMany, quotaStub, ratio, reportEvent, runEval, runOne, sampleOf, taskState, type Sample, type WorkerEvent, write } from '../kit.js';

type Metrics = { readonly first: string; readonly reason: string; readonly ok: boolean };

const PLAN_ADAPTER: Capability = { id: 'codex', controls: NO_CONTROLS, window: 100_000, toolReliability: 'high', structuredOutput: true, cacheSemantics: 'hidden', rulesFile: 'AGENTS.md', quota: 'plan', bootMs: 9000, network: 'daemon', screen: 'stream', attach: false, models: [] };
/** A second path that bills nothing: a model on this machine. */
const LOCAL_ADAPTER: Capability = { ...PLAN_ADAPTER, id: 'raw-ollama', cacheSemantics: 'automatic', bootMs: 0 };
const API_ADAPTER: Capability = { id: 'raw-openai', controls: NO_CONTROLS, window: 200_000, toolReliability: 'high', structuredOutput: true, cacheSemantics: 'automatic', rulesFile: 'AGENTS.md', quota: 'api', bootMs: 0, network: 'daemon', screen: 'stream', attach: false, models: [] };

const quotaOf = (load: Readonly<Record<string, number>>, reasons: Readonly<Record<string, string>>): Quota =>
  quotaStub({ load: (id) => load[id] ?? 0, reason: (id) => reasons[id] ?? 'unused in the window' });


const NAME_WIDTH = 42;

const idle = (): Promise<void> => Promise.resolve();

/** For the table only: these adapters are never spawned, they just declare what they are. */
const declared = (capability: Capability): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield await Promise.resolve(reportEvent('not spawned in this eval'));
      },
    capability,
  );

/** The candidate answering chat, as the front names it: the family's sign-in and a model (16.5). */
const frontOn = (id: AdapterId): string => `${familyOfAdapter(id) ?? id}:a-model`;

const assignOf = (load: Readonly<Record<string, number>>, policy: Policy, front: AdapterId | null = null, outcomes: Outcomes = new Map()): Assign =>
  createAssign({
    adapters: [declared(PLAN_ADAPTER), declared(LOCAL_ADAPTER), declared(API_ADAPTER)],
    quota: quotaOf(load, { codex: 'headroom 20%' }),
    outcomes: () => outcomes,
    saved: { policy, pin: '' },
    // The repo's own weight policy is P16's and orthogonal to the cost policy this eval measures: `balanced`
    // with no spec on any of these tasks means no light placement, so the order below is the order this eval
    // has always asserted.
    repoPolicy: () => 'balanced',
    save: idle,
    chosen: () => ({}),
    front: () => (front === null ? '' : frontOn(front)),
    fronts: () => [],
  });

/** `against`: the identity a review reads — the task is then a review, and the reviewer role answers it. */
type Case = { readonly name: string; readonly load: Readonly<Record<string, number>>; readonly policy: Policy; readonly pin?: readonly [string, string]; readonly against?: AdapterId; readonly front?: AdapterId; readonly want: AdapterId; readonly wantReason: string };

const CASES: readonly Case[] = [
  { name: 'headroom decides', load: { codex: 0.8, 'raw-ollama': 0.1 }, policy: 'balanced', want: 'raw-ollama', wantReason: 'unused in the window' },
  { name: 'the busier one waits', load: { codex: 0.1, 'raw-ollama': 0.9 }, policy: 'balanced', want: 'codex', wantReason: 'headroom 20%' },
  { name: 'a refused route waits for the owner', load: { codex: Number.POSITIVE_INFINITY, 'raw-ollama': 0.9 }, policy: 'balanced', want: 'codex', wantReason: 'headroom 20%' },
  // Task row 125: the key had the most headroom and the plan said no — it still takes nothing you did not give it.
  { name: 'your key takes no work you did not give it', load: { codex: Number.POSITIVE_INFINITY, 'raw-ollama': Number.POSITIVE_INFINITY, 'raw-openai': 0 }, policy: 'balanced', want: 'codex', wantReason: 'headroom 20%' },
  { name: 'a pin beats better headroom', load: { codex: 0.9, 'raw-ollama': 0.1 }, policy: 'balanced', pin: ['1', 'codex'], want: 'codex', wantReason: 'worker: pinned to this task · headroom 20%' },
  { name: 'a repo pin holds for every task', load: { codex: 0.9, 'raw-ollama': 0.1 }, policy: 'balanced', pin: ['repo', 'codex'], want: 'codex', wantReason: 'worker: pinned for this repo · headroom 20%' },
  { name: 'plan-only demotes the paid path', load: { codex: 0.9, 'raw-openai': 0.1 }, policy: 'plan-only', front: 'raw-openai', want: 'raw-openai', wantReason: 'worker: follows the model you chose · policy plan-only · unused in the window' },
  { name: 'fastest takes the quickest to boot', load: { codex: 0.1, 'raw-ollama': 0.9 }, policy: 'fastest', want: 'raw-ollama', wantReason: 'policy fastest · unused in the window' },
  // A review stays in the family that wrote the work (16.5): a vendor with one model reviews itself and says
  // so; another vendor is crossed only by choice, never because it had more headroom.
  { name: 'a review stays in the family it reviews', load: { codex: 0.1, 'raw-openai': 0.9 }, policy: 'balanced', against: 'codex', want: 'codex', wantReason: 'reviewer: follows the model you chose · headroom 20%' },
  { name: 'a review ignores a pin on the task it reviews', load: { codex: 0.1, 'raw-openai': 0.9 }, policy: 'balanced', pin: ['1', 'raw-openai'], against: 'codex', want: 'codex', wantReason: 'reviewer: follows the model you chose · headroom 20%' },
  { name: 'the model you chose decides over headroom alone', load: { codex: 0.1, 'raw-openai': 0.9 }, policy: 'balanced', front: 'raw-openai', want: 'raw-openai', wantReason: 'worker: follows the model you chose · unused in the window' },
  { name: 'a pin still wins over the model you chose', load: { codex: 0.9, 'raw-openai': 0.1 }, policy: 'balanced', pin: ['1', 'codex'], front: 'raw-openai', want: 'codex', wantReason: 'worker: pinned to this task · headroom 20%' },
];

const eligibleFor = (c: Case): readonly string[] => {
  if (c.want === 'raw-openai') return ['raw-openai', 'raw-ollama'];
  return c.load['codex'] === Number.POSITIVE_INFINITY ? ['codex'] : ['codex', 'raw-ollama'];
};

const judge = (c: Case): Metrics => {
  const assign = assignOf(c.load, c.policy, c.front ?? null);
  if (c.pin) assign.pin(c.pin[0], c.pin[1]);
  const task = c.against === undefined ? { taskId: '1', mode: 'implement' as const } : { taskId: '1', mode: 'review' as const, against: c.against };
  const first = assign.rank(task)[0]?.adapter ?? 'none';
  const reason = assign.reason(c.want, task);
  // Refusal never authorizes another login or payment route; a local worker is eligible only before a refusal.
  const ranked = assign.rank(task).map((p) => p.adapter);
  const eligible = eligibleFor(c);
  const complete = ranked.includes(c.want) && ranked.every((id) => eligible.includes(id)) && ranked.includes('raw-openai') === (c.want === 'raw-openai');
  return { first, reason, ok: first === c.want && reason === c.wantReason && complete };
};

/** The reason is only worth asserting if it reaches the row: one real task through the booted harness. */
const onTheRow = async (): Promise<Metrics> => {
  const b = await bootScriptedMany([declared(PLAN_ADAPTER), declared(LOCAL_ADAPTER), declared(API_ADAPTER)]);
  b.store.ensureTask('e28-live', 'add a health endpoint', 'implement');
  b.tasks.pin('e28-live', 'raw-openai');
  const seen: string[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'task.started') seen.push(`${e.adapter}: ${e.reason}`);
  });
  await runOne(b, 'e28-live', 'add a health endpoint');
  const state = taskState(b, 'e28-live');
  await b.stop();
  const row = seen[0] ?? 'nothing started';
  return { first: row.split(':')[0] ?? '', reason: row, ok: state === 'done' && row.startsWith('raw-openai: worker: pinned to this task') };
};

/** What this repo has seen, fed to the reason: `3/4 done here` must appear, and a repo with no history must say
 *  nothing at all rather than invent a record. */
const measuredReason = (): Metrics => {
  const seen: Outcomes = new Map([['codex', { done: 3, failed: 1 }]]);
  const assign = assignOf({}, 'balanced', null, seen);
  const reason = assign.reason('codex', { taskId: '1', mode: 'run' });
  const quiet = assignOf({}, 'balanced').reason('codex', { taskId: '1', mode: 'run' });
  return { first: 'codex', reason, ok: reason.includes('3/4 done here') && !quiet.includes('done here') };
};

await runEval<Metrics>({
  id: 'e28',
  casesPath: 'src/evals/sets/e28.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'table', label: 'chosen · reason', align: 'right' },
  ],
  footer: 'gate: headroom ranks eligible routes, a refusal holds for the owner, a pin wins, your key runs only what you gave it, a review stays in its family — and the reason reaches the row',
  run: async () => {
    const samples: Sample<Metrics>[] = CASES.map((c) => {
      const m = judge(c);
      write(`  ${c.name.padEnd(NAME_WIDTH)} ${m.ok ? 'ok ' : 'BAD'} → ${m.first} · ${m.reason}`);
      return sampleOf({ evalId: 'e28', candidate: 'assign', caseId: c.name, ok: m.ok, metrics: m });
    });
    // A9: the measurement the assignment already stores has to reach the reason, or the wire is built at both
    // ends and connected at neither — which is the defect it was added to close (R20 review: nothing asserted
    // it, so deleting the clause left every gate green).
    const measured = measuredReason();
    write(`  ${'a measured outcome is cited'.padEnd(NAME_WIDTH)} ${measured.ok ? 'ok ' : 'BAD'} → ${measured.reason}`);
    samples.push(sampleOf({ evalId: 'e28', candidate: 'assign', caseId: 'a measured outcome is cited', ok: measured.ok, metrics: measured }));
    const live = await onTheRow();
    write(`  ${'the reason reaches the row'.padEnd(NAME_WIDTH)} ${live.ok ? 'ok ' : 'BAD'} → ${live.reason}`);
    samples.push(sampleOf({ evalId: 'e28', candidate: 'assign', caseId: 'on the row', ok: live.ok, metrics: live }));
    return [allPass('assign', samples, { table: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
