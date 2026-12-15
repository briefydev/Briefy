// **The one reading of which commands ask first**, on every route and every dial (the owner, 2026-12-15): a line that
// publishes or sends, spends, reads a secret, deletes past the project, records the person, runs as the administrator,
// changes the machine's settings, or acts on another machine. Read in code, before anything runs; a fetch, an app opened
// and a script are ordinary work, and run.
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { floorOf, liftsIn, secretReadIn } from '../harness/floors.js';
import { rulesSay } from '../harness/judge.js';
import { losesOnlyItsOwn } from '../harness/lost-places.js';
import { inlineProgram, losesOrReplaces, recorder, shellWords } from '../harness/shell.js';
import { turnMade } from '../harness/turn-scratch.js';
import { sends, toolCaches } from '../harness/typed-reach.js';
import { describePermission } from '../workers/describe.js';
import { keptFromWorkers, ownLog } from '../workers/jail.js';
import type { ToolContext } from './types.js';

const word = (w: string): string => basename(w.replace(/^\\/u, ''));
const ADMIN: ReadonlySet<string> = new Set(['sudo', 'doas', 'su']);
/** Settings of the machine, the keychain and the clipboard: past the project whatever the line's words say. */
const MACHINE: ReadonlySet<string> = new Set(['launchctl', 'crontab', 'systemsetup', 'networksetup', 'pmset', 'diskutil', 'csrutil', 'spctl', 'security', 'pbpaste', 'nvram', 'scutil', 'dscl', 'kextload', 'tccutil']);
/** Programs that act on another machine, or hand it files. */
const NETWORK: ReadonlySet<string> = new Set(['ssh', 'scp', 'sftp', 'ftp', 'nc', 'ncat', 'netcat', 'telnet', 'socat', 'mosh']);
/** An `rsync` with a machine in a place it names (`host:path`): one between two folders here is a copy. */
const RSYNC_AWAY = /\brsync\b.*\s[^\s/:'"]+:/u;
const PUBLISH_MORE = /\bgh\s+(?:pr|issue|gist|repo)\s+create\b|\bdocker\s+push\b|\bgit\s+remote\s+(?:add|set-url)\b/u;
const GIT_PUSH = /\bgit\b(?:\s+-\S+(?:\s+\S+)?)*?\s+push\b/u;
const NAMES_HOME = /(?:^|[\s'"=:(])~|\$HOME\b|\$\{HOME\}/u;
const DEFAULTS_WRITES = /\bdefaults\s+(?:write|delete|import)\b/u;
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** A path-like word as the shell will reach it. */
const placeOf = (cwd: string, w: string): string => resolve(cwd, w.replace(/^~(?=\/|$)/u, homedir()).replace(/^\$\{?HOME\}?(?=\/|$)/u, homedir()));
const pathish = (w: string): boolean => w.includes('/') || w.startsWith('.') || w.startsWith('~') || w.startsWith('$HOME');

/** One reading of a line in code: why it always takes the card, or nothing. */
/** `there`: whether a path the line names is on disk, read before (`placesThere`). */
type At = { readonly ctx: ToolContext; readonly there: (path: string) => boolean };
type Limit = (command: string, words: readonly string[], at: At) => string | undefined;
const secretOrMoney: Limit = (command, words, { ctx, there }) => {
  const req = describePermission('Bash', { command }, ctx.cwd);
  const floor = floorOf(req, liftsIn(ctx.store, ctx.repo), there);
  if (floor?.kind === 'money') return 'it spends money';
  if (floor !== null || secretReadIn(req, there) !== null) return 'it reads a secret';
  return words.some((w) => pathish(w) && keptFromWorkers(placeOf(ctx.cwd, w)) && !ownLog(placeOf(ctx.cwd, w))) ? 'it opens a folder where keys and logins are kept' : undefined;
};
const BASE: readonly Limit[] = [
  (_c, words) => (words.some((w) => ADMIN.has(word(w))) ? 'it runs as the administrator' : undefined),
  (command) => (sends(command) !== undefined || GIT_PUSH.test(command) || PUBLISH_MORE.test(command) ? 'it publishes' : undefined),
  (command) => (recorder(command) === undefined ? undefined : 'it records your screen, camera or microphone'),
  (command, words) => (words.some((w) => MACHINE.has(word(w))) || DEFAULTS_WRITES.test(command) ? 'it reaches the machine’s settings, keychain or clipboard' : undefined),
  (command, words) => (words.some((w) => NETWORK.has(word(w))) || RSYNC_AWAY.test(command) ? 'it reaches another machine' : undefined),
  secretOrMoney,
];
/** The text a shell is handed with `-c`, read against the same limits. */
const innerOf = (words: readonly string[]): readonly string[] => words.flatMap((w, i) => (SHELLS.has(word(words[i - 1] ?? '')) && w === '-c' ? [words[i + 1] ?? ''] : []));
const limitOf = (command: string, at: At): string | undefined => {
  const words = shellWords(command);
  return BASE.map((limit) => limit(command, words, at)).find((why) => why !== undefined) ?? innerOf(words).map((inner) => limitOf(inner, at)).find((why) => why !== undefined);
};
/** **Which of the places a line could name are on disk**, asked once, without blocking: every piece of its text between
 *  quotes, spaces, `=` and the shell's joins, as the folder places it. */
const placesThere = async (cwd: string, command: string): Promise<(path: string) => boolean> => {
  const pieces = [...new Set(command.split(/[\s'"=@:,;|&()<>`]+/u).filter((p) => p !== ''))];
  const found = await Promise.all(pieces.map(async (p) => ((await access(resolve(cwd, p)).then(() => true, () => false)) ? [resolve(cwd, p)] : [])));
  const there = new Set(found.flat());
  return (path) => there.has(resolve(cwd, path));
};

/** **Why this line asks first**, or null. `temp`: the turn's own scratch folder, whose files are the line's to delete. */
export const hardLimit = async (command: string, ctx: ToolContext, temp: string | null): Promise<string | null> => {
  const rule = rulesSay(ctx.store, { tool: 'Bash', input: { command } });
  if (rule.kind === 'ask') return `your rule says to ask first: ${rule.rule}`;
  const said = limitOf(command, { ctx, there: await placesThere(ctx.cwd, command) });
  if (said !== undefined) return said;
  if (((await losesOrReplaces(ctx.cwd, command)) || inlineProgram(command)) && NAMES_HOME.test(command)) return 'it may delete or replace a file in your home';
  const own = await losesOnlyItsOwn(ctx.cwd, command, { own: turnMade(ctx.cwd, ctx.turnId), inside: toolCaches(), ...(temp === null ? {} : { temp }) });
  return own ? null : 'it deletes or replaces a file past the project and the turn’s own places';
};
