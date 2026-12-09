// E41 — plan mode (§12 phase 3): the three things the banner promises. Nothing may be written while a plan is
// being made; the third option is feedback and produces another plan rather than an argument; and the plan is a
// document on disk, so what you saved in your editor is what runs — not what the card was showing when you
// opened it. Scripted workers and a scripted planner: no model, no vendor.
import type { Plan } from '../../core/goal.js';
import { ok } from '../../core/result.js';
import { policyUnder } from '../../harness/modes.js';
import { planFrom, planText, writePlan } from '../../harness/plan-doc.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { toolReq } from '../../harness/fixture.js';
import { allPass, bootScriptedMany, mustBoot, NO_AUTH, OK_COLUMN, quietWorker, ratio, reportChecks, runEval, sampleOf, sequential, type EvalCase, type Sample } from '../kit.js';
import { isDocsTask } from '../../harness/goal-docs.js';
import { parseBriefLine } from '../../core/intent.js';
import { saysAssumed } from '../../harness/openings.js';

type Metrics = { readonly checks: number; readonly passed: number };

const SETTLE_MS = 300;
const WAIT_MS = 15_000;
const FEEDBACK = 'do it behind a flag';
const PLANNING_ROUNDS = 2;
const GOAL = 'rate-limit the login route';
const FIRST: Plan = { tasks: [{ line: 'add the limiter', mode: 'implement', depends_on: [] }] };
const SECOND: Plan = { tasks: [{ line: 'add the limiter behind a flag', mode: 'implement', depends_on: [] }, { line: 'a test for it', mode: 'implement', depends_on: [0] }] };
const EDITED = 'the developer rewrote this in their editor';

const req = toolReq;

/** Every way a worker could change something, and the one way it may still look. */
const readOnlyWhilePlanning = (): readonly [string, boolean][] => [
  ['plan mode refuses an edit', policyUnder('plan', 'implement', req('Edit', 'Edit auth.ts')) === 'deny'],
  ['plan mode refuses a commit', policyUnder('plan', 'implement', req('Bash', 'run', { command: 'git commit -m x' })) === 'deny'],
  ['plan mode still reads', policyUnder('plan', 'implement', req('Read', 'Read auth.ts')) === 'allow'],
];

/** The document round-trip: what a person saved is what comes back, whatever the card was showing. */
const documentIsThePlan = async (): Promise<readonly [string, boolean][]> => {
  const goalId = 'g-e41';
  const written = await writePlan(goalId, GOAL, FIRST);
  const rewritten = planText(GOAL, SECOND).replace('add the limiter behind a flag', EDITED);
  const back = planFrom(rewritten);
  return [
    ['the plan is a file on disk', written.ok && written.value.endsWith('rate-limit-the-login-route.md')],
    ['what you saved is what runs', back.ok && back.value.tasks[0]?.line === EDITED && back.value.tasks.length === SECOND.tasks.length],
    ['a document with the tasks deleted is refused, not run empty', !planFrom('# nothing\n\nprose').ok],
  ];
};

/** The third option is not an argument: it is a sentence, and the planner answers it with another plan. Then
 *  option 1 approves, the dial moves to auto, and the goal runs to its report without being asked again. */
