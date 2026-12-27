// The environment of the terminal a line was typed in, held for the work that line asks for. It stays in the daemon's
// memory: printed, copied or made into JSON, one of these shows no variable, so no row, event or log line can hold a value.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { SpawnOptions } from './adapter.js';
import type { Names } from './env.js';
import { BORN, OWNER } from './owner-mark.js';

const NUL = '\0';
/** What a process can be started with: anything else never came from one. */
const startable = z.record(
  z.string().refine((name) => name !== '' && !name.includes('=') && !name.includes(NUL)),
  z.string().refine((value) => !value.includes(NUL)),
);

export class TerminalEnvironment {
  readonly #variables: Readonly<Record<string, string>>;

  private constructor(variables: Readonly<Record<string, string>>) {
    this.#variables = variables;
  }

  /** The environment as a client sent it (`env.shell`); undefined where it is none. */
  static from(sent: unknown): TerminalEnvironment | undefined {
    const read = startable.safeParse(sent);
    return read.success ? new TerminalEnvironment(read.data) : undefined;
  }

  /** The variables themselves, for the process started with them and for nothing else. */
  variables(): Readonly<Record<string, string>> {
    return { ...this.#variables };
  }

  /** Whether `other` holds the same variables with the same values: a terminal that connects again sends them anew. */
  sameAs(other: TerminalEnvironment): boolean {
    return isDeepStrictEqual(this.#variables, other.#variables);
  }
}

/** What a Claude Code session marks the shells it opens with: `CLAUDECODE`, `CLAUDE_CODE_*` and the rest of `CLAUDE_*`
 *  (`CLAUDE_AGENT_SDK_VERSION` among them), and `AI_AGENT`. Not `CLAUDE_CONFIG_DIR`: a session only hands on the one
 *  you set, where your own CLI keeps its home, and the daemon reads it (`login-homes.ts claudeHome`, `sharedLogin`). */
const SESSION_MARK = /^(?:CLAUDECODE|AI_AGENT|CLAUDE_(?!CONFIG_DIR$).*)$/u;

/** `base` without a Claude Code session's marks, every other entry as it was — a copy, so `base` is not touched.
 *  **A daemon carries none of them** (S144, 2026-10-16): a client run in a terminal a session opened started daemons
 *  that `ps eww` showed carrying them, and each daemon handed them on to its update's successor, so a clean-env
 *  restart never cleared them. Not a worker's scrub: the SDK sets that env itself (`claude-code.ts cliEnv`). */
export const withoutSession = <V extends string | undefined>(base: Readonly<Record<string, V>>): Record<string, V> => Object.fromEntries(Object.entries(base).filter(([name]) => !SESSION_MARK.test(name)));

/** Of a terminal's variables, those that say where it stood and what it was itself started by: the repository git was told
 *  to work on there (`git rev-parse --local-env-vars`, its config apart), its folders, and a Briefy's own marks. */
const OF_THE_TERMINAL: Names = {
  names: ['PWD', 'OLDPWD', 'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_REPLACE_REF_BASE'],
  prefixes: ['BRIEFY_'],
};
const isOf = ({ names, prefixes }: Names, name: string): boolean => names.includes(name) || prefixes.some((p) => name.startsWith(p));

/** **Where one vendor's CLI is started apart from the user's terminal.** Its commands are not: each gets the terminal's own
 *  back (`givenBack`). */
export type CliNames = {
  /** What the CLI reads a login, an address or a mode of its own from: left out of its process. */
  readonly leftOut: Names;
  /** Of those, what its process keeps. */
  readonly kept: readonly string[];
  /** The names Briefy sets for the CLI alone, its home among them: a command has the terminal's of each, or none. `PATH`, where
   *  the CLI can start a command by a login shell, whose files change it: a command has the one the CLI was started with. */
  readonly sets: readonly string[];
  /** Set in the terminal, it asks this CLI to give its commands no login: they get nothing of `leftOut` back. */
  readonly scrubs?: string;
};

/** The CLI reaches Briefy at this machine's own address, which a proxy the terminal names must not be asked for. */
const UNPROXIED = ['NO_PROXY', 'no_proxy'] as const;
const LOOPBACK = 'localhost,127.0.0.1,::1';
/** `*` alone keeps every host off a proxy, and only alone. */
const withLoopback = (hosts: string): string => (hosts === '' ? LOOPBACK : hosts.trim() === '*' ? hosts : `${hosts},${LOOPBACK}`);
/** The mark of a process whose commands have variables to get back, and the start of the name each one is carried under. */
const TYPED = 'BRIEFY_TYPED';
/** A name a shell can set. */
const SHELL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

type Variables = Readonly<Record<string, string>>;
/** Either is set on an open worker alone. */
type OpenStart = Pick<SpawnOptions, 'terminal' | 'asYou'>;
/** The terminal's variables as a command typed there gets them, but for where that terminal stood. */
const typedIn = (terminal: TerminalEnvironment): Variables => {
  const typed = terminal.variables(), own = 'CLAUDECODE' in typed ? withoutSession(typed) : typed;
  return Object.fromEntries(Object.entries(own).filter(([name]) => !isOf(OF_THE_TERMINAL, name)));
};
const isApart = (cli: CliNames, name: string): boolean => isOf(cli.leftOut, name) && !cli.kept.includes(name);
/** Whether a variable set in the terminal is the same in the CLI's own process, and so in what that process starts itself. */
export const reachesCli = (cli: CliNames, name: string): boolean => !isOf(OF_THE_TERMINAL, name) && !isApart(cli, name) && !cli.sets.includes(name);
const isScrubbed = (typed: Variables, { scrubs }: CliNames): boolean => scrubs !== undefined && (typed[scrubs] ?? '') !== '';
const carriedOf = (typed: Variables, cli: CliNames): readonly string[] => {
  const scrubbed = isScrubbed(typed, cli);
  return Object.keys(typed).filter((name) => SHELL_NAME.test(name) && (isApart(cli, name) ? !scrubbed : cli.sets.includes(name) || UNPROXIED.some((u) => u === name)));
};

/** The CLI's own process: without what is `leftOut`, and with that carried for its commands under names nothing reads. */
const cliEnv = (typed: Variables, cli: CliNames): Variables => {
  const listed = typed['no_proxy'] ?? typed['NO_PROXY'] ?? '';
  return {
    ...Object.fromEntries(Object.entries(typed).filter(([name]) => !isApart(cli, name))),
    ...Object.fromEntries(UNPROXIED.map((name) => [name, withLoopback(typed[name] ?? listed)])),
    ...Object.fromEntries(carriedOf(typed, cli).map((name) => [`${TYPED}_${name}`, typed[name] ?? ''])),
    [TYPED]: '1',
  };
};

/** **What a process of an open worker starts with**: every variable of the terminal its work was typed in, as that shell
 *  hands them to a command. `cli`: for a vendor's CLI, so the login chosen in Briefy is the one that pays. The marks are
 *  this daemon's, which ends what it started by them. */
export const terminalEnv = (terminal: TerminalEnvironment, cli?: CliNames): Record<string, string> => {
  const typed = typedIn(terminal), marks = [OWNER, BORN].flatMap((name) => { const value = process.env[name]; return value === undefined ? [] : [[name, value] as const]; });
  return { ...(cli === undefined ? typed : cliEnv(typed, cli)), ...Object.fromEntries(marks) };
};

const PATH = 'PATH';
const unsetBy = (cli: CliNames): readonly string[] => cli.sets.filter((name) => name !== PATH);
const exported = (name: string): string => `export ${name}="$${TYPED}_${name}"; unset ${TYPED}_${name}`;
/** What the CLI of an open worker whose terminal is not held is started with beside `env`: its PATH, for its commands. */
export const pathCarried = ({ terminal, asYou }: OpenStart, env: Variables): Variables =>
  (terminal !== undefined || asYou === undefined || env[PATH] === undefined ? {} : { [`${TYPED}_${PATH}`]: env[PATH] });

/** The shell lines a CLI's command runs first, for sh, bash and zsh: what Briefy set for the CLI goes, and the terminal's own
 *  variables are back under their names. They hold names and no value, and do nothing in a shell they already ran above. With
 *  no `terminal` held, what Briefy set goes all the same: unset, as a program can take an empty address literally. */
export const givenBack = (terminal: TerminalEnvironment | undefined, cli: CliNames): string => (terminal === undefined ? `unset ${unsetBy(cli).join(' ')}\nif [ -n "\${${TYPED}_${PATH}+set}" ]; then ${exported(PATH)}; fi\n` : [
  `if [ -n "\${${TYPED}+set}" ]; then`,
  `  unset ${[TYPED, ...UNPROXIED, ...unsetBy(cli)].join(' ')}`,
  ...carriedOf(typedIn(terminal), cli).map((name) => `  ${exported(name)}`),
  'fi',
  '',
].join('\n'));
/** Those lines for an open worker, whether or not its terminal's environment is held; none for a sandboxed one. */
export const openFirst = ({ terminal, asYou }: OpenStart, cli: CliNames): string | undefined =>
  (terminal === undefined && asYou === undefined ? undefined : givenBack(terminal, cli));

/** **What the terminal sets and a CLI started with `env` does not have, or has as Briefy sets it**, by name alone. `holds`:
 *  names whose value reaches the CLI another way. `back`: false where its commands do not get them back either. */
export const apartSaid = (terminal: TerminalEnvironment | undefined, cli: CliNames, env: Readonly<Record<string, string | undefined>>, { holds = [], back = true }: { readonly holds?: readonly string[]; readonly back?: boolean } = {}): readonly string[] => {
  if (terminal === undefined) return [];
  const typed = typedIn(terminal), carried = back ? carriedOf(typed, cli) : [];
  const apart = Object.keys(typed).filter((name) => (isApart(cli, name) || cli.sets.includes(name)) && !holds.includes(name) && env[name] !== typed[name]);
  const line = (names: readonly string[], commands: string): readonly string[] =>
    (names.length === 0 ? [] : [`set in the terminal this task was typed in, and left out of this worker’s CLI or replaced by Briefy’s own: ${names.join(', ')} — ${commands}`]);
  return [
    ...line(apart.filter((name) => carried.includes(name)), 'its commands have the terminal’s'),
    ...line(apart.filter((name) => !carried.includes(name)), `its commands do not have the terminal’s either${isScrubbed(typed, cli) ? `, as ${cli.scrubs ?? ''} is set there` : ''}`),
  ];
};

/** The variables that say which window a shell is in, how deep in shells it is, and its last command: two windows never agree
 *  on them, and a check has no window. Not those another program finds a window to act on by (`TMUX_PANE`, `KITTY_WINDOW_ID`). */
const OF_THE_WINDOW: readonly string[] = ['TERM_SESSION_ID', 'ITERM_SESSION_ID', 'SHLVL', '_'];
/** `env` as every window with the same other variables has it: of those, that they are set and not to what. */
export const inAnyWindow = (env: Variables): Variables => Object.fromEntries(Object.entries(env).map(([name, value]) => [name, OF_THE_WINDOW.includes(name) ? '' : value]));
