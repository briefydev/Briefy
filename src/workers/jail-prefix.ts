// **A CLI outside the jail, every command it runs inside it** (task row 106, 2026-10-09). Claude Code keeps your login in
// the Keychain (macOS) or `~/.claude/.credentials.json` (Linux), and Anthropic's terms forbid Briefy reading it, so the CLI
// itself must reach it — and a jail that opened it to the CLI opened it to every process inside (measured: a dummy
// Keychain item, readable by a zsh in the jail the moment `~/Library/Keychains` was opened). So the CLI runs as your own
// `claude` does, and each command it starts — its Bash tool, its hooks, its status line, the stdio MCP servers it starts —
// enters the jail through the CLI's own documented switch, `CLAUDE_CODE_SHELL_PREFIX` ("Command prefix that wraps shell
// commands Claude Code spawns", code.claude.com/docs/en/env-vars). Measured with one real turn on 2.1.295: the turn ran on
// your login, and its Bash call found neither the dummy item nor `~/.codex/auth.json` nor `~/.claude`.
//
// **Its own home, theirs to read only** (`Jail.forCli`): the CLI's settings could name another prefix in their `env`, so
// its commands and its file tools write nothing of its home but its hooks' folder and its plans. Measured on 2.1.295: a
// command's write to its `settings.json` refused, its Bash run as before — the CLI writes its own shell snapshot itself.
//
// The CLI hands the script its whole shell line as `$1` ("including environment setup": it sources its shell snapshot
// first), so the script runs `$1` with the shell the CLI wrote it for.
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { quoted } from '../core/shell.js';
import { BE_BUN, codeOnRuntime, WITH_FOLDER, type Command } from '../core/runtime.js';
import { isObject } from '../core/schema.js';
import type { Jail, Jailed } from './jail.js';
import { spawnEnv, WORKER_NAMES, type Names } from './env.js';
import { pendingOf, wholeWritten } from './jail-written.js';
import type { TerminalEnvironment } from './terminal-env.js';

/** The shells the CLI writes its lines for: bash and zsh alone ("Other shells such as fish are not supported"). */
const SHELLS: readonly string[] = ['zsh', 'bash'];
const FALLBACKS: readonly string[] = ['/bin/zsh', '/bin/bash', '/usr/bin/zsh', '/usr/bin/bash'];

/** The shell a command runs in: your `$SHELL` where it is bash or zsh, as the CLI itself picks; else the first there is. */
const commandShell = (env: Readonly<Record<string, string | undefined>> = process.env): string => {
  const yours = env['SHELL'] ?? '';
  if (yours !== '' && SHELLS.includes(basename(yours)) && existsSync(yours)) return yours;
  return FALLBACKS.find((file) => existsSync(file)) ?? '/bin/sh';
};

const OWNER_RUNS = 0o700;

/** The SDK accepts only an executable path and cannot request a session. This stand-in launcher gives the real CLI
 *  a detached session with inherited pipes. Its remaining group ends even when the CLI exits before its children.
 *  On 0.160.0 and 0.166.0 (2026-11-18), spawnSync kept the SDK's abort from reaching that session. Listen while
 *  the CLI runs, forward interruption to its group, and reap it before closing the inherited stream. Command
 *  prefixes do not use this launcher. */
