// E80 — **rules in the owner's own words** (P13): a labelled corpus of the owner's own phrasings, each paired
// with the compiled form it must become and the enforcer that must hold it.
//
// **The judge is a string match and nothing else.** Not a model, not a similarity score, not an adjective: the
// compiled form is the sentence the judge, the jail, the verifier and the hook will read, so "close enough" is
// not a thing it can be. A trim either side is the whole of the leniency.
//
// **The corpus is mined, not invented**, and that is the half a model cannot shortcut. Every row names the
// session note and the owner line it came from, in one of three voices:
//
//   `verbatim`   — the owner's exact words, found in `notes/sessions/`;
//   `variant`    — one of those lines with a typo dropped, said as slang, or with another of the owner's own
//                  objects in it (the note names both halves);
//   `translated` — one of those lines with a non-English opener, which the owner never typed: the lexicon in
//                  `memory/own-words.ts` is openers and verbs only, and this is what holds it honest.
//
// `notes/` is git-ignored and lives only in the owner's checkout, so the provenance check is `evals/mined.ts`,
// shared with E81: it runs where the notes are and reports **not run** where they are not. A skip is not a pass.
import { z } from 'zod';
import { readOwnWords } from '../../memory/own-words.js';
import { route } from '../../core/router.js';
import { OK_COLUMN, atLeast, ratio, runEval, sampleOf, write, type EvalCase, type Sample } from '../kit.js';
import { corpus, gated, minedFrom, minedRow } from '../mined.js';

const CASES = 'src/evals/sets/e80.jsonl';

const rowSchema = minedRow.extend({
  expect: z.array(z.string()),
  held: z.array(z.string()),
  voice: z.enum(['verbatim', 'variant', 'translated']),
});

type Row = z.infer<typeof rowSchema>;
type Metrics = { readonly voice: string; readonly got: readonly string[]; readonly held: readonly string[]; readonly reaches: boolean };

/** **Does the line go where it should?** Which line is kept is the chat's model's to decide, with `remember` (developer
 *  drive, 2026-12-10: a word-pattern re-read before the model kept a question as a rule), and a string match cannot judge
 *  a model. What it can judge: a row that compiles only to advice is never kept with no model, because stealing a task or
 *  a remark and filing it as a rule is the failure next door. A row with a real enforcer is the model's to keep. */
const reaches = (row: Row): boolean => row.held.some((h) => h !== 'advice') || route(row.input).kind !== 'memory';

const VOICE_WIDTH = 10;

const judge = (row: Row): Sample<Metrics> => {
  const read = readOwnWords(row.input);
  const got = read.map((r) => r.text.trim());
  const held = read.map((r) => r.strength);
  const lands = reaches(row);
  const ok = got.join('|') === row.expect.map((t) => t.trim()).join('|') && held.join('|') === row.held.join('|') && lands;
  write(`  ${ok ? 'ok ' : 'BAD'} ${row.id} ${row.voice.padEnd(VOICE_WIDTH)} “${row.input}” → ${got.map((t, i) => `${t} [${held[i] ?? ''}]`).join(' · ')}`);
  if (!ok) write(`      wanted → ${row.expect.map((t, i) => `${t} [${row.held[i] ?? ''}]`).join(' · ')}${lands ? '' : ` · and it is kept with no model (routed as ${route(row.input).kind})`}`);
  return sampleOf({ evalId: 'e80', candidate: 'own words', caseId: row.id, ok, metrics: { voice: row.voice, got, held, reaches: lands } });
};

const GATE = 0.95;
const PERCENT = 100;
const LIMIT = 200;

await runEval<Metrics>({
  id: 'e80',
  casesPath: CASES,
  defaultLimit: LIMIT,
  columns: [OK_COLUMN, { key: 'voices', label: 'verbatim · variant · translated', align: 'right' }, { key: 'mined', label: 'source line found in the note', align: 'right' }, { key: 'reaches', label: 'goes where it should', align: 'right' }],
  footer: `gate: ≥ ${String(GATE * PERCENT)}% of the owner's own phrasings compile to the expected form and enforcer, and no advice is kept with no model, judged by string match, never by a model`,
  run: async (cases: readonly EvalCase[]) => {
    const rows = await corpus(CASES, rowSchema, cases);
    const samples = rows.map(judge);
    const count = (voice: string): number => rows.filter((r) => r.voice === voice).length;
    const sources = minedFrom(rows.map((r) => ({ id: r.id, sources: [r.source] })));
    const group = atLeast('own words', samples, GATE, { reaches: ratio(samples.filter((x) => x.metrics.reaches).length, samples.length), voices: `${String(count('verbatim'))} · ${String(count('variant'))} · ${String(count('translated'))}`, mined: sources.line });
    return [gated(group, sources)];
  },
});
