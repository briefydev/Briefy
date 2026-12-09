// Row 41 (2026-10-01): a Python repo (calc.py, then test_calc.py; no pytest on the machine) went "done" with no
// check run — three manifest names were all detection knew, and a check whose runner is missing can never pass.
// Each ecosystem by its own markers, a command only where it is unambiguous, and only one this machine can run.
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { commitFiles, tempDir } from '../workers/fixture.js';
import { contractHolds, declaredChecks } from './checks.js';
import { detectedIn } from './detect.js';
import { runnable, type Can, type Runner } from './runnable.js';

/** A repo with these files and nothing declared — what a person's own repo is before briefy has said a word. */
const repoOf = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const dir = await tempDir();
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
  await commitFiles(dir, files, 'mine');
  return dir;
};

/** A machine with every runner, pytest under the python that has it. */
const every: Can = (r) => Promise.resolve(r === 'pytest' ? 'python3 -m pytest' : r);
/** A machine with only these runners. */
const only = (...here: readonly Runner[]): Can => (r) => (here.includes(r) ? every(r) : Promise.resolve(null));

const runs = async (files: Readonly<Record<string, string>>, can: Can = every): Promise<readonly string[]> => (await detectedIn(await repoOf(files), 'HEAD', can)).map((c) => c.run);

const PY = 'def add(a, b):\n    return a + b\n';
const TEST_PY = 'from calc import add\n\ndef test_add():\n    assert add(1, 2) == 3\n';
const SCRIPTS = JSON.stringify({ scripts: { test: 'vitest run', build: 'tsc -b && vite build' } });

const BUN_CASE = 'import { expect, test } from "bun:test";\ntest("adds", () => { expect(1 + 1).toBe(2); });\n';
describe('bun, by a test file that imports bun:test', () => {
  it('runs bun test for a fresh project with no package.json, wherever the test file is', async () => {
    expect(await runs({ 'README.md': '', 'src/add.test.ts': BUN_CASE })).toEqual(['bun test']);
    expect(await runs({ 'add.spec.js': "const { test } = require('bun:test');\n" })).toEqual(['bun test']);
  });
  it('names nothing for another runner’s tests, a machine without bun, or a repo whose test script is its own word', async () => {
    expect(await runs({ 'src/add.test.ts': 'import { expect, test } from "vitest";\n' })).toEqual([]);
    expect(await runs({ 'src/add.test.ts': BUN_CASE }, only('npm'))).toEqual([]);
    expect(await runs({ 'package.json': JSON.stringify({ scripts: { test: 'bun test src' } }), 'src/add.test.ts': BUN_CASE })).toEqual(['npm run -s test']);
  });
});

describe('python, by pytest’s own markers', () => {
  it.each([
    ['a test file at the root', { 'calc.py': PY, 'test_calc.py': TEST_PY }],
    ['a *_test.py file', { 'calc.py': PY, 'calc_test.py': TEST_PY }],
    ['conftest.py', { 'conftest.py': '' }],
    ['pytest.ini', { 'pytest.ini': '[pytest]\n' }],
    ['a [tool.pytest.ini_options] table', { 'pyproject.toml': '[tool.pytest.ini_options]\ntestpaths = ["src"]\n' }],
    ['a [pytest] section in tox.ini', { 'tox.ini': '[pytest]\naddopts = -q\n' }],
    ['a [tool:pytest] section in setup.cfg', { 'setup.cfg': '[tool:pytest]\n' }],
    ['a tests folder beside python code', { 'calc.py': PY, 'tests/check_calc.py': TEST_PY }],
    ['a manifest, which pytest has always been run for', { 'requirements.txt': 'requests\n' }],
  ])('%s asks for pytest, run by the python that has it', async (_marker, files) => {
    expect(await runs(files)).toEqual(['python3 -m pytest']);
  });

  it('asks for nothing where there is only code', async () => {
    expect(await runs({ 'calc.py': PY })).toEqual([]);
  });

  it('says the miss when pytest is not here, and names no check that could never pass', async () => {
    const cwd = await repoOf({ 'calc.py': PY, 'test_calc.py': TEST_PY });
    expect(await detectedIn(cwd, 'HEAD', only())).toEqual([]);
    const d = await declaredChecks(cwd, 'HEAD', only());
    expect(d.source).toBe('none');
    expect(d.note).toContain('tests found (test_calc.py), but pytest is not installed — nothing runs them');
  });
});

