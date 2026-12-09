// What a task is called where a person and a tool both read it (§5): Conventional Branch — `<type>/<slug>`, a few
// words a developer would have typed (`feat/orders-page`), under a goal as much as alone. The owner, 2026-09-26: the
// goal-nested `feat/build-admin-dashboard-web-app-from/build-orders-page-status-tabs-table-mock` "looks bot created".
// Briefy's own `briefy/*` namespace is left to the warm slots, which hold no work.
//
// Pure: a line and the names git already has, in — a name, out. The repo is read by the caller, so this can be
// tested without one, and so every surface that has to say a task's branch says the same string (R7).
import type { Mode } from './intent.js';

/** The slug alone, not the whole ref, and at most `SLUG_WORDS` words of it: what a person types, not the line. */
export const BRANCH_CHARS = 32;
const SLUG_WORDS = 4;
/** A head clause names the work when it keeps this many words; `Add: …` does not. */
const CLAUSE_WORDS = 2;
/** Where a line's head clause ends — what is built, before the detail of how: `Build Orders page with status tabs`
 *  is `Build Orders page`. */
const CLAUSE = /[:;,(—–]|\s(?:with|using|via|including|that|which|so that)\s/iu;
/** The verbs `feat/` already says: `add dark mode` is `feat/dark-mode`. */
const MAKES: ReadonlySet<string> = new Set(['add', 'build', 'create', 'implement', 'make', 'introduce', 'write']);

/** The types every team template already assumes. `chore` is the catch-all the convention itself gives, and the
 *  four modes that produce no commit land there: a branch is still cut for them (the checkout needs one), and it
 *  says plainly that nothing about the product changed on it. */
export type BranchType = 'feat' | 'fix' | 'refactor' | 'docs' | 'test' | 'chore';


/** The verb the developer actually wrote, when it names a type the convention has a word for. Only `implement`
 *  reaches here — the other four modes commit nothing — so this is asking "what kind of change", never "is this
 *  work": `fix` beats `refactor` beats `docs` beats `test`, first match wins, and anything else is a feature. */
const VERBS: readonly (readonly [BranchType, RegExp])[] = [
  ['fix', /\b(fix|fixes|repair|bug|bugs|broken|crash|crashes|regression|hotfix|patch)\b/iu],
  ['refactor', /\b(refactor|rewrite|rename|migrate|tidy|simplify|extract|inline|dedupe|restructure|clean up)\b/iu],
  ['docs', /\b(docs?|document|documents|documentation|readme|changelog|comment|comments)\b/iu],
  ['test', /\b(tests?|spec|specs|coverage|fixtures?)\b/iu],
];

/** The grammar a branch name can drop without losing the sentence. Deliberately **not** `contentWords`: that one
 *  answers "which words are worth searching memory with" and throws away everything under four letters, which
 *  turns `add dark mode` into `mode`. A person reading `git branch` wants the short words back. */
const SKIP: ReadonlySet<string> = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'in', 'on', 'at', 'by', 'it', 'its', 'is', 'be', 'and', 'or', 'that', 'this', 'with', 'please', 'can', 'you', 'we', 'i', 'my', 'our', 'me', 'so', 'then']);

/** How many words of the line say what kind of change it is (T66 row 4). The whole line said `docs/` for "add a
 *  truncate helper, a CLI and a README line": the kind is the line's head — its verb and its object — and a
 *  README named at the tail is one part of a feature. Grammar words do not count toward it (`SKIP`, above). */
const HEAD_WORDS = 3;

/** The five modes are the compiler's (`intent.ts`); the six types are the convention's. A mode that writes code
 *  asks the line's head which kind of change it is; a mode that does not is a chore whatever the line says. */
export const typeOf = (mode: Mode, line: string): BranchType => {
  if (mode !== 'implement') return 'chore';
  const words = (line.split('\n')[0] ?? '').split(/\s+/u).filter((w) => w !== '' && !SKIP.has(w.toLowerCase()));
  const head = words.slice(0, HEAD_WORDS).join(' ');
  return VERBS.find(([, re]) => re.test(head))?.[0] ?? 'feat';
};

/** The line's words, ASCII, the grammar dropped. */
const wordsIn = (text: string): readonly string[] =>
  text
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '' && !SKIP.has(w));

/** A line as a branch's second half: its head clause where that names the work in two words or more, as ASCII kebab,
 *  the grammar dropped, whole words only, never past the cap. Whole words because a slug cut mid-word
 *  (`add-dark-model`) reads as a typo rather than as a shortening. */
