// Test-only: a throwaway directory or git repo (R7: one place for the boilerplate every worktree test needs).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { homedir, platform, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Compiled } from '../memory/compile.js';
import { openStore, type Store } from '../memory/store.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { createBus } from '../core/events.js';
import { detectedJail, jailFor, type Jail, type JailSpec } from './jail.js';
import { createWorktree, type Worktree } from './worktree.js';
import { watchHooks, type Hook, type HookAnswer, type HookDialect, type HookWatch } from './hooks.js';
import type { SpawnOptions, Worker, WorkerEvent, WorkerScreen } from './adapter.js';
import type { BrowserSession } from './browser.js';
import { createTerminal } from '../core/vt.js';
import { screenResult, type ScreenView } from '../core/rpc.js';
import { isObject } from '../core/schema.js';
import { bodyOf } from '../browser/channel.js';
import { frameOf, screenView, type ScreenSource } from '../core/frame.js';
import { portOf } from './mask-fixture.js';

// **Never the developer's own home** (task row 86). A run that never set BRIEFY_HOME — `bun test` from a subfolder, which
// reads no root `bunfig.toml` (`test-bun.ts`, row 82), or an eval started bare — wrote every checkout, store and room
// into the developer's real `~/.briefy`. Every test and eval imports this file; refused here, before any of them runs.
if ((process.env['BRIEFY_HOME'] ?? '') === '') throw new Error('test fixtures need a home of the run’s own: `npm test` for the tests, `scripts/evals.sh <e>` for an eval');

/** Compiled rules with nothing in them: what a worktree test wants when the rules are not its subject (R7 —
 *  four test files had written this literal out, and each new field on `Compiled` had to be added to all four). */
export const NO_RULES: Compiled = { rules: '', card: '', feedback: '', profile: '', dropped: {} };

/** Every folder `tempDir` made, removed as the process exits (task row 83). Inside the runners' own roots (`vitest.config.ts`,
 *  `scripts/evals.sh`) the root goes anyway; an eval or a trace started by hand writes into the developer's own temp dir,
 *  and 217 of these sat in the owner's on 2026-10-07, a night's run apiece. */
const made = new Set<string>();

export const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'briefy-'));
  if (made.size === 0) process.once('exit', () => { made.forEach((one) => { rmSync(one, { recursive: true, force: true }); }); });
  made.add(dir);
  return dir;
};

/** A session's home in the folder a test made, named as no other test's is: every test file of a run shares Briefy's home, and
 *  the answers to a session's hooks lie there under the name of the session's own (`hooks.ts answersOf`). */
export const homeIn = (root: string): string => join(root, basename(root));

/** A home of a run's own: a CLI asked anything writes its caches, logs and installs somewhere — never into yours
 *  (OpenCode installs its plugin runtime into its config folder at startup, even for `--help`). E160's, and a trace's
 *  (`cli-trace.ts`). */
