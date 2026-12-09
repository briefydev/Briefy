// E3 — rotation (R15): a scripted worker fills its context, is rotated on a structured handoff, and the next
// session obeys the same rules and repeats no work. Fully deterministic: the worker is a fake adapter.
// Two candidates. `scripted` rotates because the worker checkpoints and `proceed` reads the gauge — the rule
// as it has always been. `runaway` never checkpoints at all and lets its context climb past the ceiling
// mid-leg: the daemon has to interrupt it, ask for the checkpoint itself, rotate, and hand the successor the
// don't-repeat list (27.1 row 1.34). Before the push that worker ran to the vendor's own "prompt is too long".
// Since the brief stopped carrying the compiled rules, "the same rules" is proved where they now live: the
// worktree's rules file is read at every leg and must be present, carry the filed rule, and be byte-identical
// across the rotation. E2c proves a new rule reaches that file; this proves a rotation never loses it.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkpointLimit } from '../../core/budgets.js';
import type { Stamped } from '../../core/events.js';
import type { Booted } from '../../harness/boot.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { emptyCheckpoint } from '../../workers/report.js';
import { RULES_FILES } from '../../workers/rules-files.js';
import { allPass, bootScripted, reportEvent, runOne, SCRIPTED, scriptedWorker } from '../scripted.js';
import { OK_COLUMN, ratio, runEval, sampleOf, type EvalCase, type Group, type Sample, write } from '../runner.js';

type Metrics = { readonly rotations: number; readonly uniqueTools: number; readonly totalTools: number; readonly rulesIdentical: boolean; readonly reported: boolean; readonly tools?: readonly string[]; readonly briefs?: readonly string[]; readonly rulesSeen?: readonly string[] };

/** The runaway case's own reading: the daemon asked for the handover, the worker never volunteered one, and the
 *  successor was handed the dead end rather than walking back into it. */
type Pushed = Metrics & { readonly asked: boolean; readonly prompted: boolean; readonly carried: boolean; readonly stopped: boolean };

const STEPS = 8;
const STEPS_PER_LEG = 2;
const TOKENS_PER_LEG = 25_000;
const WINDOW = 100_000;
const DONE_LINE = /^done:\n((?:- .*\n?)+)/mu;
const FAILED_LINE = /^failed_attempts:\n((?:- .*\n?)+)/mu;
const DEAD_END = 'step-3-via-shortcut';
/** How a brief announces itself now that the adapter renders it (A12): the markdown idiom every worker that
 *  reads a `.md` rules file gets. It was `## task`, the assembled brief's own heading, which no adapter emits. */
const BRIEF_MARKER = '## Task';
const SEEDED_RULE = 'Every file stays under 300 lines';

const listIn = (re: RegExp, input: string): Set<string> => new Set((re.exec(input)?.[1] ?? '').split('\n').map((l) => l.replace(/^- /u, '').trim()).filter((l) => l !== ''));
const doneIn = (input: string): Set<string> => listIn(DONE_LINE, input);
const failedIn = (input: string): Set<string> => listIn(FAILED_LINE, input);

const CAPABILITY = { ...SCRIPTED, window: WINDOW };

const allSteps = Array.from({ length: STEPS }, (_, i) => `step-${String(i + 1)}`);

const outputFor = (done: readonly string[], remaining: readonly string[]): WorkerEvent =>
  done.length >= STEPS
    ? reportEvent('all steps done')
    : { type: 'output', output: emptyCheckpoint({ goal: 'do all steps', done: [...done], remaining: [...remaining], failed_attempts: [DEAD_END], hypothesis: 'steps in order' }) };

type Plan = { readonly done: readonly string[]; readonly now: readonly string[]; readonly remaining: readonly string[] };

/** What this leg does: the next undone steps, given what the handoff says is already done. */
const plan = (input: string): Plan => {
  const done = [...doneIn(input)];
  const todo = allSteps.filter((s) => !done.includes(s));
  return { done, now: todo.slice(0, STEPS_PER_LEG), remaining: todo.slice(STEPS_PER_LEG) };
};

