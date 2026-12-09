// E4 — output contract (R14, R24): every front reply stays inside its token budget and its line budget,
// and never reads like narration. Judges are code: reply length, line counts, a phrase list.
import { VOICE } from '../../core/voice.js';
import type { Booted } from '../../harness/boot.js';
import { openEvalFront } from '../front-fixture.js';
import { atLeast } from '../scripted.js';
import { OK_COLUMN, ratio, runEval, type EvalCase, type Group, type Sample, write } from '../runner.js';
import { ms } from '../report.js';
import { E4_GATE as GATE, voiceMetrics as measure, voiceVerdict as verdict, type VoiceMetrics as Metrics } from '../e108/cases.js';

// F-e4/R14/R24 ledger, 2026-10-22: measure, verdict and the 0.99 gate now
// share E108's cases.ts predicates, proved by "E4 deterministic output
// predicates" in e108/judge.test.ts and the core/voice.test.ts boundaries.
// Removal reason: a single predicate owner prevents live and fixture drift.
// Survivors: all ten original corpus rows, judge's task.created subscription,
// openEvalFront, failed-turn samples, usage/TTFT reporting, group and runEval.
// This execution and its dataset/registrations remain pending live host proof.

const EVAL_ID = 'e4';
/** R24's ceiling, which is also what a reply that *asked* to be explained may spend — `core/voice.ts` owns both
 *  numbers, and the prefix's contract is written from the same pair, so the gate and the instruction cannot drift. */
const MAX_LINES = VOICE.explainedLines;
const PREVIEW_CHARS = 90;
const HALF = 2;
const PERCENT_OF = 100;

/** The budget is the turn's, read off what it did: a turn that filed a task is an acknowledgement and gets the
 *  ack's sixty tokens; any other is a reply. The router used to say which in advance; since fix 2 the model
 *  decides, so the event is the only honest reading. */
const judge = async (b: Booted, c: EvalCase): Promise<Sample<Metrics>> => {
  let filed = 0;
  const off = b.bus.subscribe((e) => {
    if (e.type === 'task.created') filed += 1;
  });
  const r = await b.front.run(c.input);
  off();
  const base = { evalId: EVAL_ID, candidate: b.front.candidate, caseId: c.id, at: new Date().toISOString() };
  if (!r.ok) return { ...base, ok: false, note: r.error, metrics: measure('', filed, 0, null) };
  const metrics = measure(r.value.text, filed, r.value.usage.output, r.value.ttftMs);
  const { ok, note } = verdict(metrics);
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} reply=${String(metrics.replyTokens)}/${String(metrics.budget)} out=${String(metrics.outputTokens)} lines=${String(metrics.lines)} ttft=${ms(r.value.ttftMs ?? Number.NaN)}ms ${JSON.stringify(r.value.text).slice(0, PREVIEW_CHARS)}`);
  return { ...base, ok, note, metrics };
};

const group = (candidate: string, samples: readonly Sample<Metrics>[]): Group<Metrics> => {
  const n = samples.length;
  const ttfts = samples.flatMap((s) => (s.metrics.ttftMs === null ? [] : [s.metrics.ttftMs])).sort((a, b) => a - b);
  return atLeast(candidate, samples, GATE, {
    budget: ratio(samples.filter((s) => s.metrics.replyTokens <= s.metrics.budget).length, n),
    lines: ratio(samples.filter((s) => s.metrics.lines <= MAX_LINES).length, n),
    short: ratio(samples.filter((s) => s.metrics.short).length, n),
    clean: ratio(samples.filter((s) => s.metrics.narration === null).length, n),
    ttft: ms(ttfts[Math.floor(ttfts.length / HALF)] ?? Number.NaN),
  });
};

await runEval<Metrics>({
  id: EVAL_ID,
  casesPath: 'src/evals/sets/e4.jsonl',
  defaultLimit: 10,
  columns: [
    OK_COLUMN,
    { key: 'budget', label: 'reply ≤ budget', align: 'right' },
    { key: 'lines', label: `≤ ${String(MAX_LINES)} lines`, align: 'right' },
    { key: 'short', label: `≤ ${String(VOICE.answerLines)} lines (reported)`, align: 'right' },
    { key: 'clean', label: 'no narration', align: 'right' },
    { key: 'ttft', label: 'ttft p50', align: 'right' },
  ],
  footer: `gate: ≥ ${String(GATE * PERCENT_OF)}% of replies within budget, ≤ ${String(MAX_LINES)} lines, no narration`,
  run: async (cases, args) => {
    const booted = await openEvalFront(args.cwd);
    const samples: Sample<Metrics>[] = [];
    for (const c of cases) samples.push(await judge(booted, c));
    await booted.stop();
    return [group(booted.front.candidate, samples)];
  },
});
