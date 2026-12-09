// E15 — render (R11): 100 concurrent tasks reduce in ≤ 1 ms/event and stay legible on the screen the client
// actually draws. It used to validate `tree-view.tsx`, a widget nothing rendered — green while the real pane
// was never measured (§13). This reads the tasks screen (S4), the one on the terminal.
// F-e15 preservation ledger: render-100's fixture, all five timing samples,
// <=1 ms/event median, row/width/ownership predicates now execute in
// e171/render.ts's render100, also called by E171's named render-100 phase.
// This standalone runner, shared e3 corpus, columns, formatting and allPass
// aggregate survive pending full E171 host evidence; no registration retires.
import { OK_COLUMN, allPass, runEval, sampleOf, type Sample } from '../kit.js';
import { render100 } from '../e171/render.js';

type Metrics = { readonly tasks: number; readonly msPerEvent: number; readonly rowsDrawn: number; readonly rowsAllowed: number };

const TASKS = 100;
const MS_PER_EVENT_MAX = 1;
const MS_DECIMALS = 3;
/** **How many times the hundred tasks are reduced, because one reduction is one sample** (1.46, §25.77). The
 *  gate took a single reading, so one descheduling inside it — 600 ms over 500 events — read 1.2 ms/event and
 *  red while the reducer was unchanged. The middle of five is gated: one stall cannot be the median, and a
 *  reducer that is genuinely slower slows every run and moves it. The budget is untouched. */
const RUNS = 5;

await runEval<Metrics>({
  id: 'e15',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'ms', label: `ms per event at ${String(TASKS)} tasks`, align: 'right' },
    { key: 'rows', label: 'rows drawn', align: 'right' },
  ],
  footer: `gate: 100 tasks · ≤ ${String(MS_PER_EVENT_MAX)} ms/event on the real screen (median of ${String(RUNS)}) · every task drawn and owned by a row · no row wider than the terminal`,
  run: () => {
    const { tasks, msPerEvent, rowsDrawn, rowsAllowed, ok } = render100();
    const metrics: Metrics = { tasks, msPerEvent, rowsDrawn, rowsAllowed };
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e15', candidate: 'tree', caseId: 'render-100', ok, metrics })];
    return Promise.resolve([allPass('tree', samples, { ms: msPerEvent.toFixed(MS_DECIMALS), rows: String(rowsDrawn) })]);
  },
});
