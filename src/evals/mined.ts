// **Is a corpus mined, or invented?** (E80, E81.)
//
// Two evals rest on a labelled corpus of the owner's own words — the phrasings a rule may arrive in, and the
// corrections they had to make twice. A corpus a model wrote from nothing would pass either of them and mean
// nothing, so every row names the session note and the line it came from, and this checks the line really is in
// that note. It is the one claim fluency cannot satisfy.
//
// `notes/sessions/` is git-ignored and lives only in the owner's checkout, so where it is absent this reports
// **not run** rather than a pass. A skip is not a pass (§0.1): the row says which it was, and the gate it belongs
// to is the string match over the compiled form either way.
import { readdirSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { parseJsonl, ratio, write, type EvalCase, type Group } from './runner.js';

/** Where the owner's sessions are, when they are anywhere. `BRIEFY_NOTES` points it at another checkout. */
const NOTES = process.env['BRIEFY_NOTES'] ?? 'notes/sessions';

const flat = (s: string): string => s.replace(/\s+/gu, ' ').toLowerCase();

/** What every mined row carries, whatever corpus it belongs to: its id, the owner's own line, the voice it is in
 *  and the note it came from. Each eval extends this with what it is measuring. */
export const minedRow = z.object({ id: z.string(), input: z.string(), source: z.string() });

/** A source, as a corpus row writes it: the note's filename, then the quoted line it is looking for. */
const quoted = (source: string): { readonly file: string; readonly text: string } => ({
  file: /^([\w.-]+)/u.exec(source)?.[1] ?? '',
  text: (/[“"]([^”"]+)[”"]/u.exec(source)?.[1] ?? '').replace(/…$/u, '').trim(),
});

const sessions = (): readonly string[] | null => {
  try {
    return readdirSync(NOTES);
  } catch {
    return null;
  }
};

/** One row's claim about where it came from: its id, and every source it names. */
export type Mined = { readonly id: string; readonly sources: readonly string[] };

/** What the column prints, and whether the eval may pass. Where the notes exist a row whose line is not in the
 *  note it names **fails the eval** — it is the difference between a corpus and a plausible list. */
export const minedFrom = (rows: readonly Mined[]): { readonly line: string; readonly pass: boolean } => {
  const files = sessions();
  if (files === null) return { line: 'not run — no notes/ here', pass: true };
  const text = new Map<string, string>();
  const has = (source: string): boolean => {
    const q = quoted(source);
    if (!files.includes(q.file) || q.text === '') return false;
    if (!text.has(q.file)) text.set(q.file, flat(readFileSync(`${NOTES}/${q.file}`, 'utf8')));
    return (text.get(q.file) ?? '').includes(flat(q.text));
  };
  const missing = rows.filter((r) => !r.sources.every(has));
  for (const r of missing) write(`  BAD ${r.id} not in the note it names: ${r.sources.join(' · ')}`);
  return { line: ratio(rows.length - missing.length, rows.length), pass: missing.length === 0 };
};

/** The rows of a corpus this run is asked for: every labelled row of the file, narrowed to the ids the runner
 *  handed over (`--limit`, `--only`). Both corpus evals load theirs exactly this way (R7). */
export const corpus = async <T extends { readonly id: string }>(path: string, schema: z.ZodType<T>, cases: readonly EvalCase[]): Promise<readonly T[]> => {
  const ids = new Set(cases.map((c) => c.id));
  return (await parseJsonl(path, schema)).filter((r) => ids.has(r.id));
};

/** A group that also has to satisfy the provenance check: where the notes exist, a row whose line is not in the
 *  note it names fails the eval, however well the compiler did. */
export const gated = <M>(group: Group<M>, sources: { readonly pass: boolean }): Group<M> => ({ ...group, pass: group.pass && sources.pass });
