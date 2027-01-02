import { describe, expect, it } from 'vitest';
import { loadedChangedAt, ownChangedEach, ownOf, pinnedCheck, pinnedNote, untrackedIn } from './check-files.js';
import { copyIncluded } from './worktree-include.js';
import { PLUGIN, PLUGINS } from './own-files.js';
import { commitFiles, gitSync, headSha, tempDir, tempRepo } from './fixture.js';
import { err, ok } from '../core/result.js';
import { failedBy, failedLine } from '../core/check-words.js';
import { DECLARATION, declarationOf } from '../core/prefer.js';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

type Row = { readonly name: string; readonly ok: boolean; readonly evidence: string };

/** A file the runtime loads as a module, as a path inside the checkout. */
const MODULE = /^[\w./-]+\.[cm]?[jt]s$/u;
/** The module a node loads as it runs, if it loads one: an import or a re-export that is not type-only, or `import()`
 *  of a literal. */
const loadedBy = (node: ts.Node): ts.Expression | undefined => {
  if (ts.isImportDeclaration(node)) return node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ? undefined : node.moduleSpecifier;
  if (ts.isExportDeclaration(node)) return node.isTypeOnly ? undefined : node.moduleSpecifier;
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
};
/** The relative specifiers a module loads as it runs, read by the compiler, so a comment or a string is never one. */
const specsIn = (node: ts.Node, source: ts.SourceFile): readonly string[] => {
  const spec = loadedBy(node);
  return [...(spec !== undefined && ts.isStringLiteral(spec) && spec.text.startsWith('.') ? [spec.text] : []), ...node.getChildren(source).flatMap((child) => specsIn(child, source))];
};
const loadsOf = (text: string): readonly string[] => {
  const source = ts.createSourceFile('m.ts', text, ts.ScriptTarget.Latest, true);
  return specsIn(source, source);
};
/** A relative specifier as the file it names, as TypeScript's NodeNext resolution maps `.js` to `.ts`. */
const resolvedIn = (root: string, from: string, spec: string): string | undefined => {
  const path = normalize(join(dirname(from), spec));
  return [path, path.replace(/\.js$/u, '.ts'), path.replace(/\.mjs$/u, '.mts'), path.replace(/\.cjs$/u, '.cts')].find((p) => existsSync(join(root, p)));
};
/** Every repo module `seeds` load as they run, however far down, the seeds among them. */
const loadedFrom = (root: string, seeds: readonly string[]): readonly string[] => {
  const seen = new Set<string>();
  const visit = (path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    for (const spec of loadsOf(readFileSync(join(root, path), 'utf8'))) { const next = resolvedIn(root, path, spec); if (next !== undefined) visit(next); }
  };
  seeds.forEach(visit);
  return [...seen];
};
/** A detached checkout of `sha` beside `cwd`, removed by its `drop`, as the gate cuts one (`harness/throwaway.ts`). */
const cutBeside = (cwd: string) => async (sha: string) => {
  const dir = join(await tempDir(), 'app');
  gitSync(cwd, ['worktree', 'add', '-q', '--detach', dir, sha]);
  return ok({ dir, drop: () => { gitSync(cwd, ['worktree', 'remove', '--force', dir]); return Promise.resolve(); } });
};