export const slugOf = (line: string): string => {
  // NFKD then drop the marks: `tâche` decomposes to `ta` + a combining circumflex, and treating that mark as a
  // separator would cut the word in two (`ta-che`). What is left is the ASCII letter a reader expects.
  const first = (line.split('\n')[0] ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '');
  const head = wordsIn(first.split(CLAUSE)[0] ?? '');
  const words = head.length >= CLAUSE_WORDS ? head : wordsIn(first);
  const kept: string[] = [];
  for (const word of words) {
    if (kept.length === SLUG_WORDS || [...kept, word].join('-').length > BRANCH_CHARS) break;
    kept.push(word);
  }
  // Every word dropped means a line of pure grammar, or one word longer than the cap: the front of it still
  // names the work, and a branch with no name at all names nothing.
  return kept.length > 0 ? kept.join('-') : (words[0] ?? 'task').slice(0, BRANCH_CHARS);
};

/** `subject`: the words that name the work, where the line opens on Briefy's framing instead — a fix's `Fix what the
 *  review of task #7 found` named every fix `fix/what-review-task` (S27). The kind is still read off the line. */
export type BranchInput = { readonly mode: Mode; readonly line: string; readonly subject?: string | undefined };

/** `fix/login-redirect`, `feat/dark-mode`. The type's own word is not repeated in the slug, and nor is a verb the
 *  type already says — `fix/fix-login-redirect` and `feat/add-dark-mode` are how a tool writes it, not a person. */
export const branchOf = ({ mode, line, subject }: BranchInput): string => {
  const type = typeOf(mode, line);
  const slug = slugOf(subject ?? line);
  const [lead = '', ...rest] = slug.split('-');
  const said = lead === type || (type === 'feat' && MAKES.has(lead));
  return `${type}/${said && rest.length > 0 ? rest.join('-') : slug}`;
};

/** The branch a goal's tasks fork from and land on, named as any work is (`feat/checkout-flow`, `fix/login-redirect`):
 *  never a `goal/` of its own (the owner, 2026-10-29: "a user may not like to see goal everywhere"). It had one while
 *  tasks nested under it (`feat/<goal>/<task>`), since git cannot hold `feat/x` beside `feat/x/y`; tasks are
 *  `<type>/<slug>` alone or in a goal now, and a task named as its goal is cut `-2` (`uniqueBranch`). */
export const goalBranchOf = (line: string): string => branchOf({ mode: 'implement', line });

/** Two names git cannot both hold: the same ref, or one that would have to be a directory the other is a file in
 *  (`feat/login` and `feat/login/button`). The second is why this is not a set lookup. */
const clashes = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/** The name, or the first `-2`, `-3` … git can actually hold. `taken` is `git branch` on the repo: a branch from
 *  an earlier run of the *same* task is claimed by the caller before this is asked, so a suffix here always
 *  means a different task that happened to say the same thing. */
export const uniqueBranch = (want: string, taken: readonly string[]): string => {
  const free = (name: string): boolean => !taken.some((t) => clashes(name, t));
  if (free(want)) return want;
  // Which segment has to give way. A ref that is an *ancestor* of the name wanted makes every name beneath it
  // impossible however the last segment is spelled — `feat/login` existing rules out `feat/login/button` and
  // `feat/login/button-2` alike — so the suffix goes on the segment that actually collided, not on the end.
  const blocker = taken.filter((t) => want.startsWith(`${t}/`)).sort((a, b) => a.length - b.length)[0];
  const cut = blocker?.length ?? want.length;
  const from = 2;
  // Only names that could clash with a suffixed one: a daemon knows every name its rows ever held (`worktree.ts heldNames`).
  const stem = want.slice(0, cut);
  const near = taken.filter((t) => t.startsWith(stem) || stem.startsWith(`${t}/`));
  const clear = (name: string): boolean => !near.some((t) => clashes(name, t));
  for (let n = from; n <= taken.length + from; n += 1) {
    const next = `${want.slice(0, cut)}-${String(n)}${want.slice(cut)}`;
    if (clear(next)) return next;
  }
  return `${want.slice(0, cut)}-${String(taken.length + from)}${want.slice(cut)}`;
};

/** The first segment of a branch — `feat` for `feat/add-dark-mode`, `feat` for `feat/checkout/add-the-button`,
 *  `briefy` for a warm slot. This is the directory the jail has to open for a worker to be able to commit at all
 *  (`workers/own-refs.ts`), so it is read off the branch and spelled nowhere else: the branch's shape and the
 *  boundary's shape are one fact (R7), and a branch whose root nothing opened is a worker that silently cannot
 *  commit. `''` for a name with no slash in it, which is never one of ours. */
export const refRootOf = (branch: string): string => (branch.includes('/') ? (branch.split('/')[0] ?? '') : '');

