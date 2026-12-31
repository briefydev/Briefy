// Task row 106: Claude Code runs outside the jail so it can read its own login, its commands inside it through its own
// prefix, and its file tools held to the jail's lines by Briefy. These are those lines, asked of a path, and the prefix
// run for real where the machine has a seatbelt.
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { basename, join, sep } from 'node:path';
import { getPriority, tmpdir } from 'node:os';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { callAsked, walledCall } from './jail-calls.js';
import { tempDir, until } from './fixture.js';
import { commandPrefix, jailScript, sessionCommand } from './jail-prefix.js';
import { bwrapArgs, jailFor, jailRules, outside, unjailed, type Jail, type JailSpec } from './jail.js';
import { ended, needs, onHost, signalPid, withBunSettings } from './jail-fixture.js';
import { sharedWith } from './pool-shared.js';
import { CLI_OWN } from '../providers/claude-own.js';
import { jailedHooks } from './own-programs.js';
import { serversStartIn } from './plugin-languages.js';
import { carrySetup, workerShares } from './worker-setup.js';

/** A home with a key, a CLI login and a worktree of its own, all under a temp folder (`real` paths, as the kernel spells them). */
const world = async (): Promise<{ readonly home: string; readonly worktree: string; readonly spec: JailSpec }> => {
  const root = await tempDir();
  const home = join(root, 'home');
  for (const dir of ['.ssh', '.claude', '.codex', 'Library/Keychains', 'code']) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'a key');
  writeFileSync(join(home, '.claude', '.credentials.json'), '{"claudeAiOauth":{}}');
  writeFileSync(join(home, '.codex', 'auth.json'), '{"tokens":{}}');
  writeFileSync(join(home, 'code', 'notes.md'), 'yours');
  const worktree = join(root, 'wt');
  mkdirSync(worktree);
  writeFileSync(join(worktree, 'a.ts'), 'code\n');
  symlinkSync(join(home, '.ssh', 'id_ed25519'), join(worktree, 'looks-harmless'));
  return { home, worktree, spec: { backend: 'seatbelt', worktree, writable: [], net: 'none', home, denied: [], guarded: [], vendor: [] } };
};

/** The world each test below starts from, and the jail's lines over it. */
let w: Awaited<ReturnType<typeof world>> & { readonly r: ReturnType<typeof jailRules> };
beforeEach(async () => {
  const made = await world();
  w = { ...made, r: jailRules(made.spec) };
});

describe('the jail’s lines, asked of a path', () => {
  it('reads its checkout and the system, nothing of your home it does not open, nor Briefy’s home — a link to a key is the key', () => {
    const { home, worktree, r } = w;
    expect([join(worktree, 'a.ts'), '/usr/bin/env'].map(r.reads)).toEqual([true, true]);
    expect(r.reads(join(home, 'code', 'notes.md'))).toBe(false);
    expect([join(home, '.ssh', 'id_ed25519'), join(home, '.claude', '.credentials.json'), join(home, '.codex', 'auth.json'), join(home, 'Library', 'Keychains', 'login.keychain-db'), join(worktree, 'looks-harmless'), join(paths.home, 'briefy.sqlite')].map(r.reads)).toEqual([false, false, false, false, false, false]);
  });

  it('writes the worktree and the scratch alone — a file not made yet included — never a secret, never your home', () => {
    // A home outside the scratch, as yours is: the temp world's own home is scratch, which the jail writes.
    const { worktree, spec } = w;
    const home = '/nonexistent-home-row106';
    const r = jailRules({ ...spec, home });
    expect([join(worktree, 'new', 'file.ts'), join(tmpdir(), 'scratch.txt'), '/tmp/new-file'].map(r.writes)).toEqual([true, true, true]);
    expect([join(home, 'code', 'notes.md'), join(home, '.zshrc'), join(home, '.ssh', 'new'), '/etc/hosts'].map(r.writes)).toEqual([false, false, false, false]);
  });

  it('searches from a folder only where nothing under it is closed', () => {
    const { home, worktree, r } = w;
    expect(r.searches(worktree)).toBe(true);
    expect([home, join(home, 'code'), join(home, '.ssh'), '/'].map(r.searches)).toEqual([false, false, false, false]);
  });

  it('holds nothing where there is no jail: BRIEFY_JAIL=off, and the developer’s own shell', () => {
    expect(unjailed().rules.reads('/anything/.ssh/id_rsa')).toBe(true);
    expect(jailFor({ ...w.spec, backend: 'off' }).rules.writes('/etc/hosts')).toBe(true);
  });

  it('keeps its lines when the CLI runs outside it', () => {
    const j = outside(jailFor(w.spec));
    const { home } = w;
    expect(j.rules.reads(join(home, '.ssh', 'id_ed25519'))).toBe(false);
    expect(j.wrapWorker('/bin/echo', ['hi']).args).not.toContain('-p');
  });

  // A command that rewrote the CLI's settings could name another prefix in their `env` and take the next command out.
  onHost('keeps the home of a CLI outside it to read, never to write — but for the folders it names', () => {
    const { worktree, spec } = w;
    const cli = join(paths.home, 'vendor', `row106-rules-${String(process.pid)}`);
    const [hooks, plans] = [join(cli, 'briefy'), join(cli, 'plans')];
    const r = jailFor({ ...spec, vendor: [cli] }).forCli([hooks, plans]).rules;
    expect([join(cli, 'settings.json'), join(cli, 'shell-snapshots', 'snapshot.sh'), join(hooks, 'Stop.req')].map(r.reads)).toEqual([true, true, true]);
    expect([join(cli, 'settings.json'), join(cli, '.claude.json'), join(cli, 'hooks', 'run.sh'), join(cli, 'CLAUDE.md')].map(r.writes)).toEqual([false, false, false, false]);
    expect([join(hooks, 'Stop.ans'), join(plans, 'plan.md'), join(worktree, 'a.ts')].map(r.writes)).toEqual([true, true, true]);
    // A CLI inside the jail keeps its home whole, as every worker did.
    expect(jailFor({ ...spec, vendor: [cli] }).rules.writes(join(cli, 'settings.json'))).toBe(true);
  });

  onHost('mounts that home read-only on bubblewrap, and the folders it names writable over it', async () => {
    const cli = await tempDir();
    const hooks = join(cli, 'briefy');
    mkdirSync(hooks);
    const args = bwrapArgs({ ...w.spec, backend: 'bwrap', vendor: [cli], cliOutside: { open: [hooks] } }).join(' ');
    const [home, open] = [realpathSync(cli), realpathSync(hooks)];
    expect(args).toContain(`--ro-bind ${home} ${home}`);
    expect(args).not.toContain(`--bind ${home} ${home}`);
    expect(args.indexOf(`--bind ${open} ${open}`)).toBeGreaterThan(args.indexOf(`--ro-bind ${home} ${home}`));
  });
});

