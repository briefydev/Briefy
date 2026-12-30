// `briefy doctor`'s footprint: what Briefy holds now, so a person sees it without `ps`. The table is a seam: the jail
// refuses `ps`.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { briefLines, configCheck, daemonCheck, doctorLines, footprintCheck, installCheck, loginsCheck, ownWorkCheck, prCheck, repositoryChecks, storeCheck, worktreesCheck } from './doctor.js';
import { variablesCheck } from '../workers/variables-check.js';
import { HOST } from '../core/budgets.js';
import { socketTooLong } from '../core/paths.js';
import { refusedPlace, STARTS_HERE } from '../core/refuse-init.js';
import { CHAT_UNCHOSEN, CHAT_WAYS, NO_INSTALLED_CHAT } from '../providers/logins.js';
import { homedir } from 'node:os';
import { err, ok, type Result } from '../core/result.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import * as config from '../core/config.js';
import * as auth from '../providers/auth.js';
import { nativeSignIn } from '../providers/native-chat.js';
import { gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import type { Gh } from './gh.js';
import type { Held } from '../workers/owned.js';
import * as fs from 'node:fs';
import * as stores from '../memory/store.js';
import * as loginHomes from '../providers/login-homes.js';
import * as sessions from '../providers/native-session.js';
import * as repo from '../core/repo.js';
import { paths } from '../core/paths.js';
import { keepPlan } from '../providers/chatgpt-plan.js';
import { execFileReply, planRecord } from '../providers/openai-fixture.js';
import { quoted } from '../core/shell.js';
import * as routeTable from './roles.js';
import * as bins from '../providers/cli-bins.js';
import * as processes from 'node:child_process';
import * as environment from '../workers/worker-git.js';
import * as pids from '../pid.js';
import { openStore, SCHEMA_VERSION } from '../memory/store.js';

vi.mock('node:child_process', { spy: true });

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

const row = (pid: number, ppid: number, kb: number): Held => ({ pid, ppid, kb, start: 1_792_000_000, mark: null, name: `bun p${String(pid)}` });
const TABLE = [row(4100, 1, 2048), row(4101, 4100, 1024), row(4200, 1, 4096)];

afterEach(() => { vi.restoreAllMocks(); vi.mocked(fs.existsSync).mockReset(); vi.unstubAllEnvs(); });

it('refuses a signed-out native worker even when a sealed ChatGPT plan exists', async () => {
  const home = fs.realpathSync(await tempDir());
  const opened = stores.openStore(':memory:');
  if (!opened.ok) throw opened.error;
  try {
    keepPlan(opened.value, planRecord());
    const exists = (await vi.importActual<typeof import('node:fs')>('node:fs')).existsSync;
    vi.spyOn(fs, 'existsSync').mockImplementation((file) => file === paths.db || exists(file));
    vi.spyOn(stores, 'openStore').mockReturnValue(opened);
    vi.spyOn(opened.value, 'close').mockImplementation(() => undefined);
    vi.spyOn(repo, 'repoRoot').mockResolvedValue(ok('/synthetic-repo'));
    const saved = { ...DEFAULT_CONFIG, front: 'codex-thread:gpt-5.6-luna', roles: { '/synthetic-repo': { worker: 'codex-native' } }, nativeCodex: { ...DEFAULT_CONFIG.nativeCodex, enabled: true } };
    const readConfig = vi.spyOn(config, 'readConfig').mockResolvedValue(saved);
    const profileOf = loginHomes.briefyCodexProfile;
    vi.spyOn(loginHomes, 'briefyCodexProfile').mockImplementation((options) => profileOf({ ...options, home, env: {} }));
    const signIn = await nativeSignIn({ create: false });
    if (!signIn.ok) throw new Error(signIn.error);
    const profile = join(home, loginHomes.NATIVE_PROFILES, 'codex', 'briefy');
    vi.spyOn(auth, 'detectAuth').mockResolvedValue({ ...auth.NOTHING_SIGNED_IN, codexLogin: true, nativeCodex: signIn });
    const session = vi.spyOn(sessions, 'nativeSession').mockResolvedValue(err('diagnostics must not start an owner'));
    vi.spyOn(bins, 'onPath').mockReturnValue('/not-run');
    // No coding CLI is installed on this machine, whatever the one running the test has on its PATH: the other roles
    // stay on the sealed plan, so only the native worker's own login decides the row.
    vi.spyOn(bins.planInstallation, 'binary').mockReturnValue(null);
    let signedIn = false;
    const probe = vi.spyOn(processes, 'execFile').mockImplementation(execFileReply(() => ({ code: signedIn ? 0 : 1, stderr: signedIn ? 'Logged in using ChatGPT' : 'Not logged in' })));
    const check = await loginsCheck();
    expect(await readdir(home)).toEqual([]);
    expect(session).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    const said = doctorLines([check]).join('\n');
    expect(check.ok).toBe(false);
    expect(said).toContain('✗ models');
    expect(said).toContain('worker: codex-native');
    expect(said).toContain(profile);
    expect(said).toContain('signed out');
    expect(said).toContain('open /codex-login to prepare it');
    expect(said).toContain([signIn.value.command, ...signIn.value.args].map(quoted).join(' '));
    await loginHomes.briefyCodexProfile();
    expect((await loginsCheck()).ok).toBe(false);
    signedIn = true;
    const ready = await loginsCheck();
    expect(ready.ok).toBe(true);
    expect(doctorLines([ready]).join('\n')).toContain('signed in to ChatGPT');
    expect(probe).toHaveBeenLastCalledWith('/not-run', ['login', 'status', '-c', 'cli_auth_credentials_store="file"'], expect.objectContaining({ cwd: profile }), expect.any(Function));
    expect(await readdir(profile)).toEqual([]);
    expect(session).not.toHaveBeenCalled();
    readConfig.mockResolvedValue({ ...saved, roles: {} });
    probe.mockClear();
    expect((await loginsCheck()).ok).toBe(true);
    expect(probe).not.toHaveBeenCalled();
    // A per-repo pin must check the same login even without a per-role choice.
    readConfig.mockResolvedValue({ ...saved, roles: {}, pins: { '/synthetic-repo': 'codex-native' } });
    signedIn = false;
    expect((await loginsCheck()).ok).toBe(false);
  } finally {
    vi.restoreAllMocks();
    opened.value.close();
  }
});

/** A first run in a repo, the machine's sign-ins stood in: no saved choice, no store, nothing asked of a real login. */
const firstRun = (signedIn: Partial<auth.AuthStatus> = {}): void => {
  vi.spyOn(config, 'readConfig').mockResolvedValue(DEFAULT_CONFIG);
  vi.spyOn(fs, 'existsSync').mockReturnValue(false);
  vi.spyOn(repo, 'repoRoot').mockResolvedValue(ok('/synthetic-repo'));
  vi.spyOn(auth, 'detectAuth').mockResolvedValue({ ...auth.NOTHING_SIGNED_IN, ...signedIn });
};
/** The doctor's lines that are exactly `step`: the one said under the rows. */
const stepSaid = async (step: string): Promise<readonly string[]> => doctorLines([await loginsCheck()]).filter((line) => line.trim() === step);

it('shows the selected installed CLI and its repair even when no route is ready', async () => {
  firstRun();
  vi.spyOn(routeTable, 'tableRows').mockReturnValue([{ role: 'front', model: 'codex-native-thread:cli', by: 'chosen for this role', why: 'saved' }]);
  vi.spyOn(bins, 'onPath').mockReturnValue(null);
  const check = await loginsCheck();
  expect(check.ok).toBe(false);
  expect(doctorLines([check]).join('\n')).toContain('✗ front: codex-native-thread:cli — installed CLI unavailable — sign in: codex login');
});

// A machine signed in to its coding CLI and nothing else is the commonest first run. Its worker row must not name
// nothing and read `no route available` when that CLI runs every task there. Its chat runs in that same installed CLI
// from the first typed line: the doctor says so, never that chat is off.
it('names the installed worker and how chat starts on a machine signed in to its coding CLI alone', async () => {
  firstRun({ sessionLogin: true, sessionHow: 'plan · max' });
  // With own calls on, the default since 2026-11-16, the doctor asks the installed plan CLI for its own status
  // (`native-chat.ts installedSession`): stand in that CLI and what `auth status --json` says.
  vi.spyOn(bins.planInstallation, 'binary').mockReturnValue('/installed/plan-cli');
  vi.spyOn(processes, 'execFile').mockImplementation(execFileReply(() => ({ code: 0, stderr: '', stdout: JSON.stringify({ loggedIn: true, authMethod: 'plan', subscriptionType: 'max' }) })));
  const check = await loginsCheck(), said = doctorLines([check]);
  expect(said.filter((line) => line.includes('worker: '))).toEqual([expect.stringMatching(/✓ worker: \S+ — CLI profile .* · plan · max$/u)]);
  // One model a role, with no size guess under it; and, with no sign-in asked yet, that the names are Briefy's built-in
  // list (walk 2, 2026-11-28: a fresh home's doctor named older models than the first task ran).
  expect(said.join('\n')).not.toMatch(/ big · | small · | tiny$/mu);
  expect(said.filter((line) => line.includes('built-in list — the first time briefy starts, it asks your sign-in'))).toHaveLength(1);
  // A chat nobody has chosen yet is no fault there: its row says how it starts, once, and the install's last words
  // are "ready". Until 2026-11-20 it read `✗ front: none:no-model — no route available` and "fix the ✗ above".
  expect(said.filter((line) => line.includes(CHAT_UNCHOSEN))).toEqual([expect.stringContaining(`✓ ${CHAT_UNCHOSEN}`)]);
  expect(said.filter((line) => line.includes('supervisor: '))).toEqual([expect.stringContaining('✓ supervisor: follows the chat you choose')]);
  expect(said.filter((line) => line.includes('front: ') || line.includes('✗'))).toEqual([]);
  expect(check.ok).toBe(true);
});

/** No coding CLI is installed on this machine, whatever the one running the test has on its PATH; the chat has no model and
 *  the worker the one given. */
const noCliHere = (worker: string): void => {
  vi.stubEnv('PATH', '');
  vi.spyOn(bins.planInstallation, 'binary').mockReturnValue(null);
  vi.spyOn(routeTable, 'tableRows').mockReturnValue([{ role: 'front', model: 'none:no-model', by: 'chosen for this role', why: 'saved' }, { role: 'worker', model: worker, by: 'chosen for this role', why: 'saved' }]);
};

// Own calls on, the default since 2026-11-16: the chat runs in a CLI ready on its own login, or on your own API key
// (its models stand beside the CLIs since 2026-11-27). On a machine whose Codex login has no CLI installed and no key,
// the doctor says why there is no chat and the ways on — once.
it('says why there is no chat, and the ways on, where own calls are on and neither a CLI nor a key is ready', async () => {
  firstRun({ codexLogin: true });
  noCliHere('codex');
  expect(await stepSaid(NO_INSTALLED_CHAT)).toHaveLength(1);
  for (const way of CHAT_WAYS) expect(await stepSaid(way)).toHaveLength(1);
});

// A server added with `/model add` answers the chat only, so where nothing can run work the doctor does not offer it.
it('offers no model server where nothing runs work, since one answers the chat only', async () => {
  firstRun();
  noCliHere('none:no-model');
  const check = await loginsCheck();
  expect([check.ok, check.detail]).toEqual([false, 'nothing to run work on — any one of these is enough:']);
  expect(['/model add', '`ollama serve`'].map((said) => (check.more ?? []).filter((line) => line.includes(said)).length)).toEqual([0, 1]);
});

describe('the repo line', () => {
  /** The repo row alone, with the worker's git stood in: its own failures are the test below. */
  const repoRow = async (cwd: string) => {
    vi.spyOn(environment, 'workerGit').mockResolvedValue({ ok: true, value: { file: 'git', version: 'git version 0' } });
    return (await repositoryChecks(cwd)).find((c) => c.name === 'repo');
  };

  // The install ends on `briefy doctor --brief`, run from a home folder: `✗ repo` there ended every fresh install on
  // "fix the ✗ above" in place of "ready" and its next step.
  it('is no ✗ in a folder git has never seen, and says the step that makes it a repo', async () => {
    const cwd = await tempDir();
    const row = await repoRow(cwd);
    expect(row?.ok).toBe(true);
    expect(row?.detail).toContain('is not a git repo yet');
    expect(row?.detail).toContain('your first task (or `/init`) makes it one');
    // Walk 3, 2026-11-28: "no checks — nothing here to run" over a package.json with a test script. Checks are read off
    // the first commit, so before there is one they are not read yet.
    await writeFile(join(cwd, 'package.json'), '{"scripts":{"test":"node --test"}}');
    expect((await repositoryChecks(cwd)).find((c) => c.name === 'checks')?.detail).toBe('not read yet — they are found in the repo’s first commit, which your first task (or `/init`) makes');
  });

  // The review of 2026-11-29: the install's last words, run in home almost always, told a new user to go and find a
  // project folder. Where work asked for starts a project the row says so, and the next step is right here.
  it('says a project starts for work asked in a place no project lives, and the next step is right there', async () => {
    expect(refusedPlace('/tmp', homedir())).not.toBeNull();
    const row = await repoRow('/tmp');
    expect(row).toEqual({ name: 'repo', ok: true, detail: STARTS_HERE });
    const ready = [{ name: 'models', ok: true, detail: 'a plan login' }, { name: 'jail', ok: true, detail: 'seatbelt' }];
    expect(briefLines([...ready, ...(row === undefined ? [] : [row])]).at(-1)).toBe('next: run `briefy` right here and say what to make (drop files in too) — Briefy offers to start a project for it; the first run offers a free one-minute dry run');
    expect(briefLines(ready).at(-1)).toBe('next: cd into a project and run `briefy` — the first run offers a free one-minute dry run');
  });

  it('says a repo with no commit has none yet, and a repo with one by its path alone', async () => {
    const unborn = await tempDir();
    processes.execFileSync('git', ['-C', unborn, 'init', '-q']);
    expect((await repoRow(unborn))?.detail).toMatch(/ · no commits yet — your first task needs a first commit: Briefy asks before it makes one, or on full-auto makes it and says so$/u);
    const made = await tempRepo();
    expect(await repoRow(made)).toEqual({ name: 'repo', ok: true, detail: fs.realpathSync(made) });
  });
});

it.each([
  { error: 'git unavailable to workers: git is not on the daemon PATH', missing: 'git' as const },
  { error: 'git unavailable to workers: license refused' },
  { error: 'git unavailable to workers: worker shell /bin/zsh resolves git to /other/git instead of /daemon/git' },
])('keeps one failed Git doctor line without a repository check: $error', async (failure) => {
  const cwd = await tempDir();
  const probe = vi.spyOn(environment, 'workerGit').mockResolvedValue({ ok: false, ...failure });
  const checks = await repositoryChecks(cwd);
  expect(probe).toHaveBeenCalledExactlyOnceWith(cwd, expect.any(Function));
  expect(checks).toEqual([{ name: 'git', ok: false, detail: failure.error }]);
  expect(doctorLines(checks)).toEqual([`✗ git        ${failure.error}`]);
});

it('says a daemon not started yet in plain words, keeps the reason for a socket nobody answers, and fails a live daemon that does not answer', async () => {
  // A short home: the temp folder's own path is too long for a worker's socket (the test below).
  const home = fs.mkdtempSync('/tmp/bd-');
  try {
    const socket = join(home, 's.sock');
    const pid = join(home, 'daemon.pid');
    const fresh = await daemonCheck({ home, socket, pid });
    expect(fresh).toMatchObject({ ok: true, detail: 'not running yet — it starts itself when you run briefy' });
    await writeFile(socket, '');
    const stale = await daemonCheck({ home, socket, pid });
    expect(stale.ok).toBe(true);
    expect(stale.detail).toMatch(/^not running yet \(.+\) — it starts itself/u);
    await writeFile(pid, String(process.ppid));
    vi.spyOn(pids, 'isOurDaemon').mockReturnValue(true);
    const hung = await daemonCheck({ home, socket, pid });
    expect(hung).toMatchObject({ ok: false, detail: `daemon ${String(process.ppid)} runs but does not answer on ${socket} — \`kill ${String(process.ppid)}\` stops it, and the next briefy starts a new one` });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

it('notes, and never fails, a briefy run from another copy than the checkout you stand in', async () => {
  const other = await tempDir();
  await mkdir(join(other, 'src', 'harness'), { recursive: true });
  await writeFile(join(other, 'package.json'), '{ "name": "briefy" }');
  const check = await installCheck(other);
  expect([check.ok, check.detail.startsWith(`you are in ${other} but running`)]).toEqual([true, true]);
});

it('marks a home unusable when its daemon socket fits but its workers cannot use sockets', async () => {
  const home = `/tmp/${'h'.repeat(HOST.socketPathBytes - 66)}`;
  const socket = join(home, 'briefy.sock');
  expect(socketTooLong(socket)).toBe('');
  const lines = doctorLines([await daemonCheck({ home, socket, pid: join(home, 'daemon.pid') })]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^✗ daemon /u);
  expect(lines[0]).toContain(`a unix socket path must stay under ${String(HOST.socketPathBytes)}`);
  expect(lines[0]).toContain('BRIEFY_HOME=/tmp/briefy');
});

it('reports the selected native home’s exact resolution error without checking other logins', async () => {
  vi.stubEnv('BRIEFY_HOME', join(process.cwd(), 'package.json', 'not-a-home'));
  vi.spyOn(config, 'readConfig').mockResolvedValue({ ...DEFAULT_CONFIG, nativeCodex: { ...DEFAULT_CONFIG.nativeCodex, enabled: true } });
  const detect = vi.spyOn(auth, 'detectAuth');
  const failure = await nativeSignIn();
  if (failure.ok) throw new Error('an unresolvable home produced a sign-in command');
  expect(doctorLines([await loginsCheck()])).toEqual([`✗ models     Codex · own login — unavailable: ${failure.error}`]);
  expect(detect).not.toHaveBeenCalled();
});

describe('the store line', () => {
  it.each([
    { tasks: 0, work: 0, counts: '0 tasks · 0 planned work' },
    { tasks: 2, work: 1, counts: '2 tasks · 1 planned work' },
    { tasks: 1, work: 3, counts: '1 tasks · 3 planned work' },
  ])('reports $counts from a synthetic store', async ({ tasks, work, counts }) => {
    const home = await tempDir();
    const db = join(home, 'store.db');
    const store = openStore(db);
    if (!store.ok) throw store.error;
    try {
      for (let i = 0; i < tasks; i++) expect(store.value.addTask(`Synthetic task ${String(i)}`, 'implement').ok).toBe(true);
      for (let i = 0; i < work; i++) expect(store.value.addGoal(`Synthetic work ${String(i)}`).ok).toBe(true);
    } finally { store.value.close(); }
    const check = storeCheck({ home, db });
    expect(check.ok).toBe(true);
    expect(doctorLines([check])).toEqual([`✓ store      v${String(SCHEMA_VERSION)} · ${counts}`]);
  });

  it('keeps first-run, unusable-home and unreadable-store outcomes', async () => {
    const dir = await tempDir();
    const home = join(dir, 'not-created');
    const db = join(home, 'store.db');
    expect(storeCheck({ home, db })).toEqual({ name: 'store', ok: true, detail: `none yet — the first run creates ${db}` });
    // A home made before the first run holds no store yet either: the same row, never SQLite's own words.
    expect(storeCheck({ home: dir, db: join(dir, 'store.db') })).toEqual({ name: 'store', ok: true, detail: `none yet — the first run creates ${join(dir, 'store.db')}` });
    expect(doctorLines([storeCheck({ home: '', db })])).toEqual(['✗ store      nowhere to keep it — the daemon line above says why']);
    const broken = join(dir, 'broken.db');
    await writeFile(broken, 'not a database');
    const failure = openStore(broken, undefined, { reading: true });
    if (failure.ok) { failure.value.close(); throw new Error('a corrupt store opened'); }
    const check = storeCheck({ home: dir, db: broken });
    expect(check.ok).toBe(false);
    expect(doctorLines([check])).toEqual([`✗ store      ${failure.error.message}`]);
  });
});

describe('the gh row', () => {
  it('says whose host a repo’s issues are not read from, and the sign-in for it, and nothing of a repo on GitHub', async () => {
    const repo = await tempRepo(), signed: string[] = [];
    const gh: Gh = (_cwd, args) => Promise.resolve(ok(args[0] === '--version' ? 'gh version 2.96.0' : JSON.stringify({ hosts: Object.fromEntries(signed.map((host) => [host, []])) })));
    const plain = { name: 'gh', ok: true, detail: 'gh version 2.96.0' };
    expect(await prCheck(repo, gh)).toEqual(plain);
    gitIn(repo, ['remote', 'add', 'origin', 'https://code.example.com/o/r.git']);
    expect(await prCheck(repo, gh)).toEqual({ ...plain, more: ['no GitHub issues are read for this repo: its remote is on code.example.com, and gh is not signed in there', 'if that is GitHub Enterprise: gh auth login --hostname code.example.com'] });
    signed.push('code.example.com');
    expect(await prCheck(repo, gh)).toEqual(plain);
  });
});

describe('the variables row', () => {
  it('names each variable the chat model called a setting, and the line that overrules it; your own word is not listed', async () => {
    const dir = await tempDir(), where = { db: join(dir, 'store.db'), config: join(dir, 'config.json') };
    expect(await variablesCheck(where)).toEqual([]);
    const store = openStore(where.db);
    if (!store.ok) throw store.error;
    store.value.judgeEnvName('DEPLOY_TOKEN', true);
    store.value.close();
    expect(await variablesCheck(where)).toEqual([]);
    const again = openStore(where.db);
    if (!again.ok) throw again.error;
    for (const name of ['NODE_ENV', 'GOPROXY', 'APP_MODE']) again.value.judgeEnvName(name, false);
    again.value.close();
    await writeFile(where.config, JSON.stringify({ envSecrets: { APP_MODE: false } }));
    expect(doctorLines(await variablesCheck(where))).toEqual([
      '✓ variables  the chat model called these settings, not secrets: GOPROXY, NODE_ENV',
      '             their values are no longer hidden, except a key Briefy holds or a credential in its vendor’s format',
      `             to make one a secret, put "GOPROXY": true inside "envSecrets" in ${where.config} (add an "envSecrets": {} where there is none)`,
    ]);
  });
});

describe('the worktrees row', () => {
  it('says none yet where the folder is missing, and that it could not be read where it is there and cannot be', async () => {
    const dir = await tempDir(), file = join(dir, 'worktrees');
    expect(await worktreesCheck(file)).toEqual({ name: 'worktrees', ok: true, detail: 'none yet' });
    await writeFile(file, 'not a folder');
    const unread = await worktreesCheck(file);
    expect([unread.ok, unread.detail.startsWith(`${file} could not be read: `)]).toEqual([false, true]);
    await mkdir(join(dir, 'held', 'shop'), { recursive: true });
    expect(await worktreesCheck(join(dir, 'held'))).toMatchObject({ ok: true, detail: `1 repo under ${join(dir, 'held')}` });
  });
});

describe('the footprint line', () => {
  it('names the daemon the pid file names, what runs under it and their memory, under the row', async () => {
    const pid = join(await tempDir(), 'daemon.pid');
    await writeFile(pid, '4100\n');
    const check = await footprintCheck(() => Promise.resolve(ok(TABLE)), pid);
    expect(doctorLines([check])).toEqual(['✓ footprint  2 processes · 3.0 MB · daemon 4100 2.0 MB', '             · 4100 bun p4100 2.0 MB', '             · 4101 bun p4101 1.0 MB']);
  });

  it('says nothing is held where the pid file is missing or names no number', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'bad.pid'), 'not a pid');
    for (const pid of [join(dir, 'none.pid'), join(dir, 'bad.pid')]) {
      const check = await footprintCheck(() => Promise.resolve(ok(TABLE)), pid);
      expect(check).toEqual({ name: 'footprint', ok: true, detail: 'nothing — no daemon is running and no process Briefy started is left', more: [] });
    }
  });

  it('says a table it cannot read, and the doctor stands', async () => {
    const check = await footprintCheck(() => Promise.resolve(err('ps: operation not permitted')), join(await tempDir(), 'none.pid'));
    expect(check).toEqual({ name: 'footprint', ok: true, detail: 'could not read the process table: ps: operation not permitted' });
  });
});

// The first-time walk, 2026-11-28, at 139 columns: rows longer than the terminal were wrapped by the terminal itself,
// inside a word and back at column one ("bro" / "wser tool"). Folded to the width, a row runs on under its detail.
describe('the doctor folded to a terminal', () => {
  const check = { name: 'browser', ok: true, detail: 'not paired — pair it with briefy browser so a worker can drive the browser tool and read the page it answers on', more: ['the extension is installed in Chrome and waits for the browser tool to be asked'] };
  it('wraps a long detail at a word, under where the detail starts, and keeps every word', () => {
    const rows = doctorLines([check], 60);
    expect(rows.every((row) => row.length <= 60)).toBe(true);
    expect(rows.slice(1).every((row) => row.startsWith(' '.repeat(13)) && row[13] !== ' ')).toBe(true);
    expect(rows.join(' ').replace(/\s+/gu, ' ')).toBe(doctorLines([check]).join(' ').replace(/\s+/gu, ' '));
    expect(rows.some((row) => /\bbro$/u.test(row))).toBe(false);
  });
  it('keeps each row whole where there is no terminal width (a pipe, a file)', () => {
    expect(doctorLines([check])).toEqual([`✓ browser    ${check.detail}`, `${' '.repeat(13)}${check.more[0] ?? ''}`]);
  });
});

it('names under the settings row each folder you named that stays closed', async () => {
  const saved = vi.spyOn(config, 'readConfig').mockResolvedValue({ ...DEFAULT_CONFIG, workerReads: ['~/.ssh'] });
  try {
    const check = await configCheck();
    expect(check.ok).toBe(false);
    expect(check.more?.map((line) => line.split(' — ')[0])).toEqual(['~/.ssh']);
    saved.mockResolvedValue(DEFAULT_CONFIG);
    expect(await configCheck()).toMatchObject({ ok: true });
  } finally { vi.restoreAllMocks(); }
});

it('says where the user’s own work runs as the running daemon holds it, else as the settings file has it, and which it read', async () => {
  const cwd = await tempDir(), said = async (answer: Result<unknown, string>): Promise<string> => (await ownWorkCheck(cwd, () => Promise.resolve(answer))).detail, none = err('no daemon');
  expect(await said(none)).toMatch(/^the default: lines to the chat on your plan’s own CLI.*run as you.* · read from .*no running Briefy answered$/u);
  await config.writeConfig(paths.config, { prefer: { '': { ownWork: 'open' } } });
  expect(await said(none)).toMatch(/^your chat lines, tasks and tabs run as you, with no sandbox/u);
  expect(await said(ok({ value: 'sandbox', here: false }))).toMatch(/^your chat lines, tasks and tabs run in the sandbox, for every project.* · as the running Briefy holds it$/u);
  expect(await said(ok(null))).toMatch(/^the default: .* · as the running Briefy holds it$/u);
  // An answer it cannot read is none.
  expect(await said(ok('unknown'))).toContain('· read from ');
  await config.writeConfig(paths.config, { prefer: {} });
});
