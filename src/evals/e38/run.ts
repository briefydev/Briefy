// E38 — nothing raw (§13, complaint 7): nothing a worker produces reaches the screen as a JSON dump, an ANSI
// escape, or an uncapped wall of output. Three places had to agree: the adapter stops relaying a report as
// prose, the filter caps and de-noises what does arrive, and the client refuses to draw an object even if one
// slips through. Pure reducers over a fixture stream into the worker's own screen (S7) — no worker, no model.
import type { Stamped } from '../../core/events.js';
import { RAW, WORKER } from '../../core/budgets.js';
import { textOf } from '../../ui/paint/model.js';
import { emptyWatched, liveStream, reduceWatched } from '../../ui/screens/live-worker.js';
import { streamScreen } from '../../ui/screens/worker.js';
import { emptyTree, reduceTree } from '../../ui/tree.js';
import { filterOutput } from '../../workers/filter.js';
import { OK_COLUMN, allPass, ratio, runEval, sampleOf, type Sample, write } from '../kit.js';

type Metrics = { readonly rawObjects: number; readonly escapes: number; readonly overCap: number; readonly namesThePath: boolean };

const CHECKS = 4;
const TASK = 'e38-1';
const HUGE = 5_000_000;
const WIDE = 400;
const PREVIEW = 100;
const WINDOW = 200_000;
const FILE = 'src/server/auth.ts';
/** What a report looks like when an adapter hands its whole answer back as text. */
const REPORT = JSON.stringify({ kind: 'report', summary: 'added the rate limiter', changes: [{ path: FILE, kind: 'modified', note: 'limiter' }], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] });
/** A build log as a terminal really produces one: colours, a progress bar redrawn, and far too much of it. */
const LOG = `[32mPASS[0m tests\n${'downloading…\n'.repeat(WIDE)}${'x'.repeat(HUGE)}`;

const events: readonly Stamped[] = [
  { type: 'task.created', taskId: TASK, brief: 'rate limit the upload endpoint', compiled: null, seq: 0, at: 0 },
  { type: 'task.started', taskId: TASK, workerId: 'w1', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 0, at: 0 },
  { type: 'worker.tool', id: '', taskId: TASK, workerId: 'w1', name: 'Write', input: { file_path: FILE, content: 'x'.repeat(WIDE) }, parent: null, seq: 1, at: 1 },
  { type: 'worker.text', taskId: TASK, workerId: 'w1', text: REPORT, seq: 2, at: 2 },
  { type: 'worker.text', taskId: TASK, workerId: 'w1', text: filterOutput(LOG, WORKER.relayedTextChars), seq: 3, at: 3 },
];

/** A JSON object with a field in it — the shape `JSON.stringify(input)` used to put on the screen. */
const RAW_OBJECT = /\{\s*"\w+"\s*:/u;
const ESCAPE = '[';

await runEval<Metrics>({
  id: 'e38',
  casesPath: 'src/evals/sets/e38.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'checks', label: 'no object · no escape · within cap · names the path', align: 'right' },
  ],
  footer: 'gate: no line drawn from a worker is a JSON object, carries an ANSI escape, or exceeds the relay cap; a write names its file',
  run: (cases) => {
    const tree = events.reduce(reduceTree, emptyTree());
    const watched = events.reduce(reduceWatched, emptyWatched);
    const texts = streamScreen(liveStream({ tree, taskId: TASK, watched, now: 0, windowTokens: WINDOW })).rows.map(textOf);
    const m: Metrics = {
      rawObjects: texts.filter((t) => RAW_OBJECT.test(t)).length,
      escapes: texts.filter((t) => t.includes(ESCAPE)).length,
      overCap: texts.filter((t) => t.length > WORKER.relayedTextChars + RAW.toolOutputChars).length,
      namesThePath: texts.some((t) => t.includes(FILE) && !t.includes('xxxx')),
    };
    const passed = [m.rawObjects === 0, m.escapes === 0, m.overCap === 0, m.namesThePath];
    const ok = passed.every(Boolean);
    write(`  nothing raw ${ok ? 'ok ' : 'BAD'} objects=${String(m.rawObjects)} escapes=${String(m.escapes)} overCap=${String(m.overCap)} namesThePath=${String(m.namesThePath)}`);
    for (const t of texts) write(`    | ${t.slice(0, PREVIEW)}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e38', candidate: 'screen', caseId: cases[0]?.id ?? 'e38-01', ok, metrics: m })];
    return Promise.resolve([allPass('screen', samples, { checks: ratio(passed.filter(Boolean).length, CHECKS) })]);
  },
});
