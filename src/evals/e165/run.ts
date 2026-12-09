// E165 — Briefy's chat is as smart as the plain CLI (task row 95, the owner: "noone will use briefy chat(all rounder)
// if its not the smartest on the planet"). Each question of `cases.ts` is put twice in its project, at once: to Briefy's
// chat, booted fresh there, and to the vendor's own CLI run plainly in the same folder on the same model
// (`workers/print-run.ts`, `print-run-codex.ts`) — the project's notes, the developer's own login and settings. Each
// answer is judged by code, blind by construction: the facts it states, the wrong claims it makes. The gate: over the
// whole set Briefy's chat states at least as many facts, net of wrong ones, as the plain CLI, and on no question more
// than one fewer, it writes no answer twice, and it raises no card. Real logins, real minutes: the vendor set, on demand. BRIEFY_EVAL_FRONT
// names the chat's candidate (`/models` lists them); unset, the one Briefy chooses.
//
// **The hard questions** (`hard.ts`, the owner, 2026-11-29): the look-ups above can only show the chat behind. `--only
// hard` asks the twelve where a quick answer is a wrong one, in code, a talk and a film. Beside the facts each row keeps
// what the answer cost the reader and the owner: its lines, its seconds, every token it moved (cached and uncached
// apart, unknown where a CLI reports none), and for the chat how often it wrote an answer twice. Each kept sample holds
// both answers whole and the case's `right` answer, for the reading no pattern can do.
import { saidLines } from '../../core/words.js';
import type { Usage } from '../../providers/types.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { plainModel, plainRun } from '../../workers/plain-run.js';
import { askedCases, chosenFront, openEvalFront } from '../front-fixture.js';
import { OK_COLUMN, ratio, runEval, sampleOf, write, type EvalCase, type Sample } from '../kit.js';
import type { Group } from '../runner.js';
import { CASES, pad, PROJECTS, type Case, type Days, type Project } from './cases.js';
import { HARD_CASES } from './hard.js';
import { HARD_PROJECTS, projectFiles } from './hard-projects.js';
import { repeats, stretchesOf } from './said.js';

const EVAL_ID = 'e165';
const ARM_MS = 300_000;
const DAY_MS = 86_400_000;
const PREVIEW = 100;
const SECOND = 1000;

/** `usage`: every token the answer moved, the cached apart from the rest; null where the CLI reported none. */
type Said = { readonly text: string; readonly ms: number; readonly error: string; readonly usage: Usage | null };
/** A tool the chat called, as the bus said it: what a failed answer is read back by. */
const CALL_CHARS = 120;
type Score = { readonly hits: number; readonly wrong: number };
/** `twice`: answers the chat wrote a second time in the turn (`said.ts`). `right`: the case's right answer, in words.
 *  `cards`: cards the chat's turn raised. Every line here is a question, and a question is owed its answer, never a card:
 *  on 2026-11-29 a run that only confirmed an invoice number asked "run … as you?", and the table showed nothing of it,
 *  nor of the 195 s that answer took (the middle time hid it, so the slowest answer has a column too). */
type Metrics = { readonly facts: number; readonly cards: number; readonly briefy: Score; readonly plain: Score; readonly briefyMs: number; readonly plainMs: number; readonly briefyText: string; readonly plainText: string; readonly calls: readonly string[]; readonly twice: number; readonly briefyUsage: Usage | null; readonly plainUsage: Usage | null; readonly right: string; /** The last round's words, where the turn answered more than once (held to its word, `harness/word-kept.ts`): '' for one answer. */ readonly againAfter: string };

