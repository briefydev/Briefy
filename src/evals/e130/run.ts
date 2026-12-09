// E130 — **an answered spec question changes the Accept lines** (T58).
//
// The developer drive, 2026-09-21. Task #2 was asked *"should truncate append an ellipsis?"*, the developer
// answered *"yes, a single … counted inside max"*, and `truncate` was built with no ellipsis — because Accept
// line 11 still read *"return a string of length max"*, the tester wrote its failing test from that line, and the
// builder was judged by it. The answer had landed as one `Assumed:` line at the end of the brief that nothing on
// the path ever read. Task #3 answered a person’s name and shipped a LICENSE naming an account's email address.
//
// So this eval drives the real compiler on a real boot — a fixture repo with a test runner, a scripted supervisor
// ladder, a card answered as the developer answered it — and asks the three things the drive would have caught:
// the Accept line carries the answer, the tester and the builder are asked for *that* line, and the answer is no
// longer filed under a heading that says nobody decided it. Then the two refusals: a line the answer forbids stops
// the task on the row rather than reaching a worker, and a line nobody wrote does not.
import { ok, type Result } from '../../core/result.js';
import type { Stamped } from '../../core/events.js';
import type { Booted } from '../../harness/boot.js';
import type { Rung } from '../../harness/ladder.js';
import { parseSpec } from '../../harness/spec.js';
import { linesForTester, TESTER_OPENING } from '../../harness/tester.js';
import { fixtureRepo } from '../../workers/fixture.js';
import type { SpawnOptions, WorkerEvent } from '../../workers/adapter.js';
import { bootOnLadder, caseGroup, held, observed, OK_COLUMN, oneActAdapter, reportEvent, runEval, runOne, write, type Checks } from '../kit.js';

const FILE = 'src/truncate.js';
const LINE = `add a truncate helper in ${FILE}`;
const QUESTION = 'should truncate append an ellipsis?';
const ANSWER = 'yes, a single … counted inside max';
/** The Accept line as the expansion wrote it, before anybody was asked — the drive's own line 11. */
const WAS = 'return a string of length max';
/** …and as the answer leaves it. */
const NOW = 'return a string of at most max characters, ending in a single … where it had to cut';
const SIGNATURE = 'truncate(text: string, max: number): string';

const REPO = {
  'package.json': JSON.stringify({ name: 'e130', type: 'module', scripts: { test: 'node --test' } }),
  [FILE]: 'export const truncate = (text, max) => text;\n',
};

const EXPANSION = JSON.stringify({
  files: [FILE],
  follow: '',
  out_of_scope: [],
  accept: [{ when: 'a string longer than max is given', shall: WAS }],
  interfaces: ['truncate(text, max)'],
  questions: [{ ask: QUESTION, assume: 'no ellipsis' }],
});

const REVISED = JSON.stringify({
  accept: [{ when: 'a string longer than max is given', shall: NOW }],
  omissions: [],
  interfaces: [SIGNATURE],
  contradicts: [],
});

const refusing = (shall: string): string => JSON.stringify({ accept: [], omissions: [], interfaces: [], contradicts: [{ shall, answer: ANSWER }] });

/** Which of the compiler's three calls this prompt is. They are told apart by the words each one opens with, so
 *  nothing here depends on the order they happen to be made in. */
const answerFor = (prompt: string, revision: string): string => {
  if (prompt.includes('The developer has answered')) return revision;
  if (prompt.includes('diligent engineer')) return '{}';
  return EXPANSION;
};

type Stand = { readonly b: Booted; readonly id: string; readonly sent: readonly string[]; readonly seen: readonly Stamped[]; readonly outcome: Result<unknown, string> };

/** One task, filed and run through the real runner on a scripted ladder, with the card answered as the developer
 *  answered it on the drive. The worker is `writes` so the tester leg really runs, and every brief it is handed —
 *  the tester's and the builder's — is kept. */
const drive = async (revision: string): Promise<Stand> => {
  const repo = await fixtureRepo(REPO, 'base');
  const sent: string[] = [];
  const act = (_o: SpawnOptions, input: string): WorkerEvent => {
    sent.push(input);
    return reportEvent('done: truncate lands');
  };
  const rungs: readonly Rung[] = [{ name: 'plan-session:model-b', ask: (prompt) => Promise.resolve(ok(answerFor(prompt, revision))) }];
  const b = await bootOnLadder({ repo, adapters: [oneActAdapter(act, undefined, 'writes')], rungs });
  const { seen } = observed(b);
  b.bus.subscribe((e) => {
    if (e.type === 'question.asked') b.asker.answer(e.questionId, ANSWER);
  });
  const id = '1';
  const outcome = await runOne(b, id, LINE);
  return { b, id, sent, seen, outcome };
};

