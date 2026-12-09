// E18 — switch (R26): moving a task to another model mid-flight costs one brief plus the handoff, never the
// transcript. Two scripted adapters; the first talks a lot, the second records exactly what it was given.
import { BRIEF } from '../../core/budgets.js';
import type { Capability } from '../../workers/adapter.js';
import { OK_COLUMN, adapterOf, allPass, ratio, reportEvent, runEval, sampleOf, sequential, type EvalCase, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';
import { emptyCheckpoint } from '../../workers/report.js';
import { bootScriptedMany, SCRIPTED } from '../scripted.js';

type Metrics = { readonly transcriptChars: number; readonly switchInputTokens: number; readonly carriedProse: boolean; readonly rotated: boolean };

const CHARS_PER_TOKEN = 4;
const PROSE_LINES = 400;
const PROSE = Array.from({ length: PROSE_LINES }, (_, i) => `Thinking aloud about step ${String(i)} of the migration and what it implies for the schema.`).join(' ');
/** A second scripted adapter under the other vendor id, so the switch is a real change of adapter. */
const SECOND: Capability = { ...SCRIPTED, id: SCRIPTED.id === 'codex' ? 'raw-openai' : 'codex' };

const checkpoint = (): WorkerEvent => ({ type: 'output', output: emptyCheckpoint({ goal: 'migrate the schema', done: ['read the schema'], remaining: ['write the migration'], decisions: ['keep sqlite'], files_touched: ['src/schema.ts'], failed_attempts: ['tried a raw ALTER, sqlite refused'], hypothesis: 'recreate the table' }) });

/** Talks at length, then checkpoints; asked to stop, checkpoints again. */
const talker: WorkerAdapter = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      await Promise.resolve();
      yield { type: 'text', text: PROSE };
      yield checkpoint();
    },
);

const recorder = (inputs: string[]): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(input): AsyncGenerator<WorkerEvent> {
        await Promise.resolve();
        inputs.push(input);
        yield reportEvent('finished after the switch');
      },
    SECOND,
  );

const judge = async (c: EvalCase): Promise<Sample<Metrics>> => {
  const inputs: string[] = [];
  const b = await bootScriptedMany([talker, recorder(inputs)]);
  const rotations: string[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'task.started' && e.adapter === SCRIPTED.id) void b.tasks.switch(c.id, { adapter: SECOND.id });
    if (e.type === 'worker.rotated') rotations.push(e.to);
  });
  const r = b.runner ? await b.runner.run(c.id, c.input, 'implement') : null;
  await b.stop();
  const given = inputs[0] ?? '';
  const rotated = rotations.length > 0;
  const metrics: Metrics = { transcriptChars: PROSE.length, switchInputTokens: Math.ceil(given.length / CHARS_PER_TOKEN), carriedProse: given.includes('Thinking aloud'), rotated };
  const ok = r?.ok === true && rotated && !metrics.carriedProse && metrics.switchInputTokens <= BRIEF.total && given.includes('failed_attempts') && given.includes('tried a raw ALTER');
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} transcript=${String(PROSE.length)} chars → switch input ≈${String(metrics.switchInputTokens)} tokens, prose carried=${String(metrics.carriedProse)}, rotated=${String(rotated)}`);
  return sampleOf({ evalId: 'e18', candidate: 'switch', caseId: c.id, ok, metrics });
};

await runEval<Metrics>({
  id: 'e18',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 2,
  columns: [
    OK_COLUMN,
    { key: 'switch', label: 'brief tokens on switch (≈)', align: 'right' },
  ],
  footer: `gate: the switched-to model receives one brief + handoff (≤ ${String(BRIEF.total)} tokens) carrying the don't-repeat list, never the transcript`,
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('switch', samples, { switch: ratio(samples.reduce((n, s) => n + s.metrics.switchInputTokens, 0), samples.length * BRIEF.total) })];
  },
});
