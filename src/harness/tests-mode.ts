// **Tests first, on the owner's word** (task row 60, the owner 2026-10-04: an off option for the tester, off by default).
// One word, `/tests`, kept in the config and nowhere else: `off` — no tester leg and no `Tests first:` line in the
// spec, so no mind is told to write tests; the repo's own declared checks still gate every merge. `auto` — both, for
// a task the size judge reads as `large`. `on` — both, for every task that writes code in a repo with a test runner:
// what every such task got before the word existed. The effort dial no longer decides it; this word does.
//
// **Why off by default** (row 60's research, this repo's own history read by two blind judges, kappa 0.74): the share
// of changes that shipped a real bug rises with the change's size — 0.9% at 15-50 lines, 29% past 600 — and changes
// that carried their own tests shipped no fewer at small sizes; the tester itself ran longer than the builder in 7
// of 10 tasks (drive stores, 2026-10-01). A test is still written wherever the task asks for one: that is the task.
import type { Size } from './arbiter.js';

export const TESTS_MODES = ['off', 'auto', 'on'] as const;
export type TestsMode = (typeof TESTS_MODES)[number];
export const DEFAULT_TESTS: TestsMode = 'off';

/** A word the setting knows, or null. */
export const asTestsMode = (word: string): TestsMode | null => TESTS_MODES.find((m) => m === word.trim().toLowerCase()) ?? null;

/** The kept word as the mode in force: a missing word, or one a newer build wrote, reads as the default. */
export const testsModeOf = (kept: string | undefined): TestsMode => asTestsMode(kept ?? '') ?? DEFAULT_TESTS;

/** Whether a task of this size is written tests first under the word in force. */
export const testsFor = (mode: TestsMode, size: Size): boolean => mode === 'on' || (mode === 'auto' && size === 'large');

/** What each word buys, in the one spelling `/tests`, `/models` and the settings dialog all say (R7). */
export const TESTS_SAID: Readonly<Record<TestsMode, string>> = {
  off: 'no tester; your checks still gate every merge',
  auto: 'a tester writes failing tests first on large tasks only',
  on: 'a tester writes failing tests first on every task that writes code',
};

/** What `/tests` says: the word in force and what each word buys. */
export const testsLine = (m: TestsMode): string => `tests ${m} · ${TESTS_MODES.map((w) => `${w} = ${TESTS_SAID[w]}`).join(' · ')}`;
