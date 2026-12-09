// Is a proposal a fact memory already holds, said again or corrected (R16)? The curator's one reading of "near": two
// facts are one when their words overlap past DUPLICATE_JACCARD — unless what differs names something, and then they
// are two facts and both are kept. A file one names that the other does not, a word carrying a digit (a port, a
// version, an id) and, since row 52, a word few of the store's facts hold swapped for another: "the api service …" and
// "the web service …" are two services, and filing the second deleted the first while its ack said "kept #N" with the
// old row's own id — the store gives the new row the id of the one just gone (2026-10-03). Losing a fact is worse
// than keeping a near-duplicate.
import { stem } from '../core/tokens.js';
import { workflowSubject, type Proposal } from './kinds.js';
import { belongsToRepo, memoryGoalOf } from './store-memories.js';
import type { Memory, Store } from './store.js';

const RECALL_LIMIT = 5;
const sameGoal = (p: Pick<Proposal, 'tags'>, m: Memory): boolean => memoryGoalOf(p) === memoryGoalOf(m);
/** Two facts whose word sets overlap this much say the same thing. */
const DUPLICATE_JACCARD = 0.8;

/** The words of a text as typed: lowercase, split on whatever is not a letter or a digit, one letter dropped. */
const tokens = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);

const words = (text: string): Set<string> => new Set(tokens(text).map(stem));

/** A word that names a file or a directory: it holds a path separator, or a name and an extension. The brackets,
 *  quotes and stops a sentence wraps around a path are not part of what it names. */
const NAMES_A_FILE = /^[\w~@*-]*\/[\w~@./*-]*$|^[\w~@-]{2,}(?:\.[a-z]\w{0,7})+$/iu;
// A trailing run is matched from its first character only: tried from each of them, one word of 4,000 quotes took
// 205 ms on a memory turn, the square of its length (2026-10-01). `normalise` strips its stops the same way.
const bare = (w: string): string => w.replace(/^[("'`<[]+/u, '').replace(/(?<![)"'`>\],;:!?.])[)"'`>\],;:!?.]+$/u, '');

/** The files and directories a text names, read before `words` grinds `src/api/schema.ts` into `src`, `api`,
 *  `schema` and `ts` — four tokens two rules about different files share (2026-09-05). */
export const names = (text: string): Set<string> => new Set(text.toLowerCase().split(/\s+/u).map(bare).filter((w) => NAMES_A_FILE.test(w)));

/** Two texts with no word between them used to score 1 — `0/0` read as "identical" — so `C++` and `C#`, whose
 *  every token is one letter long, were the same fact and the second deleted the first. No word is no evidence
 *  of agreement; an exact repeat is still caught by its text (bugs.md, 2026-09-05). */
const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter += 1;
  return inter / (a.size + b.size - inter);
};

const hasDigits = (w: string): boolean => /\d/u.test(w);

/** What one text holds and the other does not. */
const only = (mine: ReadonlySet<string>, theirs: ReadonlySet<string>): string[] => [...mine].filter((w) => !theirs.has(w));

/** …either way round: the whole difference between the two. */
const differing = (mine: ReadonlySet<string>, theirs: ReadonlySet<string>): string[] => only(mine, theirs).concat(only(theirs, mine));

/** What two texts have to be compared on: the words they are made of, and the files they are about. */
type Fact = { readonly text: string; readonly words: Set<string>; readonly names: Set<string> };
const factOf = (text: string): Fact => ({ text, words: words(text), names: names(text) });

/** Near-duplicate of the same kind: same words, bar a few. Two things make it a different fact rather than a
 *  correction — a differing word carrying digits (ports, versions, ids), and a file one names that the other does
 *  not. Prose is shared: two `never edit the generated file <path> by hand` rules sat at 0.87 Jaccard with
 *  `schema` and `client` the only differing words, so filing the second deleted the first, the developer was told
 *  "kept" for both, and the jail — which reads the live rows — quietly stopped denying the path the first rule was
 *  written to protect. A rule is about the file it names (bugs.md open 6, R29, 2026-09-05). */
const nearDuplicate = (mine: Fact, theirs: Fact): boolean =>
  differing(mine.names, theirs.names).length === 0 && jaccard(mine.words, theirs.words) >= DUPLICATE_JACCARD && !differing(mine.words, theirs.words).some(hasDigits);

/** **A word at least this share of the facts hold is one most facts say** (row 52) — `the`, `in` — and swapping it
 *  says the same fact another way. Any other word names something: a service, a bucket, a branch. */
