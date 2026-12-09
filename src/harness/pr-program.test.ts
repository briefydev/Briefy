// Row 7: the program a repo ships in any of the languages the film knows — found from its files, built before the
// film in the film's own jail and world, then run there — on the real toolchains where this machine has them.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { attempt } from '../core/result.js';
import { openTerminal } from '../terminal/hands.js';
import { appOf } from './pr-app.js';
import { toolchainEnv } from './pr-program.js';
import { built, filmShell } from './pr-term.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';

const BUILD_MS = 180_000;

const repoOf = (files: Readonly<Record<string, string>>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-program-'));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
};

const RUST = { 'Cargo.toml': '[package]\nname = "greet"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n', 'src/main.rs': 'fn main() {\n    let who = std::env::args().nth(1).unwrap_or("world".into());\n    println!("Hello, {who}!");\n}\n' };
const GO = { 'go.mod': 'module example.com/greet\n\ngo 1.19\n', 'main.go': 'package main\n\nimport (\n\t"fmt"\n\t"os"\n)\n\nfunc main() {\n\twho := "world"\n\tif len(os.Args) > 1 {\n\t\twho = os.Args[1]\n\t}\n\tfmt.Printf("Hello, %s!\\n", who)\n}\n' };
const PYTHON = { 'pyproject.toml': '[project]\nname = "greet"\nversion = "0.1.0"\n\n[project.scripts]\ngreet = "greet.cli:main"\n', 'src/greet/__init__.py': '', 'src/greet/cli.py': 'import sys\n\n\ndef main():\n    print("Hello, " + (sys.argv[1] if len(sys.argv) > 1 else "world") + "!")\n' };

describe('which program a repo ships', () => {
  it('a Rust crate, a Go module (at its root or under cmd/), a Python project (its script, Poetry’s, or main.py)', () => {
    expect(appOf(repoOf(RUST))).toEqual({ kind: 'terminal', run: 'cargo run -q --', build: 'cargo build -q' });
    expect(appOf(repoOf(GO))).toEqual({ kind: 'terminal', run: 'go run .', build: 'go build ./...' });
    expect(appOf(repoOf({ 'go.mod': 'module x\n', 'cmd/zeta/main.go': 'package main\n', 'cmd/alpha/main.go': 'package main\n', 'lib.go': 'package x\n' }))?.run).toBe('go run ./cmd/alpha');
    expect(appOf(repoOf(PYTHON))?.run).toBe("python3 -c 'import sys; from greet.cli import main; sys.exit(main())'");
    expect(appOf(repoOf({ 'pyproject.toml': '[tool.poetry.scripts]\n# the CLI\ntool = "pkg.app:run"\n' }))?.run).toBe("python3 -c 'import sys; from pkg.app import run; sys.exit(run())'");
    expect(appOf(repoOf({ 'main.py': 'print(1)\n' }))?.run).toBe('python3 main.py');
  });

  it('a library in any of them is no program, and a declared terminal carries its build', () => {
    expect(appOf(repoOf({ 'Cargo.toml': '[package]\nname = "lib"\n', 'src/lib.rs': '' }))).toBeNull();
    expect(appOf(repoOf({ 'go.mod': 'module x\n', 'lib.go': 'package x\n' }))).toBeNull();
    expect(appOf(repoOf({ 'pyproject.toml': '[project]\nname = "lib"\n' }))).toBeNull();
    expect(appOf(repoOf({ '.briefy.json': JSON.stringify({ checks: [], app: { terminal: 'zig-out/bin/app', build: 'zig build' } }) }))).toEqual({ kind: 'terminal', run: 'zig-out/bin/app', build: 'zig build' });
  });

  it('a Node bin not built yet is built by its build script first; `npm start` builds itself', () => {
    const pkg = (o: object): string => JSON.stringify({ bin: { greet: 'dist/cli.js' }, ...o });
    expect(appOf(repoOf({ 'package.json': pkg({ scripts: { build: 'tsc' } }) }))).toEqual({ kind: 'terminal', run: 'node dist/cli.js', build: 'npm run build --silent' });
    expect(appOf(repoOf({ 'package.json': pkg({ scripts: { build: 'tsc' } }), 'dist/cli.js': '' }))).toEqual({ kind: 'terminal', run: 'node dist/cli.js' });
    expect(appOf(repoOf({ 'package.json': pkg({ scripts: { start: 'tsx src/cli.ts', build: 'tsc' } }) }))).toEqual({ kind: 'terminal', run: 'npm start' });
  });
});