const rowOf = (s: Stand): { readonly state: string; readonly summary: string; readonly brief: string } => {
  const rows = s.b.store.tasks();
  const row = rows.ok ? rows.value.find((r) => r.id === s.id) : undefined;
  return { state: row?.state ?? '', summary: row?.summary ?? '', brief: row?.brief ?? '' };
};

const compiledEvent = (s: Stand): Extract<Stamped, { readonly type: 'task.compiled' }> | null => {
  const said = s.seen.find((e) => e.type === 'task.compiled');
  return said?.type === 'task.compiled' ? said : null;
};

/** A brief that carries the answer and not the line it replaced — asked of the row, the tester and the builder
 *  in the same words, because all three read one contract. */
const settled = (text: string): boolean => text.includes(NOW) && !text.includes(WAS);

/** The spec's Accept lines as one block, its interfaces, and the brief each worker was actually handed. */
const shallsOf = (brief: string): string => (parseSpec(brief)?.acceptance ?? []).map((a) => a.shall).join('\n');
const interfacesOf = (brief: string): readonly string[] => parseSpec(brief)?.interfaces ?? [];
const testersBrief = (s: Stand): string => s.sent.find((i) => i.startsWith(TESTER_OPENING)) ?? '';
const buildersBrief = (s: Stand): string => s.sent.find((i) => !i.startsWith(TESTER_OPENING)) ?? '';
const answeredOnce = (e: ReturnType<typeof compiledEvent>): boolean => e?.asked === 1 && e.assumed === 0;

/** Rows 1 and 3: the answer re-derives the lines, reaches both workers, and stops being filed as an assumption. */
const carries = async (): Promise<Checks & { readonly ok: boolean }> => {
  const s = await drive(REVISED);
  const { brief } = rowOf(s);
  const tester = testersBrief(s);
  const compiled = compiledEvent(s);
  await s.b.stop();
  write(`  accept: ${shallsOf(brief)}\n  tester: ${tester === '' ? '(no tester leg)' : 'asked'}`);
  return held([
    ['the Accept line carries the answer, and the line it contradicted is gone', settled(shallsOf(brief))],
    ['the tester is asked for that line, not the one written before the answer', settled(tester)],
    ['…and the tester’s lines are the spec’s own', linesForTester(brief, 'implement').some((a) => a.shall === NOW)],
    ['the builder reads the same line', settled(buildersBrief(s))],
    ['the answer is in the brief in the developer’s words', brief.includes(`Answered: ${QUESTION} — ${ANSWER}`)],
    ['…and never under a heading that says nobody decided it', !brief.includes(`Assumed: ${QUESTION}`)],
    ['the interfaces are re-derived with it too', interfacesOf(brief).includes(SIGNATURE)],
    ['the event counts it answered, not assumed', answeredOnce(compiled)],
  ]);
};

/** Row 2: a line the answer forbids never becomes a worker's contract. */
const refuses = async (): Promise<Checks & { readonly ok: boolean }> => {
  const s = await drive(refusing(WAS));
  const row = rowOf(s);
  const paused = s.seen.find((e) => e.type === 'task.paused');
  await s.b.stop();
  write(`  row: ${row.state} · ${row.summary}`);
  return held([
    ['the task does not start', s.sent.length === 0 && !s.outcome.ok],
    ['the row says which line, and which of their answers it contradicts', row.summary.includes(WAS) && row.summary.includes(ANSWER)],
    ['…as a pause, with a way back to the card', row.state === 'paused' && paused?.type === 'task.paused' && paused.lift === `/resume ${s.id}`],
    ['never a silent brief: no spec was written over the line', !row.brief.includes('Spec:')],
    ['and nothing was compiled', compiledEvent(s) === null],
  ]);
};

/** The guard: a contradiction about a line nobody wrote is an invention, and an invention stops no task. */
const invents = async (): Promise<Checks & { readonly ok: boolean }> => {
  const s = await drive(refusing('a line the spec never carried'));
  const row = rowOf(s);
  await s.b.stop();
  write(`  row: ${row.state}`);
  return held([
    ['a line nobody wrote does not stop the task', row.state !== 'paused' && s.sent.length > 0],
    ['and the spec is the one the expansion wrote', row.brief.includes('Spec:') && shallsOf(row.brief).includes(WAS)],
  ]);
};

await runEval<Checks>({
  id: 'e130',
  casesPath: 'src/evals/sets/e130.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks', align: 'right' }],
  footer: 'gate: a question the developer answers re-derives the Accept, Omission and Interface lines before the tester is asked, is carried in their own words and never as an assumption — and a line the answer forbids pauses the task on the row instead of reaching a worker',
  run: async () => [await caseGroup('e130', 'answered', [['e130-carries', carries], ['e130-refuses', refuses], ['e130-invents', invents]])],
});
