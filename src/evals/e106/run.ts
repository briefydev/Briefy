// E106 — briefy as one compiled binary (T13). `scripts/binary.sh` builds it here, with bun, and the binary is
// then driven as a person would: `--version` says the manifest's version with no manifest beside it; `--version` and
// `--help` answer in under 50 ms warm (T13 named 0.4 s; task row 128 reads the word before any verb's code, and a Go
// binary's `--version` takes 13 ms); `doctor` names the
// runtime that ran; a word it has not got exits 2. It starts the daemon — its own `daemon` verb, the one line
// `pid.ts` tells from a stranger's — in a home of its own, answers on the socket, writes the extension it carries
// under that home (a binary install has no checkout to build one in), stops it; it runs a site
// module's child as `site-eval`. An install runs its platform's binary through the launcher, as npm lays the two
// packages out (task row 16: bun only), and a checkout runs its sources on bun. `scripts/install.sh` reads a release
// folder's signed `latest.json` (a `file://` one here, signed by a key of the eval's own), fetches the binary for this
// platform, checks the signed checksum, keeps it under `versions/<v>` with a link on a PATH, and runs the doctor —
// and a wrong checksum or another key's signature installs nothing. And nothing in `src/` reaches for bun's own
// API. The binary stands alone (T13-r): it holds no runtime `require` of a build-machine path, and it answers
// `--version` with the repo's `node_modules` unreadable — under seatbelt on macOS, under bubblewrap on Linux, the
// two jails this machine's workers get.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { releaseKey, releaseOf, sha256Of } from '../../harness/release-fixture.js';
import { daemonLine } from '../../pid.js';
import { tempDir } from '../../workers/fixture.js';
import { caseGroup, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';

const CASE_COUNT = 7;
const ANSWER_WITHIN_MS = 50;
const WARM_RUNS = 3;
const USAGE = 2;
const STEP_MS = 100;
const START_WITHIN_MS = 30_000;
const STOP_WITHIN_MS = 5000;
const ROOT = join(import.meta.dirname, '..', '..', '..');
const MODULES = join(ROOT, 'node_modules');
/** The read the bundler leaves in playwright-core's one CommonJS scope: `__dirname` written as the build path, then a
 *  `require` of a JSON beside it at run time — the pattern `scripts/binary.mjs` inlines (T13-r). */
const BUILD_PATH_READ = /__require\(import_path\d*\.default\.join\(packageRoot, "[^"]+\.json"\)\)/u;

type Ran = { readonly code: number; readonly out: string; readonly err: string; readonly ms: number };

/** A command run to its end: what it said on each stream, its code, and how long it took. */
const ran = (file: string, args: readonly string[], o: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {}): Ran => {
  const t0 = performance.now();
  const r = spawnSync(file, [...args], { cwd: o.cwd ?? ROOT, env: o.env ?? process.env, encoding: 'utf8', timeout: START_WITHIN_MS });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr, ms: performance.now() - t0 };
};

const version = (): string => {
  const manifest: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  return typeof manifest === 'object' && manifest !== null && 'version' in manifest && typeof manifest.version === 'string' ? manifest.version : '?';
};

/** The binary, built once for every case; where bun is not on the PATH the build says so and every case fails. */
const built = async (): Promise<string> => {
  const out = join(await tempDir(), 'briefy');
  const r = ran('scripts/binary.sh', [out]);
  if (r.code !== 0) write(`  binary.sh: ${r.err.trim()}`);
  return out;
};

/** A home and a repo of the case's own, so the daemon it starts is nobody else's. */
const homeAndRepo = async (): Promise<{ readonly env: NodeJS.ProcessEnv; readonly home: string; readonly repo: string }> => {
  const home = join(await tempDir(), 'home');
  const repo = join(await tempDir(), 'repo');
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=e@x', '-c', 'user.name=e', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  return { env: { ...process.env, BRIEFY_HOME: home }, home, repo };
};

/** The binary run where the repo's `node_modules` cannot be read: seatbelt's deny on macOS, an empty tmpfs over it
 *  under bubblewrap on Linux — so a path the bundler wrote into it is a path that is not there. */
const withoutModules = (binary: string, args: readonly string[]): Ran =>
  process.platform === 'darwin'
    ? ran('/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)(deny file-read* (subpath "${MODULES}"))`, binary, ...args])
    : ran('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', MODULES, '--', binary, ...args]);

const warmest = (binary: string, args: readonly string[]): number => {
  ran(binary, args);
  return Math.min(...Array.from({ length: WARM_RUNS }, () => ran(binary, args).ms));
};

const binaryCase = (binary: string) => async (): Promise<Checks & { readonly ok: boolean }> => {
  if (!existsSync(binary)) return held([['the binary is built (bun on the PATH)', false]]);
  const v = ran(binary, ['--version']);
  const versionMs = warmest(binary, ['--version']);
  const help = warmest(binary, ['--help']);
  const { env, repo } = await homeAndRepo();
  const doctor = ran(binary, ['doctor'], { env, cwd: repo });
  const row = doctor.out.split('\n').find((l) => l.includes(' briefy ')) ?? '';
  const stray = ran(binary, ['nonsense']);
  const alone = withoutModules(binary, ['--version']);
  const buildPathRead = BUILD_PATH_READ.test(readFileSync(binary, 'latin1'));
  return held([
    [`--version says the manifest's version with no manifest beside it: ${v.out.trim()}`, v.code === 0 && v.out.trim() === version()],
    [`holds no runtime require of a build-machine path`, !buildPathRead],
    [`answers --version with node_modules unreadable: ${(alone.out + alone.err).trim().split('\n')[0] ?? ''}`, alone.code === 0 && alone.out.trim() === version()],
    [`--version answers in ${String(Math.round(versionMs))} ms warm, under ${String(ANSWER_WITHIN_MS)}`, versionMs < ANSWER_WITHIN_MS],
    [`--help answers in ${String(Math.round(help))} ms warm, under ${String(ANSWER_WITHIN_MS)}`, help < ANSWER_WITHIN_MS],
    [`doctor names the runtime that ran: ${row.trim()}`, row.includes('compiled on bun') && row.includes(binary)],
    [`a word it has not got exits ${String(USAGE)}: ${stray.err.split('\n')[0] ?? ''}`, stray.code === USAGE && stray.err.startsWith('no such command: nonsense')],
  ]);
};

/** Until the socket answers a `doctor`, or the time is up. */
const started = async (binary: string, env: NodeJS.ProcessEnv, repo: string): Promise<number> => {
  const t0 = performance.now();
  while (performance.now() - t0 < START_WITHIN_MS) {
    if (ran(binary, ['doctor'], { env, cwd: repo }).out.includes('answering on')) return performance.now() - t0;
    await new Promise((r) => setTimeout(r, STEP_MS));
  }
  return -1;
};

/** Whether the process has left the table within the time: `stop` answers as the daemon is going, not gone. */
const goneWithin = async (pid: string, ms: number): Promise<boolean> => {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (ran('ps', ['-o', 'command=', '-p', pid]).out.trim() === '') return true;
    await new Promise((r) => setTimeout(r, STEP_MS));
  }
  return false;
};

