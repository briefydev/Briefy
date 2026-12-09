// A decision, cited by the reviewer (T27 row 3): a diff that undoes a decided default gets a finding on the file
// and the line that names the decision — "this was measured; new numbers?" — whoever the reviewer is, a session
// or one call, and before any model reads the diff. The rows it cites are the ones `/decisions` prints (R7), so
// a choice nobody measured (kept as a project fact, `curator.ts`) is never cited as one.
import { hunksOf, startsAt, type Finding, type Hunk } from '../core/hunks.js';
import { stem } from '../core/tokens.js';
import { decidedLine } from '../memory/compile.js';
import { memoryRef } from '../memory/rules.js';
import { taskMemoryContext, type Memory, type Store, type TaskRow } from '../memory/store.js';
import { hashOf } from '../core/prefix.js';
import { git } from './results.js';
import { attempt } from '../core/result.js';

type Sides = { readonly chosen: string; readonly over: string };

/** The two sides of a decision filed in its shape: what was chosen, and what it was chosen over. Null for a
 *  decision that names no other side — nothing to revert to, so nothing to watch for. */
export const sidesOf = (text: string): Sides | null => {
  const m = /^(.*?\S)\s+over\s+(\S.*)$/iu.exec(text);
  return m?.[1] === undefined || m[2] === undefined ? null : { chosen: m[1], over: m[2] };
};

/** A word this short is an article or a preposition; a number of any length is the whole of `pitch 3`. */
const SMALL_WORD = 2;
const carries = (w: string): boolean => w.length > SMALL_WORD || /\p{N}/u.test(w);

/** The words a side is made of, as a code line would carry them: letters and digits, stemmed, lowercased. */
const wordsOf = (text: string): ReadonlySet<string> => new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '' && carries(w)).map(stem));

const side = (h: Hunk, sign: '+' | '-'): ReadonlySet<string> => wordsOf(h.lines.filter((l) => l.startsWith(sign)).map((l) => l.slice(1)).join(' '));
const every = (words: ReadonlySet<string>, within: ReadonlySet<string>): boolean => [...words].every((w) => within.has(w));
const none = (words: ReadonlySet<string>, within: ReadonlySet<string>): boolean => ![...words].some((w) => within.has(w));
const only = (a: ReadonlySet<string>, b: ReadonlySet<string>): ReadonlySet<string> => new Set([...a].filter((w) => !b.has(w)));

/** Does this hunk take the chosen side out and put the rejected one in? Every word of the chosen side leaves on a
 *  `-` line and every word of the other arrives on a `+` line, and the words that tell the two apart cross one
 *  way only — a hunk that moves a line carrying both sides, or a comment naming both, is not a revert. */
const reverts = (h: Hunk, s: Sides): boolean => {
  const chosen = wordsOf(s.chosen);
  const over = wordsOf(s.over);
  const mine = only(chosen, over);
  const theirs = only(over, chosen);
  if (mine.size === 0 || theirs.size === 0) return false;
  const removed = side(h, '-');
  const added = side(h, '+');
  return every(chosen, removed) && every(over, added) && none(mine, added) && none(theirs, removed);
};

/** Where the hunk's first changed line stands in the file it changes — a removed line is said at the line that
 *  now stands where it was, so the finding lands on what the reviewer sees. */
const lineOf = (h: Hunk): number => {
  let at = startsAt(h);
  for (const l of h.lines) {
    if (l.startsWith('-') || l.startsWith('+')) return at;
    at += 1;
  }
  return at;
};

const claim = (m: Memory): string => `undoes decision ${memoryRef(m.id)} "${m.text}" — this was measured: ${m.why} · new numbers?`;

/** The findings a diff earns against the repo's decisions: one per decision it undoes, on the first hunk that
 *  does, as a must-fix — shown, never auto-fixed, because the new numbers may be right and that is the person's
 *  call. */
export const revertedDecisions = (diff: string, decisions: readonly Memory[]): readonly Finding[] => {
  const hunks = hunksOf(diff);
  return decisions.flatMap((m) => {
    const sides = sidesOf(m.text);
    const hunk = sides === null ? undefined : hunks.find((h) => reverts(h, sides));
    return hunk === undefined ? [] : [{ path: hunk.file, line: lineOf(hunk), severity: 'must-fix', claim: claim(m) }];
  });
};

/** The ledger as a one-call review's ask carries it: the card's own `decided:` lines under the one sentence that
 *  says what a reviewer does with them. Empty for a repo that decided nothing. */
export const decidedBlock = (decisions: readonly Memory[]): string =>
  decisions.length === 0 ? '' : ['What this repo decided, with its numbers — a change that undoes one is a finding naming it and the numbers it would need:', ...decisions.map((m) => `- ${decidedLine(m)}`)].join('\n');


class DecisionReadError extends Error {}

/** Only decision-read failures become review holds; unrelated execution failures retain their normal error path. */
export const guardDecisionRead = async (work: () => Promise<void>, held: (why: string) => void): Promise<void> => {
  try { await work(); } catch (cause) {
    if (!(cause instanceof DecisionReadError)) throw cause;
    held(cause.message);
  }
};
export const taskDecisions = (d: { readonly store: Store; readonly repo: string }, row: TaskRow): readonly Memory[] => {
  const read = attempt(() => {
    const ledger = d.store.byKind('decision', d.repo, taskMemoryContext(d.store, d.repo, row.id).goalId);
    if (!ledger.ok) throw ledger.error;
    return ledger.value;
  });
  if (!read.ok) throw new DecisionReadError(`decision ledger unavailable: ${read.error.message}`, { cause: read.error });
  return read.value;
};
/** Capture every active scoped row, in id order, rather than a prompt's potentially shortened rendering. */
export const decisionBasis = (d: { readonly store: Store; readonly repo: string }, row: TaskRow): string =>
  hashOf(JSON.stringify([...taskDecisions(d, row)].sort((a, b) => a.id - b.id)));

/** Deterministic findings read the exact comparison the verdict names, never the branch's newer diff. */
export const taskRevertedDecisions = async (d: { readonly store: Store; readonly repo: string }, row: TaskRow, head: string): Promise<readonly Finding[]> => {
  const ledger = taskDecisions(d, row);
  const commit = /^[a-f\d]{40,64}$/u;
  if (!commit.test(row.base ?? '') || !commit.test(head)) throw new Error('the decision check has no immutable comparison');
  const read = await git(d.repo, ['diff', '--no-ext-diff', '--no-textconv', `${row.base ?? ''}..${head}`, '--']);
  if (!read.ok) throw new Error(`the decision diff could not be read: ${read.error}`);
  return revertedDecisions(read.value, ledger);
};
