// One way to keep a line as memory (R7). Four doors reach it: the composer's memory turn (`front.ts`), the
// front's `remember` tool, a tool-less front's spoken `remember: <fact>` line (`harness/turn.ts`), and `/import`'s
// lines from your CLIs (`harness/import-said.ts`) — and every one of them classifies the line the same way and
// answers with the curator's own ack.
import type { Curator } from './curator.js';
import { limitOfRule } from '../core/limits.js';
import { unsureKindRest } from '../core/router.js';
import { whereSaid } from '../core/words.js';
import { preferenceOf, RULE_OPENS } from '../core/prefer.js';
import { liftOf, memoryRef } from './rules.js';
import { readsAsDecision, type MemoryKind } from './kinds.js';
import { standingLine } from './own-words.js';

/** The opener a memory line leads with, dropped before the fact is kept. `remember:` with its colon too — the
 *  router lets the colon through (`core/router.ts`), and it was kept as the first character of the fact (T27). */
const MEMORY_PHRASE = /^(#\s*|remember:?|note that|note:|from now on|rule:)\s*(that\s+)?/iu;
/** "remember this rule: …", "remember as a fact …": the line names its own kind (S47/S67/S108), and those words are
 *  how it asks, not the memory. "this rule of thumb" is a fact about a rule, and keeps its words. */
const ASKS_KIND = /^(?:remember|note)\s+(?:this|as\s+a)\s+(rule|fact)\b(?!\s+of\b)\s*:?\s*/iu;
export const askedKind = (line: string): string | undefined => ASKS_KIND.exec(line)?.[1]?.toLowerCase();

/** **A money or worker limit, without the words around it** (S47/S67/S108): "Remember this rule for this repo: spend
 *  up to $200 a day. Only that, one step." was kept whole, as a project fact, and the floors read no lift off it
 *  (`floors.ts liftsIn` reads `rule` rows, each whole). The one sentence that sets a limit is the rule, with the words
 *  that say where it holds; the rest asked for it. A line with a second rule in it is kept as it was said. */
const SENTENCE = /(?<=[.!?])\s+/u;
const limitIn = (sentence: string): boolean => {
  const line = whereSaid(sentence.replace(/(?<![.!])[.!]+$/u, '')).line;
  return liftOf(line)?.kind === 'spend' || limitOfRule(line) !== null;
};
const limitSentence = (body: string): string | null => {
  const sentences = body.split(SENTENCE);
  const limits = sentences.filter(limitIn);
  const [only] = limits;
  return sentences.length > 1 && limits.length === 1 && !sentences.some((s) => s !== only && standingLine(s)) ? (only ?? null) : null;
};

/** A memory line without its opener: what the curator is handed, and what a team rule is read from (`team-rule.ts`). */
export const memoryLine = (text: string): string => {
  const body = text.replace(ASKS_KIND, '').replace(MEMORY_PHRASE, '');
  return limitSentence(body) ?? body;
};

/** What kind of memory a phrase announces: a prohibition, "rule:", "remember this rule" or a limit is a rule;
 *  "remember as a fact" is a project fact whatever it says; "remember my…" is about the user; "remember X over Y
 *  because Z" is a decision (T27); a bare "remember" is a project fact; anything else is how the user likes things. */
export const kindOf = (input: string): MemoryKind => {
  // Read past "in this project" (task row 91): it says where the line holds, and "for this repo: don't …" is a rule.
  const { line } = whereSaid(input);
  const asked = askedKind(line);
  if (asked === 'fact') return 'project';
  if (RULE_OPENS.test(line) || asked === 'rule' || preferenceOf(line) !== null || standingLine(memoryLine(line))) return 'rule';
  if (/^(remember|note)\b[^.]{0,12}\b(my|i|me)\b/iu.test(line)) return 'user';
  if (/^(remember|note)\b/iu.test(line)) return readsAsDecision(line.replace(MEMORY_PHRASE, '')) ? 'decision' : 'project';
  return 'feedback';
};

/** `here`: `/import` read the line off this repo's own files or a CLI's notes for it, and it is kept for it alone. */
type Line = { readonly text: string; readonly source: string; readonly kind?: MemoryKind; readonly tags?: readonly string[]; readonly here?: boolean };

/** What the source of a fact `/import` kept opens with, before the file it was read from (task row 52): the room says
 *  no memo of its own for one (`ui/forms.ts`), and the brief ranks it below what you said yourself (`compile.ts`). */
export const IMPORTED = 'import:';

/** The line as the curator is handed it: its opener dropped, and its kind the caller's where it said one (the
 *  `remember` tool) and read off the line where it did not. `keep` says what came of it; `/import` counts it, for
 *  the many lines it keeps at once (task row 52). */
export const proposeLine = (curator: Curator, o: Line): ReturnType<Curator['propose']> =>
  curator.propose({ text: memoryLine(o.text), kind: o.kind ?? kindOf(o.text), tags: [...(o.tags ?? [])], source: o.source, here: o.here === true });

/** Keep the line and say what happened. The ack is the curator's, not a second wording of it (P11, R7): a rule
 *  is answered with the enforcer that will hold it — and, for `never ask me`, with the two it declines instead
 *  of asking about (P12). */
export const keep = (curator: Curator, o: Line): string => {
  // When unsure, ask once (S47/S67/S108): a line unsure of its kind keeps nothing, and the chips answer the question
  // with a line that names its kind (`ui/offer.ts`). A kind the caller said settles it.
  const unsure = o.kind === undefined ? unsureKindRest(o.text) : null;
  if (unsure !== null) return `Nothing kept yet: keep “${unsure}” as a rule, or as a fact about this project?`;
  const r = proposeLine(curator, o);
  if (!r.ok) return `not kept: ${r.error}`;
  return r.value.kept ? r.value.ack : `already known (${memoryRef(r.value.id)})`;
};
