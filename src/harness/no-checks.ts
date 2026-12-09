// **What full-auto notes where the branch work lands on has no checks** (`disposition.ts`). The sentence names its subject —
// the branch, which has no checks yet — so the chat never reads it as "this task's check never ran" (2026-11-29). It is a
// note on the merge, never a hold: only a red of the project's own declared check holds (owner, 2026-12-05).
import { DECLARATION } from './checks.js';

/** Where nothing at all vouches: the branch has no checks, and the work brought none. */
export const noChecks = (onto: string | null): string => `nothing mechanical vouches for this diff: ${onto === null || onto === '' ? 'the branch it lands on' : onto} has no checks yet — ${DECLARATION} declares none and none can be detected; declare one and finished work merges itself`;
