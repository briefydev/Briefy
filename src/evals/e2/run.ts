// E2 — brief parity (R14): a one-liner and its paragraph twin must produce the same brief — the same recalled
// facts, the same frame. Judged by set overlap and byte equality, never by a model.
// The old half of this gate compared the compiled-rules block of the two briefs, which came from the store and
// not from the line: it was true by construction. It is replaced by the assertion this change needs — every
// brief names the rules file, and no brief carries the compiled rules, the feedback or the card again.
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { buildBrief, RULES_REFERENCE } from '../../harness/brief.js';
import { seedStore } from '../../memory/fixture.js';
import type { Store } from '../../memory/store.js';
import { okCount, ratio, runEval, write, type Group, type Sample } from '../runner.js';

type Metrics = { readonly overlap: number; readonly framed: boolean; readonly recalledA: number; readonly recalledB: number };

const CASES = 'src/evals/sets/e2.jsonl';
const pair = z.object({ id: z.string(), input: z.string(), paragraph: z.string() });
const GATE = 0.9;
const OVERLAP_GATE = 0.5;
const PERCENT = 100;
const PREVIEW = 60;
const DECIMALS = 2;

/** A fixed project memory so recall has something to find; the set is the fixture, not the user's data. */
const COMPILED_RULE = 'Never add a co-author trailer to commits';
const FIXTURE: readonly { text: string; kind: 'rule' | 'task' }[] = [
  { text: COMPILED_RULE, kind: 'rule' },
  { text: 'Every file stays under 300 lines of code', kind: 'rule' },
  { text: 'The router lives in src/core/router.ts and is deterministic', kind: 'task' },
  { text: 'The daemon listens on a unix socket at ~/.briefy/briefy.sock', kind: 'task' },
  { text: 'Memories are stored in SQLite FTS5 via src/memory/store.ts', kind: 'task' },
  { text: 'Evals live in src/evals with one runner kernel', kind: 'task' },
  { text: 'The Ink client renders src/ui/state.ts; no logic in the client', kind: 'task' },
  { text: 'Codex workers spawn codex exec per turn', kind: 'task' },
  { text: 'Latency budgets live in src/core/budgets.ts', kind: 'task' },
  { text: 'When touching the router, extend src/core/router.test.ts first', kind: 'task' },
  { text: 'Socket changes need the framing test in src/core/rpc.ts', kind: 'task' },
];

const seed = (): Store => seedStore(FIXTURE);

const overlap = (a: readonly number[], b: readonly number[]): number => {
  const sa = new Set(a);
  const sb = new Set(b);
  const union = new Set([...a, ...b]).size;
  if (union === 0) return 1;
  return [...sa].filter((x) => sb.has(x)).length / union;
};

/** Both briefs point at the rules file, and neither has grown a copy of what the file already holds. */
const framed = (a: string, b: string): boolean => [a, b].every((t) => t.includes(RULES_REFERENCE) && !t.includes(COMPILED_RULE));

await runEval<Metrics>({
  id: 'e2',
  casesPath: CASES,
  defaultLimit: 100,
  columns: [
    { key: 'n', label: 'parity/n', align: 'right' },
    { key: 'rules', label: 'names the file, carries none', align: 'right' },
    { key: 'overlap', label: 'recall overlap ≥ 50%', align: 'right' },
  ],
  footer: `gate: ≥ ${String(GATE * PERCENT)}% of pairs naming the rules file, carrying no copy of it, recall overlap ≥ ${String(OVERLAP_GATE * PERCENT)}%`,
  run: async (cases) => {
    const pairs = new Map((await readFile(CASES, 'utf8')).split('\n').filter((l) => l.trim() !== '').map((l) => pair.parse(JSON.parse(l))).map((p) => [p.id, p.paragraph]));
    const store = seed();
    const samples: Sample<Metrics>[] = cases.map((c) => {
      const a = buildBrief(store, { line: c.input });
      const b = buildBrief(store, { line: pairs.get(c.id) ?? c.input });
      const metrics: Metrics = { overlap: overlap(a.recalled, b.recalled), framed: framed(a.text, b.text), recalledA: a.recalled.length, recalledB: b.recalled.length };
      const ok = metrics.framed && metrics.overlap >= OVERLAP_GATE;
      if (!ok) write(`  ${c.id} overlap=${metrics.overlap.toFixed(DECIMALS)} A=${JSON.stringify(a.recalled)} B=${JSON.stringify(b.recalled)} ${JSON.stringify(c.input).slice(0, PREVIEW)}`);
      return { evalId: 'e2', candidate: 'brief', caseId: c.id, at: new Date().toISOString(), ok, note: ok ? '' : `overlap ${metrics.overlap.toFixed(DECIMALS)}`, metrics };
    });
    store.close();
    const n = samples.length;
    const okN = okCount(samples);
    const group: Group<Metrics> = {
      candidate: 'brief',
      samples,
      pass: n > 0 && okN / n >= GATE,
      row: { n: ratio(okN, n), rules: ratio(samples.filter((s) => s.metrics.framed).length, n), overlap: ratio(samples.filter((s) => s.metrics.overlap >= OVERLAP_GATE).length, n) },
    };
    return [group];
  },
});
