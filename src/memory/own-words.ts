// **A rule is kept in the words it was said.** Nothing here rewrites a line into a grammar: no spelling fixes, no verb
// forms, no clause splitting, and no day, branch or mode read out of it. What a kept line compiles to is read off the
// words as typed (`ratchet.ts compileRule`), and the line itself is what every worker is told.
import { whereSaid } from '../core/words.js';
import { compileRule } from './ratchet.js';
import { liftOf, literalVerbOf, neverAskOf, pasted, standingOf, targetsOf, type Strength } from './rules.js';
import { isWhen } from './when.js';

/** One kept rule: the sentence that is stored, and what it compiles to. */
export type OwnRule = { readonly text: string; readonly strength: Strength };

/** The two that name no act, and so have one spelling each whatever was typed: the rule about **who answers**,
 *  and the one that lifts the money floor. Null for every other line. The money one is read past the words that say
 *  where it holds, which the row's place carries (`curator.ts proposeRuleHere`): "for this repo: spend up to $200 a
 *  day" was kept with its lead, and `liftOf` reads a row whole, so the floors read no lift off it (S47/S67/S108). */
const supervisory = (line: string): string | null => {
  const never = neverAskOf(line);
  if (never !== null) return never.everywhere ? 'never ask me' : 'never ask me in this repo';
  const lift = liftOf(whereSaid(line).line);
  return lift?.kind === 'spend' ? `spend up to $${String(lift.usd)} ${lift.per === 'goal' ? 'per planned work' : 'a day'}` : null;
};

/** **Two rules of the owner's that cannot both be obeyed**: the same act, the opposite answer. A `never` and an
 *  `ask` over one verb and one target is the shape of it — "never merge to main" against "ask me before merge to
 *  main" — and the newer is the owner's most recent word, so it wins and the older is said back (P13).
 *
 *  Two rules of the *same* kind are never a conflict, however much they overlap: "never merge to main" and
 *  "never merge to release/*" are one intention written twice, and the curator's near-duplicate path is what
 *  decides between those. */
export const contradicts = (a: string, b: string): boolean => {
  if (pasted(a) || pasted(b)) return false;
  const [sa, sb] = [standingOf(a), standingOf(b)];
  if (sa === null || sb === null || sa.kind === sb.kind) return false;
  const [ba, bb] = [sa.body, sb.body];
  if (literalVerbOf(ba) !== literalVerbOf(bb)) return false;
  const over = targetsOf(bb).map((t) => t.toLowerCase());
  const mine = targetsOf(ba).map((t) => t.toLowerCase());
  return mine.some((t) => over.includes(t)) || (mine.length === 0 && over.length === 0);
};

/** **The one call the curator makes**: the line in, kept as typed, one blank between words and its closing stop gone —
 *  a sentence's full stop is no part of the file it names. The two lines a floor reads keep their one spelling
 *  (`supervisory`). A paste is never read (`rules.ts pasted`): it comes back as typed, as advice. */
export const readOwnWords = (line: string): readonly OwnRule[] => {
  const said = line.replace(/\s+/gu, ' ').trim();
  if (pasted(said)) return [{ text: line.trim(), strength: 'advice' }];
  const text = supervisory(said) ?? said.replace(/(?<![.!。])[.!。]+$/u, '');
  return [{ text, strength: compileRule(text).target }];
};

// ── is a kept line a rule? ───────────────────────────────────────────────────────────────────────────────────
//
// Which line is kept is the chat model's to decide with `remember`, never this grammar's. What is left here is what a
// kept line compiles to (`keep.ts kindOf`).

/** Does this line compile to a rule something can enforce? A line that names a task by its number is an order about
 *  that task, never a standing rule. */
const NAMES_A_TASK = /(?:^|\s)#\d+\b/u;
/** …or a when-rule: advice to every enforcer, and a line briefy acts on all the same (`when.ts`). */
export const standingLine = (input: string): boolean => !NAMES_A_TASK.test(input) && (isWhen(input) || readOwnWords(input).some((r) => r.strength !== 'advice'));

