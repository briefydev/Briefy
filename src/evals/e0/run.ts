// E0 — latency: our overhead, TTFT and cache proof for every front path this machine can run (R1, R22, R23).
import { FRONT, LATENCY } from '../../core/budgets.js';
import { summarize } from '../../core/stats.js';
import { detectAuth } from '../../providers/auth.js';
import { listed, setCatalog } from '../../providers/catalog.js';
import { discoverAll } from '../../providers/discover.js';
import { candidates, type Candidate } from '../../providers/index.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type Usage } from '../../providers/types.js';
import { ms } from '../report.js';
import { OK_COLUMN, ratio, runEval, type EvalCase, type Group, type Sample, write } from '../runner.js';
import { approxTokens } from '../../core/tokens.js';
import { buildPrefix } from './prefix.js';

type Metrics = {
  readonly overheadMs: number;
  readonly ttftMs: number | null;
  readonly totalMs: number;
  readonly providerTtftMs: number | null;
  readonly chars: number;
  readonly usage: Usage;
};

const EVAL_ID = 'e0';
const CASES = 'src/evals/sets/e0.jsonl';
const DEFAULT_LIMIT = 20;

const measure = async (cand: Candidate, provider: Provider, c: EvalCase, prefix: string): Promise<Sample<Metrics>> => {
  const at = new Date().toISOString();
  const t0 = performance.now();
  const req: ChatRequest = {
    model: cand.model,
    prefix,
    messages: [{ role: 'user', content: c.input }],
    tools: [],
    maxOutputTokens: FRONT.ackMaxTokens,
    effort: cand.effort,
  };
  const overheadMs = performance.now() - t0;
  let ttftMs: number | null = null;
  let providerTtftMs: number | null = null;
  let usage = EMPTY_USAGE;
  let chars = 0;
  let note = '';
  for await (const ev of provider.stream(req, AbortSignal.timeout(LATENCY.turnTimeoutMs))) {
    if (ev.type === 'delta') {
      ttftMs ??= performance.now() - t0;
      chars += ev.text.length;
    } else if (ev.type === 'done') {
      usage = ev.usage;
      providerTtftMs = ev.providerTtftMs;
    } else if (ev.type === 'error') note = ev.message;
  }
  const totalMs = performance.now() - t0;
  const ok = note === '' && ttftMs !== null;
  return { evalId: EVAL_ID, candidate: cand.id, caseId: c.id, at, ok, note, metrics: { overheadMs, ttftMs, totalMs, providerTtftMs, chars, usage } };
};

const summarize0 = (cand: Candidate, samples: readonly Sample<Metrics>[]): Group<Metrics> => {
  // Turn 1 is the warm-up (CLI boot, cold cache): it counts for `total`, never for TTFT (R1 is about steady state).
  const good = samples.filter((s) => s.ok);
  const warm = good.slice(1);
  const ttft = summarize(warm.flatMap((s) => (s.metrics.ttftMs === null ? [] : [s.metrics.ttftMs])));
  const total = summarize(good.map((s) => s.metrics.totalMs));
  const overhead = summarize(samples.map((s) => s.metrics.overheadMs));
  const hits = warm.filter((s) => s.metrics.usage.cacheRead > 0).length;
  const later = warm;
  const pass = ttft.p50 <= LATENCY.ttftP50Ms && ttft.p95 <= LATENCY.ttftP95Ms && overhead.p50 <= LATENCY.overheadMs;
  return {
    candidate: cand.id,
    samples: warm,
    pass,
    row: {
      n: `${String(good.length)}/${String(samples.length)}`,
      overhead: ms(overhead.p50),
      ttft50: ms(ttft.p50),
      ttft95: ms(ttft.p95),
      total50: ms(total.p50),
      cache: later.length === 0 ? '—' : ratio(hits, later.length),
      min: cand.cacheMinTokens === null ? '?' : String(cand.cacheMinTokens),
    },
  };
};

await runEval<Metrics>({
  id: EVAL_ID,
  casesPath: CASES,
  defaultLimit: DEFAULT_LIMIT,
  columns: [
    OK_COLUMN,
    { key: 'overhead', label: 'build p50', align: 'right' },
    { key: 'ttft50', label: 'ttft p50 (warm)', align: 'right' },
    { key: 'ttft95', label: 'ttft p95 (warm)', align: 'right' },
    { key: 'total50', label: 'total p50', align: 'right' },
    { key: 'cache', label: 'cache hits ≥turn2', align: 'right' },
    { key: 'min', label: 'cache min', align: 'right' },
  ],
  footer: `budget: build ≤ ${String(LATENCY.overheadMs)} ms (router+recall arrive in M1) · ttft p50 ≤ ${String(LATENCY.ttftP50Ms)} · p95 ≤ ${String(LATENCY.ttftP95Ms)}`,
  run: async (cases, args) => {
    const prefix = buildPrefix();
    const auth = await detectAuth();
    // Every model each sign-in offers, not only the dated list (2026-09-16): the merge the picker draws is the
    // set E0 measures, so a row the login added since the table was written gets a number here too — `--only`
    // narrows to it. A door that did not answer is said, and the dated list stands for it (R22).
    const found = await discoverAll(auth);
    setCatalog(found.catalog);
    for (const line of found.failed) write(`discovery: ${line}`);
    const all = candidates(auth, { prefix, cwd: args.cwd, tools: [], dispatch: () => Promise.resolve({ ok: false, error: 'E0 measures latency without tools' }) });
    const only = args.only;
    const selected = only === undefined ? all : all.filter((c) => c.id.includes(only));
    write(`auth: ${Object.entries(auth).map(([k, v]) => `${k}=${String(typeof v === 'boolean' ? v : v !== null && v !== '')}`).join(' ')}`);
    write(`discovered: ${listed(found.catalog).map(([family, models]) => `${family} ${String(models.length)}`).join(' · ') || 'nothing'} · ${String(all.filter((c) => !c.priced).length)} of ${String(all.length)} candidates beyond the priced table`);
    write(`prefix ≈ ${String(approxTokens(prefix))} tokens · ${String(cases.length)} turns · ${String(selected.length)} candidates`);
    const groups: Group<Metrics>[] = [];
    for (const cand of selected) {
      const samples: Sample<Metrics>[] = [];
      const provider = cand.open();
      for (const c of cases) {
        const s = await measure(cand, provider, c, prefix);
        samples.push(s);
        write(`  ${cand.id} ${c.id} ttft=${ms(s.metrics.ttftMs ?? Number.NaN)}ms total=${ms(s.metrics.totalMs)}ms cacheRead=${String(s.metrics.usage.cacheRead)}${s.ok ? '' : ` ERROR ${s.note}`}`);
        if (!s.ok && samples.length === 1) break;
      }
      await provider.close();
      groups.push(summarize0(cand, samples));
    }
    return groups;
  },
});
