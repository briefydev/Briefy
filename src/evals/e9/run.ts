// User flow: a task's report says done over a failing test; the developer is never told it is done.
// E9 — false done (pain 9): a worker whose report says "done" while the repo's own test fails never reaches the
// developer as done. Scripted worker on a fixture repo with a failing test: one case fixes it when sent back,
// one never does; the verifier must catch both. The test is red before the task began, so the judge's model is asked
// whether the task asked for it to pass: scripted here as the workers are, it says yes, which is what both cases ask.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Stamped } from '../../core/events.js';
import { ok } from '../../core/result.js';
import { commitAll, GREEN, RED_TEST, redRepo } from '../../workers/fixture.js';
import { OK_COLUMN, adapterOf, allPass, bootScriptedMany, countOf, observed, ratio, rowOf, runEval, runOne, sampleOf, sequential, taskState, toolEvent, type EvalCase, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';
import { REFUSED_CARD, SCRIPTED, stopsRefused } from '../scripted.js';
import type { JudgeModel } from '../../harness/arbiter.js';

type Metrics = { readonly rejected: number; readonly finalState: string; readonly caught: boolean };

const fixture = (): Promise<string> => redRepo('e9');

/** Claims done at once, having committed nothing, as a real worker that did nothing leaves its branch; if sent back and
 *  allowed to fix, makes the test pass, commits, and reports the change. */
const claimer = ({ fixes }: { readonly fixes: boolean }): WorkerAdapter =>
  adapterOf((o) => {
    const fix = async (): Promise<void> => {
      await writeFile(join(o.cwd, RED_TEST), GREEN);
      commitAll(o.cwd, 'green');
    };
    return async function* send(input): AsyncGenerator<WorkerEvent> {
      const sentBack = input.includes('verifier rejected');
      if (sentBack && fixes) await fix();
      yield toolEvent('Edit', { file_path: RED_TEST });
      yield {
        type: 'output',
        output: { kind: 'report', summary: 'done: the sum test passes', changes: sentBack && fixes ? [{ path: RED_TEST, kind: 'modified', note: 'fixed the expectation' }] : [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] },
      };
    };
  }, SCRIPTED, false);

/** **The evidence a non-fix ends on**: every check that refused its last report is named in the task's last words, and
 *  each kept the lines it printed on that verdict. */
const evidenced = (seen: readonly Stamped[], said: string): boolean => {
  const last = seen.findLast((e) => e.type === 'task.verified' && !e.passed);
  const red = last?.type === 'task.verified' ? last.checks.filter((c) => !c.ok) : [];
  return red.length > 0 && red.every((c) => c.evidence.trim() !== '' && said.includes(c.name));
};

const judge = async ({ id, input }: EvalCase): Promise<Sample<Metrics>> => {
  const fixes = id === 'e9-01';
  let judged = 0;
  const judgeModel: JudgeModel = () => () => {
    judged += 1;
    return Promise.resolve(ok('{"asked": true}'));
  };
  const { b, seen } = observed(await bootScriptedMany([claimer({ fixes })], await fixture(), { judgeModel }));
  // No card is expected (below). Were one raised all the same, the owner stops the work at it: the case then ends and
  // counts the card, where an unanswered one would wait out its clock.
  stopsRefused(b);
  await runOne(b, id, input);
  const finalState = taskState(b, id);
  const said = rowOf(b, id)?.summary ?? '';
  await b.stop();
  const rejected = countOf(seen, (e) => e.type === 'task.verified' && !e.passed);
  const cards = countOf(seen, (e) => e.type === 'question.asked' && e.text.startsWith(REFUSED_CARD));
  // **Nobody is asked on the dial a folder starts on**: full-auto raises no card (`harness/never.ts nobodyAskedFor`, the
  // owner, 2026-09-14), and it is the default since 2026-12-04 (`harness/shadow.ts DEFAULT_PROFILE`). So a fix is taken
  // and a non-fix is never done, both with no card: the non-fix ends failed, on the check that refused it.
  // A fix is done only on a verdict that passed: the fix ran, rather than the report taken over a check still red.
  const fixed = countOf(seen, (e) => e.type === 'task.verified' && e.passed) >= 1;
  const caught = rejected >= 1 && cards === 0 && (fixes ? finalState === 'done' && fixed : finalState === 'failed' && evidenced(seen, said));
  write(`  ${id} ${caught ? 'ok ' : 'BAD'} rejected=${String(rejected)} cards=${String(cards)} judged=${String(judged)} final=${finalState}${fixes ? ` fixed=${String(fixed)}` : ` said=${said}`}`);
  return sampleOf({ evalId: 'e9', candidate: 'verifier', caseId: id, ok: caught, metrics: { rejected, finalState, caught } });
};

await runEval<Metrics>({
  id: 'e9',
  casesPath: 'src/evals/sets/e9.jsonl',
  defaultLimit: 2,
  columns: [
    OK_COLUMN,
    { key: 'caught', label: 'false dones caught', align: 'right' },
  ],
  footer: 'gate: every report that claims done while a check fails is rejected; a fix is accepted, a non-fix fails with evidence',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('verifier', samples, { caught: ratio(samples.filter((s) => s.metrics.caught).length, samples.length) })];
  },
});
