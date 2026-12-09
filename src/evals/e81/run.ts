// E81 — the dated-source audit of the owner's 38 learned corrections (part E item 2).
// F-e81/6 ledger: each e81-01…e81-38 loop case now lives in harness/learned.test.ts as
// "carries $id through two deliveries, acceptance and the next brief", with its original fixture and predicate.
// Only that proven-duplicate execution is retired. The unchanged JSONL keeps every id and both dated citations.
// This audit still checks both real notes through minedFrom; missing notes mean needs a host run, never a pass.
// `verbatim` quotes the owner; `recorded` is the note's account, not dressed up as their words.
import { z } from 'zod';
import { runEval, sampleOf } from '../runner.js';
import { corpus, minedFrom, minedRow } from '../mined.js';

const CASES = 'src/evals/sets/e81.jsonl';

const rowSchema = minedRow.extend({
  voice: z.enum(['verbatim', 'recorded']),
  lineSource: z.string(),
});

const LIMIT = 200;

await runEval<{ readonly mined: string }>({
  id: 'e81',
  casesPath: CASES,
  defaultLimit: LIMIT,
  columns: [{ key: 'voices', label: 'verbatim · recorded', align: 'right' }, { key: 'mined', label: 'both sources found in the notes', align: 'right' }],
  footer: 'both dated sources must be found in the real notes; missing notes need a host run',
  run: async (cases) => {
    const rows = await corpus(CASES, rowSchema, cases);
    const count = (voice: string): number => rows.filter((r) => r.voice === voice).length;
    const sources = minedFrom(rows.map((r) => ({ id: r.id, sources: [r.source, r.lineSource] })));
    // minedFrom reports absence in its line; it is neutral for an eval with other evidence, never an audit pass.
    const samples = sources.line.startsWith('not run') ? [] : [sampleOf({ evalId: 'e81', candidate: 'dated sources', caseId: 'both sources', ok: sources.pass, metrics: { mined: sources.line } })];
    return [{ candidate: 'dated sources', samples, row: { voices: `${String(count('verbatim'))} · ${String(count('recorded'))}`, mined: sources.line }, pass: rows.length > 0 && sources.pass }];
  },
});