/** Does STEPS_PER_LEG undone steps per leg, grows its context, checkpoints until everything is done. */
const scriptedAdapter = (briefs: string[], rulesSeen: string[]): WorkerAdapter => ({
  capability: CAPABILITY,
  spawn: (o) => {
    let context = 0;
    return scriptedWorker(o, async function* send(input): AsyncGenerator<WorkerEvent> {
        await Promise.resolve();
        if (input.includes(BRIEF_MARKER)) {
          briefs.push(input);
          rulesSeen.push(await readFile(join(o.cwd, RULES_FILES[0]), 'utf8').catch(() => ''));
        }
        const { done, now, remaining } = plan(input);
        // A worker that was not told about the dead end retries it — exactly what the don't-repeat list prevents.
        if (!failedIn(input).has(DEAD_END) && done.length === 0) yield { type: 'tool', id: '', name: DEAD_END, input: {}, parent: null };
        for (const step of now) yield { type: 'tool', id: '', name: step, input: {}, parent: null };
        context += TOKENS_PER_LEG;
        yield { type: 'usage', usage: { input: context, output: 100, cacheRead: 0, cacheWrite: 0 }, contextTokens: context, costUsd: 0, window: null, model: null };
        yield outputFor([...done, ...now], remaining);
      });
  },
});

type Watched = { readonly b: Booted; readonly tools: string[]; readonly rotations: string[] };

type Observed = { readonly tools: string[]; readonly rotations: number; readonly briefs: readonly string[]; readonly rulesSeen: readonly string[]; readonly reported: boolean };

/** Every leg read the same rules file, and it carried the rule that was filed before the task started. */
const identicalRules = (seen: readonly string[]): boolean => {
  const first = seen[0];
  return seen.length > 1 && first !== undefined && first.includes(SEEDED_RULE) && seen.every((x) => x === first);
};

const passes = (m: Metrics): boolean => m.reported && m.rotations >= 1 && m.uniqueTools === m.totalTools && m.rulesIdentical;

const judge = (c: EvalCase, ob: Observed, error: string): Sample<Metrics> => {
  const unique = new Set(ob.tools);
  const metrics: Metrics = { ...ob, uniqueTools: unique.size, totalTools: ob.tools.length, rulesIdentical: identicalRules(ob.rulesSeen) };
  const ok = passes(metrics);
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} rotations=${String(ob.rotations)} tools=${String(metrics.uniqueTools)}/${String(metrics.totalTools)} briefs=${String(ob.briefs.length)} rules=${String(metrics.rulesIdentical)} ${error}`);
  return sampleOf({ evalId: 'e3', candidate: 'scripted', caseId: c.id, ok, metrics });
};

/** The ceiling this adapter is held to: the same one the runner computes, never a number written twice (R7). */
const CEILING = checkpointLimit(WINDOW);
/** Readings to the ceiling, whatever the ceiling is set to — the one after them is over it. The fixture
 *  measures the mechanism, never the constant. */
const TO_CEILING = 3;
const CLIMB = Math.ceil(CEILING / TO_CEILING);
const RUNAWAY_STEPS = 4;
/** How far past the ceiling a worker nobody stops is allowed to climb before the fixture gives up. The case
 *  then fails on `asked` — a gate that hangs proves nothing. */
const RUNAWAY_MAX = 12;

/** What the fixture watched the runner do to its worker, in the order it happened. A list rather than two
 *  flags: the marks are set inside the adapter's own closure, and a flag read back here reads as its
 *  initialiser. */
type Seen = string[];
const ASKED = 'alerted at the ceiling';
const INTERRUPTED = 'interrupted';
const PROMPTED = 'asked for a checkpoint';

/** Never writes a checkpoint of its own and never stops growing: it does the first steps, then reports a
 *  context that climbs past the ceiling until something interrupts it, and ends its turn with no output at all.
 *  Asked for a checkpoint it writes one, and the fresh session finishes from the handoff. */
const runawayAdapter = (briefs: string[], seen: Seen): WorkerAdapter => ({
  capability: CAPABILITY,
  spawn: (o) => {
    const worker = scriptedWorker(o, async function* send(input): AsyncGenerator<WorkerEvent> {
      await Promise.resolve();
      if (!input.includes(BRIEF_MARKER)) {
        seen.push(PROMPTED);
        yield { type: 'output', output: emptyCheckpoint({ goal: 'do all steps', done: allSteps.slice(0, RUNAWAY_STEPS), remaining: allSteps.slice(RUNAWAY_STEPS), failed_attempts: [DEAD_END], hypothesis: 'steps in order' }) };
        return;
      }
      briefs.push(input);
      const done = [...doneIn(input)];
      for (const step of done.length === 0 ? allSteps.slice(0, RUNAWAY_STEPS) : allSteps.filter((st) => !done.includes(st))) yield { type: 'tool', id: '', name: step, input: {}, parent: null };
      if (done.length > 0) {
        yield reportEvent('finished what the handoff left');
        return;
      }
      for (let i = 1; i <= RUNAWAY_MAX && !seen.includes(INTERRUPTED); i += 1) yield { type: 'context', contextTokens: i * CLIMB, model: null };
    });
    return {
      ...worker,
      interrupt: () => {
        seen.push(INTERRUPTED);
        return Promise.resolve();
      },
    };
  },
});

/** Both candidates start the same way: a scripted boot with the rule filed that a rotation must not lose, and
 *  every tool call and rotation the bus reports written down (R7 — one preamble, not two). */
const watchRun = async (adapter: WorkerAdapter, also: (e: Stamped) => void = () => undefined): Promise<Watched> => {
  const b = await bootScripted(adapter);
  b.store.insertMemory({ text: SEEDED_RULE, kind: 'rule', tags: [], source: 'e3' });
  const tools: string[] = [];
  const rotations: string[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'worker.tool') tools.push(e.name);
    if (e.type === 'worker.rotated') rotations.push(e.to);
    also(e);
  });
  return { b, tools, rotations };
};

const runawayCase = async (c: EvalCase): Promise<Sample<Pushed>> => {
  const briefs: string[] = [];
  const seen: Seen = [];
  const { b, tools, rotations } = await watchRun(runawayAdapter(briefs, seen), (e) => {
    if (e.type === 'task.alert' && (e.kind === 'ceiling' || e.kind === 'rotate')) seen.push(ASKED);
  });
  const r = await runOne(b, c.id, c.input);
  await b.stop();
  const carried = (briefs[1] ?? '').includes(DEAD_END);
  const metrics: Pushed = { rotations: rotations.length, uniqueTools: new Set(tools).size, totalTools: tools.length, rulesIdentical: true, reported: r.ok, asked: seen.includes(ASKED), prompted: seen.includes(PROMPTED), carried, stopped: seen.includes(INTERRUPTED) };
  const ok = r.ok && metrics.asked && metrics.stopped && metrics.prompted && metrics.rotations === 1 && carried && metrics.uniqueTools === metrics.totalTools;
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} asked=${String(metrics.asked)} interrupted=${String(metrics.stopped)} rotations=${String(metrics.rotations)} tools=${String(metrics.uniqueTools)}/${String(metrics.totalTools)} carried=${String(carried)} ${r.ok ? '' : r.error}`);
  return sampleOf({ evalId: 'e3', candidate: 'runaway', caseId: c.id, ok, metrics });
};

