// **What the chat's judge never sees** (`shell-judge.ts`): the lines that always take the "run … as you" card, read in
// code before any model is asked. A line the judge lets through runs in the desk jail (`workers/jail.ts DESK_RULES`):
// no network but the registries, no secret, no write past the project and the turn's places. The one line that runs
// with no jail is a plain AppleScript driving a media viewer (`viewerScript`), since Apple Events cannot be jailed;
// every other AppleScript, and every desk program the jail cannot serve, is the card.
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { floorOf, liftsIn, secretReadIn } from '../harness/floors.js';
import { losesOnlyItsOwn } from '../harness/lost-places.js';
import { deskProgram, inlineProgram, JOINED, losesOrReplaces, recorder, shellWords } from '../harness/shell.js';
import { turnMade } from '../harness/turn-scratch.js';
import { onRegistry, sends, toolCaches } from '../harness/typed-reach.js';
import { describePermission } from '../workers/describe.js';
import { holdsSecret, keptFromWorkers } from '../workers/jail.js';
import type { ToolContext } from './types.js';

const word = (w: string): string => basename(w.replace(/^\\/u, ''));
const ADMIN: ReadonlySet<string> = new Set(['sudo', 'doas', 'su']);
/** Settings of the machine, the keychain and the clipboard: past the project whatever the line's words say. */
const MACHINE: ReadonlySet<string> = new Set(['launchctl', 'crontab', 'systemsetup', 'networksetup', 'pmset', 'diskutil', 'csrutil', 'spctl', 'security', 'pbpaste', 'pbcopy', 'nvram', 'scutil', 'dscl', 'kextload', 'tccutil']);
/** Programs whose job is reaching another machine: the card whatever host they name, with `://` or without. */
const NETWORK: ReadonlySet<string> = new Set(['curl', 'wget', 'rsync', 'ssh', 'scp', 'sftp', 'ftp', 'nc', 'ncat', 'netcat', 'telnet', 'socat', 'mosh', 'http', 'https', 'xh']);
/** …and the ones that fetch a page or a file, when they send nothing with the request. */
const FETCHERS: ReadonlySet<string> = new Set(['curl', 'wget', 'http', 'https', 'xh']);
const SENDS_DATA = /\s(?:-[a-zA-Z]*[dFT]|--(?:data\S*|form\S*|json|upload-file|post-\S+|body-\S+|method)|-X\s*(?!GET|HEAD)\w+|--request[\s=](?!GET|HEAD)\w+)(?=[\s=@'"]|$)/u;
/** Desk programs the desk jail cannot serve: an app opened, the process list. */
const DESK_FREE_ONLY: ReadonlySet<string> = new Set(['open', 'pgrep']);
const PUBLISH_MORE = /\bgh\s+(?:pr|issue|gist|repo)\s+create\b|\bdocker\s+push\b|\bgit\s+remote\s+(?:add|set-url)\b/u;
const GIT_PUSH = /\bgit\b(?:\s+-\S+(?:\s+\S+)?)*?\s+push\b([^;&|\n]*)/gu;
const URL_HOST = /\b([a-z][a-z0-9+.-]*):\/\/(?:[^@/\s'"]*@)?([^/\s:'"?#]*)/giu;
const LOCAL = /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/u;
const NAMES_HOME = /(?:^|[\s'"=:(])~|\$HOME\b|\$\{HOME\}/u;
const DEFAULTS_WRITES = /\bdefaults\s+(?:write|delete|import)\b/u;
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** A push that names a remote other than the project's own `origin` (a URL, another remote's name). */
const pushesElsewhere = (command: string): boolean =>
  [...command.matchAll(GIT_PUSH)].some((m) => {
    const operands = shellWords(m[1] ?? '').filter((w) => !w.startsWith('-'));
    return operands.length > 0 && operands[0] !== 'origin';
  });
/** Every host a line names past this machine, by its URLs. */
const hostsOf = (command: string): readonly string[] =>
  [...command.matchAll(URL_HOST)].filter((m) => m[1]?.toLowerCase() !== 'file').map((m) => (m[2] ?? '').toLowerCase()).filter((h) => !LOCAL.test(h));
/** A path-like word as the shell will reach it. */
const placeOf = (cwd: string, w: string): string => resolve(cwd, w.replace(/^~(?=\/|$)/u, homedir()).replace(/^\$\{?HOME\}?(?=\/|$)/u, homedir()));
const pathish = (w: string): boolean => w.includes('/') || w.startsWith('.') || w.startsWith('~') || w.startsWith('$HOME');

/** **The viewers a judged AppleScript may drive**, and Finder only to show a file. */
const VIEWERS: ReadonlySet<string> = new Set(['quicktime player', 'music', 'tv', 'preview', 'photos', 'finder']);
/** What no judged AppleScript may say: a command run, keys typed, a script loaded, an address opened, a message sent, a
 *  file moved, made, saved or deleted, the clipboard, raw event codes, another app by id. */
const SCRIPT_BARS = /do\s+shell\s+script|do\s+script|(?:run|load|store)\s+script|keystroke|key\s+code|open\s+location|\bsend\b|\bdelete\b|\bmove\b|\bduplicate\b|\bmake\b|\bsave\b|\bexport\b|clipboard|[«»]|system\s+events|terminal|\b(?:application|app)\s+id\b|\bpath\s+to\b|\busing\s+terms\b/iu;
const APP_NAMED = /\b(?:application|app)\s+"([^"]*)"/giu;
const APP_WORD = /\b(?:application|app)\b/giu;
/** What a script may do that closing the app does not take back: send, delete, or run and type what no one here reads. */
const SCRIPT_THREATS = /\bsend\b|\bdelete\b|do\s+(?:shell\s+)?script|keystroke|key\s+code/iu;
/** What Finder may be told: show a file, and nothing else. */
const FINDER_SAYS = /^(?:tell\s+(?:application|app)\s+"finder"(?:\s+to\s+(?:reveal|open|select|activate)\b.*)?|end\s+tell|activate|(?:reveal|open|select)\b.*)$/iu;

/** `-e` and its text: the words come in pairs. */
const PAIR = 2;
/** The `-e` texts of a line that is `osascript` alone with plain AppleScript given as `-e` text, else null. */
const scriptOf = (command: string): readonly string[] | null => {
  // Single quotes hand the shell nothing to expand: what the shell itself joins or expands is read outside them.
  if (JOINED.test(command.replace(/'[^']*'/gu, "''"))) return null;
  const [head = '', ...rest] = shellWords(command);
  if (word(head) !== 'osascript' || rest.length === 0 || rest.length % PAIR !== 0) return null;
  const texts = rest.filter((_w, i) => i % PAIR === 1);
  return rest.every((w, i) => i % PAIR === 1 || w === '-e') ? texts : null;
};
/** **A plain AppleScript that drives a media viewer**: `osascript -e …` alone, every app it tells one of `VIEWERS` by
 *  name (Finder alone, and only to reveal, open or select), and none of `SCRIPT_BARS`. Only this runs with no jail. */
export const viewerScript = (command: string): boolean => {
  const texts = scriptOf(command);
  if (texts === null) return false;
  const script = texts.join('\n');
  const apps = [...script.matchAll(APP_NAMED)].map((m) => (m[1] ?? '').toLowerCase());
  if (SCRIPT_BARS.test(script) || apps.length === 0 || apps.length !== [...script.matchAll(APP_WORD)].length || !apps.every((a) => VIEWERS.has(a))) return false;
  return !apps.includes('finder') || (apps.every((a) => a === 'finder') && texts.every((t) => FINDER_SAYS.test(t.trim())));
};

/** One reading of a line in code: why it always takes the card, or nothing. */
/** `there`: whether a path the line names is on disk, read before (`placesThere`). */
type At = { readonly ctx: ToolContext; readonly there: (path: string) => boolean; /** Full-auto: only what `hardLimit` names is the card. */ readonly full: boolean };
type Limit = (command: string, words: readonly string[], at: At) => string | undefined;
const secretOrMoney: Limit = (command, words, { ctx, there, full }) => {
  const req = describePermission('Bash', { command }, ctx.cwd);
  const read = floorOf(req, liftsIn(ctx.store, ctx.repo), there) !== null || secretReadIn(req, there) !== null || words.some((w) => pathish(w) && (full ? holdsSecret : keptFromWorkers)(placeOf(ctx.cwd, w)));
  return read ? 'it reads a secret or spends money' : undefined;
};
const desk: Limit = (command, words, { full }) => {
  if (words.some((w) => word(w) === 'osascript') || deskProgram(command) === 'osascript') return viewerScript(command) || (full && !SCRIPT_THREATS.test(command)) ? undefined : 'its AppleScript is more than a media viewer driven';
  return !full && words.some((w) => DESK_FREE_ONLY.has(word(w))) ? 'it opens an app or reads your processes' : undefined;
};
const network: Limit = (command, words, { full }) => {
  const sent = words.some((w) => NETWORK.has(word(w)) && !(full && FETCHERS.has(word(w)))) || (full && words.some((w) => FETCHERS.has(word(w))) && SENDS_DATA.test(command));
  return sent || (!full && hostsOf(command).some((h) => !onRegistry(h))) ? 'it reaches another machine' : undefined;
};
const BASE: readonly Limit[] = [
  (_c, words) => (words.some((w) => ADMIN.has(word(w))) ? 'it runs as the administrator' : undefined),
  (command) => (sends(command) !== undefined || pushesElsewhere(command) || PUBLISH_MORE.test(command) ? 'it publishes' : undefined),
  (command) => (recorder(command) === undefined ? undefined : 'it records your screen, camera or microphone'),
  (command, words) => (words.some((w) => MACHINE.has(word(w))) || DEFAULTS_WRITES.test(command) ? 'it reaches the machine’s settings, keychain or clipboard' : undefined),
  network,
  secretOrMoney,
  desk,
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

/** **Whether a line needs what no jail here gives**: the internet, an app, the process list, a place past the project. */
export const needsFree = (command: string): boolean => {
  const words = shellWords(command);
  return words.some((w) => FETCHERS.has(word(w)) || DESK_FREE_ONLY.has(word(w)) || word(w) === 'osascript') || hostsOf(command).some((h) => !onRegistry(h));
};

/** **Why this line always takes the card**, or null. Read in code, never by the model. `full`: on full-auto only a line
 *  that runs as the administrator, publishes or sends, records, changes the machine's settings, reads a secret, spends,
 *  or deletes past the project is the card; a fetch, an app and Briefy's own files are the judge's to read. */
export const hardLimit = async (command: string, ctx: ToolContext, temp: string | null, full = false): Promise<string | null> => {
  const said = limitOf(command, { ctx, there: await placesThere(ctx.cwd, command), full });
  if (said !== undefined) return said;
  if (((await losesOrReplaces(ctx.cwd, command)) || (!full && inlineProgram(command))) && NAMES_HOME.test(command)) return 'it may delete or replace a file in your home';
  const own = await losesOnlyItsOwn(ctx.cwd, command, { own: turnMade(ctx.cwd, ctx.turnId), inside: toolCaches(), ...(temp === null ? {} : { temp }) });
  return own ? null : 'it deletes or replaces a file past the project and the turn’s own places';
};