export const privateHome = async (): Promise<Readonly<Record<string, string>>> => {
  const home = await tempDir();
  return { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local', 'state') };
};

let clones: boolean | null = null;
/** Whether this disk clones, asked as `deps.ts` asks: APFS always does; on Linux only a copy-on-write disk (btrfs, xfs) —
 *  ext4 and a container's overlay do not, and there a spare links (the Linux proof, 2026-09-30). Asked once. */
export const diskClones = (): boolean => {
  if (clones !== null) return clones;
  const dir = join(tmpdir(), `briefy-clone-${String(process.pid)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a'), 'a');
  rmSync(join(dir, 'b'), { force: true });
  clones = spawnSync('cp', [platform() === 'darwin' ? '-c' : '--reflink=always', join(dir, 'a'), join(dir, 'b')]).status === 0;
  return clones;
};

/** A store on a file of its own under a temp dir: what a test of rows that must outlive a close opens. */
export const openedAt = async (name: string): Promise<Store> => {
  const s = openStore(join(await tempDir(), name));
  if (!s.ok) throw new Error(s.error.message);
  return s.value;
};

/** A worker's checkout as the pool makes one: a fresh branch cut by the trusted side, HEAD detached at its tip —
 *  and, because it went through `createWorktree`, its real git dir already pinned (§1.51). The one place the
 *  head- and daemon-git tests both build this from (R7). `repo` lets a scenario add more checkouts to one repo. */
export const workedCheckout = async (branch = 'feat/add-dark-mode', o: { readonly repo?: string } = {}): Promise<{ readonly repo: string; readonly w: Worktree }> => {
  const repo = o.repo ?? await tempRepo();
  const cut = await createWorktree(repo, branch, NO_RULES, { fresh: true, detach: true });
  if (!cut.ok) throw cut.error;
  return { repo, w: cut.value };
};

/** Every hook the daemon's git could fire in a checkout: a merge, a rebase, a commit, a checkout, a ref moved. */
const HOOKS: readonly string[] = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-rewrite', 'post-checkout', 'pre-merge-commit', 'post-merge', 'reference-transaction', 'post-index-change'];

/** **A repo a worker made to point a checkout's `.git` at** (§1.51): history of its own — a `decoy.txt`, a checks
 *  declaration naming `decoy` — and a config that runs a program on any git that reads it: an fsmonitor, every
 *  hook, and a promisor its two blobs are "fetched" from, so a read as plain as `git show HEAD:<file>` runs it too
 *  (measured, git 2.50). `bend` points a checkout at it; `fired` says whether anything ran that program. */
export type Decoy = { readonly decoy: string; readonly bend: (checkout: string) => void; readonly fired: () => boolean };

export const decoyGit = async (): Promise<Decoy> => {
  const decoy = await fixtureRepo({ 'decoy.txt': 'not the task\n', '.briefy.json': '{"checks":[{"name":"decoy","run":"true"}]}\n' }, 'decoy');
  const run = join(decoy, '.git', 'run'), marker = join(decoy, 'FIRED');
  mkdirSync(run);
  for (const hook of ['fsmonitor', ...HOOKS]) writeFileSync(join(run, hook), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  // Reference blobs that were never written, rather than deleting loose objects: commits may have packed
  // them already, or borrowed them from an alternate store. Each fixture's own path keeps its hashes unique.
  const entries = ['decoy.txt', '.briefy.json'].map((file) => {
    const blob = execFileSync('git', ['-C', decoy, 'hash-object', '--stdin'], { encoding: 'utf8', input: `${file} missing from ${decoy}\n` }).trim();
    return `100644 blob ${blob}\t${file}\n`;
  });
  const tree = execFileSync('git', ['-C', decoy, 'mktree', '--missing'], { encoding: 'utf8', input: entries.join('') }).trim();
  gitIn(decoy, ['update-ref', 'HEAD', gitIn(decoy, ['commit-tree', tree, '-p', 'HEAD', '-m', 'decoy with missing blobs'])]);
  const config = { 'core.hooksPath': run, 'core.fsmonitor': join(run, 'fsmonitor'), 'core.repositoryformatversion': '1', 'extensions.partialClone': 'origin', 'remote.origin.promisor': 'true', 'protocol.ext.allow': 'always', 'remote.origin.url': `ext::sh -c touch% ${marker}` };
  for (const [key, value] of Object.entries(config)) gitIn(decoy, ['config', key, value]);
  return { decoy, bend: (checkout) => { writeFileSync(join(checkout, '.git'), `gitdir: ${join(decoy, '.git')}\n`); }, fired: () => existsSync(marker) };
};

/** A pool checkout, pinned at its cut and then bent at a decoy: the state a worker leaves for the daemon's git. */
export const bentCheckout = async (): Promise<{ readonly repo: string; readonly w: Worktree } & Decoy> => {
  const { repo, w } = await workedCheckout();
  const d = await decoyGit();
  d.bend(w.path);
  return { repo, w, ...d };
};

/** Everything a raw worker's call needs beside the two things a test is actually varying: what it answers a
 *  card with, and what it forbids. Written here because two test files were opening a jail and filling nine
 *  fields four lines apart, and jscpd is right about that (R7). The dial is not among them — nothing on this
 *  path reads it, and a fixture offering a knob its subject ignores is a knob that will be believed. */
/** The two callbacks every worker fixture has to supply, and what each one was handed: the cards a gate raised
 *  and the questions a worker asked. Three test files were writing both four lines apart, and jscpd is a gate
 *  (R7). `onAsk` answers with the **second** option, so a test can tell an answer from a default. The two
 *  lists are the caller's to empty between cases, which is what a recorder shared across a file is for. */
export const recorded = (): { readonly cards: string[]; readonly asked: { question: string; options: readonly string[] }[]; readonly onPermission: SpawnOptions['onPermission']; readonly onAsk: SpawnOptions['onAsk'] } => {
  const cards: string[] = [];
  const asked: { question: string; options: readonly string[] }[] = [];
  return {
    cards,
    asked,
    onPermission: (req) => {
      cards.push(req.what);
      return Promise.resolve('allow');
    },
    onAsk: (question, options) => {
      asked.push({ question, options });
      return Promise.resolve({ answer: options[1] ?? '' });
    },
  };
};

export const rawSpawn = (o: { readonly cwd: string; readonly onPermission: SpawnOptions['onPermission']; readonly forbid?: SpawnOptions['forbid'] }): SpawnOptions => ({
  workerId: 'raw-1',
  cwd: o.cwd,
  mode: 'implement',
  bus: createBus(),
  onPermission: o.onPermission,
  onAsk: () => Promise.resolve(''), sessionAuthority: () => ok(undefined),
  forbid: o.forbid ?? (() => null),
  vendorHome: null,
  port: 0,
  profile: 'auto-edits',
  jail: jailFor({ backend: 'off', worktree: o.cwd, writable: [], net: 'none', home: o.cwd, denied: [], guarded: [], vendor: [] }),
});

/** A screen's words as it stands, row by row — or why it could not be read. */
export const screenText = async (screen: Pick<WorkerScreen, 'view'>): Promise<string> => {
  const view = await screen.view();
  return view.ok ? view.value.rows.map((row) => row.map((run) => run.t).join('')).join('\n') : view.error;
};

const UNTIL_TICK_MS = 25;

/** Resolves true once `check` holds, false when `ms` pass first — for a process whose screen or files are watched. */
/** A terminal's usual width. */
const TERMINAL_COLS = 80;

/** A screen as a room's watch reads it: these lines, one run each, `cols` wide. */
export const screenOf = (lines: readonly string[], cols = TERMINAL_COLS): ScreenView => screenResult.parse({ rows: lines.map((t) => [{ t }]), size: { cols, rows: lines.length }, cursor: { row: 0, col: 0, visible: true }, last: '' });

/** Two turns of the event loop: a look a screen's move started, and the one a move during it asked for, both answered. */
export const looked = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setImmediate(() => setImmediate(resolve));
  });

export const until = (check: () => boolean, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const started = Date.now();
    const tick = (): void => {
      if (check()) resolve(true);
      else if (Date.now() - started > ms) resolve(false);
      else setTimeout(tick, UNTIL_TICK_MS);
    };
    tick();
  });

/** `at`: where the repo goes, for the one caller that needs it *outside* the platform's scratch roots — the jail
 *  makes every temp directory writable for reasons that have nothing to do with git, so a boundary measured inside
 *  one is not measured at all (E55, bugs.md 2026-09-05). Everyone else gets a throwaway under the temp dir. */
export const tempRepo = async (at = ''): Promise<string> => {
  const dir = at === '' ? await tempDir() : at;
  await mkdir(dir, { recursive: true });
  // The branch is the fixture's own for the same reason the identity is: rules and assertions in tests name
  // `main`, and what a runner's git calls its first branch is not the fixture's to inherit (CI).
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
  // The identity belongs to the repo, not to the machine: a runner with no global git config could not commit at
  // all, and a commit made *inside* the jail cannot read a global one anyway — $HOME is not the worker's (CI).
  // And a commit leaves git's own upkeep running behind it, whose lock comes and goes under a test that reads the folder.
  for (const [key, value] of [['user.email', 't@t'], ['user.name', 't'], ['maintenance.auto', 'false']] as const) execFileSync('git', ['-C', dir, 'config', key, value]);
  // A test repo says out loud that it has no checks (M11.3), so what gates it is what the test wrote, and every fixture
  // that has checks to run overwrites this with its own declaration (`fixtureRepo`).
  await writeFile(join(dir, '.briefy.json'), '{"checks":[]}\n');
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init']);
  return dir;
};

/** The commit a fixture is sitting on — what a task's `base` would be. */
export const headSha = (dir: string): string => execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

/** Stage everything and commit as the test user. */
/** Git in a directory, trimmed — what a test or an eval reads a repo's own state with. One copy (R7): two files
 *  had written the same three lines, and a third would have made it a convention nobody chose. */
export const gitIn = (dir: string, args: readonly string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

export const commitAll = (dir: string, message: string): void => {
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', message]);
};

/** The checks a fixture with no declaration of its own declares (M11.3): its package.json's `test`, `lint` and
 *  `typecheck` scripts, as a repo that runs them declares them — Briefy guesses no check, so the fixture writes them —
 *  and none where it has none of those scripts, which keeps the bare repo's "no checks". */
const SCRIPTS = ['test', 'lint', 'typecheck'] as const;
const scriptChecks = (pkg: string | undefined): readonly { readonly name: string; readonly run: string }[] => {
  const parsed = attempt((): unknown => JSON.parse(pkg ?? 'null')), scripts: unknown = parsed.ok && isObject(parsed.value) ? parsed.value['scripts'] : null;
  return SCRIPTS.filter((name) => isObject(scripts) && name in scripts).map((name) => ({ name, run: `npm run -s ${name}` }));
};

/** These files written into a folder, their own folders and all. */
export const writeTree = async (dir: string, files: Readonly<Record<string, string>>): Promise<void> => {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
};
/** The same, committed as one commit. */
export const commitFiles = (dir: string, files: Readonly<Record<string, string>>, message: string): Promise<void> => writeTree(dir, files).then(() => { commitAll(dir, message); });

/** A repo with these files committed: the fixture every real-worker eval starts from. */
export const fixtureRepo = async (files: Readonly<Record<string, string>>, message: string): Promise<string> => {
  const dir = await tempRepo();
  const declared = '.briefy.json' in files ? [] : scriptChecks(files['package.json']);
  await commitFiles(dir, declared.length === 0 ? files : { ...files, '.briefy.json': `${JSON.stringify({ checks: declared })}\n` }, message);
  return dir;
};

/** A repo with a task branch one commit past its base, left checked out where it started — what anything that
 *  reads a finished task's *diff* needs (`results.ts diffOf`, and so every one-call review). Its own helper in
 *  `review.test.ts` until E129 needed the same six lines, and six lines of git in two places is two fixtures
 *  that drift (R7, and jscpd is a gate). */
export const BRANCHED = { files: { 'README.md': 'hello\n' }, branch: 'briefy/task-1', then: { 'README.md': 'hello\nBuilt with briefy.\n' } } as const;

export const branchedRepo = async (o: { readonly files: Readonly<Record<string, string>>; readonly branch: string; readonly then: Readonly<Record<string, string>> }): Promise<{ readonly repo: string; readonly base: string }> => {
  const repo = await fixtureRepo(o.files, 'base');
  const base = headSha(repo);
  gitSync(repo, ['checkout', '-q', '-b', o.branch]);
  await commitFiles(repo, o.then, 'the change');
  gitSync(repo, ['checkout', '-q', '-']);
  return { repo, base };
};

/** A repo whose one check, declared in `.briefy.json` (only a declared check holds work), fails, and the text that makes it pass. E9 needs it to prove a report the
 *  verifier must refuse; P16's hand-back needs the same checkout to prove what happens when a light worker
 *  cannot get past that refusal. One owner (R7): two copies of a red repo drift into two different reds. */
export const RED_TEST = 'sum.test.mjs';
const RED = 'import test from "node:test"; import assert from "node:assert"; test("sum", () => { assert.equal(1 + 1, 3); });\n';
export const GREEN = 'import test from "node:test"; import assert from "node:assert"; test("sum", () => { assert.equal(1 + 1, 2); });\n';

export const redRepo = (name: string): Promise<string> =>
  fixtureRepo({ 'package.json': JSON.stringify({ name, type: 'module', scripts: { test: `node --test ${RED_TEST}` } }), [RED_TEST]: RED, '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: `node --test ${RED_TEST}` }] }) }, 'red');

/** A committed repo sitting inside another folder — what `git add -A` would swallow as a gitlink with no
 *  `.gitmodules`, and therefore what the offer must refuse. Synchronous, because the tests that need it are
 *  building a tree rather than driving anything. */
export const repoInside = (parent: string, name: string): string => {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'thing.txt'), 'z\n');
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
  return dir;
};

/** git in a checkout, as the test user: the identity is the repo's, never the machine's (CI has none), and the
 *  output trimmed. One spelling for the tests and the escape suite that both drive a real repo. */
export const gitSync = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();

/** The developer's shared ref store as one string: every file under `refs` and `logs/refs`, with its content
 *  hashed. What 1.40 says a worker must leave untouched, read the same way by the test that asserts it and by
 *  the escape suite that asserts it from inside a real jail (R7, and jscpd is a gate).
 *
 *  The files, not `for-each-ref`: a loose ref written straight into `refs/heads/feat/` is a new file there
 *  whether or not git can resolve it, and a reflog appended to is the same file with different bytes. */
export const refStoreOf = (repo: string): string =>
  ['refs', 'logs/refs']
    .flatMap((dir) => {
      const found = attempt(() => readdirSync(join(repo, '.git', dir), { withFileTypes: true, recursive: true }));
      return found.ok ? found.value.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)) : [];
    })
    .map((file) => `${file}:${attempt(() => readFileSync(file, 'utf8')).ok ? readFileSync(file, 'utf8') : ''}`)
    .sort((a, b) => a.localeCompare(b))
    .join('\n');

/** A worker's terminal with nothing on it: what a test needs when the question is only whether one is open (R7 —
 *  the attach test and the park test both need one, and jscpd is a gate). */
/** The jail a test's program runs in: its own folder, nothing else writable, no network — and, for a program whose hooks
 *  wait on the daemon, the folder their answers come from (`vendor-home.ts answersFor`, task row 116); for one that runs
 *  Briefy's own code, the folders that code is read from (`room-fixture.ts briefyProgram`). */
export const jailedAt = (cwd: string, more: Pick<JailSpec, 'answers' | 'shared' | 'linked'> = {}): Jail => {
  const jail = detectedJail({ worktree: cwd, writable: [], guarded: [], vendor: [], net: 'none', home: homedir(), denied: [], ...more });
  if (!jail.ok) throw new Error(jail.error);
  return jail.value;
};

/** A worker's terminal as a test holds one: read where it stands, its frame and its view worked out on the spot. */
export const localScreen = (s: ScreenSource): WorkerScreen => ({
  get size() {
    return s.size;
  },
  frame: (since) => Promise.resolve(ok(frameOf(s, since))),
  view: () => Promise.resolve(ok(screenView(s))),
  type: () => undefined,
  live: () => true,
  resize: () => true,
});

export const blankScreen = (): WorkerScreen => localScreen(createTerminal({ cols: 80, rows: 24 }));

/** One HTML page on a port of its own, on loopback: what a test of the headless page opens. */
export const servePage = (html: string): Promise<{ readonly server: Server; readonly url: string }> =>
  new Promise((resolve) => {
    const server = createServer((_req, res) => {
      res.writeHead(HTTP_OK, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, url: `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}/` });
    });
  });
const HTTP_OK = 200;

/** A headless session faked on one page — where it is, what each selector's control says, which presses submit payment
 *  fields — recording what was
 *  pressed, read and closed: for a test of what is done *with* a session; the session itself is opened for real
 *  in `browser.test.ts`. A press answers as the real one does, with the page's title and where it is. */
export const fakeSession = (o: { readonly where?: string; readonly controls?: Readonly<Record<string, string>>; readonly places?: Readonly<Record<string, string>>; readonly paying?: readonly string[] } = {}): { readonly session: BrowserSession; readonly pressed: string[]; readonly read: string[]; readonly closed: string[] } => {
  const where = o.where ?? 'http://localhost:3000/';
  const pressed: string[] = [];
  const read: string[] = [];
  const closed: string[] = [];
  const say = (text: string) => (): Promise<Result<string, string>> => Promise.resolve(ok(text));
  const session: BrowserSession = {
    open: say('opened'),
    click: (selector) => { pressed.push(selector); return Promise.resolve(ok(`Todos — ${where}`)); },
    type: say('typed'), select: say('selected'),
    at: () => where,
    control: (selector) => { read.push(selector); const c = o.controls?.[selector]; return Promise.resolve(c === undefined ? err(`no control at ${selector}`) : ok({ line: c, pays: o.paying?.includes(selector) === true, place: o.places?.[selector] ?? c })); },
    text: say('text'), controls: say(''),
    screenshot: say('shot'),
    console: () => [],
    network: () => [],
    close: () => { closed.push('x'); return Promise.resolve(); },
  };
  return { session, pressed, read, closed };
};

/** A room's hooks watched as the daemon watches them — in `dialect`, where given — each one kept, and answered with
 *  `answer`. */
export const keptHooks = (dir: string, answer: (h: Hook) => HookAnswer | null, unanswered?: 'deny' | 'pass' | 'judged', dialect?: HookDialect): { readonly seen: Hook[]; readonly watch: HookWatch } => {
  const seen: Hook[] = [];
  const watch = watchHooks(
    dir,
    (h) => {
      seen.push(h);
      return Promise.resolve(answer(h));
    },
    unanswered,
    dialect,
  );
  return { seen, watch };
};

/** A hook as its CLI runs it: `sh -c <command>` with the event on stdin; what it prints is the CLI's verdict. */
export const fireHook = (command: string, input: unknown): Promise<string> =>
  new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text: string) => {
      out += text;
    });
    child.on('close', () => {
      resolve(out);
    });
    child.stdin.end(JSON.stringify(input));
  });

/** What a stand-in vendor heard (task row 52): each request's path, its `anthropic-beta` header and its JSON body. */
export type Heard = { readonly url: string; readonly beta: string; readonly body: Readonly<Record<string, unknown>> };
/** …and what it says back. */
export type Said = { readonly status: number; readonly type: string; readonly body: string };

/** A vendor stood in on loopback: every request kept in `heard`, each answered by `reply` — so a raw path's test
 *  drives the real SDK and reads the request as it went over the wire, not as the code meant it. */
export const standIn = async (reply: (heard: Heard) => Said): Promise<{ readonly url: string; readonly heard: readonly Heard[]; readonly close: () => void }> => {
  const heard: Heard[] = [];
  const server = createServer((req, res) => {
    void bodyOf(req, Number.MAX_SAFE_INTEGER).then((raw) => {
      const parsed = attempt((): unknown => JSON.parse(raw === '' ? '{}' : raw));
      const one: Heard = { url: req.url ?? '', beta: String(req.headers['anthropic-beta'] ?? ''), body: parsed.ok && isObject(parsed.value) ? parsed.value : {} };
      heard.push(one);
      const said = reply(one);
      res.writeHead(said.status, { 'content-type': said.type }).end(said.body);
    });
  });
  const port = await portOf(server);
  return {
    url: `http://127.0.0.1:${String(port)}`,
    heard,
    close: () => {
      server.close();
    },
  };
};

/** A worker's whole answer to one input — every event it said — and then it is closed: what a test of one leg reads. */
export const legOf = async (worker: Pick<Worker, 'send' | 'close'>, input = 'go'): Promise<readonly WorkerEvent[]> => {
  const events: WorkerEvent[] = [];
  for await (const e of worker.send(input)) events.push(e);
  await worker.close();
  return events;
};

/** One event of a vendor's stream: its type, and whatever it carries. */
export type StreamedEvent = { readonly type: string; readonly [field: string]: unknown };

/** Events as a server-sent stream, the way both raw APIs answer a streamed request. */
export const eventStream = (events: readonly StreamedEvent[]): Said => ({ status: HTTP_OK, type: 'text/event-stream', body: events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('') });