const SESSION = `const { spawn, spawnSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const receipt = process.env.BRIEFY_SESSION_RECEIPT;
const record = (state) => { if (receipt) writeFileSync(receipt, state); };
record('running');
const cwd = process.argv.pop();
const child = spawn(process.argv[1], process.argv.slice(2), { cwd, detached: true, stdio: 'inherit' });
let stopped = false, force, members = [];
const table = () => {
  const result = spawnSync('ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart='], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Cannot verify that the CLI processes ended: ' + result.stderr);
  return result.stdout.trim().split('\\n').filter(Boolean).map((line) => { const [pid, parent, group, state, ...start] = line.trim().split(/\\s+/); return { pid: Number(pid), parent: Number(parent), group: Number(group), state, start: start.join(' ') }; });
};
const kill = (pid, name) => { try { process.kill(pid, name); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
const alive = () => table().filter((now) => !now.state.startsWith('Z') && members.some((was) => was.pid === now.pid && was.start === now.start));
const signal = (name) => {
  if (!child.pid) return;
  if (!stopped) { kill(-child.pid, name); return; }
  const current = alive(), groups = new Set(current.filter((p) => members.some((m) => m.pid === p.group)).map((p) => p.group));
  for (const group of groups) kill(-group, name);
  for (const p of current) if (!groups.has(p.group)) kill(p.pid, name);
};
const stop = () => {
  if (stopped) return;
  const rows = table(), ids = new Set([child.pid]);
  let previous;
  do { previous = ids.size; for (const p of rows) if (ids.has(p.parent)) ids.add(p.pid); } while (ids.size !== previous);
  members = rows.filter((p) => ids.has(p.pid)); stopped = true;
  signal('SIGTERM'); force = setTimeout(() => signal('SIGKILL'), 500);
};
process.on('SIGTERM', stop); process.on('SIGINT', stop);
child.once('error', (error) => { record('ended'); throw error; });
child.once('close', (status) => {
  clearTimeout(force); signal('SIGKILL');
  const deadline = Date.now() + 5000;
  const wait = () => {
    const left = stopped ? alive() : table().filter((p) => p.group === child.pid && !p.state.startsWith('Z'));
    if (left.length === 0) { record('ended'); process.exit(stopped ? 130 : status ?? 1); }
    else if (Date.now() >= deadline) throw new Error('CLI process group did not end');
    else setTimeout(wait, 25);
  };
  wait();
});`;

/** Its last argument is the folder the CLI starts in (`WITH_FOLDER`). */
export const sessionCommand = (jailed: Jailed): Command => codeOnRuntime(SESSION, [jailed.file, ...jailed.args]);

/** What a script that starts a CLI through that launcher sets for the launcher, and the CLI inherits. */
export const SESSION_NAMES: readonly string[] = [BE_BUN, 'BRIEFY_SESSION_RECEIPT'];

const EXIT_WAIT_MS = 10_000;
const EXIT_POLL_MS = 25;
/** The SDK can close its iterator before an aborted child exits. Only the launcher can attest its cleanup finished. */
export const sessionEnded = async (script: string): Promise<void> => {
  const deadline = Date.now() + EXIT_WAIT_MS;
  for (;;) {
    const state = await wholeWritten(`${script}.exit`).then(String, (cause: unknown) => { if (isObject(cause) && cause['code'] === 'ENOENT') return 'not-started'; throw cause; });
    if (state === 'ended' || state === 'not-started') return;
    if (Date.now() >= deadline) throw new Error('Codex launcher did not confirm that its owned processes ended.');
    await new Promise((resolve) => { setTimeout(resolve, EXIT_POLL_MS); });
  }
};

/** What a jail script is told past the jailed command: `env`, set for what it runs over what the CLI's own environment
 *  says; `keep`, where that environment is held to a worker's names (`keptOnly`), the names it keeps past those; `first`,
 *  shell lines run ahead of it (`terminal-env.ts givenBack`). */
type ScriptOptions = { readonly note?: string; readonly first?: string | undefined; readonly session?: boolean; readonly env?: Readonly<Record<string, string>>; readonly keep?: Names };

/** A word in any case, anywhere in a name, as a `case` pattern: `KEY` is `*[Kk][Ee][Yy]*`. */
const anyCase = (word: string): string => `*${Array.from(word, (c) => (c.toLowerCase() === c.toUpperCase() ? c : `[${c.toUpperCase()}${c.toLowerCase()}]`)).join('')}*`;
const patterns = (n: Names): readonly string[] => [...n.names, ...n.prefixes.map((p) => `${p}*`)];

/** How deep in shells a command is. Without it bash takes itself for a login from another machine wherever its input is a
 *  socket, and reads `~/.bashrc`, which the jail closes: an error line under every command. */
const DEPTH = 'SHLVL';

/** **The CLI's environment held to an allow-list**, read when the line runs: a name its settings or the CLI itself set
 *  is one Briefy never sees, so no list of names to drop could hold it. Each name `env` shows is kept where it is one of
 *  `also`'s whole names, the CLI's own, or where a worker's rules (`env.ts WORKER_NAMES`) or `also`'s prefixes keep it
 *  and it is not shaped like a secret; gathered as the arguments `env -i` starts the command with. A name only a line
 *  inside another's value spells is not set, so it is not made empty. The line, `$1`, is kept aside first. */