const daemonCase = (binary: string) => async (): Promise<Checks & { readonly ok: boolean }> => {
  if (!existsSync(binary)) return held([['the binary is built (bun on the PATH)', false]]);
  const { env, home, repo } = await homeAndRepo();
  const restart = ran(binary, ['restart'], { env, cwd: repo });
  const up = await started(binary, env, repo);
  const pid = existsSync(join(home, 'daemon.pid')) ? readFileSync(join(home, 'daemon.pid'), 'utf8').trim() : '';
  const line = pid === '' ? '' : ran('ps', ['-o', 'command=', '-p', pid]).out.trim();
  const stop = ran(binary, ['stop'], { env, cwd: repo });
  const gone = pid !== '' && (await goneWithin(pid, STOP_WITHIN_MS));
  return held([
    [`restart starts the daemon in ${String(Math.round(up))} ms: ${restart.out.trim().split('\n').at(-1) ?? ''}`, restart.code === 0 && up >= 0],
    [`the daemon is the binary's own verb, told from a stranger: ${line}`, line.endsWith('/briefy daemon') && daemonLine(line)],
    [`the extension it carries is written under its home, where it is loaded from`, ['dist', 'dist-firefox'].every((b) => existsSync(join(home, 'extension', b, 'manifest.json')))],
    ...siteEval(binary, env, home),
    [`stop stops it and the pid is gone: ${stop.out.trim()}`, stop.code === 0 && gone],
  ]);
};

