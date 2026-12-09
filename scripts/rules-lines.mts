// How big the rules folder is: every line of `src/harness` that is not a test, as git tracks it. One count, read by the
// stops report (`blocks.mts`) and by the gate that keeps it from growing (`rules-size.mts`). A test's helper file
// (`*fixture*`) is no rule either: only tests and evals import one, and the product never runs it (2026-12-08).
import { execFileSync } from 'node:child_process';

export const rulesLines = (): number => {
  const files = execFileSync('git', ['ls-files', 'src/harness/*.ts'], { encoding: 'utf8' }).split('\n').filter((f) => f !== '' && !f.includes('.test.') && !f.includes('fixture'));
  if (files.length === 0) return 0;
  return Number(execFileSync('wc', ['-l', ...files], { encoding: 'utf8' }).trim().split('\n').pop()?.trim().split(/\s+/u)[0] ?? 0);
};
