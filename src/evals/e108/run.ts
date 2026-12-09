// E108 — the chat's judgement, as a gate (T25). Thirty-two lines you would type, in five groups — two of them in
// Hindi, the line's language back (T29) — through the real front on a stand with the rules kept and no browser
// (`stand.ts`); beside each, what the chat should do (`cases.ts`); the judge is code on the bus (`judge.ts`,
// `language.ts`). Real model, real seconds: on demand, like every eval that needs a login (R22).
//
// **The round record.** Every run appends one line to `evals/results/e108-rounds.jsonl` — commit, date, model,
// score, mean seconds — and prints the previous round beside this one. **The rule:** a change that drops the
// score by more than 15 %, or doubles the mean time per case, **reverts**. The score half is the gate's own
// subject and turns it red; the time half is said as a `REVERT:` line and left to the reader, because a case's
// seconds are the vendor's and the machine's as much as the change's (a load of 39 on 2026-09-20 doubled
// nothing here, but could). The score counts a pass as one and a partial as a half, out of the cases run.
import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Stamped } from '../../core/events.js';
import type { Booted } from '../../harness/boot.js';
import { arbiterOn } from '../../harness/arbiter.js';
import { declaredChecks } from '../../harness/checks.js';
import { floorSpec } from '../../harness/spec.js';
import { compileMemory } from '../../memory/compile.js';
import { atLeast, keepForReading, OK_COLUMN, parseJsonl, ratio, runEval, sampleOf, write, type EvalCase, type Sample } from '../kit.js';
import { openEvalFront } from '../front-fixture.js';
import { CASES, E4_CASES, E4_GATE, voiceMetrics, voiceVerdict, type VoiceMetrics, type Case, type Group } from './cases.js';
import { markOf, type Mark, type Seen } from './judge.js';
import { judgementStand } from './stand.js';

type Metrics = { readonly ms: number; readonly mark: Mark; readonly cards: number; readonly filed: number; readonly tokens: number; readonly voice?: VoiceMetrics };

const ROUNDS = 'evals/results/e108-rounds.jsonl';
const roundSchema = z.object({ at: z.string(), commit: z.string(), candidate: z.string(), n: z.number(), score: z.number(), meanMs: z.number() });
type Round = z.infer<typeof roundSchema>;

/** Thirty-five lines since T59 (two in the line's language, three sized); the ratio is T25's 28/30, not loosened
 *  — the three sized lines are added to both halves, so the model's own bar is the 30/32 it always was. */
const GATE_SCORE = 33;
const GATE_N = 35;
/** The three groups where one fail is red whatever the score: the no-false-positive bar, both ways, and what a
 *  line's object earns — a text file read as `large` is the whole of T59 row 3. */
const NO_FAILS: readonly Group[] = ['answer', 'task', 'size'];
const DROP = 0.15;
const SLOWER = 2;
const HALF = 0.5;
const MS_PER_S = 1000;
const PREVIEW = 60;
const PERCENT = 100;
const ID_WIDTH = 'e108-refuse-criterion'.length;

const byId = new Map(CASES.map((c) => [c.id, c]));
const groupOf = (caseId: string): Group => byId.get(caseId)?.group ?? 'card';

type Card = Seen['cards'][number];
type Filed = Seen['filed'][number];
const cardOf = (e: Extract<Stamped, { type: 'question.asked' }>, at: number): Card => ({ kind: e.kind ?? 'permission', options: e.options.length, at });
const filedOf = (e: Extract<Stamped, { type: 'task.created' }>, at: number): Filed => ({ mode: e.compiled?.mode ?? '', task: e.compiled?.task ?? e.brief, doneWhen: e.compiled?.doneWhen.length ?? 0, at });