const keptOnly = (also: Names): string => {
  const { kept, secret } = WORKER_NAMES;
  const secretShaped = [...secret.words.map(anyCase), ...secret.prefixes.map((p) => `${p}*`)];
  const keep = `eval "[ -z \\"\\\${$name+set}\\" ] || set -- \\"\\$@\\" \\"$name=\\\${$name}\\""`;
  const own = also.names.length === 0 ? '' : `${also.names.join('|')}) ${keep} ;; `;
  return [
    'line=$1',
    'set --',
    `for name in $(command -p env | command -p sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p'); do`,
    `  case $name in ${own}${secretShaped.join('|')}) ;; ${[...patterns(kept), DEPTH, ...also.prefixes.map((p) => `${p}*`)].join('|')}) ${keep} ;; esac`,
    'done',
    '',
  ].join('\n');
};

/** Where a script of Briefy's is kept, by name, and one written there, which its user alone can read or run. */
export const scriptFile = (name: string): string => join(paths.home, 'jails', `${name}.sh`);
export const writeScript = (script: string, text: string): string => {
  mkdirSync(dirname(script), { recursive: true });
  const pending = pendingOf(script);
  writeFileSync(pending, `#!/bin/sh\n${text}`, { flag: 'wx', mode: OWNER_RUNS });
  renameSync(pending, script);
  return script;
};

const headOf = ({ note, first = '' }: ScriptOptions): string => `${note === undefined ? '' : `# ${note}\n`}${first}`;

/** **A one-line script that enters the jail** — a CLI's own (`codex.ts`), or the prefix for a CLI's commands — under
 *  Briefy's home, which the jail hides: `exec` of the jailed command, `tail` after it ("$@", or "$1"). One that keeps
 *  only some names takes the line alone, as `$1`. Written again under its name, it is replaced whole: a command starting
 *  meanwhile runs the old script or the new one, never half of one. */
export const jailScript = (name: string, jailed: Jailed, tail: string, options: ScriptOptions = {}): string => {
  const { session = false, env = {}, keep } = options;
  const script = scriptFile(name);
  const set = Object.entries(env).map(([key, value]) => `${key}=${quoted(value)} `).join('');
  const prefix = `${set}${session ? `${BE_BUN}=1 BRIEFY_SESSION_RECEIPT=${quoted(`${script}.exit`)} ` : ''}`;
  // `env` sets in order, so what is set here wins over a name kept.
  const start = keep === undefined ? `${prefix}exec ` : `${keptOnly(keep)}exec env -i "$@" ${prefix}`;
  const [run, last] = session ? [sessionCommand(jailed), WITH_FOLDER] : [jailed, tail];
  const command = [run.file, ...run.args];
  return writeScript(script, `${headOf(options)}${start}${command.map(quoted).join(' ')} ${keep === undefined ? last : '"$line"'}\n`);
};

/** What a CLI's commands alone are told: `env`, such as their proxy; `keep`, where the CLI's own environment is wider
 *  than a worker's, the names they keep of it past a worker's; `first`, what an open worker's run before them. */
type Told = Pick<ScriptOptions, 'env' | 'keep' | 'first'>;

/** The prefix for one worker, room or chat: the line the CLI hands it, run by `shell` inside `jail`, every process under
 *  it the jail's. */
export const commandPrefix = (jail: Jail, who: string, shell: string, told: Told = {}): string => jailScript(`${who}-commands`, jail.wrap(shell, ['-c']), '"$1"', { note: `Every command ${who}'s CLI runs, in Briefy's jail (CLAUDE_CODE_SHELL_PREFIX).`, ...told });

/** What a Claude Code outside the jail is started with so its commands are inside it: the prefix, and the shell it writes
 *  its lines for named, so the two can never differ. `terminal`: an open worker's, whose own shell that is. */
export const jailedCommands = (jail: Jail, who: string, told: Told = {}, terminal?: TerminalEnvironment): Readonly<Record<string, string>> => {
  const shell = commandShell(spawnEnv({ port: 0, jail, terminal }));
  return { CLAUDE_CODE_SHELL: shell, CLAUDE_CODE_SHELL_PREFIX: commandPrefix(jail, who, shell, told) };
};