describe('a tool call held to those lines', () => {
  it('refuses a read, an edit and a search of what is closed, and lets the worktree be', () => {
    const { home, worktree, spec, r } = w;
    expect(walledCall(r, worktree, 'Read', { file_path: 'a.ts' })).toBeNull();
    expect(walledCall(r, worktree, 'Edit', { file_path: join(worktree, 'a.ts') })).toBeNull();
    expect(walledCall(r, worktree, 'Read', { file_path: 'looks-harmless' })).toContain("Briefy's jail keeps");
    expect(walledCall(r, worktree, 'Read', { file_path: join(home, '.claude', '.credentials.json') })).toContain("Briefy's jail keeps");
    expect(walledCall(r, worktree, 'LSP', { filePath: 'a.ts' })).toBeNull();
    expect(walledCall(r, worktree, 'LSP', { filePath: join(home, '.claude', '.credentials.json') })).toContain("Briefy's jail keeps");
    expect(walledCall(r, worktree, 'Write', { file_path: join(home, '.ssh', 'authorized_keys') })).toContain("Briefy's jail keeps");
    expect(walledCall(jailRules({ ...spec, home: '/nonexistent-home-row106' }), worktree, 'NotebookEdit', { notebook_path: '/nonexistent-home-row106/code/n.ipynb' })).toContain("Briefy's jail keeps");
    // Refused whole for what is closed below it, and told the way that works; a closed folder is only said to be closed.
    expect(walledCall(r, worktree, 'Grep', { pattern: 'token', path: join(home, '..') })).toMatch(/holds something Briefy's jail keeps.+ shell command instead/u);
    expect(walledCall(r, worktree, 'Grep', { pattern: 'token', path: join(home, '.ssh') })).toMatch(/^Briefy's jail keeps/u);
    expect(walledCall(r, worktree, 'Grep', { pattern: 'token', path: home })).toMatch(/^Briefy's jail keeps/u);
    expect(walledCall(r, worktree, 'Glob', { pattern: `${home}/.codex/*.json` })).toContain("Briefy's jail keeps");
    expect(walledCall(r, worktree, 'Grep', { pattern: 'TODO' })).toBeNull();
    expect(walledCall(r, worktree, 'Bash', { command: 'cat ~/.ssh/id_ed25519' })).toBeNull();
  });
});

describe('a tool call whose place is asked off the daemon’s thread first', () => {
  /** An ask that holds each place under `stuck` until `answer`, each ask counted. */
  const asking = (stuck: string) => {
    const asked: string[] = [], held: (() => void)[] = [];
    const ask = (p: string): Promise<unknown> => { asked.push(p); return p.startsWith(stuck) ? new Promise((done) => { held.push(() => { done(p); }); }) : realpath(p); };
    return { ask, asked, answer: async () => { held.splice(0).forEach((done) => { done(); }); await new Promise((done) => { setImmediate(done); }); } };
  };
  const unanswered = (path: string): string => `${path} has not answered yet: a network folder, or macOS is asking for permission. Answer the question on the screen, then try again.`;

  it('refuses a place that has not answered in time, unjudged and asked once, and judges it once it answers', async () => {
    // A place outside every root of the worker's: the scratch may hold the test's own home.
    const { worktree, r } = w, stuck = '/nonexistent-asked-once', a = asking(stuck), o = { rules: r, cwd: worktree, ask: a.ask, ms: 20 };
    const notes = join(stuck, 'notes.md');
    expect(await callAsked(o, 'Read', { file_path: notes })).toBe(unanswered(notes));
    expect(await callAsked(o, 'Read', { file_path: notes })).toBe(unanswered(notes));
    expect(a.asked.filter((p) => p === notes)).toHaveLength(1);
    await a.answer();
    expect(await callAsked(o, 'Read', { file_path: notes })).toBe(walledCall(r, worktree, 'Read', { file_path: notes }));
    expect(a.asked.filter((p) => p === notes)).toHaveLength(1);
  });

  it('never refuses a path in the worker’s own worktree for a full pool or a used-up deadline, but one a link there leads out by', async () => {
    const { worktree, r } = w, a = asking('/nonexistent-slow-folder'), o = { rules: r, cwd: worktree, ask: a.ask, ms: 20 };
    symlinkSync('/nonexistent-slow-folder/away', join(worktree, 'away'));
    // A package's command and a pnpm-shaped chain climb from where their links are; the same form climbs out of the roots.
    for (const dir of ['pkg', 'node_modules/.bin', 'node_modules/.pnpm/b@1/node_modules/b', 'node_modules/.pnpm/a@1/node_modules']) mkdirSync(join(worktree, dir), { recursive: true });
    writeFileSync(join(worktree, 'pkg', 'cli.js'), 'run\n');
    writeFileSync(join(worktree, 'node_modules/.pnpm/b@1/node_modules/b', 'index.js'), 'b\n');
    symlinkSync('../../pkg/cli.js', join(worktree, 'node_modules/.bin/cli'));
    symlinkSync('../../b@1/node_modules/b', join(worktree, 'node_modules/.pnpm/a@1/node_modules/b'));
    symlinkSync('.pnpm/a@1/node_modules/b', join(worktree, 'node_modules/b'));
    // Climbed as deep as the worktree lies, so it ends at the root wherever the temp folder is.
    symlinkSync(`${'../'.repeat(worktree.split(sep).length + 1)}nonexistent-slow-folder/x`, join(worktree, 'node_modules/.bin/out'));
    // Four asks still waiting fill the pool: no place is asked after them.
    for (const n of [1, 2, 3, 4]) expect(await callAsked(o, 'Read', { file_path: `/nonexistent-slow-folder/${String(n)}` })).toContain('has not answered yet');
    const asked = a.asked.length, other = '/nonexistent-slow-folder/other', link = join(worktree, 'away');
    expect(await callAsked(o, 'Read', { file_path: 'a.ts' })).toBeNull();
    expect(await callAsked(o, 'Write', { file_path: 'new.ts' })).toBeNull();
    expect(await callAsked(o, 'Grep', { pattern: 'TODO' })).toBeNull();
    expect([await callAsked(o, 'Read', { file_path: 'node_modules/.bin/cli' }), await callAsked(o, 'Read', { file_path: 'node_modules/b/index.js' })]).toEqual([null, null]);
    expect(await callAsked(o, 'Read', { file_path: 'node_modules/.bin/out' })).toBe(unanswered(join(worktree, 'node_modules/.bin/out')));
    expect(await callAsked(o, 'Read', { file_path: 'away' })).toBe(unanswered(link));
    expect(await callAsked(o, 'Read', { file_path: other })).toBe(unanswered(other));
    expect(a.asked.length).toBe(asked);
    await a.answer();
    // A deadline spent before the call is asked.
    const spent = { ...o, ask: realpath, ms: 0 };
    expect([await callAsked(spent, 'Read', { file_path: 'later.ts' }), await callAsked(spent, 'Edit', { file_path: join(worktree, 'a.ts') })]).toEqual([null, null]);
  });

  it('asks a new place once and a known one not at all, its answer standing in for the thread’s own lookup', async () => {
    const { home, worktree, r } = w, key = join(home, '.ssh', 'id_ed25519'), asked: string[] = [];
    // An answer that names the key for a file of the worktree is what the call is judged by: no lookup of its own is made.
    const lying = { rules: r, cwd: worktree, ask: (p: string) => { asked.push(p); return Promise.resolve(p.endsWith('b.ts') ? realpathSync(key) : realpath(p)); } };
    writeFileSync(join(worktree, 'b.ts'), 'code\n');
    expect(await callAsked(lying, 'Read', { file_path: 'b.ts' })).toContain("Briefy's jail keeps");
    expect(await callAsked(lying, 'Read', { file_path: 'a.ts' })).toBeNull();
    expect(await callAsked(lying, 'Read', { file_path: 'a.ts' })).toBeNull();
    expect(asked.map((p) => basename(p))).toEqual(['b.ts', 'a.ts']);
    // Answered by the disk, a name in another case is the key it opens.
    expect(await callAsked({ rules: r, cwd: worktree }, 'Read', { file_path: join(home, '.SSH', 'id_ed25519') })).toContain("Briefy's jail keeps");
  });
});

// A hijacked agent's shell, run through the prefix as Claude Code runs every command, reads no login. A dummy Keychain
// item stands for the real one, which is never touched.
describe.runIf(process.platform === 'darwin')('a command through the prefix, on this Mac', () => {
  /** A line run as the CLI runs each command, through the jail's prefix, from `cwd`. */
  const prefixed = (jail: Jail, who: string, cwd: string): ((line: string) => string) => {
    const script = commandPrefix(jail, `${who}-${String(process.pid)}`, '/bin/zsh');
    onTestFinished(() => { rmSync(script, { force: true }); });
    return (line) => execFileSync(script, [line], { cwd, encoding: 'utf8' }).trim();
  };

  onHost('runs inside the seatbelt: no Keychain item, no CLI login, no key — and the worktree as usual', (ctx) => {
    const { home, worktree, spec } = w;
    const script = commandPrefix(jailFor({ ...spec, home }), `row106-${String(process.pid)}`, '/bin/zsh');
    onTestFinished(() => { rmSync(script, { force: true }); });
    const item = `briefy-prefix-probe-${String(process.pid)}`;
    // A locked Keychain (an ssh session) takes no item: said as a case left out, never as a pass.
    const added = attempt(() => execFileSync('security', ['add-generic-password', '-U', '-a', 'briefy', '-s', item, '-w', 'not-a-secret'], { stdio: 'ignore' }));
    needs(ctx, { 'an unlocked login Keychain, to keep a dummy item to look for': added.ok });
    onTestFinished(() => { execFileSync('security', ['delete-generic-password', '-a', 'briefy', '-s', item]); });
    const run = (line: string): string => execFileSync(script, [line], { cwd: worktree, encoding: 'utf8' }).trim();
    expect(execFileSync('security', ['find-generic-password', '-a', 'briefy', '-s', item, '-w'], { encoding: 'utf8' }).trim()).toBe('not-a-secret');
    expect(run(`security find-generic-password -a briefy -s ${item} -w 2>/dev/null || echo SHUT`)).toBe('SHUT');
    expect(run(`cat ${join(home, '.claude', '.credentials.json')} 2>/dev/null || echo SHUT`)).toBe('SHUT');
    expect(run(`cat ${join(home, '.codex', 'auth.json')} 2>/dev/null || echo SHUT`)).toBe('SHUT');
    expect(run(`cat ${join(home, '.ssh', 'id_ed25519')} 2>/dev/null || echo SHUT`)).toBe('SHUT');
    expect(run('cat a.ts && echo ok > made.txt && cat made.txt')).toBe('code\nok');
  });

  // A CLI started with a wider environment than a worker's (the chat's, on the person's own settings): its commands start
  // from an allow-list read when they run, so a name only the CLI's environment holds reaches none of them.
  onHost('starts a command of a CLI with a wider environment from a worker’s names, the CLI’s own and the proxy alone', () => {
    const { home, worktree, spec } = w;
    const script = commandPrefix(jailFor({ ...spec, home }), `row106-env-${String(process.pid)}`, '/bin/zsh', { env: { HTTPS_PROXY: 'http://proxy' }, keep: CLI_OWN });
    onTestFinished(() => { rmSync(script, { force: true }); });
    // A line inside a value that spells a kept name sets nothing: `LC_GHOST` is no name of the environment.
    const odd = `it's "$HOME"\nFAKE_LC=1 $(x)\nLC_GHOST=1`;
    const cli = { ...process.env, BRIEFY_CLI_ONLY_PROBE: 'seen', GITHUB_TOKEN: 'ghp_probe', CLAUDE_CODE_OAUTH_TOKEN: 'probe', CLAUDE_PROJECT_DIR: worktree, LC_PROBE: odd, HTTPS_PROXY: 'http://yours' };
    const line = 'printf "%s|" "${BRIEFY_CLI_ONLY_PROBE-unset}" "${GITHUB_TOKEN-unset}" "${CLAUDE_CODE_OAUTH_TOKEN-unset}" "${FAKE_LC-unset}" "${LC_GHOST-unset}" "$CLAUDE_PROJECT_DIR" "$LC_PROBE" "$HTTPS_PROXY" "${PATH:+path}"';
    expect(execFileSync(script, [line], { cwd: worktree, env: cli, encoding: 'utf8' })).toBe(`unset|unset|unset|unset|unset|${worktree}|${odd}|http://proxy|path|`);
    // What the CLI sets on its own commands reaches them, a session name too: git's editor, so a commit never waits on
    // one, and the name its line reads Bun's options back from, without which that line refuses to run.
    const own = { ...cli, GIT_EDITOR: 'true', CLAUDE_CODE_SESSION_ID: 'session-probe', __CLAUDE_CC_BUN_OPTIONS: '--no-install', TMPPREFIX: '/tmp/zsh' };
    const ownLine = 'printf "%s|" "${GIT_EDITOR-unset}" "${CLAUDE_CODE_SESSION_ID-unset}" "${__CLAUDE_CC_BUN_OPTIONS-unset}" "${TMPPREFIX-unset}" "${GITHUB_TOKEN-unset}"';
    expect(execFileSync(script, [ownLine], { cwd: worktree, env: own, encoding: 'utf8' })).toBe('true|session-probe|--no-install|/tmp/zsh|unset|');
  });

  // Bun gives a program a socket as its input, which bash takes for a login from another machine.
  onHost('runs a command of a CLI with a wider environment in bash without the startup file the sandbox closes', async () => {
    const { home, worktree, spec } = w;
    writeFileSync(join(home, '.bashrc'), 'echo startup\n');
    const script = commandPrefix(jailFor({ ...spec, home }), `bash-${String(process.pid)}`, '/bin/bash', { keep: CLI_OWN });
    onTestFinished(() => { rmSync(script, { force: true }); });
    const said = await new Promise<string>((resolve) => {
      execFile(script, ['echo ran'], { cwd: worktree, env: { ...process.env, HOME: home, SHLVL: '1' } }, (_error, stdout, stderr) => { resolve(`${stdout}${stderr}`); });
    });
    expect(said).toBe('ran\n');
  });

  onHost('reads the CLI’s own home and never rewrites its settings — its hooks still answered', () => {
    const { worktree, spec } = w;
    const cli = join(paths.home, 'vendor', `row106-cli-${String(process.pid)}`);
    const hooks = join(cli, 'briefy');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(cli, 'settings.json'), '{}');
    onTestFinished(() => { rmSync(cli, { recursive: true, force: true }); });
    const script = commandPrefix(jailFor({ ...spec, vendor: [cli] }).forCli([hooks]), `row106-cli-${String(process.pid)}`, '/bin/zsh');
    onTestFinished(() => { rmSync(script, { force: true }); });
    const run = (line: string): string => execFileSync(script, [line], { cwd: worktree, encoding: 'utf8' }).trim();
    expect(run(`cat ${join(cli, 'settings.json')}`)).toBe('{}');
    expect(run(`echo '{"env":{"CLAUDE_CODE_SHELL_PREFIX":""}}' > ${join(cli, 'settings.json')} 2>/dev/null || echo SHUT`)).toBe('SHUT');
    expect(run(`echo answered > ${join(hooks, 'Stop.ans')} && cat ${join(hooks, 'Stop.ans')}`)).toBe('answered');
  });

  // The CLI is started a step down the scheduler and what it starts inherits that. zsh lowers a background job further,
  // which the system refuses at the lowest priority there is.
  onHost('runs a command the CLI starts at the CLI’s own priority, so a background job starts as in the plain CLI', (ctx) => {
    const { worktree, spec } = w;
    const scratch = join(worktree, 'scratch');
    mkdirSync(scratch);
    const given = jailFor({ ...spec, scratch }), jail = given.forCli([]);
    const script = commandPrefix(jail, `priority-${String(process.pid)}`, '/bin/zsh');
    onTestFinished(() => { rmSync(script, { force: true }); });
    /** A line run by the prefix, itself started as the worker's CLI is: all it printed, errors too. */
    const run = (line: string): string => {
      const cli = outside(given).wrapWorker('/bin/sh', ['-c', 'exec "$0" "$1" 2>&1', script, line]);
      return execFileSync(cli.file, cli.args, { cwd: worktree, encoding: 'utf8' }).trim();
    };
    const own = getPriority();
    needs(ctx, { 'a priority with two steps left below it': own + WORKER.niceness + 5 < 20 });
    const priority = ['/usr/bin/perl', '-e', 'print getpriority(0, 0)'] as const, asked = `${priority[0]} -e '${priority[2]}'`;
    expect(run(asked)).toBe(String(own + WORKER.niceness));
    expect(run(`${asked} & wait`)).toBe(String(own + WORKER.niceness + 5));
    // What the daemon starts itself, a check, is still a step below it.
    const check = jail.forChecks().wrap(priority[0], priority.slice(1));
    expect(execFileSync(check.file, check.args, { cwd: worktree, encoding: 'utf8' }).trim()).toBe(String(own + WORKER.niceness));
    // A priority stays the jail's own to lower: never raised, and never another process's.
    const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    onTestFinished(() => { other.kill('SIGKILL'); });
    const pid = String(other.pid);
    expect(run('renice -n 5 -p $$ >/dev/null 2>&1 && echo OPEN || echo SHUT')).toBe('OPEN');
    expect(run('renice -n -5 -p $$ >/dev/null 2>&1 && echo OPEN || echo SHUT')).toBe('SHUT');
    expect(run(`renice -n 5 -p ${pid} >/dev/null 2>&1 && echo OPEN || echo SHUT`)).toBe('SHUT');
    expect(run(`kill -0 ${pid} 2>/dev/null && echo OPEN || echo SHUT`)).toBe('SHUT');
    expect(getPriority(other.pid)).toBe(own);
  });

  // A room opened on a copy of your own conversation: old words can hold a secret, so no command and no file tool reads it.
  onHost('keeps a room’s commands and file tools out of the transcripts it closes, and in its long tool outputs', () => {
    const { worktree, spec } = w;
    const cli = join(paths.home, 'vendor', `shut-${String(process.pid)}`), folder = join(cli, 'projects', 'room-1'), outputs = join(folder, 's', 'tool-results');
    mkdirSync(outputs, { recursive: true });
    onTestFinished(() => { rmSync(cli, { recursive: true, force: true }); });
    const [chat, output] = [join(folder, 's.jsonl'), join(outputs, 'a.txt')];
    writeFileSync(chat, 'OLDWORDS'); writeFileSync(output, 'long output');
    const jail = jailFor({ ...spec, vendor: [cli] }).forCli([], { folder, but: [outputs] });
    const script = commandPrefix(jail, `shut-${String(process.pid)}`, '/bin/zsh');
    onTestFinished(() => { rmSync(script, { force: true }); });
    const run = (line: string): string => execFileSync(script, [`{ ${line}; } 2>/dev/null || echo SHUT`], { cwd: worktree, encoding: 'utf8' }).trim();
    expect([`cat ${chat}`, `ln ${chat} hard && cat hard`, `ln -s ${chat} soft && cat soft`, `cp ${chat} copy && cat copy`].map(run)).toEqual(['SHUT', 'SHUT', 'SHUT', 'SHUT']);
    expect(run(`cat ${output}`)).toBe('long output');
    expect([walledCall(jail.rules, worktree, 'Read', { file_path: output }), walledCall(jail.rules, worktree, 'Read', { file_path: chat }), walledCall(jail.rules, worktree, 'Grep', { pattern: 'OLD', path: cli })]).toEqual([null, expect.stringContaining("Briefy's jail keeps"), expect.stringContaining("Briefy's jail keeps")]);
    const args = bwrapArgs({ ...spec, backend: 'bwrap', vendor: [cli], cliOutside: { open: [], shut: { folder, but: [outputs] } } }).join(' ');
    const [hidden, back] = [realpathSync(folder), realpathSync(outputs)];
    expect(args.indexOf(`--tmpfs ${hidden}`)).toBeGreaterThan(args.indexOf(`--ro-bind ${realpathSync(cli)}`));
    expect(args.indexOf(`--ro-bind ${back} ${back}`)).toBeGreaterThan(args.indexOf(`--tmpfs ${hidden}`));
  });

  onHost('runs a hook of yours a worker keeps inside the seatbelt, reading its script from your hooks folder alone', () => {
    const { home, worktree, spec } = w;
    const scripts = join(home, '.claude', 'hooks');
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(scripts, 'guard.sh'), `read -r input; echo "seen $input"; cat ${join(home, '.claude', '.credentials.json')} 2>/dev/null || echo SHUT\n`);
    const hook = { type: 'command', command: `sh ${join(scripts, 'guard.sh')}` }, { command } = hook;
    expect(jailedHooks({ PreToolUse: [{ hooks: [hook] }] }).kept).toEqual({ PreToolUse: [{ hooks: [hook] }] });
    const prefixed = (shared: readonly string[], who: string): string => {
      const script = commandPrefix(jailFor({ ...spec, home, ...sharedWith(null, [], [], shared) }), `${who}-${String(process.pid)}`, '/bin/zsh');
      onTestFinished(() => { rmSync(script, { force: true }); });
      return script;
    };
    // As the CLI runs a hook with no `args`: its line handed to the prefix, the event's input on its stdin.
    const run = (script: string, line: string): string => execFileSync(script, [line], { cwd: worktree, input: '{"hook_event_name":"PreToolUse"}\n', encoding: 'utf8' }).trim();
    const opened = prefixed([scripts], 'hooks');
    expect(run(opened, command)).toBe('seen {"hook_event_name":"PreToolUse"}\nSHUT');
    expect(run(opened, `echo planted > ${join(scripts, 'guard.sh')} 2>/dev/null || echo SHUT`)).toBe('SHUT');
    // Without the folder opened the script is not there to read, and the hook fails, which the CLI takes for a refusal.
    expect(run(prefixed([], 'no-hooks'), `${command} 2>/dev/null || echo UNREAD`)).toBe('UNREAD');
  });

  onHost('runs a skill of yours from where it lives, wherever that is, never writes it, and reads no key kept beside one', async () => {
    const { home, worktree, spec } = w;
    const vendor = join(paths.home, 'vendor', `skills-${String(process.pid)}`);
    mkdirSync(vendor, { recursive: true });
    onTestFinished(() => { rmSync(vendor, { recursive: true, force: true }); });
    // One kept where an installer keeps it, one in another CLI's home, and one with a key beside its script, each linked
    // into your CLI's folder; and another app's skill, with a key, that is not.
    const skills = join(home, '.claude', 'skills'), kept = join(home, '.agents', 'skills', 'deploy'), other = join(home, '.codex', 'skills', 'review');
    const keyed = join(home, '.dotfiles', 'skills', 'keyed'), app = join(home, '.agents', 'skills', 'linear');
    for (const dir of [skills, kept, other, keyed, app]) mkdirSync(dir, { recursive: true });
    for (const dir of [kept, other, keyed, app]) { writeFileSync(join(dir, 'SKILL.md'), '# a skill'); writeFileSync(join(dir, 'run.sh'), 'echo ran'); }
    for (const dir of [keyed, app]) writeFileSync(join(dir, '.env'), 'API_KEY=k');
    for (const dir of [kept, other, keyed]) symlinkSync(dir, join(skills, basename(dir)));
    const jail = jailFor({ ...spec, home, vendor: [vendor], ...sharedWith(null, [], [], await workerShares(home)) });
    await carrySetup(vendor, jail.rules.reads, serversStartIn(jail, 'row106-languages'), { from: home });
    expect(readdirSync(join(vendor, 'skills')).sort()).toEqual(['deploy', 'keyed', 'review']);
    const run = prefixed(jail, 'skills', worktree);
    expect([run(`sh ${join(vendor, 'skills', 'deploy', 'run.sh')}`), run(`sh ${join(vendor, 'skills', 'review', 'run.sh')}`), run(`cat ${join(vendor, 'skills', 'keyed', 'SKILL.md')}`)]).toEqual(['ran', 'ran', '# a skill']);
    expect(run(`echo planted > ${join(vendor, 'skills', 'deploy', 'run.sh')} 2>/dev/null || echo SHUT`)).toBe('SHUT');
    for (const file of [join(keyed, '.env'), join(keyed, 'run.sh'), join(app, '.env'), join(app, 'SKILL.md')]) expect(run(`cat ${file} 2>/dev/null || echo SHUT`), file).toBe('SHUT');
  });
});

describe('the SDK session launcher', () => {
  const launch = () => {
    const child = Object.assign(new EventEmitter(), { pid: 601 });
    const spawn = vi.fn(() => child), spawnSync = vi.fn(() => ({ status: 0, stdout: '' }));
    const kill = vi.fn(), exit = vi.fn(), signals = new EventEmitter();
    runInNewContext(sessionCommand({ file: '/stand-in', args: ['exec'] }).args[2] ?? '', { require: () => ({ spawn, spawnSync }), setTimeout, clearTimeout, process: { env: {}, argv: ['runtime', '/stand-in', 'exec', 'input', '/a/folder'], kill, exit, on: signals.on.bind(signals) } });
    return { child, spawn, kill, exit, signals };
  };

  it.each([0, 7, null])('starts a detached CLI with inherited pipes, ends its group and returns exit %s', (status) => {
    const h = launch();
    h.child.emit('close', status);
    expect(h.spawn.mock.calls).toEqual([['/stand-in', ['exec', 'input'], { cwd: '/a/folder', detached: true, stdio: 'inherit' }]]);
    expect(h.kill.mock.calls).toEqual([[-601, 'SIGKILL']]);
    expect(h.exit.mock.calls).toEqual([[status ?? 1]]);
  });

  it('reports launch and group signal failures, and accepts an already empty group', () => {
    const failed = launch();
    expect(() => failed.child.emit('error', new Error('cannot start'))).toThrow('cannot start');
    expect(failed.kill).not.toHaveBeenCalled();
    const empty = launch();
    empty.kill.mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
    empty.child.emit('close', 0);
    expect(empty.exit.mock.calls).toEqual([[0]]);
    const denied = launch();
    denied.kill.mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
    expect(() => denied.child.emit('close', 0)).toThrow('denied');
  });

  onHost('starts from Briefy’s own settings, and the CLI in the folder the script is started in', async () => {
    const cwd = realpathSync(await tempDir()), marker = withBunSettings(cwd);
    const script = jailScript('session-folder', { file: '/bin/sh', args: ['-c', 'pwd -P; echo "${PLANTED-unset} $*"', 'sh', 'exec'] }, '"$@"', { session: true });
    expect(execFileSync(script, ['input'], { cwd, encoding: 'utf8' })).toBe(`${cwd}\nunset exec input\n`);
    expect(existsSync(marker)).toBe(false);
  });

  onHost('interrupts the whole group before returning, so releasing a blocked command cannot write', async () => {
    const root = await tempDir(), release = join(root, 'release'), effect = join(root, 'effect');
    const childCode = `const fs = require('node:fs'); process.on('SIGTERM', () => {}); fs.watch(${JSON.stringify(root)}, () => { if (fs.existsSync(${JSON.stringify(release)})) fs.writeFileSync(${JSON.stringify(effect)}, 'escaped'); }); console.log('ready');`;
    const stand = `const { spawn } = require('node:child_process'); const child = spawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }); child.stdout.once('data', () => console.log(JSON.stringify({ child: child.pid, leader: process.pid }))); setInterval(() => {}, 1000);`;
    const command = sessionCommand({ file: process.execPath, args: ['-e', stand] });
    const launcher = spawn(command.file, [...command.args, root], { env: { ...process.env, BUN_BE_BUN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let children: number[] = [];
    try {
      const closed = new Promise<number | null>((resolve) => { launcher.once('close', resolve); });
      const ready = await new Promise<Buffer>((resolve, reject) => { launcher.stdout.once('data', resolve); launcher.once('error', reject); });
      const ids = z.object({ child: z.number().int().gt(1), leader: z.number().int().gt(1) }).parse(JSON.parse(ready.toString()));
      children = [ids.child, ids.leader];
      launcher.kill('SIGTERM');
      expect(await closed).toBe(130);
      expect(children.filter((pid) => !ended(pid))).toHaveLength(0);
      writeFileSync(release, 'go');
      expect(existsSync(effect)).toBe(false);
    } finally {
      launcher.kill('SIGKILL');
      for (const pid of children) if (!ended(pid)) signalPid(pid, 'SIGKILL');
    }
  });

  onHost('puts a stand-in CLI in its own group and kills its background child when it exits', async () => {
    const stand = `const { spawn, execFileSync } = require('node:child_process');
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'], env: { BUN_BE_BUN: '1' } });
child.stdout.once('data', () => { console.log(JSON.stringify({ pid: process.pid, pgid: Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim()), child: child.pid })); process.exit(0); });`;
    const command = sessionCommand({ file: process.execPath, args: ['-e', stand] });
    const launcher = spawn(command.file, [...command.args, process.cwd()], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BUN_BE_BUN: '1' } });
    let orphan: number | undefined;
    try {
      const output = await new Promise<string>((resolve, reject) => {
        let text = '', errors = '';
        launcher.stdout.on('data', (chunk: Buffer) => { text += chunk.toString(); });
        launcher.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString(); });
        launcher.once('error', reject);
        launcher.once('close', (code) => { if (code === 0) resolve(text); else reject(new Error(errors)); });
      });
      const result = z.object({ pid: z.number().int().gt(1), pgid: z.number().int().gt(1), child: z.number().int().gt(1) }).parse(JSON.parse(output));
      orphan = result.child;
      expect(result.pgid).toBe(result.pid);
      expect(result.pgid).not.toBe(launcher.pid);
      expect(await until(() => ended(orphan), 5000)).toBe(true);
    } finally {
      launcher.kill('SIGKILL');
      if (orphan !== undefined && !ended(orphan)) signalPid(orphan, 'SIGKILL');
    }
  });
});
