// E118: four live Flights searches through the current pooled CLI route.
// One isolated browser, one worker session, and one flow cache. Request clocks include page opening;
// the group clock also includes the worker lease. The older driver clock remains separately labelled.
import { goalsFor as goalsOnBackend, type Goals } from '../../browser/goals.js';
import { plural } from '../../core/words.js';
import { clockSaid } from '../../drive/clock.js';
import { createFlows } from '../../drive/flows.js';
import type { WorkerDrive } from '../../drive/worker.js';
import type { Once } from '../../harness/answerer.js';
import type { Booted } from '../../harness/boot.js';
import { closeInOrder } from '../../harness/booted.js';
import { browserUp, pairedWithin } from '../browser-stand.js';
import { all, caseGroup, clockHeld, clockOf, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';
import { FLIGHT_REQUEST, flightRuns, type Run } from './route.js';
import { e118WorkerUp } from './worker.js';

type Case = Checks & { readonly ok: boolean; readonly requestMs: number };
const checked = (r: Run, checks: readonly (readonly [string, boolean])[]): Case => ({ ...held(checks, clockOf(r.outcome)), requestMs: r.requestMs });
const SAID_SHOWN = 25;
const RUN_BUDGET_MS = 600_000;

/** Emit evidence as it arrives, including when a failed request never reaches the final case's log. */
const trace = (kind: string, evidence: unknown): void => {
  if (process.env['E118_TRACE'] !== undefined) write(`  e118 ${kind}: ${JSON.stringify(evidence)}`);
};

const goalsFor = (worker: WorkerDrive, once: Once, o: { readonly logged: string[]; readonly signal: AbortSignal }): Goals =>
  goalsOnBackend({
    flows: createFlows(), sites: null, workflows: null, once, cheap: worker.once, ownCalls: () => true, zoom: worker.zoom, looks: null, profile: () => 'auto-edits', mode: 'browse', memory: () => [], signal: o.signal,
    decided: (decision) => { trace('decided', decision); },
    log: (line) => { o.logged.push(line); trace('log', line); },
    spent: () => 0, card: () => Promise.resolve(false), question: () => Promise.resolve(''),
  });

/** A run's line with its clock — a done line carries it; a stop says its why, so the clock is put beside it. */
const said = (label: string, r: Run): string => `${label}: ${r.outcome.line}${r.outcome.done ? '' : ` · ${clockSaid(r.outcome.thoughtMs, r.outcome)}`} · ${plural(r.turns, 'planner turn')} · ${String(Math.round(r.requestMs))} ms whole request`;

const cases = (b: Booted): readonly (readonly [string, () => Promise<Case>])[] => {
  const logged: string[] = [];
  if (b.chatDrive === undefined) throw new Error('E118 requires the current pooled CLI browser route');
  const signal = AbortSignal.timeout(RUN_BUDGET_MS);
  const request = b.store.takeRequest(b.repo, 'e118', FLIGHT_REQUEST);
  if (!request.ok) throw request.error;
  const route = b.chatDrive({ turnId: 'e118', line: FLIGHT_REQUEST, parentRequest: { repo: b.repo, ref: 'e118', at: request.value.request.at }, signal });
  let measured: ReturnType<typeof flightRuns> | undefined;
  const measurement = (): ReturnType<typeof flightRuns> => measured ??= flightRuns(route, (worker, once) => goalsFor(worker, once, { logged, signal }), (line) => { trace('case', line); });
  const runs = async () => (await measurement()).runs;
  return [
    ['e118-first', async () => {
      const { first } = await runs();
      write(`  ${said('first run', first)}`);
      if (!first.outcome.done) write(`  the planner answered:\n${(await measurement()).plans.map((p) => `    ${p}`).join('\n')}\n  log: ${logged.join(' · ')}\n  ended on: ${first.outcome.at ?? '?'}\n  it said: ${(first.outcome.said ?? []).slice(0, SAID_SHOWN).join(' / ')}`);
      return checked(first, [[`the first run is done on the real planner: ${first.outcome.line}`, all([first.outcome.done, first.turns >= 1])], clockHeld([first.outcome])]);
    }],
    ['e118-kept', async () => {
      const { kept } = await runs();
      write(`  ${said('kept run', kept)}`);
      if (!kept.outcome.done) write(`  log: ${logged.join(' · ')}`);
      return checked(kept, [[`the kept run is done with no planner turn: ${kept.outcome.line}`, all([kept.outcome.done, kept.turns === 0])], clockHeld([kept.outcome])]);
    }],
    ['e118-routine', async () => {
      const { routine } = await runs();
      write(`  ${said('routine run', routine)}`);
      if (!routine.outcome.done) write(`  log: ${logged.join(' · ')}`);
      return checked(routine, [[`another route is the site's routine, no planner turn: ${routine.outcome.line}`, all([routine.outcome.done, routine.turns === 0, routine.outcome.line.includes('a routine of')])], clockHeld([routine.outcome])]);
    }],
    ['e118-proven', async () => {
      const { proven } = await runs();
      write(`  four searches including CLI lease: ${String(Math.round((await measurement()).totalMs))} ms`);
      write(`  ${said('proven run', proven)}`);
      if (process.env['E118_TRACE'] !== undefined) write(`  log:\n    ${logged.join('\n    ')}`);
      return checked(proven, [[`a third route is the proven routine — no planner turn, no validator: ${proven.outcome.line}`, all([proven.outcome.done, proven.turns === 0, proven.outcome.cost.turns === 0])], clockHeld([proven.outcome])]);
    }],
  ];
};

const run = async () => {
  const f = await e118WorkerUp();
  try {
    const { chrome, s } = await browserUp('e118');
    try {
      write(`  paired: connected ${String(await pairedWithin(s))} ms after Chrome opened`);
      return [await caseGroup('e118', 'browser', cases(f.b))];
    } finally {
      const usage = f.b.store.usage({ path: 'chat-browse:e118' });
      write(`  CLI usage (missing records mean unknown): ${usage.ok ? JSON.stringify(usage.value) : usage.error}`);
      await closeInOrder([() => s.link().stop(), () => f.close(), () => chrome.close(), () => s.close()], 'E118 cleanup failed');
    }
  } finally { await f.close(); }
};

await runEval<Checks>({
  id: 'e118',
  casesPath: 'src/evals/sets/e118.jsonl',
  defaultLimit: 4,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: four verified flight searches on the selected CLI; whole-request time includes page opening and first read, group time includes the CLI lease; driver time is a separate, narrower measurement',
  run,
});
