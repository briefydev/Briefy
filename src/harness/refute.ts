// **Evidence beats opinion** (proof run 5, 2026-09-26). A one-call review said the Settings page imports a `SubmitEvent`
// that React does not export, "so this fails typecheck/build" — a blocker. React does export it (`@types/react`
// `interface SubmitEvent<T>`), the branch's own typecheck had passed, and the re-check agreed with the review anyway: a
// correct page was held back on a model's word against the machine's. A finding that says the build, the types, the lint
// or the tests fail is a claim about something Briefy ran. Green checks refute a test failure only with evidence that
// they ran the named test file; other red-check claims stand down as before.
import type { Store } from '../memory/store.js';
import { newestVerdict } from './nothing-ran.js';
import { hostOnly, setDown } from './severity.js';
import { runsTests } from './spec.js';
import type { Stamped } from '../core/events.js';
import { TEST_FILE } from './steady.js';
export { hostOnly } from './severity.js';

/** **A claim about tests on screen is not a red check** (S134). The claim refuted is one that this repo's own build,
 *  compile, typecheck, lint or test suite fails on the branch — the check as subject ("npm test fails"), as object
 *  ("breaks the typecheck", "fails to compile"), or a type error or missing export. #377's review of the test-run pane
 *  said its rows drop "the failing tests": a word near "tests" read as a red suite, and two findings about a feature
 *  were cut to nits on the word of checks that never judged them. */
const CHECK = String.raw`(?:build|compil(?:e|ation)|typecheck|type-check|type check|tsc|e?lint|test suite|suite)`;
const SUITE = String.raw`(?:${CHECK}|(?:the|its|this repo['’]s|the branch['’]s)\s+(?:own\s+)?tests|(?:npm|bun|pnpm|yarn)\s+(?:run\s+)?(?:test|typecheck|lint|build)\w*)`;
const CLAIMS_RED = new RegExp(
  [
    String.raw`\b${SUITE}\s+(?:(?:now|still|then|will|would)\s+)?(?:fails?|failed|breaks?|broke|errors?|errored|(?:is|are)\s+(?:broken|red|failing))\b`,
    String.raw`\b(?:fails?|failed|breaks?|broke|breaking)\s+(?:to\s+)?(?:(?:the|this|its|own|repo['’]s|branch['’]s)\s+)*(?:${CHECK}|tests|npm test)\b`,
    String.raw`\b(?:won['’]?t|will not|cannot|can['’]t|does not|doesn['’]t|did not|didn['’]t)\s+(?:build|compile|typecheck|type-check|lint|pass\s+(?:(?:the|its|own)\s+)*(?:${CHECK}|tests))\b`,
    String.raw`\btype errors?\b|\b(?:does not|doesn['’]t) export\b|\bis not exported\b|\bno exported member\b|\bmissing exports?\b`,
  ].join('|'),
  'iu',
);

/** Every check the verifier ran on this task's branch passed — and it ran some. An `ungated` verdict is every check ok
 *  because none ran (row 41): it read as this repo's own checks passing, and cut a review that said the tests fail to a
 *  nit on the word of tests that never ran. Nothing ran refutes nothing. */
const executionHeld = (c: Extract<Stamped, { type: 'task.verified' }>['checks'][number]): boolean => {
  if (c.tests !== true && !runsTests({ name: c.name, run: '' }) && c.picked === undefined) return true;
  const e = c.execution;
  return e !== undefined && e.ran.length > 0 && e.setupFailed.length === 0 && e.leftOut.length === 0
    && (c.picked === undefined || c.picked.every((file) => e.ran.includes(file)));
};

export const passedChecks = (store: Pick<Store, 'events'>, taskId: string): boolean => {
  const v = newestVerdict(store, taskId);
  return v?.passed === true && v.ungated !== true && v.checks.length > 0 && v.checks.every((c) => c.ok && c.ungated !== true && executionHeld(c));
};

/** Reuse the verifier's executed-file evidence, limited to its selection when present. Older verdicts or receipts
 *  without execution, unrun checks and warning passes prove no test file green. Never borrow an older verdict. */
export const passedTestFiles = (store: Pick<Store, 'events'>, taskId: string): readonly string[] => {
  const v = newestVerdict(store, taskId);
  return v === undefined || v.ungated === true ? [] : v.checks.flatMap((c) => c.ok && c.ungated !== true && c.timedOut !== true && c.warning !== true && executionHeld(c) ? c.picked ?? c.execution?.ran ?? [] : []);
};

/** A case can be covered by its file. Explicit test paths in the claim take precedence over the finding's source
 *  location: a review often points at production code while naming a different file's failing assertion. */
const testCovered = (f: { readonly claim: string; readonly path?: string }, picked: readonly string[]): boolean => {
  const named = (f.claim.match(/[\w./-]+/gu) ?? []).filter((p) => TEST_FILE.test(p));
  if (named.length === 0 && !/\b(?:tests?|suite)\b/iu.test(f.claim)) return true;
  const files = named.length > 0 ? named : f.path !== undefined && TEST_FILE.test(f.path) ? [f.path] : [];
  return files.length > 0 && files.every((file) => picked.includes(file));
};

/** The findings, each host-only one set down, and each red-check claim refuted by green checks covering its tests.
 *  `picked` is the green verification's recorded test files; missing evidence refutes no test failure. */
export const refuted = <F extends { readonly severity: string; readonly claim: string; readonly path?: string }>(found: readonly F[], o: { readonly green: boolean; readonly picked?: readonly string[] }): readonly F[] => {
  const heard = hostOnly(found);
  return o.green ? heard.map((f) => (f.severity !== 'nit' && CLAIMS_RED.test(f.claim) && testCovered(f, o.picked ?? []) ? setDown(f, "this repo's own checks pass on the branch") : f)) : heard;
};