/** A site module's child, run as the binary's own verb: the module's test, its goal, and a line with nothing on it. */
const siteEval = (binary: string, env: NodeJS.ProcessEnv, home: string): readonly (readonly [string, boolean])[] => {
  mkdirSync(join(home, 'sites'), { recursive: true });
  const module = join(home, 'sites', 'm.ts');
  writeFileSync(module, 'export const test = (c: { goal: string }): boolean => c.goal === "login";\nexport const goals = { login: (): unknown[] => [{ act: "click", ref: "e1" }] };\n');
  const test = ran(binary, ['site-eval', module, 'test', '{"goal":"login","tree":""}'], { env });
  const goal = ran(binary, ['site-eval', module, 'goal', '{"goal":"login","tree":""}'], { env });
  const bare = ran(binary, ['site-eval'], { env });
  return [
    [`site-eval answers a module's test: ${test.out}`, test.code === 0 && test.out === 'true'],
    [`site-eval answers a module's goal: ${goal.out}`, goal.code === 0 && goal.out === '[{"act":"click","ref":"e1"}]'],
    [`site-eval with nothing to run exits ${String(USAGE)}: ${bare.err.trim()}`, bare.code === USAGE],
  ];
};

/** The npm scope of both packages (task row 77): the command `@briefydev/briefy`, and each `@briefydev/<os>-<arch>`. */
const SCOPE = '@briefydev';

/** What `npm install -g @briefydev/briefy` leaves on this machine (task row 16): the command's package and this
 *  platform's — made by `scripts/packages.mjs`, as the release makes them — side by side under one `node_modules`. */
const installed = async (binary: string): Promise<{ readonly launcher: string; readonly platform: string }> => {
  const out = await tempDir();
  const platform = `${process.platform}-${process.arch}`;
  execFileSync('node', [join(ROOT, 'scripts', 'packages.mjs'), join(out, 'npm'), `${binary}:${platform}`]);
  const modules = join(out, 'prefix', 'lib', 'node_modules');
  cpSync(join(out, 'npm', 'briefy'), join(modules, SCOPE, 'briefy'), { recursive: true });
  cpSync(join(out, 'npm', SCOPE, platform), join(modules, SCOPE, platform), { recursive: true });
  return { launcher: join(modules, SCOPE, 'briefy', 'bin', 'briefy.js'), platform: join(modules, SCOPE, platform) };
};

/** The launcher as npm's shim runs it — on node, which only starts it: an install runs its platform's binary, one
 *  without it says which package it lacks, and a checkout runs its sources on bun. */
const launcherCase = (binary: string) => async (): Promise<Checks & { readonly ok: boolean }> => {
  if (!existsSync(binary)) return held([['the binary is built (bun on the PATH)', false]]);
  const install = await installed(binary);
  const { env } = await homeAndRepo();
  const row = (r: Ran): string => r.out.split('\n').find((l) => l.includes(' briefy ')) ?? '';
  const through = ran('node', [install.launcher, 'doctor'], { env });
  const stray = ran('node', [install.launcher, 'nonsense'], { env });
  const sources = ran('node', [join(ROOT, 'bin', 'briefy.js'), 'doctor'], { env, cwd: ROOT });
  rmSync(install.platform, { recursive: true });
  const bare = ran('node', [install.launcher, '--version'], { env });
  return held([
    [`an install runs its platform's binary: ${row(through).trim()}`, row(through).includes('compiled on bun') && row(through).includes(install.platform)],
    [`the binary's exit code is the launcher's: ${String(stray.code)}`, stray.code === USAGE],
    [`an install without its platform's package says which: ${bare.err.trim().split('\n')[0] ?? ''}`, bare.code === 1 && bare.err.includes(`${SCOPE}/${process.platform}-${process.arch}`)],
    [`a checkout runs its sources on bun: ${row(sources).trim()}`, row(sources).includes(' bun ') && !row(sources).includes('compiled')],
  ]);
};