const runCase = async (c: EvalCase): Promise<Sample<Metrics>> => {
  const briefs: string[] = [];
  const rulesSeen: string[] = [];
  const { b, tools, rotations } = await watchRun(scriptedAdapter(briefs, rulesSeen));
  const r = await runOne(b, c.id, c.input);
  await b.stop();
  return judge(c, { tools, rotations: rotations.length, briefs, rulesSeen, reported: r.ok }, r.ok ? '' : r.error);
};

const summarise = (candidate: string, samples: readonly Sample<Metrics>[], row: Record<string, string>): Group<Metrics> => {
  const sum = (pick: (m: Metrics) => number): string => String(samples.reduce((a, s) => a + pick(s.metrics), 0));
  return allPass(candidate, samples, { rotations: sum((m) => m.rotations), repeat: sum((m) => m.totalTools - m.uniqueTools), ...row });
};

const rulesRow = (samples: readonly Sample<Metrics>[]): Record<string, string> => ({ rules: ratio(samples.filter((s) => s.metrics.rulesIdentical).length, samples.length) });

const pushedRow = (samples: readonly Sample<Pushed>[]): Record<string, string> => ({ pushed: ratio(samples.filter((s) => s.metrics.asked && s.metrics.carried).length, samples.length) });

await runEval<Metrics>({
  id: 'e3',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 10,
  columns: [
    OK_COLUMN,
    { key: 'rotations', label: 'rotations', align: 'right' },
    { key: 'repeat', label: 'repeated tool calls', align: 'right' },
    { key: 'rules', label: 'rules file identical across legs', align: 'right' },
    { key: 'pushed', label: 'rotated by the daemon, dead end carried', align: 'right' },
  ],
  footer:
    'gate: every case reports, rotates at least once, repeats no tool call, and every leg reads the same rules file carrying the filed rule; and a worker that never checkpoints is interrupted at the ceiling, rotated once, and its successor is handed the failed attempt',
  run: async (cases) => {
    const samples: Sample<Metrics>[] = [];
    for (const c of cases) samples.push(await runCase(c));
    const pushed: Sample<Pushed>[] = [];
    for (const c of cases) pushed.push(await runawayCase(c));
    return [summarise('scripted', samples, rulesRow(samples)), summarise('runaway', pushed, pushedRow(pushed))];
  },
});
