// Where the vendor CLIs are (T13). Each SDK ships its native CLI in a package per platform beside itself and finds
// it from its own file — which the compiled binary has not got: its modules are on no disk. So the CLIs are found
// here, from the package this copy runs from, the way the SDKs find them; and where no package stands beside
// this copy (the binary alone on a PATH), the developer's own CLI on the PATH is the one there is — the login is
// its anyway (D18: whatever the machine has, nothing installed).
//
// codex is always reached as its binary and never through the SDK's launcher script: the script needs a script
// runtime, and the compiled binary is one only as `BUN_BE_BUN` — a word the launcher would hand to codex and
// codex to every command it ran, so a bun-built tool in the developer's own repo would run as bun.
//
// **One binary lists and runs** (task row 63). A vendor cuts its model list per CLI version, and its server refuses a
// model an older CLI asks for: on 2026-10-04 the SDK's codex 0.149.1 listed four models and the developer's 0.160.0
// eight, and gpt-6.1-sol on 0.149.1 was "400 … not supported when using Codex with a ChatGPT account" while the
// picker offered it off the newer list. So each refresh picks the newer of the two (`pickNewest`), the model list is
// asked of that one, and every spawn after runs it — read off the catalog the refresh kept (`catalog.ts bins`).
//
// **No spawn runs the SDK's by default** (2026-11-16). A spawn with no pick — a home no refresh has written, a CLI no
// pick was made for — was handed the SDK's: 2.1.289 beside an installed 2.1.325, which the vendor answers on its
// newest model with "400 … version 2.1.290 or newer is required". The bench's home had never asked either version of
// the first vendor's CLI. Now such a spawn takes the same rule off the versions each file last said, and where a file
// has not said one it runs yours: the one that updates itself and holds your login (`unpicked`). No process is started
// for a spawn; the refresh asks both and picks. And the file a kept binary was is kept beside it (`catalog.ts stamps`):
// a CLI updates itself where it stands, so the lists are asked again once the kept one, or the other of the two, has
// changed since (`movedBins`), and the binary and its list land together again.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { newer } from '../core/update-check.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { runningFrom } from '../harness/install.js';
import { catalog, CLIS, type Catalog, type Cli } from './catalog.js';
import { stampOf, type StampedFile } from './file-stamp.js';

/** The SDK's target triple per platform and architecture, as codex's launcher spells them. */
const TRIPLES: Readonly<Partial<Record<string, string>>> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'linux-x64': 'x86_64-unknown-linux-musl',
};

const platform = `${process.platform}-${process.arch}`;

/** A package's directory, resolved from the package this copy runs from; null where it is not beside it. */
const packageDir = (name: string, from: string = join(runningFrom(), 'package.json')): string | null => {
  const pkg = attempt(() => createRequire(from).resolve(`${name}/package.json`));
  return pkg.ok ? dirname(pkg.value) : null;
};

/** A file that is there, or null. */
const present = (file: string | null): string | null => (file !== null && existsSync(file) ? file : null);

/** The developer's own `name`: the first on the PATH outside a `node_modules/.bin` — under `npm run` one of
 *  those sits in front and holds the SDK's launcher again, which is how the owner's daemon (`npm run dev`) saw
 *  0.149.1's catalog with 0.154.0 installed. Null when there is none. */
const pathEntries = (name: string, env: NodeJS.ProcessEnv = process.env): string[] =>
  (env['PATH'] ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '' && !dir.endsWith(join('node_modules', '.bin')))
    .map((dir) => join(dir, name));

export const onPath = (name: string): string | null => pathEntries(name).find((file) => existsSync(file)) ?? null;