/** The same file on the disk: the install step's hard link. */
const sameFile = (a: string, b: string): boolean => existsSync(a) && existsSync(b) && statSync(a).ino === statSync(b).ino;

/** npm's own step once the packages are in (`bin/install.js`, task row 128): the binary takes the launcher's place,
 *  so the shell starts it with no node in between. Under a package manager whose `bin` runs node on the file (pnpm,
 *  Yarn) the launcher stays, as it does where npm left the platform's package out — and the install goes on. */
const swapCase = (binary: string) => async (): Promise<Checks & { readonly ok: boolean }> => {
  if (!existsSync(binary)) return held([['the binary is built (bun on the PATH)', false]]);
  const step = (launcher: string, agent: string): Ran => ran('node', [join(launcher, '..', 'install.js')], { env: { ...process.env, npm_config_user_agent: `${agent} node/${process.version} ${process.platform} ${process.arch}` } });
  const npm = await installed(binary);
  const swapped = step(npm.launcher, 'npm/11.16.0');
  const direct = ran(npm.launcher, ['--version']);
  const pnpm = await installed(binary);
  step(pnpm.launcher, 'pnpm/10.34.6 npm/?');
  const lone = await installed(binary);
  rmSync(lone.platform, { recursive: true });
  const without = step(lone.launcher, 'npm/11.16.0');
  const platformBinary = join(npm.platform, 'bin', 'briefy');
  return held([
    [`npm's install step puts the binary in the launcher's place: ${swapped.err.trim() || 'linked'}`, swapped.code === 0 && sameFile(npm.launcher, platformBinary)],
    [`the shell starts it with no node in between: ${direct.out.trim()}`, direct.code === 0 && direct.out.trim() === version()],
    [`under pnpm, whose bin runs node on the file, the launcher stays`, !sameFile(pnpm.launcher, join(pnpm.platform, 'bin', 'briefy')) && readFileSync(pnpm.launcher, 'utf8').startsWith('#!/usr/bin/env node')],
    [`with no platform package the launcher stays and the install goes on: exit ${String(without.code)}`, without.code === 0 && readFileSync(lone.launcher, 'utf8').startsWith('#!/usr/bin/env node')],
  ]);
};

/** An install's folders of its own: where `scripts/install.sh` keeps versions, and the link it puts on a PATH. */
const placesFor = async (): Promise<{ readonly data: string; readonly bin: string }> => {
  const dir = await tempDir();
  return { data: join(dir, 'data'), bin: join(dir, 'bin') };
};

/** The one line, run against a release folder with its key, into folders of its own. */
const install = async (release: string, key: string, env: NodeJS.ProcessEnv, path?: string): Promise<Ran & { readonly bin: string; readonly data: string }> => {
  const at = await placesFor();
  const r = ran('sh', ['scripts/install.sh'], { env: { ...env, BRIEFY_RELEASE: release, BRIEFY_RELEASE_KEY: key, BRIEFY_DATA_DIR: at.data, BRIEFY_BIN_DIR: at.bin, ...(path === undefined ? {} : { PATH: path }) } });
  return { ...r, ...at };
};

/** The release's signed `latest.json` read and checked (2026-10-13), the binary checked against it, kept under
 *  `versions/<v>` with the PATH's `briefy` a link to it; a release another key signed, or a binary whose checksum is
 *  not the signed one, installs nothing. */
