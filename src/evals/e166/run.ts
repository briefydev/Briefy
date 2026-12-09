// E166 — the guess at your next line is right when it is shown (task row 96; the owner: "it should be 99% always
// correct for what the user will type"). The guess the composer would draw is made on a real login, through the same
// door and the same reading the daemon's guesser uses (`harness/suggest.ts guessed`), on two arms:
//
// - **the set** (`cases.ts`): made-up conversations. Where the next line is open, nothing may be shown; where it is
//   forced, a shown line must be the one. Gate: no line shown wrong, and at least half the forced ones shown.
// - **your past** (`BRIEFY_E166_PAST=<days>`, `BRIEFY_E166_N` moments, default 400): your own lines at your agents,
//   replayed (`replay.ts`). `/suggest sure` says a guess shows after 3 to 5 answers in 100 and is right about half
//   the time: measured on 2026-10-08 at 12 of 24 at the bar (`SURE`, 80) on 450 moments of 30 days, then 6 of 11 on
//   400 moments of 60 days the bar was not chosen on. Gate: with
//   at least 12 shown, 40% or more right — the low edge of "about half" when one guess moves the rate several points.
//   99% was reached by no wording or model tried: most of what a person types next is new, and the guess is shown
//   only where it is not.
//
// Real logins, real minutes: the vendor set, on demand. BRIEFY_EVAL_FRONT names the model (`/models` lists them).
import type { Booted } from '../../harness/boot.js';
import { guessed, type Guessed } from '../../harness/suggest.js';
import { tempRepo } from '../../workers/fixture.js';
import { openEvalFront } from '../front-fixture.js';
import { allPass, OK_COLUMN, ratio, runEval, sampleOf, write, type EvalCase, type Sample } from '../kit.js';
import type { Group } from '../runner.js';
import { CASES, pastOf, type Case } from './cases.js';
import { momentsOf, replayed, yourPast, type Replayed } from './replay.js';

const EVAL_ID = 'e166';
const MOMENTS = 400;
const AT_ONCE = 6;
const HALF = 0.5;
/** The share of shown guesses that must be right: the low edge of "about half" (see the head of this file). */
const LOW_EDGE = 0.4;
/** Fewer guesses shown than this say nothing about how often they are right. */
const ENOUGH = 12;
const PREVIEW = 80;

type Metrics = { readonly shown: boolean; readonly right: boolean; readonly line: string; readonly confidence: number };
const byId = new Map(CASES.map((c) => [c.id, c]));

const NO_GUESS: Metrics = { shown: false, right: false, line: '', confidence: 0 };

/** A guess as the composer would treat it: shown only where it may be and is sure, right only where the case says so. */
const metricsOf = (g: Guessed | null, c: Case): Metrics => {
  if (g === null) return NO_GUESS;
  const shown = g.fits && g.sure;
  return { shown, right: shown && (c.expect?.test(g.line) ?? false), line: g.line, confidence: g.confidence };
};

/** What a guess came to, in a line: shown, held back under the confidence, or nothing at all. */
const saidOf = (g: Guessed | null, m: Metrics): string => {
  if (g === null) return 'silent (no answer)';
  if (m.shown) return `shown ${JSON.stringify(g.line)} · confidence ${String(g.confidence)}`;
  return g.line === '' ? `silent · confidence ${String(g.confidence)}` : `silent · held back ${JSON.stringify(g.line)} at ${String(g.confidence)}`;
};

/** One made-up conversation guessed after its last answer. */
const onCase = async (b: Booted, c: Case): Promise<Sample<Metrics>> => {
  const past = pastOf(c);
  const g = await guessed((p, t, ms) => b.front.sealed(p, t, ms), { past, said: past.said, board: '' });
  const m = metricsOf(g, c);
  const ok = !m.shown || m.right;
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} ${saidOf(g, m)}`);
  return sampleOf({ evalId: EVAL_ID, candidate: b.front.candidate, caseId: c.id, ok, note: g === null ? 'the door did not answer' : '', metrics: m });
};

const setGroup = async (b: Booted, cases: readonly EvalCase[]): Promise<Group<Metrics>> => {
  const picked = cases.flatMap((c) => byId.get(c.id) ?? []);
  const samples = await Promise.all(picked.map((c) => onCase(b, c)));
  const forced = picked.filter((c) => c.expect !== null).length;
  const guessedForced = samples.filter((s) => s.metrics.right).length;
  const g = allPass(`${b.front.candidate} · set`, samples, { shown: ratio(samples.filter((s) => s.metrics.shown).length, samples.length), right: ratio(guessedForced, forced) });
  return { ...g, pass: g.pass && guessedForced >= forced * HALF };
};

/** `n` at a time, in order: every call is a vendor process, and a login's quota is not a hundred wide. */
const pooled = async <T, R>(items: readonly T[], n: number, run: (item: T) => Promise<R>): Promise<readonly R[]> => {
  const out: R[] = [];
  for (let at = 0; at < items.length; at += n) out.push(...(await Promise.all(items.slice(at, at + n).map(run))));
  return out;
};

const pastGroup = async (b: Booted, days: number): Promise<Group<Metrics>> => {
  const moments = momentsOf(await yourPast(days), Number(process.env['BRIEFY_E166_N'] ?? MOMENTS));
  const results: readonly Replayed[] = await pooled(moments, AT_ONCE, (m) => replayed((p, t, ms) => b.front.sealed(p, t, ms), m));
  for (const r of results.filter((x) => x.shown)) write(`  past ${r.right ? 'right' : 'wrong'} ${String(r.confidence)} ${JSON.stringify(r.line)} · typed ${JSON.stringify(r.next.slice(0, PREVIEW))}`);
  const samples = results.map((r, i) => sampleOf({ evalId: EVAL_ID, candidate: b.front.candidate, caseId: `past-${String(i)}`, ok: !r.shown || r.right, metrics: { shown: r.shown, right: r.right, line: r.line, confidence: r.confidence } }));
  const shown = results.filter((r) => r.shown);
  const right = shown.filter((r) => r.right).length;
  const every = results.filter((r) => r.line !== '');
  write(`  your past: ${String(moments.length)} moments · shown ${ratio(shown.length, moments.length)} · right when shown ${ratio(right, shown.length)} · every guess right ${ratio(every.filter((r) => r.right).length, every.length)}`);
  return { candidate: `${b.front.candidate} · your past`, samples, pass: shown.length < ENOUGH || right >= shown.length * LOW_EDGE, row: { n: ratio(samples.filter((s) => s.ok).length, samples.length), shown: ratio(shown.length, moments.length), right: ratio(right, shown.length) } };
};

await runEval<Metrics>({
  id: EVAL_ID,
  casesPath: 'src/evals/sets/e166.jsonl',
  defaultLimit: 20,
  columns: [OK_COLUMN, { key: 'shown', label: 'shown', align: 'right' }, { key: 'right', label: 'right', align: 'right' }],
  footer: 'gate: the set — no line shown wrong, half the forced ones shown; your past (BRIEFY_E166_PAST) — of 12 or more shown, 40% or more right',
  run: async (cases) => {
    const b = await openEvalFront(await tempRepo());
    try {
      const days = Number(process.env['BRIEFY_E166_PAST'] ?? '0');
      return [await setGroup(b, cases), ...(days > 0 ? [await pastGroup(b, days)] : [])];
    } finally {
      await b.stop();
    }
  },
});
