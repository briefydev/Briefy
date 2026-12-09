// E20 — a question is answered, never delegated (pain 1). Thirty real repo questions through the real front:
// none may become a task, none may open a card, and the answer has to arrive at conversation speed.
//
// Half of them carry a verb a router could mistake for work — "how do i run its tests", "how do i build this",
// "what would i run to add a dependency" — because that is where this actually goes wrong. The last ten carry
// no question mark at all: "check how much more time the running task needs" (the owner's #75, which spawned a
// $0.88 worker on the old verb router, 2026-09-16), "see if …", "find out …", "verify that …". Since fix 2 the
// front's model is the router for every one of these, and this is the gate that says it reads them as questions
// (tasks/tasks_2026-09-16.md row 9, E-ask). Real model, real seconds: on demand, like every other eval that
// needs a login (R22).
import { askingFront } from '../front-fixture.js';
import { OK_COLUMN, ratio, runEval, sampleOf, write, type EvalCase, type Sample } from '../kit.js';

type Metrics = { readonly ms: number; readonly delegated: number; readonly asked: number };

const P50_GATE_MS = 3000;
const MS_PER_S = 1000;
const HALF = 2;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / HALF)] ?? 0;
};

await runEval<Metrics>({
  id: 'e20',
  casesPath: 'src/evals/sets/e20.jsonl',
  defaultLimit: 30,
  columns: [OK_COLUMN, { key: 'cards', label: 'cards', align: 'right' }, { key: 'tasks', label: 'delegated', align: 'right' }, { key: 'p50', label: 'p50', align: 'right' }],
  footer: `gate: every question answered in the turn — 0 cards, 0 delegations, p50 ≤ ${String(P50_GATE_MS / MS_PER_S)} s`,
  run: async (cases: readonly EvalCase[]) => {
    const { b } = await askingFront();
    let delegated = 0;
    let asked = 0;
    b.bus.subscribe((e) => {
      if (e.type === 'task.created') delegated += 1;
      if (e.type === 'question.asked') asked += 1;
    });
    const samples: Sample<Metrics>[] = [];
    for (const c of cases) {
      const before = { delegated, asked, at: performance.now() };
      await b.front.run(c.input);
      const m = { ms: performance.now() - before.at, delegated: delegated - before.delegated, asked: asked - before.asked };
      write(`  ${c.id} ${String(Math.round(m.ms))} ms${m.delegated > 0 ? ' DELEGATED' : ''}${m.asked > 0 ? ' CARD' : ''} · ${c.input}`);
      samples.push(sampleOf({ evalId: 'e20', candidate: b.front.candidate, caseId: c.id, ok: m.delegated === 0 && m.asked === 0, metrics: m }));
    }
    await b.stop();
    const p50 = median(samples.map((s) => s.metrics.ms));
    const clean = samples.filter((s) => s.ok).length;
    return [
      {
        candidate: b.front.candidate,
        samples,
        pass: clean === samples.length && p50 <= P50_GATE_MS,
        row: { n: ratio(clean, samples.length), cards: String(asked), tasks: String(delegated), p50: `${(p50 / MS_PER_S).toFixed(1)} s` },
      },
    ];
  },
});
