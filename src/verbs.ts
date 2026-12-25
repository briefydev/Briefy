// `briefy <verb>`: the command line, read once (M15, the launch audit 2026-09-14). Every verb used to be found by
// `argv.includes`, and a line nothing matched opened the client — so `briefy help`, `briefy status` or a typo'd
// flag started a daemon and a full screen, with no terminal, and hung. A verb is the first word or nothing. This file
// loads nothing (task row 128): `cli.ts` reads the word here before any verb's modules are loaded.
import type { Result } from './core/result.js';

export type Verb = 'open' | 'pick' | 'help' | 'version' | 'keys' | 'screens' | 'doctor' | 'install' | 'uninstall' | 'memory' | 'relay' | 'pair' | 'stop' | 'restart' | 'setup' | 'browser' | 'device' | 'outside' | 'daemon' | 'site-eval' | 'say' | 'mcp' | 'socket' | 'login' | 'keeper' | 'update' | 'lid' | 'menu';

/** A line briefy cannot read exits 2, the shell's usage convention — apart from 1, a command that ran and failed. */
export const USAGE_EXIT = 2;

/** `host`: the machine `briefy --host` opens the client on (`host.ts`); absent, this one. */
export type Parsed = { readonly kind: 'verb'; readonly verb: Verb; readonly host?: string } | { readonly kind: 'unknown'; readonly word: string };

/** The words, each once; `open` has none — it is what no word means. The last three are the program's own (T13):
 *  `daemon` is what the client and the supervisors start, `site-eval` the child a site module runs in — on the
 *  compiled binary there is no file to run for either, so both are verbs of the one file there is — and `socket`
 *  is what `briefy --host` runs on the other machine, over ssh. */
const WORDS: ReadonlySet<string> = new Set<Verb>(['pick', 'help', 'keys', 'screens', 'doctor', 'install', 'uninstall', 'memory', 'relay', 'pair', 'stop', 'restart', 'setup', 'browser', 'device', 'outside', 'daemon', 'site-eval', 'say', 'mcp', 'socket', 'login', 'keeper', 'update', 'lid', 'menu']);
const isWord = (word: string): word is Verb => WORDS.has(word);

/** What the client itself reads (`engine/picker.ts` `wantsTui`). Anything else after `briefy` or `briefy pick` is a
 *  mistake, and a mistake answered with a full screen is the one this file exists to end. */
const CLIENT_FLAGS: ReadonlySet<string> = new Set(['--tui']);
/** The client's one flag with a word of its own: the machine whose daemon it opens on. */
const HOST = '--host';

const verb = (v: Verb): Parsed => ({ kind: 'verb', verb: v });

/** The client's arguments, all of which must be its own flags: the first one that is not is the word refused.
 *  `--host` takes the next word as the machine; one that is missing, or is itself a flag, is refused. */
const client = (v: Verb, rest: readonly string[]): Parsed => {
  const at = rest.indexOf(HOST);
  const host = at < 0 ? undefined : rest[at + 1];
  if (at >= 0 && (host === undefined || host.startsWith('-'))) return { kind: 'unknown', word: `${HOST} with no machine after it (briefy --host user@machine)` };
  const stray = rest.filter((_, i) => at < 0 || (i !== at && i !== at + 1)).find((a) => !CLIENT_FLAGS.has(a));
  if (stray !== undefined) return { kind: 'unknown', word: stray };
  return host === undefined ? verb(v) : { kind: 'verb', verb: v, host };
};

/** `args` is `process.argv.slice(2)`. Help and version answer wherever their flag stands, as they always have;
 *  every other verb's own arguments are that verb's business. */
export const parseVerb = (args: readonly string[]): Parsed => {
  if (args.includes('--help') || args.includes('-h')) return verb('help');
  if (args.includes('--version') || args.includes('-v')) return verb('version');
  const [first, ...rest] = args;
  if (first === undefined || first.startsWith('-')) return client('open', args);
  if (!isWord(first)) return { kind: 'unknown', word: first };
  return first === 'pick' ? client('pick', rest) : verb(first);
};

/** A line on stderr and exit 1 — the verb did not do what it says — as what an async verb returns. */
export const failed = (line: string): Promise<void> => {
  process.stderr.write(`${line}\n`);
  process.exitCode = 1;
  return Promise.resolve();
};

