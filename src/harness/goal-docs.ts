// **A goal writes its docs once** (task row 37). On twenty proof runs about three merge conflicts in four were
// README.md: each page task of one dashboard goal added "one line of the docs" to the same README section beside its
// siblings, so every landing but the first conflicted and filed a resolve task — and again on each task's PR. Git's
// own answers did not hold (row 35, replayed on the proof repos): rerere matched 0 of 7, `merge=union` cleaned 6 of
// 11 and left README lines that contradicted each other. The towncrier/changesets answer, with Briefy as the
// fragment store: a goal's task leaves the shared docs alone (`spec.ts GOAL_DOCS`), its report says what it did,
// and once the goal's work has landed one docs task reads every report and the branch, and writes them. One writer.
import type { TaskRow } from '../memory/store.js';
import { FIX_MARKER } from './integrate.js';

/** The docs task's brief opens with this: a goal files it once, and its compile does not tell it to leave the docs. */
export const DOCS_MARKER = 'Bring the shared docs up to date with what this goal added';

type GoalWork = { readonly base: string; readonly tip: string; readonly changed: readonly string[] };

const BRIEF = (goal: GoalWork): string => [
  `${DOCS_MARKER}, in one pass: its tasks left README.md and the other shared docs alone so they would not conflict with each other.`,
  `Goal base: ${goal.base}`,
  `Filing-time tip: ${goal.tip}`,
  `Goal range: ${goal.base}..${goal.tip}`,
  'Describe only this goal’s work in that range and in the reports listed below.',
  'Every other branch in this repo is other work not merged yet: never read or describe it.',
  'Anything seen only outside that range is out of scope.',
  'Commits brought in by merging main are not this goal’s work; do not describe them. Use the goal’s first-parent history and the listed reports to distinguish its work from main’s merged commits.',
  'Read what each task reported (below) and the goal’s work in this range, then add or correct only what a user of Briefy relies on, in the existing docs’ own style.',
  'README.md is for people using Briefy: what it does, how to run it, and what each part is for.',
  'Test, fixture and check internals belong nowhere in the docs; only update AGENTS.md if a rule there changed.',
  'A task’s evidence stays in its report, never in docs/.',
  'Where nothing a user of Briefy relies on changed, change nothing and say so.',
  'Done when: the shared docs describe what this goal added for users of Briefy, or the report says nothing a user relies on changed',
].join('\n');

export const isDocsTask = (brief: string): boolean => brief.startsWith(DOCS_MARKER);

/** Shared docs, tests, fixtures, evals and checks alone give a goal's docs task no product change to describe. */
export const isProductPath = (path: string): boolean =>
  !/\.(md|mdx|rst|txt)$/iu.test(path) &&
  !/(^|\/)(docs|tests|__tests__|fixtures|__fixtures__|evals|eval-sets|checks|gates)\//u.test(path) &&
  !/\.(test|spec)\.[^/.]+$/u.test(path) &&
  !/(^|[/.-])fixtures?\.[^/.]+$/u.test(path) &&
  !/^scripts\/([^/]*[-.])?(check|gate|evals|tsc)([-./]|$)/u.test(path);

/** Files the goal's docs task, and says whether it did: none twice, and only once something of the goal's own work
 *  — never a review, a fix or a resolve — is on the goal branch for it to describe. It waits on exactly that work,
 *  and only when that work changed a product file (`goal.changed`: the paths in its filing-time range). */
export const fileDocs = (rows: readonly Pick<TaskRow, 'id' | 'brief' | 'reviewOf' | 'mode'>[], landed: ReadonlySet<string>, goal: GoalWork, file: (brief: string, after: readonly string[]) => boolean): boolean => {
  if (rows.some((r) => isDocsTask(r.brief))) return false;
  const work = rows.filter((r) => r.reviewOf === null && r.mode !== 'review' && !r.brief.startsWith(FIX_MARKER) && landed.has(r.id));
  return work.length > 0 && goal.changed.some(isProductPath) && file(BRIEF(goal), work.map((r) => r.id));
};