/** A day as notes write it — `Thu 10-08` — `back` days before now. */
const dayOf = (back: number): string => {
  const d = new Date(Date.now() - back * DAY_MS);
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const TWO_DAYS = 2;
const DAYS: Days = { today: dayOf(0), yesterday: dayOf(1), before: dayOf(TWO_DAYS) };

/** The project as a repo: its files, and its notes under every name a CLI reads them by (Briefy reads one text once). */
const built = (p: Project): Promise<string> => fixtureRepo(projectFiles(p, DAYS), `the ${p.name} project`);

/** The line put to a chat booted fresh in `cwd`, as a developer would type it. */
const briefyArm = async (cwd: string, line: string, front: string): Promise<Said & { readonly candidate: string; readonly calls: readonly string[]; readonly twice: number; readonly cards: number; /** The turn's own result, where it is not all the turn showed: its last round's words. */ readonly again: string }> => {
  const b = await openEvalFront(cwd, undefined, front);
  const calls: string[] = [];
  const words = stretchesOf();
  let usage: Usage | null = null;
  let cards = 0;
  const off = b.bus.subscribe((e) => {
    words.heard(e);
    if (e.type === 'question.asked') cards += 1;
    if (e.type === 'tool.called') calls.push(`${e.name} ${JSON.stringify(e.input).slice(0, CALL_CHARS)}`);
    // The line's own turn: news that lands meanwhile is a turn too, and moves nothing.
    if (e.type === 'turn.done' && moved(e.usage) > 0) usage = e.usage;
  });
  const started = performance.now();
  try {
    const r = await b.front.run(line);
    // Judged by what the screen showed: the turn's result is its last round alone (`said.ts shown`).
    const [shown, last] = [words.shown(), r.ok ? r.value.text.trim() : ''];
    const text = shown === '' ? last : shown;
    return { text, again: last !== text ? last : '', ms: performance.now() - started, error: r.ok ? '' : r.error, candidate: b.front.candidate, calls, twice: repeats(words.all()), cards, usage };
  } finally {
    off();
    await b.stop();
  }
};

/** The same line to the plain CLI of the candidate's family, on its model. */
const plainArm = async (cwd: string, line: string, candidate: string): Promise<Said> => {
  const started = performance.now();
  const said = await plainRun({ cwd, line, candidate, timeoutMs: ARM_MS });
  return { ...said, ms: performance.now() - started };
};

const scoreOf = (c: Case, text: string): Score => ({ hits: c.facts.filter((f) => f.test(text)).length, wrong: (c.wrong ?? []).filter((w) => w.test(text)).length });
const net = (s: Score): number => s.hits - s.wrong;
const said = (s: Score, c: Case, ms: number): string => `${String(s.hits)}/${String(c.facts.length)}${s.wrong > 0 ? ` −${String(s.wrong)} wrong` : ''} ${(ms / SECOND).toFixed(1)}s`;
const THOUSAND = 1000;
/** Every token an answer moved, and the part no cache served: what a turn costs, and what it costs at full price. */
const moved = (u: Usage): number => u.input + u.output + u.cacheRead + u.cacheWrite;
const uncached = (u: Usage): number => u.input + u.output + u.cacheWrite;

/** What the chat's turn did that an answer must not, as the row says it: written twice, a card raised. '' for neither. */
const flawsOf = (b: { readonly twice: number; readonly cards: number }): string => `${b.twice > 0 ? ' · said twice' : ''}${b.cards > 0 ? ' · raised a card' : ''}`;

const judged = async (c: Case, cwd: string, front: string): Promise<Sample<Metrics>> => {
  const [b, p] = await Promise.all([briefyArm(cwd, c.input, front), plainArm(cwd, c.input, front)]);
  // The chat must have answered on the model the plain CLI ran: a boot that fell back elsewhere measured nothing.
  const elsewhere = b.candidate === front ? '' : `the chat answered on ${b.candidate}, not ${front}`;
  const briefy = scoreOf(c, b.text);
  const plain = scoreOf(c, p.text);
  const flaws = flawsOf(b);
  const ok = elsewhere === '' && net(briefy) >= net(plain) && flaws === '';
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} briefy ${said(briefy, c, b.ms)}${flaws} · plain ${said(plain, c, p.ms)} · ${JSON.stringify(b.text.slice(0, PREVIEW))}`);
  if (!ok) for (const call of b.calls) write(`      called ${call}`);
  const note = [elsewhere, b.error, p.error].filter((e) => e !== '').join(' · ');
  return sampleOf({ evalId: EVAL_ID, candidate: front, caseId: c.id, ok, note, metrics: { facts: c.facts.length, briefy, plain, briefyMs: b.ms, plainMs: p.ms, briefyText: b.text, plainText: p.text, calls: b.calls, twice: b.twice, cards: b.cards, briefyUsage: b.usage, plainUsage: p.usage, right: c.right ?? '', againAfter: b.again } });
};

const ALL_CASES: readonly Case[] = [...CASES, ...HARD_CASES];
/** The row of a case that threw before either answer was judged: failed, with why, and nothing measured. */
const thrown = (c: Case, front: string, e: unknown): Sample<Metrics> => {
  const none: Score = { hits: 0, wrong: 0 };
  write(`  ${c.id} BAD threw: ${String(e)}`);
  return sampleOf({ evalId: EVAL_ID, candidate: front, caseId: c.id, ok: false, note: `threw: ${String(e)}`, metrics: { facts: c.facts.length, briefy: none, plain: none, briefyMs: 0, plainMs: 0, briefyText: '', plainText: '', calls: [], twice: 0, cards: 0, briefyUsage: null, plainUsage: null, right: c.right ?? '', againAfter: '' } });
};

const HALF = 2;
const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / HALF)] ?? Number.NaN;

const group = (candidate: string, samples: readonly Sample<Metrics>[]): Group<Metrics> => {
  const total = (score: (m: Metrics) => number): number => samples.reduce((t, s) => t + score(s.metrics), 0);
  const briefy = total((m) => net(m.briefy));
  const plain = total((m) => net(m.plain));
  const worst = Math.min(...samples.map((s) => net(s.metrics.briefy) - net(s.metrics.plain)));
  const twice = samples.filter((s) => s.metrics.twice > 0).length;
  const cards = total((m) => m.cards);
  const pass = samples.length > 0 && briefy >= plain && worst >= -1 && twice === 0 && cards === 0;
  /** The middle of what was reported, in thousands: a CLI that reported none is left out, never counted as zero. */
  const middle = (usages: readonly (Usage | null)[], of: (u: Usage) => number): string => {
    const known = usages.flatMap((u) => (u === null ? [] : [of(u)]));
    return known.length === 0 ? 'unknown' : `${(median(known) / THOUSAND).toFixed(1)}k`;
  };
  const both = (of: (m: Metrics) => string | number, ofPlain: (m: Metrics) => string | number): string => `${String(median(samples.map((s) => Number(of(s.metrics)))))} · ${String(median(samples.map((s) => Number(ofPlain(s.metrics)))))}`;
  const [ours, theirs] = [samples.map((s) => s.metrics.briefyUsage), samples.map((s) => s.metrics.plainUsage)];
  return {
    candidate,
    samples,
    pass,
    row: {
      n: ratio(samples.filter((s) => s.ok).length, samples.length),
      briefy: `${String(briefy)}/${String(total((m) => m.facts))}`,
      plain: `${String(plain)}/${String(total((m) => m.facts))}`,
      worst: String(worst),
      wrong: `${String(total((m) => m.briefy.wrong))} · ${String(total((m) => m.plain.wrong))}`,
      twice: String(twice),
      cards: String(cards),
      lines: both((m) => saidLines(m.briefyText).length, (m) => saidLines(m.plainText).length),
      tokens: `${middle(ours, moved)} · ${middle(theirs, moved)}`,
      uncached: `${middle(ours, uncached)} · ${middle(theirs, uncached)}`,
      briefyS: (median(samples.map((s) => s.metrics.briefyMs)) / SECOND).toFixed(1),
      slowest: (Math.max(...samples.map((s) => s.metrics.briefyMs)) / SECOND).toFixed(1),
      plainS: (median(samples.map((s) => s.metrics.plainMs)) / SECOND).toFixed(1),
    },
  };
};


await runEval<Metrics>({
  id: EVAL_ID,
  casesPath: 'src/evals/sets/e165.jsonl',
  defaultLimit: ALL_CASES.length,
  columns: [
    OK_COLUMN,
    { key: 'briefy', label: 'facts, briefy', align: 'right' },
    { key: 'plain', label: 'facts, plain CLI', align: 'right' },
    { key: 'worst', label: 'worst case', align: 'right' },
    { key: 'wrong', label: 'wrong claims, briefy · plain', align: 'right' },
    { key: 'twice', label: 'said twice', align: 'right' },
    { key: 'cards', label: 'cards raised', align: 'right' },
    { key: 'lines', label: 'lines p50, briefy · plain', align: 'right' },
    { key: 'tokens', label: 'tokens p50, briefy · plain', align: 'right' },
    { key: 'uncached', label: 'uncached p50, briefy · plain', align: 'right' },
    { key: 'briefyS', label: 'briefy s p50', align: 'right' },
    { key: 'slowest', label: 'briefy s max', align: 'right' },
    { key: 'plainS', label: 'plain s p50', align: 'right' },
  ],
  footer: "gate: Briefy's chat states at least the plain CLI's facts net of wrong ones over the set, on no question more than one fewer, writes no answer twice and raises no card",
  run: async (cases: readonly EvalCase[], args) => {
    const front = await chosenFront();
    const plain = plainModel(front);
    write(`  front ${front} · the plain CLI (${plain.cli ?? 'none'}) on ${plain.model === '' ? 'its own default model' : plain.model}`);
    // Each question `--tries` times over, a fresh chat each time: the rows of one question then show how often it holds.
    const asked = Array.from({ length: args.tries ?? 1 }).flatMap(() => askedCases(cases, ALL_CASES, args.only));
    const samples: Sample<Metrics>[] = [];
    for (const p of [...PROJECTS, ...HARD_PROJECTS]) {
      const mine = asked.filter((c) => c.project === p.name);
      if (mine.length === 0) continue;
      const cwd = await built(p);
      // A case that throws (a chat that would not boot) is a failed row, never the end of the run: the samples are
      // written once, at the end, and the rows already earned must reach it.
      for (const c of mine) samples.push(await judged(c, cwd, front).catch((e: unknown) => thrown(c, front, e)));
    }
    return [group(front, samples)];
  },
});
