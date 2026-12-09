// E169 — the aside cache, measured again (task #445's probe, repeated after the change). #445 put one aside to fresh
// Codex threads: ~8.7k tokens of the session's prefix came back cached each time and 10–15k of the call's own message
// was fresh. This puts each aside kind — and a chat line — on a session of its own over the front's prefix, the
// before layout and the after one (`probe.ts`), each cold then warm, on the same model, settings and decision inputs,
// and reports cached and fresh tokens, the hit %, and how far each stands from 80% cached and at most 5k fresh. A
// path that sends no cache count reads unavailable, never 0%. The gate: warm after no worse than warm before, on
// every kind. Real logins, real money: the vendor set. BRIEFY_EVAL_FRONT names the candidate; unset, Briefy's choice.
import { LATENCY } from '../../core/budgets.js';
import { assemblePrefix } from '../../core/prefix.js';
import { err, ok, type Result } from '../../core/result.js';
import { inSeries } from '../../core/series.js';
import { spend } from '../../harness/aside.js';
import type { Booted } from '../../harness/boot.js';
import { stateText, withState } from '../../harness/front-state.js';
import { segments } from '../../harness/prefix-segments.js';
import { compileMemory } from '../../memory/compile.js';
import { detectAuth } from '../../providers/auth.js';
import { candidates, type Candidate } from '../../providers/index.js';
import { cacheSideOf } from '../../providers/types.js';
import { askingFront } from '../front-fixture.js';
import { runEval, sampleOf, write, type EvalCase, type Group } from '../runner.js';
import { asideCase, CHAT, CHAT_LINE } from './cases.js';
import { HEATS, layouts, probed, progressed, readingOf, said, type Arm, type Put, type Reading } from './probe.js';

const EVAL_ID = 'e169';
/** Enough for the longest answer an aside asks for (the planner's plan); the input is what is measured. */
const OUTPUT_TOKENS = 1200;

type Metrics = { readonly kind: string; readonly readings: readonly Reading[] };

/** One request on a sealed session opened for it and closed after — what every aside is put to (`front.ts putTo`). */
const putOn =
  (who: Candidate, prefix: string): Put =>
  async (prompt) => {
    if (who.sealed === null) return err(`${who.id} cannot open a session with no tools, so no aside is put to it`);
    const provider = who.sealed();
    const got = await spend(provider, { model: who.model, prefix, messages: [{ role: 'user', content: prompt }], tools: [], toolChoice: 'none', maxOutputTokens: OUTPUT_TOKENS, effort: who.effort }, AbortSignal.timeout(LATENCY.turnTimeoutMs));
    return got.ok ? ok({ usage: got.value.usage, side: cacheSideOf(provider) }) : got;
  };

/** The prompts one case is put as: an aside's two layouts, or the chat's one — its state, then the line. */
const promptsOf = (kind: string, b: Booted, prefix: string): Result<Partial<Readonly<Record<Arm, string>>>, string> => {
  if (kind === CHAT) return ok({ after: withState(stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker }, b.front), CHAT_LINE) });
  const aside = asideCase(kind, compileMemory(b.store, b.repo).card);
  if (!aside.ok) return aside;
  return layouts(aside.value.input, { budget: aside.value.budget, ...(aside.value.holds ? { held: prefix } : {}) });
};

const cell = (readings: readonly Reading[], arm: Arm): string =>
  HEATS.map((heat) => {
    const r = readingOf(readings, arm, heat);
    if (r === undefined) return '—';
    if (!r.ok) return 'failed';
    return r.metrics.known ? `${String(r.metrics.fresh)}f ${String(r.metrics.hitPct)}%` : 'unavailable';
  }).join(' → ');

const grouped = (candidate: string, c: EvalCase, readings: readonly Reading[], error: string): Group<Metrics> => {
  const pass = error === '' && progressed(readings);
  return {
    candidate,
    samples: [sampleOf({ evalId: EVAL_ID, candidate, caseId: c.id, ok: pass, metrics: { kind: c.input, readings }, note: error })],
    pass,
    row: { kind: c.input, before: cell(readings, 'before'), after: cell(readings, 'after') },
  };
};

await runEval<Metrics>({
  id: EVAL_ID,
  casesPath: 'src/evals/sets/e169.jsonl',
  defaultLimit: 8,
  columns: [
    { key: 'kind', label: 'aside', align: 'left' },
    { key: 'before', label: 'before cold → warm (fresh, hit)', align: 'right' },
    { key: 'after', label: 'after cold → warm (fresh, hit)', align: 'right' },
  ],
  footer: 'gate: on every kind, the warm after request no more fresh and no less cached than the warm before one · aims: ≥ 80% cached, ≤ 5000 fresh',
  run: async (cases) => {
    const { b, cwd } = await askingFront();
    const prefix = assemblePrefix(segments(cwd, b.store, b.repo)).text;
    const who = candidates(await detectAuth(), { prefix, cwd, tools: [], dispatch: () => Promise.resolve(err('an aside has no tools')) }).find((c) => c.id === b.front.candidate);
    const groups = await inSeries(cases, async (c) => {
      const prompts = promptsOf(c.input, b, prefix);
      const error = who === undefined ? `the front's candidate ${b.front.candidate} is not offered here` : prompts.ok ? '' : prompts.error;
      const readings = who === undefined || !prompts.ok ? [] : await probed(prompts.value, putOn(who, prefix));
      write(`  ${c.input}${error === '' ? '' : `: ${error}`}`);
      for (const r of readings) write(`    ${r.arm} ${r.heat}: ${said(r)}`);
      return grouped(b.front.candidate, c, readings, error);
    });
    await b.stop();
    return groups;
  },
});