describe('a check’s own files', () => {
  it('are the changed paths its globs name, as covers reads them', () => {
    expect(ownOf({ run: 'npm test', own: ['scripts/**', 'tsconfig.json', 'spec/*.lean'] }, ['scripts/tsc.sh', 'scripts/ci/lint.sh', 'tsconfig.json', 'spec/a.lean', 'spec/deep/b.lean', 'src/a.ts'])).toEqual(['scripts/tsc.sh', 'scripts/ci/lint.sh', 'tsconfig.json', 'spec/a.lean']);
    expect(ownOf({ run: 'npm test' }, ['scripts/tsc.sh'])).toEqual([]);
    expect([ownOf({ run: 'npm test', own: ['x'] }, null), ownOf({ run: 'tsc --noEmit' }, null)]).toEqual([null, []]);
  });

  // A worker replaced scripts/tsc.sh, the script behind a typecheck whose `own` named nothing: the file a command runs,
  // where the shell reads its program as one or a runtime is given it, is the check's own without being listed.
  it('hold the files a command line runs, and none it only reads', () => {
    const touched = ['scripts/tsc.sh', 'scripts/check.sh', 'tools/lint.sh', 'tools/x.mjs', 'src/a.ts', 'tsc', 'package.json', 'x.sh'];
    expect([
      ownOf({ run: 'scripts/tsc.sh --noEmit' }, touched), ownOf({ run: './scripts/check.sh' }, touched),
      ownOf({ run: 'npm test', full: 'tools/lint.sh --all' }, touched),
      ...['sh scripts/tsc.sh', 'node tools/x.mjs src/a.ts', 'bun run tools/x.mjs', 'tsc --noEmit && ./scripts/check.sh', 'FOO=1 scripts/tsc.sh'].map((run) => ownOf({ run }, touched)),
      ...['node --test tools/x.mjs', 'npm run tsc', 'tsc --noEmit', 'eslint src/a.ts', '"scripts/tsc.sh"', '/usr/bin/env x.sh', '../x.sh'].map((run) => ownOf({ run }, touched)),
    ]).toEqual([['scripts/tsc.sh'], ['scripts/check.sh'], ['tools/lint.sh'], ['scripts/tsc.sh'], ['tools/x.mjs'], ['tools/x.mjs'], ['scripts/check.sh'], ['scripts/tsc.sh'], [], [], [], [], [], [], []]);
  });

  // Behind a runtime's flag, an assignment or `env`, the file a command runs was read as no file at all.
  it('hold the file a command runs behind flags, assignments and wrappers, and none after a flag that runs no file', () => {
    const owns = (run: string): readonly string[] | null => ownOf({ run }, ['tools/pre.mjs', 'tools/x.mjs', 'tools/arg.json', 'x.sh']);
    expect(['node --import tools/pre.mjs tools/x.mjs tools/arg.json', 'node --import=tools/pre.mjs tools/x.mjs', 'sh -e x.sh', 'bash -eu x.sh', 'FOO=1 BAR=2 node tools/x.mjs', 'env -i FOO=1 node tools/x.mjs', 'cross-env FOO=1 sh x.sh', 'nice -n 5 bun run tools/x.mjs'].map(owns))
      .toEqual([['tools/pre.mjs', 'tools/x.mjs'], ['tools/pre.mjs', 'tools/x.mjs'], ['x.sh'], ['x.sh'], ['tools/x.mjs'], ['tools/x.mjs'], ['x.sh'], ['tools/x.mjs']]);
    expect(['node -e tools/x.mjs', 'node --test tools/x.mjs', 'sh -c x.sh', 'sh -ec x.sh', 'python3 -m tools.x', 'bun --eval=x tools/x.mjs'].map(owns)).toEqual([[], [], [], [], [], []]);
  });

  // An npm check passed with a `.npmrc` the work added, and a bun one with its `bunfig.toml` or its `tsconfig.json`
  // paths: config the runner reads by itself from where it runs, which no command names.
  it('hold the config a runner or runtime the command runs reads by itself, and none another tool reads', () => {
    const touched = ['.npmrc', 'bunfig.toml', 'tsconfig.json', '.env', '.env.test', 'deno.json', 'deno.jsonc', 'sub/.npmrc', 'sub/bunfig.toml'];
    expect(['npm run -s lint', 'CI=1 npx eslint src', 'bun x.ts', 'env FOO=1 bun run lint', 'deno run x.ts', 'eslint .', 'node x.mjs'].map((run) => ownOf({ run }, touched)))
      .toEqual([['.npmrc'], ['.npmrc'], ['bunfig.toml', 'tsconfig.json', '.env', '.env.test'], ['bunfig.toml', 'tsconfig.json', '.env', '.env.test'], ['deno.json', 'deno.jsonc'], [], []]);
  });

  // A check run by one of these named no file it ran.
  it('hold the file a TypeScript runner, an installed program’s runner or make runs, and the config each reads', () => {
    const owns = (run: string): readonly string[] | null => ownOf({ run }, ['tools/x.ts', 'src/a.ts', 'tsconfig.json', '.npmrc', '.yarnrc.yml', 'pnpm-workspace.yaml', '.pnpmfile.cjs', 'Makefile', 'ci.mk']);
    expect(['tsx tools/x.ts', 'ts-node -P tsconfig.json tools/x.ts', 'npx tsx tools/x.ts', 'npx -y ./tools/x.ts', 'npm exec -- tsx tools/x.ts', 'yarn tsx tools/x.ts', 'pnpm exec eslint src/a.ts', 'make check', 'make -f ci.mk check'].map(owns)).toEqual([
      ['tools/x.ts', 'tsconfig.json'], ['tools/x.ts', 'tsconfig.json'], ['tools/x.ts', 'tsconfig.json', '.npmrc'], ['tools/x.ts', '.npmrc'], ['tools/x.ts', 'tsconfig.json', '.npmrc'],
      ['tools/x.ts', 'tsconfig.json', '.npmrc', '.yarnrc.yml'], ['.npmrc', 'pnpm-workspace.yaml', '.pnpmfile.cjs'], ['Makefile'], ['Makefile', 'ci.mk'],
    ]);
    expect(['npx eslint src/a.ts', 'tsx --test src/a.ts', 'npm test -- src/a.ts'].map(owns)).toEqual([['.npmrc'], ['tsconfig.json'], ['.npmrc']]);
  });

  it('hold what a workspace’s script, node’s own runner, yarn, pnpm and a makefile’s recipe run', async () => {
    const cwd = await tempRepo(), manifest = (name: string, lint: string): string => JSON.stringify({ name, scripts: { lint } });
    const files = { 'package.json': manifest('root', 'node tools/root.mjs'), 'packages/app/package.json': manifest('@x/app', 'node tools/app.mjs'), 'packages/other/package.json': manifest('other', 'node tools/other.mjs'), Makefile: 'check: deps\n\t@node \\\n\t  tools/made.mjs\n\t-npm run lint\n' };
    await commitFiles(cwd, files, 'the project');
    const base = headSha(cwd), tools = ['tools/root.mjs', 'packages/app/tools/app.mjs', 'packages/other/tools/other.mjs', 'tools/made.mjs'];
    const runs = ['npm run -w packages/app lint', 'yarn workspace @x/app lint', 'cd packages/app && npm run lint', 'node --run lint', 'pnpm lint', 'make check', 'node x.mjs lint'];
    const checks = runs.map((run) => ({ run })), owned = async (touched: readonly string[]): Promise<readonly unknown[]> => { const each = await ownChangedEach(checks, { cwd, from: base, to: () => Promise.resolve('HEAD') }, () => Promise.resolve(touched)); return checks.map((c) => each.get(c)); };
    const [root, app] = [['tools/root.mjs'], ['tools/root.mjs', 'packages/app/tools/app.mjs']];
    expect(await owned(tools)).toEqual([app, app, app, root, root, ['tools/root.mjs', 'tools/made.mjs'], []]);
    await commitFiles(cwd, { 'packages/app/package.json': manifest('@x/app', 'true') }, 'the work');
    expect(await owned(['packages/app/package.json'])).toEqual([...Array.from({ length: 3 }, () => ['packages/app/package.json']), [], [], [], []]);
  });

  // The modules a check's program imports were read by nothing: only `own` could name them.
  it('load the modules their program imports, however far down, read as the base has them and never from a wildcard', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, {
      'tools/check.mts': "import { rules } from './lib/rules.js';\n// import './said.js'\nrules();\nawait import('./late.mjs');\n",
      'tools/lib/rules.ts': "import data from './data.json';\nexport { deep } from '../deep';\nexport const rules = () => data;\n", 'tools/lib/data.json': '{}\n', 'tools/deep/index.ts': "export const deep = 1;\n",
      'tools/late.mjs': "require('./old.cjs');\n", 'tools/old.cjs': '', 'tools/said.js': '', 'spec/a.ts': "import '../src/a.js';\n", 'src/a.ts': '',
    }, 'the project');
    const base = headSha(cwd), touched = ['tools/check.mts', 'tools/lib/rules.ts', 'tools/lib/data.json', 'tools/deep/index.ts', 'tools/late.mjs', 'tools/old.cjs', 'tools/said.js', 'src/a.ts', 'src/new.ts'];
    // The work's own copy imports nothing any more, and is not what is read.
    await commitFiles(cwd, { 'tools/check.mts': '' }, 'the work');
    const at = { cwd, from: base, to: () => Promise.resolve('HEAD') }, loads = async (c: { readonly run: string; readonly own?: readonly string[] }) => (await loadedChangedAt(c, at, touched)).paths;
    expect(await loads({ run: 'bun tools/check.mts', own: ['spec/**'] })).toEqual(['tools/lib/rules.ts', 'tools/lib/data.json', 'tools/deep/index.ts', 'tools/late.mjs', 'tools/old.cjs']);
    expect(await loads({ run: 'bun tools/check.mts', own: ['tools/lib/**'] })).toEqual(['tools/deep/index.ts', 'tools/late.mjs', 'tools/old.cjs']);
    expect([await loads({ run: 'true', own: ['spec/a.ts'] }), await loads({ run: 'eslint .' }), (await loadedChangedAt({ run: 'bun tools/check.mts' }, at, null)).paths]).toEqual([['src/a.ts'], [], []]);
  });

  // An import through an alias or by a workspace package's name was passed over as an install's.
  it('load what an alias or a workspace package’s name leads to, as the base’s own config has it', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, {
      'package.json': JSON.stringify({ name: 'root', workspaces: ['./packages/*', '!packages/old'], imports: { '#lib/*': { types: './types/*.d.ts', node: './lib/*.js', default: './dist/*.js' }, '#app': '@x/app' } }),
      'tsconfig.json': '{ // two configs, the last the stronger\n  "extends": ["./config/base", "@x/config/shared.json"],\n}\n',
      'config/base.json': JSON.stringify({ compilerOptions: { baseUrl: './nowhere', paths: { '@tools/*': ['none/*', 'tools/*'], '@tools/one/*': ['tools/first/*'] } } }),
      'packages/config/package.json': '{"name":"@x/config"}', 'packages/config/shared.json': '{"compilerOptions":{"baseUrl":"../.."}}',
      'packages/app/package.json': JSON.stringify({ name: '@x/app', exports: { '.': { import: './src/main.js' }, './*': './src/*.ts' } }), 'packages/app/src/main.ts': "import '@x/app/self';\n", 'packages/app/src/self.ts': '', 'packages/app/src/deep.ts': '',
      'packages/plain/package.json': '{"name":"plain","main":"lib"}', 'packages/plain/lib/index.js': '', 'packages/old/package.json': '{"name":"old"}', 'packages/old/index.js': '',
      'fixtures/left/package.json': '{"name":"left"}', 'fixtures/left/index.js': '',
      'tools/check.ts': ['@tools/a', '@tools/one/b.js', '#lib/c', '#app', '@x/app/deep', 'plain', 'src/based', 'old', 'left', 'vitest', 'node:fs', 'path', '@x/none', '#none'].map((spec) => `import '${spec}';\n`).join(''),
      'tools/a.ts': '', 'tools/one/b.ts': '', 'tools/first/b.ts': '', 'lib/c.js': '', 'types/c.d.ts': '', 'src/based.ts': '', 'path.ts': '',
    }, 'the project');
    const base = headSha(cwd), loaded = ['tools/a.ts', 'tools/first/b.ts', 'lib/c.js', 'packages/app/src/main.ts', 'packages/app/src/self.ts', 'packages/app/src/deep.ts', 'packages/plain/lib/index.js', 'src/based.ts'];
    const touched = [...loaded, 'tools/one/b.ts', 'types/c.d.ts', 'packages/old/index.js', 'fixtures/left/index.js', 'path.ts'], at = { cwd, from: base, to: () => Promise.resolve('HEAD') };
    // The work's own config leads nowhere, and is not what is read.
    await commitFiles(cwd, { 'package.json': '{}', 'tsconfig.json': '{}', 'packages/app/package.json': '{}' }, 'the work');
    expect(await loadedChangedAt({ run: 'node tools/check.ts' }, at, touched)).toEqual({ paths: loaded });
  });

  it('load what pnpm’s workspace names, and nothing through config that does not parse or that extends itself', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, {
      'package.json': '{ not json', 'tsconfig.json': '{"extends":"./tsconfig.json","compilerOptions":{"paths":{"~/*":["${configDir}/lib/*"]}}}', 'pnpm-workspace.yaml': 'packages:\n  - apps/**\n',
      'apps/web/kit/package.json': '{"name":"kit"}', 'apps/web/kit/index.ts': '', 'lib/a.ts': '', 'check.ts': "import 'kit';\nimport '~/a';\nimport '#gone';\n",
    }, 'the project');
    const loads = (most?: number) => loadedChangedAt({ run: 'node ./check.ts' }, { cwd, from: 'HEAD', to: () => Promise.resolve('HEAD') }, ['apps/web/kit/index.ts', 'lib/a.ts'], most === undefined ? {} : { most });
    expect(await loads()).toEqual({ paths: ['apps/web/kit/index.ts', 'lib/a.ts'] });
    // One config file read of four: what was not found for it is said, never taken for not loaded.
    expect(await loads(1)).toEqual({ paths: [], cut: 1 });
    const row = await pinnedCheck({ check: { name: 'types', run: 'true' }, cwd, ref: 'HEAD', from: 'HEAD', paths: [], loaded: () => loads(1), cut: cutBeside(cwd), asLeft: () => Promise.resolve<Row>({ name: 'types', ok: true, evidence: 'fine' }) }, () => Promise.resolve<Row>({ name: 'types', ok: false, evidence: 'not run' }));
    expect(row).toEqual({ name: 'types', ok: true, evidence: 'fine\n· not all this check’s program loads was read: it stops at 1 modules and 1 config files' });
  });

  // A task that left the failing test out in its runner's own config passed, and nothing said so.
  it('load the config their runners find by themselves, where the work changed what they read of it', async () => {
    const cwd = await tempRepo(), manifest = (more: object): string => JSON.stringify({ name: 'root', scripts: { test: 'vitest run', py: 'uv run pytest' }, ...more });
    const base = { 'package.json': manifest({ jest: { bail: true } }), 'pyproject.toml': '[project]\nname = "a"\n[tool.pytest.ini_options]\naddopts = "-x"\n', 'setup.cfg': '[metadata]\nname = a\n[tool:pytest]\naddopts = -x\n', Makefile: 'lint:\n\tnpx eslint .\n', 'tsconfig.json': '{"extends":"./strict","references":[{"path":"web"}]}', 'strict.json': '{}', 'web/tsconfig.json': '{}', 'vite.config.ts': "import './shared.js';\n", 'shared.ts': '', 'packages/a/vitest.config.ts': '', 'tests/conftest.py': '', 'eslint.config.js': '', 'ci/jest.json': '{}', 'tsconfig.build.json': '{"extends":"./strict.json"}' };
    await commitFiles(cwd, base, 'the project');
    const from = headSha(cwd), touched = [...Object.keys(base), 'vitest.config.ts', 'pytest.ini', '.mocharc.yml'];
    const loads = async (run: string, asked: readonly string[] = touched, own: readonly string[] = []): Promise<readonly string[]> => (await loadedChangedAt({ run, own }, { cwd, from, to: () => Promise.resolve('HEAD') }, asked)).paths;
    await commitFiles(cwd, { 'package.json': manifest({ jest: { bail: false }, dependencies: { zod: '4' } }), 'pyproject.toml': '[project]\nname = "b"\n[tool.pytest.ini_options]\naddopts = "-x"\n', 'setup.cfg': '[metadata]\nname = b\n[tool:pytest]\naddopts = -x --deselect tests/a.py\n' }, 'the work');
    const vitest = ['vite.config.ts', 'shared.ts', 'packages/a/vitest.config.ts', 'vitest.config.ts'], pytest = ['setup.cfg', 'tests/conftest.py', 'pytest.ini'];
    expect([await loads('npx vitest run'), await loads('npm test'), await loads('python3 -m pytest tests'), await loads('npm run py'), await loads('make lint')]).toEqual([vitest, vitest, pytest, pytest, ['eslint.config.js']]);
    // A flag's file takes the lookup's place, and what several configs hold in common comes with each.
    expect([await loads('jest'), await loads('jest --config ci/jest.json'), await loads('mocha'), await loads('tsc --noEmit'), await loads('npx tsc -p tsconfig.build.json')]).toEqual([['package.json'], ['ci/jest.json'], ['.mocharc.yml'], ['tsconfig.json', 'strict.json', 'web/tsconfig.json'], ['strict.json', 'tsconfig.build.json']]);
    // One the project owns holds the work already, and work that changed none runs nothing again.
    expect([await loads('npx vitest run', touched, ['vite.config.ts', 'vitest.config.ts']), await loads('npx vitest run', ['src/a.ts', 'package.json'])]).toEqual([['shared.ts', 'packages/a/vitest.config.ts'], []]);
    // A copy git does not track is asked for where the runner looks first alone.
    const asked: string[] = [], left = await loadedChangedAt({ run: 'pytest' }, { cwd, from, to: () => Promise.resolve('HEAD') }, [], { untracked: (globs) => { asked.push(...globs); return Promise.resolve(['pytest.ini']); } });
    expect([left, asked]).toEqual([{ paths: ['pytest.ini'] }, ['pytest.toml', '.pytest.toml', 'pytest.ini', '.pytest.ini', 'conftest.py']]);
  });

  // This repo's checks named no own files: its check scripts, what its package scripts run and its tools' config were the work's.
  it('hold this repo’s check scripts, what its package scripts run and the config its tools find', async () => {
    const read = (path: string): Promise<string> => readFile(new URL(`../../${path}`, import.meta.url), 'utf8'), cwd = await tempRepo();
    await commitFiles(cwd, { 'package.json': await read('package.json') }, 'the manifest');
    const touched = ['.npmrc', 'bunfig.toml', '.env.local', 'scripts/tsc.sh', 'scripts/near.mts', 'scripts/import-boundary.mts', 'scripts/vitest-start-reporter.ts', 'src/test-near.ts', 'src/workers/owner-mark.ts', 'vitest.config.ts', 'eslint.config.js', 'tsconfig.json', 'src/a.ts', 'src/cli.ts'];
    const checks = declarationOf(await read(DECLARATION))?.checks ?? [];
    const each = await ownChangedEach(checks, { cwd, from: 'HEAD', to: () => Promise.resolve('HEAD') }, () => Promise.resolve(touched));
    const of = (name: string): readonly string[] | null | undefined => [...each].find(([c]) => c.name === name)?.[1];
    expect(['test', 'lint', 'typecheck', 'boot', 'dup', 'skills', 'knip', 'product'].map(of)).toEqual([
      ['.npmrc', 'bunfig.toml', '.env.local', 'scripts/near.mts', 'scripts/vitest-start-reporter.ts', 'src/test-near.ts', 'src/workers/owner-mark.ts', 'vitest.config.ts', 'tsconfig.json'],
      ['.npmrc', 'bunfig.toml', '.env.local', 'scripts/near.mts', 'scripts/import-boundary.mts', 'src/test-near.ts', 'eslint.config.js', 'tsconfig.json'],
      ['.npmrc', 'scripts/tsc.sh', 'tsconfig.json'],
      // The program boot runs is its own file too: a task that changes it meets boot as it left it as well (`pinnedCheck`).
      ['bunfig.toml', '.env.local', 'tsconfig.json', 'src/cli.ts'],
      ['.npmrc'],
      ['.npmrc'],
      ['.npmrc', 'vitest.config.ts', 'eslint.config.js', 'tsconfig.json'],
      ['.npmrc', 'eslint.config.js', 'tsconfig.json'],
    ]);
  });

  // The product modules the test runner's config and `scripts/near.mts` import were no check's own: a task could change
  // what the runner loads before any test file and pass. Every module a declared own module loads as it runs (a type-only
  // import loads nothing) is declared beside it.
  it('hold every module this repo’s runners load before any test file', async () => {
    const root = fileURLToPath(new URL('../../', import.meta.url)), checks = declarationOf(await readFile(join(root, DECLARATION), 'utf8'))?.checks ?? [];
    const left = checks.map((c) => ({ name: c.name, paths: loadedFrom(root, (c.own ?? []).filter((path) => MODULE.test(path))).filter((path) => !(ownOf(c, [path]) ?? []).includes(path)) }));
    // knip judges each module's exports, so one laid back to the base would be judged against the work's callers: it
    // owns the config it loads, and every module that config loads is held by the runner whose config it is.
    const reads = new Set(['knip', 'product']);
    expect(left.filter((c) => !reads.has(c.name) && c.paths.length > 0)).toEqual([]);
    const runners = checks.filter((c) => c.name === 'test' || c.name === 'lint');
    expect(left.filter((c) => reads.has(c.name)).flatMap((c) => c.paths).filter((path) => !runners.some((c) => (ownOf(c, [path]) ?? []).includes(path)))).toEqual([]);
  });

  // A check that runs a package script names no file, and was held only through what `own` listed.
  it('hold what a package script runs: the files its definitions run, and the manifest where the work changed one', async () => {
    const cwd = await tempRepo();
    const manifest = (scripts: Record<string, string>, description = ''): string => JSON.stringify({ name: 'fixture', description, scripts });
    // The source a definition hands its tool stays the work's: the check is there to read it.
    const scripts = { typecheck: 'sh scripts/tsc.sh && npm run lint', lint: 'node tools/lint.mjs src/a.ts', pretypecheck: 'node tools/pre.mjs', build: 'node tools/build.mjs' };
    await commitFiles(cwd, { 'package.json': manifest(scripts), 'scripts/tsc.sh': 'tsc\n', 'tools/lint.mjs': '', 'tools/pre.mjs': '', 'tools/build.mjs': '' }, 'the project');
    const base = headSha(cwd);
    const work = ['package.json', 'scripts/tsc.sh', 'tools/lint.mjs', 'tools/pre.mjs', 'tools/build.mjs', 'src/a.ts'];
    const checks = [{ run: 'npm run -s typecheck' }, { run: 'bun run lint' }, { run: 'npm test' }, { run: 'tsc --noEmit' }, { run: 'bun lint' }, { run: 'bun run --parallel lint build' }, { run: 'npm run -w pkg lint' }, { run: 'cross-env CI=1 npm run lint' }];
    let asked = 0;
    const owned = async (): Promise<readonly (readonly string[] | null | undefined)[]> => {
      const each = await ownChangedEach(checks, { cwd, from: base, to: () => Promise.resolve('HEAD') }, () => { asked += 1; return Promise.resolve(work); });
      return checks.map((c) => each.get(c));
    };
    await commitFiles(cwd, { 'package.json': manifest(scripts, 'a description') }, 'a change no script reads');
    expect(await owned()).toEqual([['scripts/tsc.sh', 'tools/lint.mjs', 'tools/pre.mjs'], ['tools/lint.mjs'], [], [], ['tools/lint.mjs'], ['tools/lint.mjs', 'tools/build.mjs'], ['tools/lint.mjs'], ['tools/lint.mjs']]);
    await commitFiles(cwd, { 'package.json': manifest({ ...scripts, lint: 'true', test: 'true' }) }, 'the work');
    expect(await owned()).toEqual([['package.json', 'scripts/tsc.sh', 'tools/lint.mjs', 'tools/pre.mjs'], ['package.json', 'tools/lint.mjs'], ['package.json'], [], ['package.json', 'tools/lint.mjs'], ['package.json', 'tools/lint.mjs', 'tools/build.mjs'], ['package.json', 'tools/lint.mjs'], ['package.json', 'tools/lint.mjs']]);
    // Git is asked what changed once a gate, and never for a check that has no own files.
    expect(asked).toBe(2);
  });

  // An npm check read every path the checkout ignored, in a 1 MiB buffer: past it, as in a repo that builds its `.js`
  // beside its sources, every npm and bun check was held as not run.
  it('hold what the checkout leaves untracked under their globs, however much it ignores elsewhere', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { '.gitignore': '*.js\n.env\n*.py\n/lib/\nbr*\n', 'src/a.ts': '' }, 'the project');
    const names = Array.from({ length: 24_000 }, (_, i) => `src/generated-module-with-a-long-enough-name-${String(i)}.js`);
    for (let i = 0; i < names.length; i += 1000) await Promise.all(names.slice(i, i + 1000).map((name) => writeFile(join(cwd, name), '')));
    await Promise.all(['scripts/gen', 'lib/deep', 'br[a]', 'bra'].map((dir) => mkdir(join(cwd, dir), { recursive: true })));
    await Promise.all(['.env', 'scripts/gen/x.py', 'lib/deep/y.mjs', 'lib/z.js', 'br[a]/x', 'bra/x', 'other.py'].map((path) => writeFile(join(cwd, path), '')));
    const checks = [{ run: 'npm test' }, { run: 'true', own: ['scripts/**', 'lib/**.mjs', 'br[a]/x'] }, { run: 'bun x.ts' }];
    const each = await ownChangedEach(checks, { cwd, from: 'HEAD', to: () => Promise.resolve('HEAD') }, () => Promise.resolve([]), untrackedIn(cwd, undefined));
    expect(checks.map((c) => each.get(c))).toEqual([[], ['br[a]/x', 'lib/deep/y.mjs', 'scripts/gen/x.py'], ['.env']]);
  });

  // A room's `.env`, copied in from your own checkout, was read as the work's: its checks ran twice and were said changed.
  it('leave aside what Briefy put in the checkout, and a copy it made that the work changed is the work’s', async () => {
    const yours = await tempRepo(), cwd = join(await tempDir(), 'room');
    await commitFiles(yours, { '.gitignore': '.env\n.env.local\n', '.worktreeinclude': '.env\n.env.local\n' }, 'the project');
    await Promise.all([writeFile(join(yours, '.env'), 'PASS=1\n'), writeFile(join(yours, '.env.local'), 'A=1\n')]);
    gitSync(yours, ['worktree', 'add', '-q', '-b', 'room', cwd]);
    expect(await copyIncluded(yours, cwd)).toEqual({ copied: ['.env', '.env.local'], left: [] });
    const read = untrackedIn(cwd, yours);
    expect(await read(['.env', '.env.*'])).toEqual([]);
    await writeFile(join(cwd, '.env.local'), 'A=2\n');
    expect(await read(['.env', '.env.*'])).toEqual(['.env.local']);
    expect(await untrackedIn(cwd, undefined)(['.env', '.env.*'])).toEqual(['.env', '.env.local']);
    await mkdir(join(cwd, PLUGINS, `${PLUGIN}1`), { recursive: true });
    await Promise.all([writeFile(join(cwd, PLUGINS, `${PLUGIN}1`, 'hooks.json'), '{}'), writeFile(join(cwd, PLUGINS, 'theirs.json'), '{}')]);
    expect(await read(['**/*.json'])).toEqual([`${PLUGINS}/theirs.json`]);
  });

  it('are named five to a check, the rest counted', () => {
    const pinned = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(pinnedNote([{ name: 'test', pinned }, { name: 'lint' }])).toBe('this task changed files its declared checks run, and they ran as it left them and as the base has them — test: a, b, c, d, e and 2 more');
  });

  it('run in a throwaway with them as the base has them, and never write the checkout the work is in', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'scripts/old.sh': 'old\n', 'scripts/tsc.sh': 'base\n' }, 'the project');
    const base = headSha(cwd);
    gitSync(cwd, ['rm', '-q', 'scripts/old.sh']);
    await commitFiles(cwd, { 'scripts/tsc.sh': 'work\n', 'scripts/new.sh': 'new\n' }, 'the work');
    const seen: string[] = [];
    const row = await pinnedCheck({ check: { name: 'lint', run: 'true' }, cwd, ref: 'HEAD', from: base, paths: ['scripts/new.sh', 'scripts/old.sh', 'scripts/tsc.sh'], cut: cutBeside(cwd), asLeft: () => Promise.resolve({ name: 'lint', ok: true, evidence: 'clean as left' }) }, async (dir) => {
      seen.push(dir, String(existsSync(join(dir, 'scripts/new.sh'))), await readFile(join(dir, 'scripts/old.sh'), 'utf8'), await readFile(join(dir, 'scripts/tsc.sh'), 'utf8'), await readFile(join(cwd, 'scripts/tsc.sh'), 'utf8'));
      return { name: 'lint', ok: true, evidence: 'clean' };
    });
    expect([row.ok, 'warning' in row ? row.warning : undefined, seen.slice(1), existsSync(seen[0] ?? '')]).toEqual([true, true, ['false', 'old\n', 'base\n', 'work\n'], false]);
    expect([gitSync(cwd, ['status', '--porcelain']), gitSync(cwd, ['worktree', 'list']).split('\n').length]).toEqual(['', 1]);
  });

  it('run nothing where git cannot say what changed, and nothing pinned where the throwaway cannot be cut', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'scripts/tsc.sh': 'tsc\n' }, 'the project');
    let runs = 0;
    const run = (): Promise<{ readonly name: string; readonly ok: boolean; readonly evidence: string }> => { runs += 1; return Promise.resolve({ name: 'lint', ok: true, evidence: 'clean' }); };
    const unknown = await pinnedCheck({ check: { name: 'lint', run: 'true' }, cwd, ref: 'HEAD', from: 'HEAD', paths: null, cut: cutBeside(cwd), asLeft: run }, run);
    expect(runs).toBe(0);
    const uncut = await pinnedCheck({ check: { name: 'lint', run: 'true' }, cwd, ref: 'HEAD', from: 'HEAD', paths: ['scripts/tsc.sh'], cut: () => Promise.resolve(err('no room for a checkout')), asLeft: run }, () => Promise.reject(new Error('ran with no throwaway')));
    expect([unknown, uncut].map((r) => [r.ok, 'notChecked' in r, r.evidence])).toEqual([
      [false, true, 'not run: its own files, which this task changed, could not be laid as the base has them — git did not say what the task changed'],
      [false, true, 'not run: its own files, which this task changed, could not be laid as the base has them — no room for a checkout'],
    ]);
    // Where they could be named, the run as the task left them comes first; with no throwaway, no pinned run follows.
    expect(runs).toBe(1);
  });

  /** Whether a check passes only with the task's `made`, over a base of `project`, and in which of its runs it had them. */
  const madeFirst = async (run: string, project: Readonly<Record<string, string>>, o: { readonly made?: readonly string[]; readonly onBase?: object } = {}): Promise<readonly boolean[]> => {
    const cwd = await tempRepo(), made = o.made ?? ['new.sh'], had: boolean[] = [];
    await commitFiles(cwd, project, 'the project');
    const base = headSha(cwd);
    await commitFiles(cwd, Object.fromEntries(made.map((path) => [path, 'the task’s\n'])), 'the work');
    const row = await pinnedCheck({ check: { name: 'test', run }, cwd, ref: 'HEAD', from: base, paths: made, cut: cutBeside(cwd), asLeft: () => Promise.resolve<Row>({ name: 'test', ok: true, evidence: '' }) }, (dir) => {
      had.push(made.every((path) => existsSync(join(dir, path))));
      return Promise.resolve<Row>({ name: 'test', ok: had.at(-1) === true, evidence: '', ...(had.length === 1 ? {} : o.onBase) });
    });
    return [row.ok, ...had];
  };
  it('stay as the first work of a project made them, where the base’s own run was red too', async () => {
    const before = { 'README.md': 'a\n', LICENSE: 'a\n', '.github/a.yml': 'a\n' };
    expect(await madeFirst('sh new.sh', before)).toEqual([true, false, false, true]);
    expect(await madeFirst('npm ci && npm test', before, { made: ['package.json'] })).toEqual([true, false, false, true]);
    expect(await madeFirst('sh new.sh', before, { onBase: { timedOut: true } })).toEqual([false, false, false]);
  });
  it('are laid as the base has them in a project that has started, and where a check may work without what the task wrote', async () => {
    const manifest = { made: ['package.json'] };
    for (const [run, project, o] of [
      ['bun test', { 'src/a.test.ts': 'a\n' }, manifest], ['pnpm -r test', { 'packages/a/package.json': '{}' }, manifest], ['cd "app" && npm test', { 'app/package.json': '{}' }, manifest],
      ['node --env-file-if-exists=new.env --test', { 'a.test.mjs': 'a\n' }, { made: ['new.env'] }], ['make -Csub test', { 'sub/Makefile': 'a\n' }, { made: ['Makefile'] }],
      ['pnpm dlx prettier --check .', { 'README.md': 'a\n' }, manifest], ['sh new.sh; vale .', { 'README.md': 'a\n' }, {}], ['sh new.sh || vale .', { 'README.md': 'a\n' }, {}],
      ['python3 -u ".ci/check.py" new.sh', { '.ci/check.py': 'a\n' }, {}],
    ] as const) expect([run, ...await madeFirst(run, project, o)]).toEqual([run, false, false]);
  });

  // Run only as the base had them, a program the task broke passed where the check's command runs it as its own file.
  it('run first as the task left them, and are red there without a pinned run', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'src/cli.ts': 'ok\n' }, 'the project');
    let pinned = 0;
    const left: Row = { name: 'boot', ok: false, evidence: 'exited 1' };
    const row = await pinnedCheck({ check: { name: 'boot', run: 'true' }, cwd, ref: 'HEAD', from: 'HEAD', paths: ['src/cli.ts'], cut: cutBeside(cwd), asLeft: () => Promise.resolve(left) }, () => { pinned += 1; return Promise.resolve({ name: 'boot', ok: true, evidence: 'booted' }); });
    expect([row.ok, row.evidence, 'pinned' in row, pinned]).toEqual([false, "this task changed boot's own files (src/cli.ts), and as it left them the check failed\nexited 1", false, 0]);
    // The failed row leads with that sentence, then what the run said last; a row with no words of a run's own says its first line.
    const first = "this task changed boot's own files (src/cli.ts), and as it left them the check failed";
    const said = 'boot: cannot read src/cli.ts\nexpected a version';
    const spoke = await pinnedCheck({ check: { name: 'boot', run: 'true' }, cwd, ref: 'HEAD', from: 'HEAD', paths: ['src/cli.ts'], cut: cutBeside(cwd), asLeft: () => Promise.resolve({ ...left, ...failedBy({ exit: 1, killed: false, stdout: said, stderr: '' }, said, said) }) }, () => Promise.resolve(left));
    expect([failedLine(row), failedLine(spoke)]).toEqual([first, `${first} · expected a version`]);
  });
});