const installCase = (binary: string) => async (): Promise<Checks & { readonly ok: boolean }> => {
  if (!existsSync(binary)) return held([['the binary is built (bun on the PATH)', false]]);
  const key = await releaseKey();
  const good = await releaseOf({ version: version(), binary, key });
  const badSum = await releaseOf({ version: version(), binary, key, sha256: '0'.repeat(sha256Of(binary).length) });
  const otherKey = await releaseOf({ version: version(), binary, key: await releaseKey() });
  const { env } = await homeAndRepo();
  const r = await install(good.url, key.pub, env, `/usr/bin:/bin:${process.env['PATH'] ?? ''}`);
  const link = join(r.bin, 'briefy');
  const kept = join(r.data, 'versions', version(), 'briefy');
  const answers = existsSync(link) ? ran(link, ['--version']).out.trim() : 'not there';
  const refused = async (release: string, words: string): Promise<boolean> => {
    const no = await install(release, key.pub, env);
    return no.code === 1 && no.err.includes(words) && no.err.includes('nothing installed') && !existsSync(join(no.bin, 'briefy'));
  };
  return held([
    [`installed, checked, on the PATH given: ${r.out.split('\n').find((l) => l.startsWith('installed')) ?? r.err.trim()}`, r.code === 0 && r.out.includes(`installed ${link} — briefy ${version()}`)],
    [`kept as versions/${version()}, the PATH's briefy a link to it`, existsSync(kept) && lstatSync(link).isSymbolicLink() && readlinkSync(link) === kept],
    [`the installed binary answers: ${answers}`, answers === version()],
    [`says how to reach it when the directory is not on the PATH`, r.out.includes(`${r.bin} is not on your PATH yet`)],
    [`ran the doctor once`, r.out.includes(' briefy ')],
    ['a checksum that is not the signed one installs nothing', await refused(badSum.url, 'does not match the signed one')],
    ['a release another key signed installs nothing', await refused(otherKey.url, "not signed by Briefy's release key")],
  ]);
};

/** The embedded holder driven through the same crash and containment proof as the source build. */
const keeperCase = (binary: string) => (): Checks & { readonly ok: boolean } => {
  const proof = ran('bun', ['--bun', 'node_modules/vitest/vitest.mjs', 'run', 'src/workers/keeper.test.ts'], { env: { ...process.env, BRIEFY_KEEPER_BINARY: binary } });
  if (proof.code !== 0) write(proof.out + proof.err);
  return held([['the embedded holder keeps terminals and masked logins, refuses offline calls and jailed socket access, and reattaches without a second CLI', proof.code === 0]]);
};

/** The one file let through, as `memory/db.ts` is for SQLite (task row 128): Bun's own pseudo-terminal, where node has none. */
const BUN_PTY = join(ROOT, 'src', 'workers', 'pty.ts');

/** Every source file but this one — whose lines below spell both — read for the two spellings of bun's own API. */
const noBunApi = (): Checks & { readonly ok: boolean } => {
  const files = readdirSync(join(ROOT, 'src'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith('.ts')).map((f) => join(f.parentPath, f.name)).filter((f) => f !== import.meta.filename);
  const imports = files.filter((f) => /from ['"]bun['"]/u.test(readFileSync(f, 'utf8')));
  const globals = files.filter((f) => /\bBun\./u.test(readFileSync(f, 'utf8')));
  return held([
    [`no file imports from 'bun' (${String(files.length)} read): ${imports.join(' ')}`, imports.length === 0],
    [`no file but workers/pty.ts reaches for Bun.*: ${globals.join(' ')}`, globals.every((f) => f === BUN_PTY)],
  ]);
};

await runEval<Checks>({
  id: 'e106',
  casesPath: 'src/evals/sets/e106.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: `gate: the binary says its version and answers --version and --help under ${String(ANSWER_WITHIN_MS)} ms warm, starts and stops the daemon as its own verb, runs a site module's child · an install runs it through the launcher, npm's install step puts the binary in the launcher's place (never under pnpm or Yarn), and a checkout runs its sources on bun · install.sh checks the signed latest.json and the binary's checksum, keeps it under versions/<v> with a link on the PATH, and refuses a wrong checksum or another key's signature · nothing in src reaches for bun's API but the pty · the binary stands alone: no build-machine path read, --version with node_modules unreadable`,
  run: async () => {
    const binary = await built();
    return [await caseGroup('e106', 'binary', [
      ['e106-binary', binaryCase(binary)],
      ['e106-daemon', daemonCase(binary)],
      ['e106-launcher', launcherCase(binary)],
      ['e106-swap', swapCase(binary)],
      ['e106-install', installCase(binary)],
      ['e106-no-bun-api', noBunApi],
      ['e106-keeper', keeperCase(binary)],
    ])];
  },
});
