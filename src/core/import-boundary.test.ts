// Exercise the lint step itself: no worker runtime import form may climb into the daemon.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { restrictedImports } from '../../scripts/import-boundary.mjs';

const root = mkdtempSync(join(tmpdir(), 'worker-imports-'));
for (const folder of ['workers', 'core', 'harness/jobs']) mkdirSync(join(root, 'src', folder), { recursive: true });
writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@daemon/*': ['./src/harness/*'] } } }));
writeFileSync(join(root, 'src/harness/jobs/policy.ts'), 'export const value = 1; export type Shape = string;');
writeFileSync(join(root, 'src/core/barrel.ts'), "export * from '../harness/jobs/policy.js';");
writeFileSync(join(root, 'src/core/public.ts'), "export { value } from './barrel.js';");
writeFileSync(join(root, 'src/core/forwarded.ts'), "import { value } from '../harness/jobs/policy.js'; export { value };");
writeFileSync(join(root, 'src/core/default.ts'), "import { value } from '../harness/jobs/policy.js'; export default value;");
writeFileSync(join(root, 'src/core/common.ts'), "module.exports = require('../harness/jobs/policy.js');");
writeFileSync(join(root, 'src/core/deferred.ts'), "export const value = import('../harness/jobs/policy.js');");
writeFileSync(join(root, 'src/core/bound.ts'), "const policy = require('../harness/jobs/policy.js'); module.exports = policy;");
writeFileSync(join(root, 'src/core/wrapped.ts'), "import { value } from '../harness/jobs/policy.js'; const policy = { value }; export default policy;");
writeFileSync(join(root, 'src/core/type-barrel.ts'), "import { type Shape, value } from '../harness/jobs/policy.js'; export type { Shape }; export const safe = 1;");
writeFileSync(join(root, 'src/core/key.ts'), "import { value } from '../harness/jobs/policy.js'; export default { value: 1 };");
writeFileSync(join(root, 'src/core/scoped.ts'), "import { value } from '../harness/jobs/policy.js'; const own = (value: number) => value; export { own };");
writeFileSync(join(root, 'src/core/unknown.ts'), "export const value = import(path);");
writeFileSync(join(root, 'src/core/safe.ts'), 'export const value = 1;');
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const linter = new Linter({ cwd: root });
const rule = restrictedImports(root);
const lint = (code: string, options: readonly unknown[] = []): Linter.LintMessage[] => linter.verify(code, {
  files: ['**/*.ts'],
  languageOptions: { parser: tseslint.parser },
  plugins: { layers: { rules: { 'no-restricted-imports': rule } } },
  rules: { 'layers/no-restricted-imports': ['error', ...options] },
}, { filename: join(root, 'src/workers/probe.ts') });

/** What the boundary needs of a file's configuration: the plugin that holds the rule, and the rule turned on. */
const Configured = z.object({
  plugins: z.object({ layers: z.custom<ESLint.Plugin>((plugin) => typeof plugin === 'object' && plugin !== null) }),
  rules: z.object({ 'layers/no-restricted-imports': z.custom<Linter.RuleEntry>((entry) => entry !== undefined) }),
});

describe('workers receive daemon behavior through their contract', () => {
  it.each([
    "import { value } from '../harness/jobs/policy.js';",
    "import { type Shape, value } from '../harness/jobs/policy.js';",
    "import '../harness/jobs/policy.js';",
    "export { value } from '../harness/jobs/policy.js';",
    "export * from '../harness/jobs/policy.js';",
    "export * as policy from '../harness/jobs/policy.js';",
    "void import('../harness/jobs/policy.js');",
    'void import(`../harness/jobs/policy.js`);',
    "void import('../harness/' + 'jobs/policy.js');",
    "const policy = require('../harness/jobs/policy.js');",
    "const policy = module.require('../harness/jobs/policy.js');",
    "import policy = require('../harness/jobs/policy.js');",
    "import { value } from '../core/../harness/jobs/policy.js';",
    "import { value } from '@daemon/jobs/policy.js';",
    "import { value } from '../core/public.js';",
    "import { value } from '../core/forwarded.js';",
    "import value from '../core/default.js';",
    "const policy = require('../core/common.js');",
    "import { value } from '../core/deferred.js';",
    "const policy = require('../core/bound.js');",
    "import policy from '../core/wrapped.js';",
    "import { value } from '../core/unknown.js';",
    `void import('${pathToFileURL(join(root, 'src/harness/jobs/policy.ts')).href}');`,
  ])('rejects %s', (code) => {
    expect(lint(code).map((m) => [m.ruleId, m.messageId])).toEqual([['layers/no-restricted-imports', 'workerHarness']]);
  });

  it.each([
    "import type { Shape } from '../harness/jobs/policy.js';",
    "import { type Shape } from '../harness/jobs/policy.js';",
    "export type { Shape } from '../harness/jobs/policy.js';",
    "export { type Shape } from '../harness/jobs/policy.js';",
    "export type * from '../harness/jobs/policy.js';",
    "type Shape = import('../harness/jobs/policy.js').Shape;",
    "import { value } from '../core/safe.js';",
    "import { safe } from '../core/type-barrel.js';",
    "import policy from '../core/key.js';",
    "import { own } from '../core/scoped.js';",
  ])('allows %s', (code) => {
    expect(lint(code)).toEqual([]);
  });

  it('retains the standard rule options for other restrictions', () => {
    expect(lint("import fs from 'node:fs';", [{ paths: ['node:fs'] }]).map((m) => m.messageId)).toEqual(['path']);
  });

  it('enforces the boundary in the repository lint configuration', async () => {
    const project = resolve(import.meta.dirname, '../..');
    const file = join(project, 'src/workers/adapter.ts');
    // The rule and its options as the repository's configuration has them for this file; the typed rules beside it would
    // read the whole project first.
    const { plugins, rules } = Configured.parse(await new ESLint({ cwd: project }).calculateConfigForFile(file));
    const config = { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, plugins: { layers: plugins.layers }, rules };
    const messages = new Linter({ cwd: project }).verify("import { egressPolicy } from '../harness/egress-policy.js';\nvoid egressPolicy;\n", config, file);
    expect(messages.map((m) => m.messageId)).toEqual(['workerHarness']);
  });

  it.each(['void import(path);', 'const policy = require(path);', 'void import(`../harness/${name}.js`);'])('refuses an import whose target cannot be checked: %s', (code) => {
    expect(lint(code).map((m) => m.messageId)).toEqual(['unknownImport']);
  });
});