const COMMON_SHARE = 0.5;
/** …and below this many facts the share means nothing: in a store of one fact every word is in all of them, `api` as
 *  much as `the` (both held by 1 of 1, 2026-10-03), so every swapped word there is a name. */
const COMMON_FACTS = 10;

/** **Two facts that differ by a name swapped for another are two facts** (row 52). Words added or dropped on one side
 *  only are no swap: the same fact said more or less strictly — `must`, `always`, `--force`, `no longer` — and those
 *  stay corrections, as E49 and the curator's tests hold them. The words are counted by the store's own tokenizer
 *  (`factsHolding`), so each is asked about as it was typed, never as a stem it would not recognise. */
const swapsAName = (store: Pick<Store, 'factsHolding'>, repo: string, mine: Fact, theirs: Fact): boolean => {
  const added = only(mine.words, theirs.words);
  const dropped = only(theirs.words, mine.words);
  if (added.length === 0 || dropped.length === 0) return false;
  const typed = new Map([...tokens(theirs.text), ...tokens(mine.text)].map((w) => [stem(w), w]));
  const swapped = [...added, ...dropped].map((w) => typed.get(w) ?? w);
  const held = store.factsHolding(swapped, repo);
  // A store that cannot count cannot vouch for a replacement: both are kept.
  if (!held.ok) return true;
  const { facts, each } = held.value;
  return facts < COMMON_FACTS || swapped.some((w) => (each.get(w) ?? 0) < facts * COMMON_SHARE);
};

/** The row this proposal may take over: a near-duplicate that belongs to the same place. An unscoped curator
 *  must not delete a repo's fact and put a global one in its stead; a rule, feedback or a fact about the
 *  developer is global by construction, so a correction typed in any repo supersedes it (M12, R20 review).
 *  **A line kept for one repo takes no other place's row** (row 53): asked by the store's own reading of where it
 *  lands (`belongsToRepo`), an imported line of a repo's AGENTS.md no longer deletes the global fact it resembles. */
export const replaceableBy = (p: Proposal, near: Memory | null, repo: string): Memory | null => {
  const mine = repo === '' ? null : repo;
  return near !== null && sameGoal(p, near) && (near.repo === mine || !belongsToRepo(p)) ? near : null;
};

/** A workflow is about its goal (T9): the row for the same goal is the one it replaces, whatever the steps say,
 *  and one for another goal is never near — two shapes share most of their words however different the goals,
 *  so scoring them would let a login's workflow delete a checkout's. */
const relatedWorkflow = (store: Store, p: Proposal): { exact: Memory | null; near: Memory | null } => {
  const rows = store.byKind('workflow');
  const same = rows.ok ? rows.value.filter((m) => sameGoal(p, m) && workflowSubject(m.text) === workflowSubject(p.text)) : [];
  return { exact: same.find((m) => m.text.toLowerCase() === p.text.toLowerCase()) ?? null, near: same[0] ?? null };
};

/** Whether `text` says what `mine` says another way: the same words bar a few, no file or number between them, and no
 *  name swapped for another — counted among the facts `repo` sees. */
const isNear = (store: Pick<Store, 'factsHolding'>, repo: string, mine: Fact, text: string): boolean => {
  const theirs = factOf(text);
  return nearDuplicate(mine, theirs) && !swapsAName(store, repo, mine, theirs);
};

export const related = (store: Store, p: Proposal, repo: string): { exact: Memory | null; near: Memory | null } => {
  if (p.kind === 'workflow') return relatedWorkflow(store, p);
  // Scoped to this repo: another repo's near-duplicate must never delete this one's fact (R20 review).
  const hits = store.recall(p.text, RECALL_LIMIT, repo, { goalId: memoryGoalOf(p), exact: true });
  if (!hits.ok) throw hits.error;
  const same = hits.value.filter((m) => m.kind === p.kind && sameGoal(p, m));
  const mine = factOf(p.text);
  // The near one it may take over first (row 53): a line kept for this repo, near both a global fact and this repo's
  // own, corrects this repo's — not a new row beside it because the global one ranked first.
  const near = same.filter((m) => isNear(store, repo, mine, m.text));
  return { exact: same.find((m) => m.text.toLowerCase() === p.text.toLowerCase()) ?? null, near: near.find((m) => replaceableBy(p, m, repo) !== null) ?? near[0] ?? null };
};
