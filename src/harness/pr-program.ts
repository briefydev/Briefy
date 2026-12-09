// The program a repo ships, for the terminal film (rows 5 and 7): the command line that runs it, and what builds it
// first. A Node package by its `start` script or its `bin` — built by its `build` script when the bin is not there
// yet; a Rust crate by `cargo run`; a Go module by `go run` on its main package; a Python project by the first
// script its pyproject names, else its `main.py`. Read from the files alone: no toolchain is asked, nothing is run
// here. A compiled language builds before the film (`pr-term.ts`), so the walk shows the program, not its compiler.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';

export type Program = { readonly run: string; readonly build?: string };

const text = (path: string): string | null => {
  if (!existsSync(path)) return null;
  const read = attempt(() => readFileSync(path, 'utf8'));
  return read.ok ? read.value : null;
};

/** A Node package's program: `npm start`, else `node` on its first `bin`, built first when that file is missing. */
export const nodeProgram = (cwd: string, pkg: Record<string, unknown>): Program | null => {
  const bin = pkg['bin'];
  const path = typeof bin === 'string' ? bin : isObject(bin) ? Object.values(bin).find((v): v is string => typeof v === 'string') : undefined;
  if (path === undefined) return null;
  const scripts = isObject(pkg['scripts']) ? pkg['scripts'] : {};
  if (typeof scripts['start'] === 'string') return { run: 'npm start' };
  return existsSync(join(cwd, path)) || typeof scripts['build'] !== 'string' ? { run: `node ${path}` } : { run: `node ${path}`, build: 'npm run build --silent' };
};

/** A Rust crate with a binary: its `src/main.rs`, or a `[[bin]]` it names. */
const rustProgram = (cwd: string): Program | null => {
  const toml = text(join(cwd, 'Cargo.toml'));
  if (toml === null || !/^\[package\]/mu.test(toml)) return null;
  return existsSync(join(cwd, 'src', 'main.rs')) || /^\[\[bin\]\]/mu.test(toml) ? { run: 'cargo run -q --', build: 'cargo build -q' } : null;
};

const MAIN_PACKAGE = /^package main\b/mu;
const isMain = (file: string): boolean => MAIN_PACKAGE.test(text(file) ?? '');

/** A Go module's main package: at its root, else the first under `cmd/`. */
const goProgram = (cwd: string): Program | null => {
  if (!existsSync(join(cwd, 'go.mod'))) return null;
  const build = 'go build ./...';
  if (isMain(join(cwd, 'main.go'))) return { run: 'go run .', build };
  const cmd = join(cwd, 'cmd');
  const names = existsSync(cmd) ? readdirSync(cmd).sort() : [];
  const name = names.find((n) => isMain(join(cmd, n, 'main.go')));
  return name === undefined ? null : { run: `go run ./cmd/${name}`, build };
};

/** The first entry of a pyproject's scripts — `[project.scripts]` or Poetry's — as its module and its function. The
 *  blank lines and comments before it are read once each (row 41): a blank line could be one loop or two, and 26 of
 *  them with no entry after cost 29 ms, doubling every two more. The same entries. */
const SCRIPT = /^\[(?:project|tool\.poetry)\.scripts\][^\S\n]*\n(?:\s*#.*\n)*\s*[\w.-]+\s*=\s*["']([\w.]+):(\w+)["']/mu;

/** A Python project's program: what its console script runs, called the way the script calls it; else `main.py`. */
const pythonProgram = (cwd: string): Program | null => {
  const script = SCRIPT.exec(text(join(cwd, 'pyproject.toml')) ?? '');
  const [module, fn] = [script?.[1], script?.[2]];
  if (module !== undefined && fn !== undefined) return { run: `python3 -c 'import sys; from ${module} import ${fn}; sys.exit(${fn}())'` };
  return existsSync(join(cwd, 'main.py')) ? { run: 'python3 main.py' } : null;
};

/** The program a checkout ships in a language other than Node's, or null. */
export const otherProgram = (cwd: string): Program | null => rustProgram(cwd) ?? goProgram(cwd) ?? pythonProgram(cwd);

/** What each language needs of its world inside the film (row 7). Its tools and the packages it downloaded are the
 *  owner's, read and never written — the jail writes only the film's home — so the film's empty home hides neither
 *  rustup's toolchain, cargo's registry nor Go's modules; what a build writes (Go's cache) goes in that home; and
 *  nothing is downloaded. The checkout's own code comes first: its `.venv` on the PATH and its source on Python's
 *  path, ahead of an editable install that points back at the owner's repo. */
export const toolchainEnv = (o: { readonly real: string; readonly home: string; readonly dir: string; readonly path: string; readonly env?: NodeJS.ProcessEnv }): Record<string, string> => {
  const env = o.env ?? process.env;
  const gopath = (env['GOPATH'] ?? join(o.real, 'go')).split(delimiter)[0] ?? join(o.real, 'go');
  const venv = join(o.dir, '.venv', 'bin');
  const src = join(o.dir, 'src');
  return {
    CARGO_HOME: env['CARGO_HOME'] ?? join(o.real, '.cargo'),
    RUSTUP_HOME: env['RUSTUP_HOME'] ?? join(o.real, '.rustup'),
    CARGO_NET_OFFLINE: 'true',
    GOMODCACHE: env['GOMODCACHE'] ?? join(gopath, 'pkg', 'mod'),
    GOPATH: join(o.home, 'go'),
    GOCACHE: join(o.home, 'go-build'),
    GOTOOLCHAIN: 'local',
    GOPROXY: 'off',
    GOFLAGS: '-mod=mod',
    PATH: existsSync(venv) ? `${venv}${delimiter}${o.path}` : o.path,
    PYTHONPATH: [...(existsSync(src) ? [src] : []), o.dir].join(delimiter),
  };
};