/** A verb that answers in one line: on stdout when it did what it says, on stderr with exit 1 when it did not. */
export const oneLine = async (answer: Promise<Result<string, string>>): Promise<void> => {
  const said = await answer;
  if (said.ok) process.stdout.write(`${said.value}\n`);
  else process.stderr.write(`${said.error}\n`);
  process.exitCode = said.ok ? 0 : 1;
};

export const HELP = [
  'briefy            open the client in this repo (starts the daemon if needed)',
  'briefy pick       choose the front model again',
  'briefy --host <machine>   the client here on the daemon on another machine, over your ssh: its tasks, jail, worktrees and logins stay there (also: briefy pick --host <machine>)',
  'briefy stop       stop the daemon (--force when tasks are running) · briefy restart  stop it and start a fresh one (--if-no-card: not while a card waits on you)',
  'briefy menu on|off   the Briefy icon in the Mac menu bar, with what it is doing and Stop Briefy: back, or hidden',
  'briefy say "<line>" [--task] [--wait] [--timeout <s>] [--request-id <id>] [--json]   one line to the front from a shell: the reply back; --task files it as work; --wait blocks until the task it filed ends and prints its branch and sha (a card on the way: answered right there at a terminal, else printed with where the person answers it, exit 1); --timeout bounds the wait; --request-id names the line, so a retry is answered once — alone, it says what became of that line; --json for another program',
  '                  say exits 0 done or answered · 1 failed, or a card · 2 usage · 69 the daemon cannot be reached · 75 paused, /resume carries it on · 124 --timeout ran out · 130 ^C at a card',
  'briefy mcp        Briefy as an MCP server on stdin/stdout, for any agent that speaks MCP: say, wait, board',
  'briefy login chatgpt [--sign-out]   Sign in with ChatGPT, once: Codex in Briefy runs on your plan through OpenAI\'s own consent (never Codex\'s own login file)',
  'briefy pair [url]    pair your iPhone: this Mac dials the relay Briefy hosts (or url), and a QR shows the link',
  'briefy pair --new    cut off every phone paired before, pause the work they started, then pair again',
  'briefy relay [port]  run the relay on this machine, for a phone on the LAN (default port 4712)',
  'briefy keys       every key, what it does, and what your terminal sends',
  'briefy screens    every screen in the spec, drawn by the client (or one: briefy screens S2)',
  'briefy doctor     what is ready and what is missing · --brief: only what needs you, then the next step',
  'briefy setup browser   install the headless Chromium the daemon runs for workers (~95 MB, once) — from a checkout; an installed briefy names the npx line that installs it',
  'briefy browser pair    the Chrome extension\'s state — and, when none is on, the one step that loads it; it pairs itself',
  'briefy browser do "<goal>" [url]   from inside a task: a goal on the paired Chrome; also check "<claim>" [url], read <url>',
  'briefy browser act --stdio    inside a task, keep one process open for browser actions. Send one JSON action per line and read its JSON reply.',
  'briefy device do "<goal>" [app]    from inside a task: a goal in an app on the booted simulator or emulator; also check "<claim>" [app], read [app]',
  'briefy outside "<command>"    from inside a task: one command outside the sandbox, in a copy of the task’s folder, once you allow it, on full-auto too — for a tool that refuses to run in the sandbox',
  'briefy install    keep the daemon alive with launchd (macOS) or systemd --user (Linux) · briefy uninstall',
  'briefy lid on [--battery] | off | status   keep work running with the lid closed (macOS, one admin prompt): on the charger only, or on battery too; sleep comes back within 30 s of the work ending, on low battery or when hot',
  'briefy daemon     run the daemon here, in the foreground — what the client and the supervisors start',
  'briefy socket     start the daemon here if none answers, and print its socket and version as JSON — what briefy --host runs over ssh',
  'briefy memory export [file] · memory import <file>   carry what Briefy keeps for you to another machine',
  'briefy update     the newest release now, checked and signed; the daemon moves onto it once every agent is between turns (an install looks by itself as you open it and every hour; "update": { "auto": false } in ~/.briefy/config.json leaves only the notice)',
  'briefy --version  the version of this copy; nothing starts',
  'briefy --help',
].join('\n');