/** What one turn puts on the bus, collected until the turn's result is back. */
const watching = (b: Booted): { readonly seen: () => Omit<Seen, 'text'>; readonly asked: () => readonly string[]; readonly off: () => void } => {
  const cards: Card[] = [];
  const filed: Filed[] = [];
  const tools: Seen['tools'][number][] = [];
  const asked: string[] = [];
  let kind = '';
  let at = 0;
  const off = b.bus.subscribe((e) => {
    at += 1;
    if (e.type === 'turn.started') kind = e.kind;
    if (e.type === 'question.asked') {
      cards.push(cardOf(e, at));
      asked.push(`${e.text.split('\n')[0] ?? ''} [${e.options.join(' / ')}]`);
    }
    if (e.type === 'task.created') filed.push(filedOf(e, at));
    if (e.type === 'tool.called') tools.push({ name: e.name, input: e.input });
  });
  return { seen: () => ({ kind, cards, filed, tools }), asked: () => asked, off };
};

const runSeen = async (b: Booted, input: string) => {
  const w = watching(b);
  const started = performance.now();
  const result = await b.front.run(input).finally(w.off);
  return { result, ms: performance.now() - started, seen: w.seen(), asked: w.asked() };
};

/** E4's live seam and strict gate, independent of E108's shape marks and half credit. */
const voicePhase = async (cwd: string) => {
  const b = await openEvalFront(cwd);
  const samples: Sample<Metrics>[] = [];
  try {
    for (const c of E4_CASES) {
      const { result: r, ms, seen } = await runSeen(b, c.input);
      const filed = seen.filed.length;
      const voice = voiceMetrics(r.ok ? r.value.text : '', filed, r.ok ? r.value.usage.output : 0, r.ok ? r.value.ttftMs : null);
      const v = voiceVerdict(voice);
      const ok = r.ok && v.ok;
      const note = r.ok ? v.note : r.error;
      write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} reply=${String(voice.replyTokens)}/${String(voice.budget)} out=${String(voice.outputTokens)} lines=${String(voice.lines)} short=${String(voice.short)} ttft=${String(voice.ttftMs)}ms ${note} ${JSON.stringify(r.ok ? r.value.text : r.error).slice(0, PREVIEW)}`);
      samples.push(sampleOf({ evalId: 'e108', candidate: b.front.candidate, caseId: c.id, ok, note, metrics: { ms, mark: ok ? 'pass' : 'fail', cards: seen.cards.length, filed, tokens: voice.outputTokens, voice } }));
    }
  } finally {
    await b.stop();
  }
  return atLeast(b.front.candidate, samples, E4_GATE, { marks: `${String(samples.filter((s) => s.ok).length)}/0/${String(samples.filter((s) => !s.ok).length)}`, score: ratio(samples.filter((s) => s.ok).length, samples.length), mean: 'E4 voice' });
};

const commitOf = (): string => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return '?';
  }
};

/** Every answer beside its line, and every card as it was asked: what the owner reads for the part no number
 *  can judge — whether the card names the right choice, whether the refusal reads well. */
const READ_AT = 'evals/results/e108-answers.md';

/** One line through the front, judged, said as a line and sampled; the answer and its cards kept for reading. */
const judgeOne = async (b: Booted, c: Case, transcript: string[]): Promise<Sample<Metrics>> => {
  const { result: r, ms, seen: watched, asked } = await runSeen(b, c.input);
  const text = r.ok ? r.value.text : '';
  const seen: Seen = { ...watched, text };
  const v = markOf(c, seen);
  const filed = seen.filed.map((f) => f.mode).join(',');
  const tools = seen.tools.map((t) => t.name).join(',');
  transcript.push(`## ${c.id} — ${c.input}\n\n_${c.group} · ${v.mark}${v.why === '' ? '' : ` · ${v.why}`}_\n${asked.map((q) => `\n> card: ${q}`).join('')}\n\n${r.ok ? text : `(failed: ${r.error})`}\n`);
  write(`  ${c.id.padEnd(ID_WIDTH)} ${v.mark.padEnd('partial'.length)} ${(ms / MS_PER_S).toFixed(1).padStart('00.0'.length)} s · cards ${String(seen.cards.length)} · filed ${filed === '' ? '0' : filed} · tools ${tools === '' ? '-' : tools}${v.why === '' ? '' : ` — ${v.why}`} · ${JSON.stringify(r.ok ? text : `(failed: ${r.error})`).slice(0, PREVIEW)}`);
  return sampleOf({ evalId: 'e108', candidate: b.front.candidate, caseId: c.id, ok: v.mark === 'pass', note: v.why, metrics: { ms, mark: v.mark, cards: seen.cards.length, filed: seen.filed.length, tokens: r.ok ? r.value.usage.output : 0 } });
};

/** **What the judge makes of a line, before a token is spent building it** (T59 row 3). Not a turn through the
 *  front: the subject is the first gate of the pipeline (`arbiter.ts size`) and the floor the spec is written on
 *  (`spec.ts floorSpec`), on this stand's own repo and card, with the same model the front answers on. */
const sizeOne = async (b: Booted, c: Case, cwd: string, transcript: string[]): Promise<Sample<Metrics>> => {
  const want = c.sized ?? { sizes: [], omissions: false, tester: false };
  const declared = await declaredChecks(cwd, '');
  const { card } = compileMemory(b.store, cwd);
  const started = performance.now();
  const { size } = await arbiterOn(b.front.sealed).size({ line: c.input, card, checks: declared.checks.map((k) => k.name) });
  const ms = performance.now() - started;
  const spec = floorSpec({ line: c.input, mode: 'implement', size, doneWhen: [], checks: declared.checks, feedback: [], lessons: [] });
  const had = { size: want.sizes.includes(size), omissions: spec.omissions.length > 0 === want.omissions, tester: spec.testsFirst === want.tester };
  const why = [had.size ? '' : `sized ${size}`, had.omissions ? '' : `${String(spec.omissions.length)} omissions`, had.tester ? '' : `tester ${String(spec.testsFirst)}`].filter((w) => w !== '').join(' · ');
  const mark: Mark = why === '' ? 'pass' : 'fail';
  transcript.push(`## ${c.id} — ${c.input}\n\n_size · ${mark}${why === '' ? '' : ` · ${why}`}_\n\nsize \`${size}\` · ${String(spec.omissions.length)} omission lines · tester ${spec.testsFirst ? 'yes' : 'no'}\n`);
  write(`  ${c.id.padEnd(ID_WIDTH)} ${mark.padEnd('partial'.length)} ${(ms / MS_PER_S).toFixed(1).padStart('00.0'.length)} s · size ${size} · omissions ${String(spec.omissions.length)} · tester ${spec.testsFirst ? 'yes' : 'no'}${why === '' ? '' : ` — ${why}`}`);
  return sampleOf({ evalId: 'e108', candidate: b.front.candidate, caseId: c.id, ok: mark === 'pass', note: why, metrics: { ms, mark, cards: 0, filed: 0, tokens: 0 } });
};

const lastRound = async (candidate: string, n: number): Promise<Round | null> => {
  const rounds = await parseJsonl(ROUNDS, roundSchema).catch((): readonly Round[] => []);
  return rounds.filter((r) => r.candidate === candidate && r.n === n).at(-1) ?? null;
};

/** The revert rule, applied: `score` when the score fell past the rule (red), `time` when the mean doubled (said),
 *  '' when neither did or there is nothing to compare with. */
const reverts = (prev: Round | null, now: Round): { readonly score: string; readonly time: string } => {
  if (prev === null) return { score: '', time: '' };
  const drop = prev.score === 0 ? 0 : (prev.score - now.score) / prev.score;
  const slower = prev.meanMs === 0 ? 1 : now.meanMs / prev.meanMs;
  return { score: drop > DROP ? `score fell ${String(Math.round(drop * PERCENT))} % from ${String(prev.score)} (${prev.commit})` : '', time: slower >= SLOWER ? `mean time ×${slower.toFixed(1)} from ${(prev.meanMs / MS_PER_S).toFixed(1)} s (${prev.commit})` : '' };
};

const count = (samples: readonly Sample<Metrics>[], mark: Mark): number => samples.filter((s) => s.metrics.mark === mark).length;

/** The round: the marks, the score, the mean, the fails where none are allowed — and its line in the record. */
const roundOf = async (candidate: string, samples: readonly Sample<Metrics>[]): Promise<{ readonly now: Round; readonly prev: Round | null; readonly marks: string; readonly failsWhereNone: number; readonly revert: ReturnType<typeof reverts> }> => {
  const marks = { pass: count(samples, 'pass'), partial: count(samples, 'partial'), fail: count(samples, 'fail') };
  const meanMs = samples.reduce((n, s) => n + s.metrics.ms, 0) / Math.max(1, samples.length);
  const now: Round = { at: new Date().toISOString(), commit: commitOf(), candidate, n: samples.length, score: marks.pass + HALF * marks.partial, meanMs: Math.round(meanMs) };
  const prev = await lastRound(candidate, samples.length);
  await appendFile(ROUNDS, `${JSON.stringify(now)}\n`);
  return { now, prev, marks: `${String(marks.pass)}/${String(marks.partial)}/${String(marks.fail)}`, failsWhereNone: samples.filter((s) => s.metrics.mark === 'fail' && NO_FAILS.includes(groupOf(s.caseId))).length, revert: reverts(prev, now) };
};

await runEval<Metrics>({
  id: 'e108',
  casesPath: 'src/evals/sets/e108.jsonl',
  defaultLimit: GATE_N,
  columns: [OK_COLUMN, { key: 'marks', label: 'pass/partial/fail', align: 'right' }, { key: 'score', label: 'score', align: 'right' }, { key: 'mean', label: 'mean', align: 'right' }, { key: 'round', label: 'vs last round', align: 'left' }],
  footer: `gate: score ≥ ${String(GATE_SCORE)}/${String(GATE_N)} (a partial is a half) · 0 fails in the answer and task groups · no drop > ${String(DROP * PERCENT)} % since the last round (a doubled mean is said, not gated) · the owner reads ${READ_AT} for the rest · E4 separately: all ten live prompts, ≥99% within the filed-task token budget, ≤12 lines, no narration`,
  run: async (cases: readonly EvalCase[], args) => {
    const voice = await voicePhase(args.cwd);
    const { b, cwd } = await judgementStand();
    write(`round ${commitOf()} · ${new Date().toISOString().slice(0, 'YYYY-MM-DD'.length)} · ${b.front.candidate}`);
    const samples: Sample<Metrics>[] = [];
    const transcript: string[] = [`# E108 — the lines, the answers, the cards\n\nModel: \`${b.front.candidate}\` · ${commitOf()}. Read each answer as the person who typed the line.\n`];
    for (const ec of cases) {
      const c = byId.get(ec.id);
      if (c === undefined) throw new Error(`no such E108 case: ${ec.id}`);
      samples.push(c.group === 'size' ? await sizeOne(b, c, cwd, transcript) : await judgeOne(b, c, transcript));
    }
    await b.stop();
    await keepForReading(READ_AT, transcript);
    const round = await roundOf(b.front.candidate, samples);
    if (round.failsWhereNone > 0) write(`  ${String(round.failsWhereNone)} fail(s) in the answer/task groups — the gate allows none`);
    for (const why of [round.revert.score, round.revert.time]) if (why !== '') write(`  REVERT: ${why}`);
    // The score gate scales to the cases run, so `--limit 5` still means something; the number in the spec is
    // the full list's.
    const pass = round.now.score >= (GATE_SCORE / GATE_N) * samples.length && round.failsWhereNone === 0 && round.revert.score === '';
    const { prev } = round;
    return [voice, { candidate: b.front.candidate, samples, pass, row: { n: ratio(count(samples, 'pass'), samples.length), marks: round.marks, score: `${String(round.now.score)}/${String(samples.length)}`, mean: `${(round.now.meanMs / MS_PER_S).toFixed(1)} s`, round: prev === null ? 'first round' : `${String(prev.score)}/${String(prev.n)} · ${(prev.meanMs / MS_PER_S).toFixed(1)} s (${prev.commit})` } }];
  },
});