const feedbackReplans = async (): Promise<readonly [string, boolean][]> => {
  const repo = await fixtureRepo({ 'package.json': '{ "name": "e41" }\n' }, 'base');
  const asked: string[] = [];
  const b = await mustBoot({
    cwd: repo,
    db: ':memory:',
    workers: 'cold',
    adapters: [quietWorker()],
    preferred: null,
    auth: NO_AUTH,
    planner: (line: string) => {
      asked.push(line);
      return Promise.resolve(ok(asked.length === 1 ? FIRST : SECOND));
    },
  });
  await b.tasks.setReviewMode('off');
  const answers = [FEEDBACK, '1'];
  let cards = 0;
  const done = new Promise<void>((resolve) => {
    b.bus.subscribe((e) => {
      if (e.type === 'question.asked') {
        const answer = answers[cards] ?? '1';
        cards += 1;
        b.asker.answer(e.questionId, answer);
      }
      if (e.type === 'goal.done') setTimeout(resolve, SETTLE_MS);
    });
  });
  b.tasks.plan(GOAL);
  await Promise.race([done, new Promise<void>((r) => setTimeout(r, WAIT_MS))]);
  const rows = b.store.tasks();
  const ran = rows.ok ? rows.value.map((r) => r.brief.split('\n')[0] ?? '') : [];
  const profile = b.tasks.profile();
  await b.stop();
  return [
    ['feedback reaches the planner', asked.length === PLANNING_ROUNDS && (asked[1] ?? '').includes(FEEDBACK)],
    // …and the goal's one docs task after it (task row 37), never a task of the plan's.
    ['the plan that runs is the second one', ran.filter((line) => !isDocsTask(line)).length === SECOND.tasks.length],
    ['approving with 1 puts the dial in auto', profile === 'full-auto'],
  ];
};

// F-e69 ledger: run.ts + sets/e69.jsonl e69-wiring, M16 16.3 / R20 wiring regression.
// Keep the actual front, quietWorker boot, plan question event and stored assumption.
// Two distinct thin inputs avoid identity deduplication: health in plan, version in full-auto.
// The five helper cases move to core/intent.test.ts; this journey is not replaced by matching fixtures.
const profileFork = async (): Promise<readonly [string, boolean][]> => {
  const b = await bootScriptedMany([quietWorker()]);
  const cards: string[] = [];
  const off = b.bus.subscribe((event) => {
    if (event.type === 'question.asked' && event.kind === 'plan') cards.push(event.text);
  });
  try {
    const asTask = { as: 'task' as const };
    b.tasks.setProfile('plan');
    await b.front.run('add a health endpoint', asTask);
    const asked = cards.length > 0;
    b.tasks.setProfile('full-auto');
    await b.front.run('add a version endpoint', asTask);
    const rows = b.store.tasks();
    const other = rows.ok ? rows.value.find((row) => parseBriefLine(row.brief).task === 'add a version endpoint') : undefined;
    return [
      ['plan raised a card for the health endpoint', asked],
      ['the other profile recorded assumptions on the distinct version task', other !== undefined && saysAssumed(other.lastAction)],
    ];
  } finally {
    off();
    await b.stop();
  }
};

const judge = async ({ id }: EvalCase): Promise<Sample<Metrics>> => {
  const checks: readonly [string, boolean][] = id === 'e69-wiring' ? await profileFork()
    : id === 'e41-01' ? [...readOnlyWhilePlanning(), ...(await documentIsThePlan()), ...(await feedbackReplans())]
      : [[`unknown plan-mode case: ${id}`, false]];
  const { ok, passed } = reportChecks(id, checks);
  return sampleOf({ evalId: 'e41', candidate: 'plan-mode', caseId: id, ok, metrics: { checks: checks.length, passed } });
};

await runEval<Metrics>({
  id: 'e41',
  casesPath: 'src/evals/sets/e41.jsonl',
  defaultLimit: 2,
  columns: [OK_COLUMN, { key: 'checks', label: 'read-only · the document is the plan · feedback re-plans · 1 runs it', align: 'right' }],
  footer: 'gate: nothing may be written while planning; what you saved in the document is what runs; the third option plans again with your words; approving with 1 runs the crew unattended to its report; a thin task in plan raises a card and a distinct thin task in full-auto records its assumptions',
  run: async (cases, { only }) => {
    const selected = only === undefined ? cases : cases.filter((row) => row.id === only || row.input === only);
    const samples = await sequential(selected, judge);
    const passed = samples.reduce((sum, sample) => sum + sample.metrics.passed, 0);
    const checks = samples.reduce((sum, sample) => sum + sample.metrics.checks, 0);
    return [allPass('plan-mode', samples, { checks: ratio(passed, checks) })];
  },
});