describe('a package.json, by the manager its lockfile names', () => {
  it.each([
    ['no lockfile', {}, ['npm run -s test', 'npx tsc -b']],
    ['package-lock.json', { 'package-lock.json': '{}' }, ['npm run -s test', 'npx tsc -b']],
    ['pnpm-lock.yaml', { 'pnpm-lock.yaml': '' }, ['pnpm run test', 'pnpm exec tsc -b']],
    ['yarn.lock', { 'yarn.lock': '' }, ['yarn run test', 'yarn tsc -b']],
    ['bun.lock', { 'bun.lock': '' }, ['bun run test', 'bun x tsc -b']],
    ['bun.lockb', { 'bun.lockb': '' }, ['bun run test', 'bun x tsc -b']],
    ['two managers’ lockfiles, which name no one manager', { 'yarn.lock': '', 'pnpm-lock.yaml': '' }, ['npm run -s test', 'npx tsc -b']],
  ])('%s', async (_lock, lock, want) => {
    expect(await runs({ 'package.json': SCRIPTS, ...lock })).toEqual(want);
  });

  it('checks the types where only the build does: its own tsc step, without the bundle (proof run 7)', async () => {
    expect(await runs({ 'package.json': JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', build: 'tsc -b && vite build' } }) })).toEqual(['npm run -s typecheck']);
  });

  it('names each command once, whatever asked for it', async () => {
    expect(await runs({ 'package.json': JSON.stringify({ scripts: { test: 'node t.js', lint: 'x', build: 'y' } }) })).toEqual(['npm run -s test', 'npm run -s lint']);
    expect(await runs({ 'Cargo.toml': '[package]\nname = "x"\n', Makefile: 'check:\n\techo ok\n' })).toEqual(['cargo test', 'make check']);
    expect(await runs({ 'pyproject.toml': '[project]\n', 'requirements.txt': '', 'test_x.py': '' })).toEqual(['python3 -m pytest']);
  });

  it('says the manager it needs when that one is not here', async () => {
    const d = await declaredChecks(await repoOf({ 'package.json': SCRIPTS, 'pnpm-lock.yaml': '' }), 'HEAD', only('npm'));
    expect([d.source, d.checks]).toEqual(['none', []]);
    expect(d.note).toContain('package.json scripts (pnpm-lock.yaml), but pnpm is not installed — nothing runs them');
  });
});

describe('the other ecosystems, where one command is the answer', () => {
  it.each([
    ['go.mod', { 'go.mod': 'module x\n' }, ['go test ./...']],
    ['Cargo.toml', { 'Cargo.toml': '[package]\nname = "x"\n' }, ['cargo test']],
    ['mix.exs', { 'mix.exs': 'defmodule X.MixProject do\nend\n' }, ['mix test']],
    ['Package.swift with a Tests folder', { 'Package.swift': '// swift-tools-version:5.9\n', 'Tests/XTests/XTests.swift': '' }, ['swift test']],
    ['a build.zig with a test step', { 'build.zig': 'const test_step = b.step("test", "Run unit tests");\n' }, ['zig build test']],
    ['a deno.json test task', { 'deno.json': '{ "tasks": { "test": "deno test -A" } }' }, ['deno task test']],
    ['a deno test file', { 'deno.jsonc': '{ // config\n}', 'main_test.ts': '' }, ['deno test']],
    ['one solution', { 'App.sln': '' }, ['dotnet test']],
    ['one project', { 'App.csproj': '<Project/>' }, ['dotnet test']],
    ['pom.xml', { 'pom.xml': '<project/>' }, ['mvn test']],
    ['pom.xml and its wrapper', { 'pom.xml': '<project/>', mvnw: '#!/bin/sh\n' }, ['./mvnw test']],
    ['build.gradle.kts', { 'build.gradle.kts': '' }, ['gradle test']],
    ['build.gradle and its wrapper', { 'build.gradle': '', gradlew: '#!/bin/sh\n' }, ['./gradlew test']],
    ['a Gemfile and specs', { Gemfile: 'source "https://rubygems.org"\n', 'spec/x_spec.rb': '' }, ['bundle exec rspec']],
    ['a Gemfile, a Rakefile and tests', { Gemfile: '', Rakefile: '', 'test/x_test.rb': '' }, ['bundle exec rake test']],
    ['a composer test script', { 'composer.json': JSON.stringify({ scripts: { test: 'phpunit' } }) }, ['composer test']],
    ['a phpunit config', { 'phpunit.xml.dist': '<phpunit/>' }, ['vendor/bin/phpunit']],
    ['a Makefile test target', { Makefile: 'test:\n\tgo test ./...\n' }, ['make test']],
    ['a justfile test recipe', { justfile: 'version := "1"\n\ntest:\n\tcargo test\n' }, ['just test']],
    ['a Taskfile test task', { 'Taskfile.yml': "version: '3'\ntasks:\n  test:\n    cmds:\n      - go test ./...\n" }, ['task test']],
  ])('%s', async (_marker, files, want) => {
    expect(await runs(files)).toEqual(want);
  });

  it.each([
    ['Package.swift without tests', { 'Package.swift': '' }],
    ['a build.zig with no test step', { 'build.zig': 'const exe = b.addExecutable(.{});\n' }],
    ['a deno.json with no tests', { 'deno.json': '{}' }],
    ['two solutions', { 'A.sln': '', 'B.sln': '' }],
    ['maven and gradle both', { 'pom.xml': '<project/>', 'build.gradle': '' }],
    ['a just variable named test', { justfile: 'test := "x"\n' }],
  ])('names nothing for %s: it is not one command', async (_marker, files) => {
    expect(await runs(files)).toEqual([]);
  });

  it('says a wrapper needs java, and a module needs its own tool', async () => {
    const java = await declaredChecks(await repoOf({ 'pom.xml': '<project/>', mvnw: '' }), 'HEAD', only());
    expect(java.note).toContain('Maven tests (mvnw), but java is not installed — nothing runs them');
    const go = await declaredChecks(await repoOf({ 'go.mod': 'module x\n', Makefile: 'test:\n\tgo test\n' }), 'HEAD', only('make'));
    expect([go.source, go.checks.map((c) => c.run)]).toEqual(['detected', ['make test']]);
    expect(go.note).toContain('Go tests (go.mod), but go is not installed — nothing runs them');
  });
});

describe('nothing to run', () => {
  it('is an honest state that holds the contract with a note — no check gates the task', async () => {
    const d = await declaredChecks(await repoOf({ 'README.md': 'hi\n' }), 'HEAD', every);
    expect(d).toEqual({ checks: [], source: 'none', note: 'no checks — nothing here to run, so commit and summary are the gate', unrun: [] });
    expect(contractHolds(d)).toBe(true);
  });
});

describe('what this machine can run', () => {
  it('is asked once per process: a second question gets the first answer', async () => {
    const first = runnable('make');
    expect(runnable('make')).toBe(first);
    expect(await first).toBe('make');
  });
});
