// E83 — shadow mode end to end: full-auto asks nobody, confirmed or not (the owner, 2026-09-14: "if i am running in
// fully auto mode why is it asking me … that was the whole point of shadow mode").
//
// Everything here runs on a real boot: the real answerer, the real dial, the real config a confirmation writes, and a
// real `supervisorOn` over a scripted model — through `BootOptions.once`, which exists for exactly this, because an
// eval whose subject is *what the supervisor answers* measures nothing if the model half cannot speak.
//
// Until 2026-09-14 this drove twenty cards the owner answered in shadow and offered the switch on the rate. Shadow
// raises no card now, so nothing is compared: the line that matters most is the second, twenty worker questions and
// not one card.
//
// **T69 turned one of these lines around.** The switch used to be refused until twenty answers could be compared —
// which, with nothing writing a `shadow.compared` row any more, meant *for ever*: the owner moved the dial, read
// `full-auto`, and nothing merged. So the gate now asks the opposite question of the same daemon: nothing was
// compared, and the switch is still the owner's to take in one answer.
//
// It also splits what "not one card" means, which makes the line stricter rather than looser. Moving the dial
// raises **one** card — the handover, asked before full-auto is in force — and everything past it is the promise
// this eval exists for: twenty tasks, twenty worker questions, and not one card any of them reached.
import { OK_COLUMN, oneStepWorker, runEval, sampleOf, write, type EvalCase, type Sample } from '../kit.js';
import { allPass, mustBoot, NO_AUTH, runOne } from '../scripted.js';
import { ok } from '../../core/result.js';
import { agreementIn } from '../../harness/shadow.js';
import { tempRepo } from '../../workers/fixture.js';
import type { Booted } from '../../harness/boot.js';
import type { Stamped } from '../../core/events.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';

type Metrics = { readonly checks: number; readonly passed: number };

const OPTIONS: readonly string[] = ['retry with backoff', 'fail fast'];
const [PICK] = OPTIONS;

/** A worker that asks one question and says what it was told. Its question differs per task, from a counter of its
 *  own: the answerer keeps a late answer per question *text*, so twenty identical questions would be one answer and
 *  nineteen echoes of it. */
let asked = 0;
const asking: WorkerAdapter = oneStepWorker(async function* ask(o): AsyncGenerator<WorkerEvent> {
  asked += 1;
  const answer = await o.onAsk(`on a 500 from upstream, attempt ${String(asked)}: which?`, OPTIONS);
  yield { type: 'tool', id: '', name: 'answered', input: { answer }, parent: null };
});

/** The supervisor, on a model that always picks the first option. Deterministic on purpose: what this measures is the
 *  loop — that nobody is asked and the supervisor's answer is what the worker gets — not whether a model is any good. */
const says = (): Promise<ReturnType<typeof ok<string>>> => Promise.resolve(ok(`ANSWER: ${PICK ?? ''}\nWHY: the upstream is flaky.`));

const ANSWERED = `briefy answered this for you: ${PICK ?? ''}`;

type Run = { readonly b: Booted; readonly seen: readonly Stamped[] };

/** How many tasks the drive files: enough that "not one card" is a measurement and not an accident. */
const TASKS = 20;

/** Twenty tasks on the full-auto dial, never confirmed, each asking one question — and no `never ask me` kept: the
 *  dial is the whole of the reason nobody is asked. */
const drive = async (): Promise<Run> => {
  const seen: Stamped[] = [];
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [asking], preferred: null, supervisor: [], once: says });
  b.bus.subscribe((e) => {
    seen.push(e);
  });
  b.tasks.setProfile('full-auto');
  await b.tasks.setReviewMode('off');
  for (let i = 1; i <= TASKS; i += 1) await runOne(b, String(i), `task ${String(i)}`);
  return { b, seen };
};

const count = (seen: readonly Stamped[], type: Stamped['type']): number => seen.filter((e) => e.type === type).length;

/** The cards a **task** reached, which is the whole of what full-auto promises about. Moving the dial raises none of its
 *  own (the owner, 2026-11-30), so every card counts. */
const taskCards = (seen: readonly Stamped[]): number => seen.filter((e) => e.type === 'question.asked').length;

const judge = async (c: EvalCase): Promise<Sample<Metrics>> => {
  const { b, seen } = await drive();
  const shadow = b.tasks.shadow();
  const given = seen.flatMap((e) => (e.type === 'worker.tool' && e.name === 'answered' ? [JSON.stringify(e.input)] : []));
  const decided = seen.flatMap((e) => (e.type === 'decision.made' ? [e.rule] : []));
  // The switch asked for straight at the daemon, not merely offered by a client: what a client draws is one thing,
  // what the daemon does with the answer is the fact.
  const taken = await b.tasks.confirmFullAuto();
  const after = b.tasks.shadow();
  const checks: readonly (readonly [string, boolean])[] = [
    ['asking for full-auto on a repo that never confirmed it enters shadow', shadow.state === 'shadow'],
    [`${String(TASKS)} worker questions in shadow, and not one card any of them reached`, taskCards(seen) === 0 && asked >= TASKS],
    ['the supervisor’s answer is what every worker was given', given.length === TASKS && given.every((g) => g.includes(ANSWERED))],
    ['each is a decision the owner can take back, naming the dial rather than a rule', decided.length === TASKS && decided.every((rule) => rule === '')],
    // T69: nothing is compared and nothing ever will be, so a switch gated on a count is a switch that never opens.
    ['nothing was compared, and the switch is still the owner’s to take in one answer', count(seen, 'shadow.compared') === 0 && agreementIn(b.store, b.repo).answered === 0 && shadow.mayConfirm && taken.ok && after.state === 'live'],
    ['the dial says what it still holds, with the way out on the same line', shadow.line === 'not switched on: finished work waits for your /merge · /mode, then ↵ switches it on'],
    ['and once it is taken full-auto is in force and still asks nobody', await liveAndQuiet(b)],
  ];
  const failed = checks.filter(([, passed]) => !passed);
  for (const [what] of failed) write(`  ${c.id} BAD ${what}`);
  await b.stop();
  return sampleOf({ evalId: 'e83', candidate: 'shadow', caseId: c.id, ok: failed.length === 0, metrics: { checks: checks.length, passed: checks.length - failed.length } });
};

/** One more task past the switch the judge already took: still live, and still not one card. */
const liveAndQuiet = async (b: Booted): Promise<boolean> => {
  const raised: string[] = [];
  const off = b.bus.subscribe((e) => {
    if (e.type === 'question.asked') raised.push(e.questionId);
  });
  await runOne(b, 'after', 'the task after the switch');
  off();
  return b.tasks.shadow().state === 'live' && raised.length === 0;
};

await runEval<Metrics>({
  id: 'e83',
  casesPath: 'src/evals/sets/e83.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: `gate: full-auto asks nobody — shadow on asking, ${String(TASKS)} worker questions with no task card, one handover card on the dial move, the supervisor’s answer applied and recorded, the switch taken in one answer with nothing compared, and live still asks nobody`,
  run: async (cases: readonly EvalCase[]) => {
    const samples = [];
    for (const c of cases) samples.push(await judge(c));
    return [allPass('shadow', samples, { checks: `${String(samples.reduce((n, s) => n + s.metrics.passed, 0))}/${String(samples.reduce((n, s) => n + s.metrics.checks, 0))}` })];
  },
});
