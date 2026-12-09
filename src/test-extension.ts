// The extension as the tests read it (vitest `globalSetup`): page-world and own-Chrome tests load `extension/dist`,
// which a fresh clone — and every CI run — does not have. Built here once per run, as each browser eval's stand
// builds it (`src/evals/browser-stand.ts`); fresh builds need no writes. A read-only review builds under this run's
// TMPDIR instead, and page-world tests read that copy. Compiler errors stay visible on stderr and fail the run.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

export default function testExtension(project: { readonly config: Pick<TestProject['config'], 'env'> }): void {
  const { env } = project.config;
  const tmp = env['TMPDIR'];
  if (tmp === undefined) throw new Error('vitest.config.ts sets TMPDIR for the extension build');
  const dist = execFileSync(process.execPath, ['scripts/extension.mjs', '--fallback-dir', join(tmp, 'extension')], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: tmp },
  }).trim();
  if (dist === '') throw new Error('extension build returned no directory');
  env['BRIEFY_TEST_EXTENSION_DIST'] = dist;
}
