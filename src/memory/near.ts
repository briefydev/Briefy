// Is a proposal a fact memory already holds (R16)? The same text is the same fact, whatever its case; any other text is
// another fact, and both are kept. What a new fact corrects is named by whoever writes it (`kinds.ts replaces`), never
// guessed from the words the two share: a guess deleted "the api service …" when "the web service …" was filed.
import { workflowSubject, type Proposal } from './kinds.js';
import { memoryGoalOf } from './store-memories.js';
import type { Memory, Store } from './store.js';

export const sameGoal = (p: Pick<Proposal, 'tags'>, m: Memory): boolean => memoryGoalOf(p) === memoryGoalOf(m);

/** A word that names a file or a directory: it holds a path separator, or a name and an extension. The brackets,
 *  quotes and stops a sentence wraps around a path are not part of what it names. */
const NAMES_A_FILE = /^[\w~@*-]*\/[\w~@./*-]*$|^[\w~@-]{2,}(?:\.[a-z]\w{0,7})+$/iu;
// A trailing run is matched from its first character only: tried from each of them, one word of 4,000 quotes took
// 205 ms on a memory turn, the square of its length (2026-10-01). `normalise` strips its stops the same way.
const bare = (w: string): string => w.replace(/^[("'`<[]+/u, '').replace(/(?<![)"'`>\],;:!?.])[)"'`>\],;:!?.]+$/u, '');

/** The files and directories a text names. */
export const names = (text: string): Set<string> => new Set(text.toLowerCase().split(/\s+/u).map(bare).filter((w) => NAMES_A_FILE.test(w)));

/** The row that says this already, and — a workflow being about its goal (T9) — the row for the same goal, which a new
 *  shape of it replaces whatever its steps say. */
export const related = (store: Store, p: Proposal, repo: string): { readonly exact: Memory | null; readonly outdated: Memory | null } => {
  const rows = store.byKind(p.kind, repo);
  if (!rows.ok) throw rows.error;
  const same = rows.value.filter((m) => sameGoal(p, m));
  const exact = same.find((m) => m.text.toLowerCase() === p.text.toLowerCase()) ?? null;
  return { exact, outdated: p.kind === 'workflow' ? same.find((m) => workflowSubject(m.text) === workflowSubject(p.text)) ?? null : null };
};
