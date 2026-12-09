// Reuse the existing secret boundary; unavailable full requirements hold instead of silently losing a constraint.
import { sameKey } from '../core/same-path.js';
import type { Store } from '../memory/store.js';
import { goalMemberTask, taskGoalRequirements } from '../memory/goal-requirements.js';
import { ownersWord, secretLooking } from './answers.js';

export const protectedTaskGoal = (store: Store, taskId: string | undefined, o: { readonly review?: true } = {}): string => {
  const text = taskGoalRequirements(store, taskId, o);
  if (secretLooking(text)) throw new Error('protected goal requirements cannot be repeated safely; provide non-secret requirements');
  return text;
};

/** The owner's word on a task as its reviewer and the prover of its must-fix read it: the goal's protected words, then
 *  their own on the task (`answers.ts ownersWord`); '' where they said none. */
export const ownerSaid = (store: Store, taskId: string): string => [protectedTaskGoal(store, taskId), ownersWord(store, taskId)].filter((text) => text !== '').join('\n\n');

/** Resolve only the explicitly requested task; a bare-folder brief keeps its existing empty scope. */
export const protectedBriefScope = (store: Store, taskId: string | undefined, repo: string): { readonly repo: string; readonly words: string } => {
  if (repo === '' || taskId === undefined) return { repo, words: '' };
  const row = goalMemberTask(store, taskId);
  if (!row?.goalId) return { repo, words: '' };
  const actual = row.repo ?? '';
  if (actual === '' || (actual !== repo && !sameKey(actual, repo))) throw new Error('protected task belongs to a different repository; no brief was built');
  return { repo: actual, words: protectedTaskGoal(store, taskId) };
};