const executables = async (files: readonly string[]): Promise<readonly string[]> => {
  const executable = await Promise.all(files.map((file) => access(file, constants.X_OK).then(async () => (await stat(file)).isFile()).catch(() => false)));
  return files.filter((_file, i) => executable[i]);
};
/** Every executable `name` on the PATH, in its order. */
export const everyOnPath = (name: string, env: NodeJS.ProcessEnv = process.env): Promise<readonly string[]> => executables(pathEntries(name, env));
/** Chat discovery never blocks the daemon loop, and only offers executable installed CLIs. */
export const onPathAsync = async (name: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> => (await everyOnPath(name, env))[0] ?? null;

/** The file a command `name` typed in `cwd` runs: every entry of the PATH counts, one that is empty or relative from `cwd`. */
export const commandIn = async (cwd: string, name: string, env: Readonly<Record<string, string>>): Promise<string | null> =>
  (await executables((env['PATH'] ?? '').split(delimiter).map((dir) => resolve(cwd, dir, name))))[0] ?? null;

/** Shared by front selection and worker boot; painting reads memory, and explicit retries can find a new install. */
export const cliInstallation = (name = 'codex', lookup = onPathAsync): { readonly binary: () => string | null; readonly ready: (o?: { readonly enabled?: boolean }) => Promise<void> } => {
  let bin: string | null = null;
  let pending: Promise<void> | null = null;
  return {
    binary: () => bin,
    ready: (o) => o?.enabled === false ? Promise.resolve() : pending ??= lookup(name).then((found) => { bin = found; if (found === null) pending = null; }, (cause: unknown) => { pending = null; throw cause; }),
  };
};
export const planInstallation = cliInstallation('claude');

/** The SDK's own codex for this platform, or null where its package is not beside this copy. */
export const shippedCodex = (from?: string): string | null => {
  const triple = TRIPLES[platform];
  const dir = triple === undefined ? null : packageDir(`@openai/codex-${platform}`, from);
  return present(dir === null ? null : join(dir, 'vendor', triple ?? '', 'bin', 'codex'));
};

/** The Agent SDK's own CLI for this platform, or null where its package is not beside this copy. */
const shippedClaude = (): string | null => {
  const dir = packageDir(`@anthropic-ai/claude-agent-sdk-${platform}`);
  return present(dir === null ? null : join(dir, 'claude'));
};

/** The one line for a machine with neither: how to get one. */
export const noCodex = (): string => `codex is not installed beside this copy (${runningFrom()}) or on the PATH — npm i -g @openai/codex, or run briefy from a checkout`;

/** The binary the last refresh picked for this CLI — the one its model list came from — while it is still there; null
 *  before any refresh has. A room runs it too (`claude-room.ts`, `codex-room.ts`), so what it offers is what it runs. */
export const pickedBin = (cli: Cli): string | null => present(catalog().bins?.[cli] ?? null);
const picked = pickedBin;

/** The SDK's own binary for a CLI and the developer's: the two a pick is made between. */
const both = (cli: Cli): { readonly shipped: string | null; readonly own: string | null } => ({ shipped: cli === 'codex' ? shippedCodex() : shippedClaude(), own: onPath(cli) });

const VERSION_MS = 5000;

/** A version as `--version` says it: `2.1.283 (Claude Code)`, `codex-cli 0.157.1` — read from where its digits start,
 *  never again from inside them (row 41). */
export const versionIn = (said: string): string | null => /(?<!\d)\d+\.\d+\.\d+/u.exec(said)?.[0] ?? null;

/** **What each CLI said it was, by the file it runs from** (task row 128): `--version` held a room's open 0.7 s on a node
 *  CLI, every open, and a CLI's file changes when it is updated — its real path, its inode, its size or its time — so an
 *  unchanged file is not asked again. Kept beside the store, so a restarted daemon asks none either. */
const keptShape = z.record(z.string(), z.object({ stamp: z.string(), version: z.string(), name: z.string().optional() }));
type Kept = z.infer<typeof keptShape>;
type Stamped = StampedFile;
/** A program's version, and what it says before it: its name, or nothing. */
type Said = { readonly version: string; readonly name: string };
const saidIn = (text: string): Said | null => {
  const version = versionIn(text);
  return version === null ? null : { version, name: text.slice(0, text.indexOf(version)).trim().toLowerCase() };
};
const keptFile = (): string => join(paths.home, 'cli-versions.json');
let kept: Kept | null = null;

const keptNow = (): Kept => {
  if (kept === null) {
    const read = attempt(() => keptShape.parse(JSON.parse(readFileSync(keptFile(), 'utf8'))));
    kept = read.ok ? read.value : {};
  }
  return kept;
};

/** What this very file said, or null where it was never asked or has changed since. */
const known = (id: Stamped | null): Kept[string] | null => {
  const k = id === null ? undefined : keptNow()[id.at];
  return id !== null && k?.stamp === id.stamp ? k : null;
};
const knownVersion = (id: Stamped | null): string | null => known(id)?.version ?? null;

const keep = (id: Stamped, said: Said): void => {
  kept = { ...keptNow(), [id.at]: { stamp: id.stamp, ...said } };
  void tryCatch(() => writeOwnerOnly(keptFile(), JSON.stringify(kept)));
};

const asked = async (file: string): Promise<Result<Said, string>> => {
  const id = stampOf(file), ran = await tryCatch(() => promisify(execFile)(file, ['--version'], { timeout: VERSION_MS }));
  const said = ran.ok ? (saidIn(ran.value.stdout) ?? saidIn(ran.value.stderr)) : null;
  if (said !== null && id !== null) keep(id, said);
  return said === null ? err(`${file} --version did not say a version: ${ran.ok ? ran.value.stdout.trim() : ran.error.message}`) : ok(said);
};

/** What `file --version` says. Its own output first; a CLI that keeps stdout for its answers when it is not on a
 *  terminal says it on stderr (Pi 0.73.1, `output-guard.js takeOverStdout`). */
export const cliVersion = async (file: string): Promise<Result<string, string>> => {
  const before = knownVersion(stampOf(file));
  if (before !== null) return ok(before);
  const said = await asked(file);
  return said.ok ? ok(said.value.version) : said;
};
/** The same, with the name that it says before its version. */
export const cliSays = async (file: string): Promise<Result<Said, string>> => {
  const before = known(stampOf(file));
  return before?.name === undefined ? asked(file) : ok({ version: before.version, name: before.name });
};

/** A version's major part: what a vendor breaks a protocol on. */
const majorOf = (version: string): string => version.split('.')[0] ?? '';

/** **The newer of the SDK's own CLI and the developer's** (task row 63): the developer's only where it says a newer
 *  version of the same major — the SDK's binary is the one its code was built against, so a tie, a new major its code
 *  has never driven, or a version the developer's would not say, keeps it. `theirs` and `mine` are what each said,
 *  null where it said none. The one rule, read two ways: asked of both files at a refresh (`newerOf`), and off what
 *  each file last said where a spawn cannot wait (`unpicked`). */
const newerBy = (o: { readonly shipped: string; readonly own: string; readonly theirs: string | null; readonly mine: string | null }): string => {
  if (o.mine === null) return o.shipped;
  if (o.theirs === null) return o.own;
  return newer(o.mine, o.theirs) && majorOf(o.mine) === majorOf(o.theirs) ? o.own : o.shipped;
};

/** One of the two alone is the one there is; neither, null. Asked once per refresh (`discover.ts`), off any turn. */
export const newerOf = async (shipped: string | null, own: string | null): Promise<string | null> => {
  if (shipped === null || own === null) return shipped ?? own;
  const [theirs, mine] = await Promise.all([cliVersion(shipped), cliVersion(own)]);
  return newerBy({ shipped, own, theirs: theirs.ok ? theirs.value : null, mine: mine.ok ? mine.value : null });
};

export const pickNewest = (cli: Cli): Promise<string | null> => {
  const { shipped, own } = both(cli);
  return newerOf(shipped, own);
};

/** One of the two as it stands: its file, where that really is, and the version that file last said
 *  (`cli-versions.json`) — null where it has not said one since it last changed. Read with no process started. */
type Standing = { readonly file: string; readonly at: StampedFile | null; readonly version: string | null };
const standing = (file: string): Standing => {
  const at = stampOf(file);
  return { file, at, version: knownVersion(at) };
};

/** The newer of the two by the one rule where both have said their version since they last changed; else null. */
const newerSaid = (shipped: Standing, own: Standing): string | null =>
  shipped.version === null || own.version === null ? null : newerBy({ shipped: shipped.file, own: own.file, theirs: shipped.version, mine: own.version });

/** **The one of the two to run where no refresh has picked** (2026-11-16, this file's head): the newer by the one rule
 *  where both have said their version, and yours where one has not. A version costs a process start, 0.7 s on a node
 *  CLI (task row 128), and a spawn does not wait for one. Yours is the one that updates itself and holds your login:
 *  2.1.325 beside the SDK's frozen 2.1.289 that day, and codex 0.166.0 beside 0.160.0. The refresh asks both, and its
 *  pick is what every spawn after runs. */
const unpicked = (cli: Cli): string | null => {
  const { shipped, own } = both(cli);
  if (shipped === null || own === null) return own ?? shipped;
  return newerSaid(standing(shipped), standing(own)) ?? own;
};

/** A range of versions, oldest and newest, as `--version` says them (`workers/adapter.ts TESTED_ON`). */
export type VersionRange = { readonly oldest: string; readonly newest: string };
const inside = (range: VersionRange, version: string | null): version is string => version !== null && !newer(version, range.newest) && !newer(range.oldest, version);

/** **The installed one inside `range`** (2026-11-17), by what each file last said, so no process is started: the pick
 *  itself where it is inside, else the newest of the others that is, else null — none is known to be inside. */
const insideOf = (cli: Cli, range: VersionRange, pick: string | null): string | null => {
  const { shipped, own } = both(cli);
  const known = [...new Set([pick, own, shipped])].flatMap((file) => {
    const version = file === null ? null : standing(file).version;
    return file !== null && inside(range, version) ? [{ file, version }] : [];
  });
  if (known.some((k) => k.file === pick)) return pick;
  return known.reduce<{ readonly file: string; readonly version: string } | null>((best, k) => (best === null || newer(k.version, best.version) ? k : best), null)?.file ?? null;
};

/** The codex a worker runs on: the one the last refresh picked, else the newer of the SDK's and the developer's own
 *  (`unpicked`), else the line that says how to get one. `within`, where nobody can be asked: an installed one inside
 *  that range first (`insideOf`). The developer's 0.166.0 beside the exec SDK's own 0.160.0 held every unattended Codex
 *  exec task before its first turn (`workers/route-versions.ts`), with an in-range binary on the disk. */
export const codexBinary = (o: { readonly within?: VersionRange } = {}): Result<string, string> => {
  const pick = picked('codex') ?? unpicked('codex');
  const bin = o.within === undefined ? pick : (insideOf('codex', o.within, pick) ?? pick);
  return bin === null ? err(noCodex()) : ok(bin);
};

/** What every `query()` is told to run: the CLI the last refresh picked, else the newer of the SDK's own and the
 *  developer's `claude` (`unpicked`) — the same binary they run, whose login is the plan's. Nothing where there is
 *  none: the SDK then says so itself, as it does on a broken install. */
export const claudeExecutable = (): { readonly pathToClaudeCodeExecutable?: string } => {
  const exe = picked('claude') ?? unpicked('claude');
  return exe === null ? {} : { pathToClaudeCodeExecutable: exe };
};

/** Where the file really is and its stamp are in the line: each update is a line of its own. */
const unsaidLine = (s: Standing): string => `${s.at?.at ?? s.file} has not said its version since it changed (now ${s.at?.stamp ?? 'unread'})`;

/** Why a kept binary that is still the file it was is no longer the pick, or null while it is: it is neither of the two
 *  here (another copy of Briefy kept it); one of the two has changed since it said its version, so the pick between
 *  them is to be made again; or the other is now the newer. */
const passed = (cli: Cli, from: string): string | null => {
  const { shipped, own } = both(cli);
  if (from !== shipped && from !== own) return `${from} is neither the SDK's nor the one on the PATH here`;
  // The one there is: nothing to pick between.
  if (shipped === null || own === null) return null;
  const two = [standing(shipped), standing(own)] as const;
  const unsaid = two.find((s) => s.version === null);
  if (unsaid !== undefined) return unsaidLine(unsaid);
  return newerSaid(...two) === from ? null : `${from === own ? shipped : own} is the newer of the two now`;
};

/** Why the binary kept for one CLI is no longer the one to run, or null while it is: the file is gone, is not the
 *  file it was when it was kept, or has been passed (`passed`). A file's stamp is in its line: a second update is a
 *  second line, so whoever asks once per line asks again. */
const moved = (cli: Cli, from: string, stamp: string | undefined): string | null => {
  const now = stampOf(from)?.stamp;
  if (now === undefined) return `${from}, the binary kept for it, is gone`;
  if (stamp === undefined) return `no record of which ${from} was kept for it`;
  return now === stamp ? passed(cli, from) : `${from} has changed since it was kept (now ${now})`;
};

/** **Why what was kept no longer fits the binary a spawn should run** (2026-11-16), one line per CLI and none where
 *  each kept binary fits. A vendor cuts its list per CLI version, and a CLI updates itself where it stands: the
 *  owner's one path ran 19 versions between 2026-10-12 and 2026-11-13 (2.1.296 to 2.1.325, `cli-versions.json`), and
 *  a list asked of one stood under the next until the lists were asked again. Whoever keeps the lists asks again on
 *  a line here (`harness/discovery.ts`), and the binary and its list land together, as at any refresh. */
export const movedBins = (c: Catalog = catalog()): string[] =>
  CLIS.flatMap((cli) => {
    const from = c.bins?.[cli];
    const why = from === undefined ? null : moved(cli, from, c.stamps?.[cli]);
    return why === null ? [] : [`${cli}: ${why}`];
  });
