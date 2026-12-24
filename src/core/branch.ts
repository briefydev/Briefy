// What a task is called where a person and a tool both read it (§5): Conventional Branch — `<type>/<slug>`, a few
// words of its line (`feat/build-orders-page`), under a goal as much as alone. The owner, 2026-09-26: the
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
/** The types every team template already assumes. `chore` is the catch-all the convention itself gives, and the
 *  four modes that produce no commit land there: a branch is still cut for them (the checkout needs one), and it
 *  says plainly that nothing about the product changed on it. */
export type BranchType = 'feat' | 'fix' | 'refactor' | 'docs' | 'test' | 'chore';

/** The type as the line itself names it, in the convention's own spelling: `fix: login redirect`, `docs(api): …`. */
const TYPED = /^(feat|fix|refactor|docs|test|chore)(?:\([^)\n]*\))?!?:/u;
const TYPES: Readonly<Record<string, BranchType>> = { feat: 'feat', fix: 'fix', refactor: 'refactor', docs: 'docs', test: 'test', chore: 'chore' };

/** The grammar a branch name can drop without losing the sentence. Deliberately **not** `contentWords`: that one
 *  answers "which words are worth searching memory with" and throws away everything under four letters, which
 *  turns `add dark mode` into `mode`. A person reading `git branch` wants the short words back. */
const SKIP: ReadonlySet<string> = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'in', 'on', 'at', 'by', 'it', 'its', 'is', 'be', 'and', 'or', 'that', 'this', 'with', 'please', 'can', 'you', 'we', 'i', 'my', 'our', 'me', 'so', 'then']);

/** The five modes are the compiler's (`intent.ts`); the six types are the convention's. A mode that writes no code is
 *  a chore whatever the line says. One that does is the type its filer gave or its line names in the convention's
 *  spelling, and a feature where neither says: the kind of change is never read off the words of the task. */
export const typeOf = (mode: Mode, line: string, given?: BranchType): BranchType => {
  if (mode !== 'implement') return 'chore';
  return given ?? TYPES[TYPED.exec(line)?.[1] ?? ''] ?? 'feat';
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
 *  review of task #7 found` named every fix `fix/what-review-task` (S27). `type`: the kind of change, where the filer
 *  knows it: a fix Briefy filed against a task is a fix by that relation. */
export type BranchInput = { readonly mode: Mode; readonly line: string; readonly subject?: string | undefined; readonly type?: BranchType | undefined };

/** `fix/login-redirect`, `feat/add-dark-mode`. The type's own word is not repeated at the head of the slug:
 *  `fix: login redirect` is `fix/login-redirect`, never `fix/fix-login-redirect`. */
export const branchOf = ({ mode, line, subject, type: given }: BranchInput): string => {
  const type = typeOf(mode, line, given);
  const slug = slugOf(subject ?? line);
  const [lead = '', ...rest] = slug.split('-');
  return `${type}/${lead === type && rest.length > 0 ? rest.join('-') : slug}`;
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
  // Only names that could clash with a suffixed one: a daemon knows every name its rows hold (`branch-names.ts heldNames`).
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

/** **The kind of change a branch states**, '' where it states none: one named otherwise, and `feat`, which names the work
 *  nobody gave a kind too (`typeOf`), so a commit typed by it would claim a feature nobody said. */
export const statedType = (branch: string): BranchType | '' => {
  const root = refRootOf(branch);
  return root !== 'feat' && Object.hasOwn(TYPES, root) ? TYPES[root] ?? '' : '';
};