describe('the film’s world for each language', () => {
  it('the owner’s toolchains read where they live, builds written in the film’s home, nothing downloaded, the checkout’s code first', () => {
    const dir = repoOf({ '.venv/bin/python3': '', 'src/x.py': '' });
    const env = toolchainEnv({ real: '/Users/o', home: '/film', dir, path: '/usr/bin', env: {} });
    expect(env).toMatchObject({ CARGO_HOME: '/Users/o/.cargo', RUSTUP_HOME: '/Users/o/.rustup', CARGO_NET_OFFLINE: 'true', GOMODCACHE: '/Users/o/go/pkg/mod', GOCACHE: '/film/go-build', GOPROXY: 'off', GOTOOLCHAIN: 'local' });
    expect(env['PATH']).toBe(`${dir}/.venv/bin:/usr/bin`);
    expect(env['PYTHONPATH']).toBe(`${dir}/src:${dir}`);
    expect(toolchainEnv({ real: '/Users/o', home: '/film', dir, path: '', env: { CARGO_HOME: '/opt/cargo', GOPATH: '/g1:/g2' } })).toMatchObject({ CARGO_HOME: '/opt/cargo', GOMODCACHE: '/g1/pkg/mod' });
  });
});

const has = (tool: string): boolean => attempt(() => execFileSync(tool, ['--version'], { stdio: 'ignore' })).ok || attempt(() => execFileSync(tool, ['version'], { stdio: 'ignore' })).ok;

/** The repo's program built in the film's jail, then typed at its prompt with a name: what it prints. */
const ranInFilm = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const dir = repoOf(files);
  const app = appOf(dir);
  if (app?.kind !== 'terminal') throw new Error('no program');
  const shell = await filmShell(dir);
  if (!shell.ok) throw new Error(shell.error);
  try {
    if (app.build !== undefined) {
      const made = await built(shell.value, dir, app.build);
      if (!made.ok) return made.error;
    }
    const hands = await openTerminal({ cwd: dir, env: shell.value.env, jail: shell.value.jail, where: app.run, late: AbortSignal.timeout(BUILD_MS) });
    if (!hands.ok) return hands.error;
    await hands.value.run([{ step: 'type', text: `${app.run} Ada` }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'text', value: 'Hello, Ada!', timeoutMs: 10_000 }]);
    const look = await hands.value.look();
    hands.value.close();
    return look.ok ? look.value.text : look.error;
  } finally {
    await shell.value.drop();
  }
};

describe('built and run in the film’s jail, on this machine’s toolchains', () => {
  it.skipIf(insideJail() || !has('cargo'))('Rust: cargo builds offline from the owner’s toolchain, then the crate greets', async () => {
    expect(await ranInFilm(RUST)).toContain('Hello, Ada!');
  }, BUILD_MS);

  it.skipIf(insideJail() || !has('go'))('Go: built with the owner’s modules, its cache in the film’s home, then it greets', async () => {
    expect(await ranInFilm(GO)).toContain('Hello, Ada!');
  }, BUILD_MS);

  it.skipIf(insideJail() || !has('python3'))('Python: the checkout’s own source, run the way its console script runs it', async () => {
    expect(await ranInFilm(PYTHON)).toContain('Hello, Ada!');
  }, BUILD_MS);

  onHost('a build that fails says so, in its own last words', async () => {
    const dir = repoOf({});
    const shell = await filmShell(dir);
    if (!shell.ok) throw new Error(shell.error);
    const made = await built(shell.value, dir, 'echo nothing to link >&2; exit 2');
    await shell.value.drop();
    expect(made.ok ? '' : made.error).toBe('the build failed (echo nothing to link >&2; exit 2): nothing to link');
  });
});
