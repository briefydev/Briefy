// **The one reading of which commands ask first**, on every route and every dial (the owner, 2026-12-15): a line that
// publishes or sends, reads a secret, deletes past the project, runs as the administrator, changes the
// machine's settings, or acts on another machine. Read in code, before anything runs; a fetch, an app opened, a
// screenshot and a script are ordinary work, and run. A line in Briefy's sandbox (`sandbox.ts`) — Briefy's own chat
// shell's, the plan's own CLI's chat's, the Codex chat's on a token Briefy holds — is not read for a publish: the
// code-host door refuses every write to a listed code host at the request, whatever words made it, and any other site is
// a card that says a yes lets it write there. The reading of a publish decides only where a line runs as the person with
// neither: the shell of a chat on your own Codex login, Cursor or Copilot, whose CLI holds a sign-in a sandbox around it
// would hand to its commands, where it is all that stands before a push; Briefy's own chat shell's line run as the
// person, whose push git also brings to `push-ask.ts`; any chat's where the machine has no sandbox; and a worker's where
// the sandbox is off, which a card asks or full-auto parks. It also holds an "always" for a line that publishes to that
// line alone (`runsLimited`, `permissions.ts targetOf`). A worker's run outside the sandbox needs no reading for that:
// no "always" ever covers one (`permissions.ts ONCE`).
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { bodiesRun, bodiless, gitVerbAt } from '../core/shell-line.js';
import { piecesOf, runsIn } from '../core/shell-pieces.js';
import { scan } from '../core/shell-scan.js';
import { opened, secretReadIn } from '../harness/floors.js';
import { shellWords } from '../harness/shell.js';
import { turnBegan } from '../harness/turn-scratch.js';
import { sends } from '../harness/typed-reach.js';
import { describePermission } from '../workers/describe.js';
import { agentShared } from '../workers/agent-homes.js';
import { ownHome, ownLog, secretPlace } from '../workers/jail.js';
import { inQuestion, namesAnswered } from '../workers/kept-out.js';
import type { ToolContext } from './types.js';
import { takesYours } from './yours.js';

const word = (w: string): string => basename(w.replace(/^\\/u, ''));
const ADMIN: ReadonlySet<string> = new Set(['sudo', 'doas', 'su']);
/** The keychain's own program: what it prints is a login or a key. */
const KEYCHAIN = 'security';
/** Settings of the machine and the clipboard: past the project whatever the line's words say. Left as it was: it is all
 *  that stands before `diskutil eraseDisk`, `crontab -r` and `defaults delete` (the independent read, 2026-12-16). */
const MACHINE: ReadonlySet<string> = new Set(['launchctl', 'crontab', 'systemsetup', 'networksetup', 'pmset', 'diskutil', 'csrutil', 'spctl', 'pbpaste', 'nvram', 'scutil', 'dscl', 'kextload', 'tccutil']);
const DEFAULTS_WRITE: ReadonlySet<string> = new Set(['write', 'delete', 'import']);
/** Programs that act on another machine, or hand it files. */
const NETWORK: ReadonlySet<string> = new Set(['ssh', 'scp', 'sftp', 'ftp', 'nc', 'ncat', 'netcat', 'telnet', 'socat', 'mosh']);
/** A place on another machine, as rsync names one (`host:path`): one between two folders here is a copy. */
const AWAY = /^[^\s/:'"-][^\s/:'"]*:/u;
const GH_MAKES: ReadonlySet<string> = new Set(['pr', 'issue', 'gist', 'repo']);
/** A look at a release already out publishes nothing (2026-12-16: 37 cards over 18,672 real commands). */
const GH_LOOKS: ReadonlySet<string> = new Set(['view', 'list', 'download', 'verify']);
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** A path-like word as the shell will reach it. */
const placeOf = (cwd: string, w: string): string => resolve(cwd, w.replace(/^~(?=\/|$)/u, homedir()).replace(/^\$\{?HOME\}?(?=\/|$)/u, homedir()));
const pathish = (w: string): boolean => w.includes('/') || w.startsWith('.') || w.startsWith('~') || w.startsWith('$HOME');
const placesOf = (cwd: string, command: string): readonly string[] => shellWords(command).filter(pathish).map((w) => placeOf(cwd, w));
const own = (place: string): boolean => ownHome(place) && !ownLog(place);
/** Every piece of a text between quotes, spaces, `=` and the shell's joins. */
const PIECES = /[\s'"=@:,;|&()<>`]+/u;

export const PUBLISHING = 'it publishes';
/** Said of a line the scan could not read whole: a quote, a group or a heredoc left open, so a push may be hidden in it. */
export const UNREAD_LINE = 'it could not be read whole, and may publish';
const AS_ADMIN = 'it runs as the administrator', ON_MACHINE = 'it reaches the machine’s settings or clipboard', ELSEWHERE = 'it reaches another machine';
/** The reasons a person's "always" may cover: none is money, a publish, a file of theirs deleted or a secret. */
export const MAY_STAND: ReadonlySet<string> = new Set([AS_ADMIN, ON_MACHINE, ELSEWHERE]);
const READS_SECRET = 'it reads a secret';
/** The same of a variable the chat model is being asked about now: decided on the answer, and never said. */
const READS_ASKED = 'it reads a variable being asked about';
const KEYS = 'it opens a folder where keys and logins are kept', READS_KEYCHAIN = 'it reads the keychain';
/** Said of a line that names Briefy's own home where no sandbox walls it. */
const OWN_HOME = 'it opens Briefy’s own settings and records';
/** A look or a secret is never a card that waits on full-auto: answered at once, with how to go on (`weighed.ts skipped`). */
export const AT_ONCE: Readonly<Record<string, string>> = {
  [READS_SECRET]: 'The user can run it themselves.',
  [KEYS]: 'The user can run it themselves.',
  [READS_KEYCHAIN]: 'The user can run it themselves.',
  [OWN_HOME]: 'Look there with read_file or Briefy’s own tools instead; a change there is the user’s to make.',
};

/** One reading of a line in code: why it always takes the card, or nothing. */
/** `there`: whether a path the line names is on disk, read before (`placesThere`). */
export type Place = Pick<ToolContext, 'store' | 'repo' | 'cwd'>;
type At = { readonly ctx: Place; readonly there: (path: string) => boolean; /** The line runs behind the code-host door (`chatSandbox`): a write there is refused at the request, so no word of one is read. */ readonly door: boolean };
type Limit = (command: string, at: At) => string | undefined;
// No word of a line shows that it pays, so none is read for it: the site a line reaches is the sandbox door's to ask
// (`egress-policy.ts`).
const secretOf: Limit = (command, { ctx, there }) => {
  const req = describePermission('Bash', { command }, ctx.cwd);
  const secret = secretReadIn(req, there);
  if (secret !== null) return inQuestion(secret) ? READS_ASKED : READS_SECRET;
  // A file the line opens in a folder of keys, never one it only names (`floors.ts opened`): `ls ~/.ssh` asks nothing.
  return placesOf(ctx.cwd, opened(command)).some((p) => secretPlace(p) && !agentShared(p)) ? KEYS : undefined;
};

/** **One program the line runs, and why it asks** (2026-12-16): read of what runs, with its words. Read of the line's
 *  text, `grep "git push"`, `npm run security`, `git checkout -b ssh` and a script that says `.env` were each a card. */
const gitPublishes = (run: readonly string[]): boolean => {
  const verb = gitVerbAt(run), then = run[verb + 1] ?? '';
  return run[verb] === 'push' || (run[verb] === 'remote' && (then === 'add' || then === 'set-url'));
};
const PUBLISHES: Readonly<Record<string, (run: readonly string[]) => boolean>> = {
  git: gitPublishes,
  gh: ([, what, verb]) => (what === 'release' ? !GH_LOOKS.has(verb ?? '') : verb === 'create' && GH_MAKES.has(what ?? '')),
  docker: ([, verb]) => verb === 'push',
};
/** Every word is tried as the program: a group, a loop or a wrapper can stand before the one that publishes. */
const publishes = (run: readonly string[]): boolean => run.some((_w, i) => {
  const from = run.slice(i);
  return sends(from) !== undefined || PUBLISHES[word(from[0] ?? '')]?.(from) === true;
});
/** No copy of the project holds its git store: a stash dropped is gone. */
const stashLost = (run: readonly string[]): boolean => { const at = gitVerbAt(run); return run[at] === 'stash' && ['drop', 'clear'].includes(run[at + 1] ?? ''); };
const RUN_LIMITS: readonly (readonly [(name: string, run: readonly string[], door: boolean) => boolean, string])[] = [
  [(name) => ADMIN.has(name), AS_ADMIN],
  [(_name, run, door) => !door && publishes(run), PUBLISHING],
  [(name) => name === KEYCHAIN, READS_KEYCHAIN],
  [(name, run) => MACHINE.has(name) || (name === 'defaults' && DEFAULTS_WRITE.has(run[1] ?? '')), ON_MACHINE],
  [(name, run) => NETWORK.has(name) || (name === 'rsync' && run.some((w) => AWAY.test(w))), ELSEWHERE],
  [(name, run) => name === 'git' && stashLost(run), 'it throws away stashed work, which ^Z cannot bring back'],
];
const runLimit = (run: readonly string[], door = false): string | undefined => RUN_LIMITS.find(([asks]) => asks(word(run[0] ?? ''), run, door))?.[1];

/** What a text hands back to the shell to run or fill in, outside single quotes: `$(…)`, backticks, `$NAME`. */
const SUBSTITUTED = /\$\(([^()]*)\)|`([^`]*)`/gu;
const filledIn = (text: string): readonly string[] => [...text.matchAll(SUBSTITUTED)].map((m) => m[1] ?? m[2] ?? '');
/** The lines inside a line that a shell runs too: `sh -c '…'`, `eval`, a shell's heredoc, and what is filled in. */
const innerOf = (command: string, runs: readonly (readonly string[])[]): readonly string[] => [
  ...runs.flatMap((run) => (SHELLS.has(word(run[0] ?? '')) ? run.filter((_w, i) => /^-[a-z]*c$/u.test(run[i - 1] ?? '')) : run[0] === 'eval' ? [run.slice(1).join(' ')] : [])),
  ...bodiesRun(command),
  ...scan(command).heredocs.filter((h) => h.quote === '').map((h) => command.slice(h.body + 1, h.close)).flatMap((body) => [...filledIn(body), `echo ${(body.match(/\$\{?\w+\}?/gu) ?? []).join(' ')}`]),
  ...piecesOf(command).map((p) => command.slice(p.from, p.to)).filter((raw) => !raw.startsWith("'")).flatMap(filledIn),
];
const limitsOf = (command: string, at: At): readonly string[] => {
  const text = bodiless(command), runs = runsIn(text);
  return [...runs.map((run) => runLimit(run, at.door)), secretOf(text, at)].filter((why) => why !== undefined)
    .concat(innerOf(command, runs).flatMap((inner) => limitsOf(inner, at)));
};
/** A line, and every line it runs inside it. */
const linesIn = (command: string): readonly string[] => { const text = bodiless(command); return [text, ...innerOf(command, runsIn(text)).flatMap(linesIn)]; };
/** Whether a program the line runs publishes, runs as the administrator or leaves this machine, whatever its files: an
 *  "always" for one such line covers that line alone (`permissions.ts targetOf`). */
export const runsLimited = (command: string): boolean => scan(command).unsure || linesIn(command).flatMap((line) => runsIn(line)).some((run) => runLimit(run) !== undefined);
/** **Which of the places a line could name are on disk**, asked once, without blocking: every piece of its text between
 *  quotes, spaces, `=` and the shell's joins, as the folder places it. */
const placesThere = async (cwd: string, command: string): Promise<(path: string) => boolean> => {
  const pieces = [...new Set(command.split(PIECES).filter((p) => p !== ''))];
  const found = await Promise.all(pieces.map(async (p) => ((await access(placeOf(cwd, p)).then(() => true, () => false)) ? [placeOf(cwd, p)] : [])));
  const there = new Set(found.flat());
  return (path) => there.has(placeOf(cwd, path));
};

const opensOwnHome = (cwd: string, command: string): boolean => linesIn(command).some((line) => placesOf(cwd, line).some(own));

/** **What one line does that is the person's to allow**, or null: read off the line and the disk, with no rule of theirs
 *  asked. The chat's commands and a worker's run outside the sandbox (`permissions.ts`) are read here alike. `temp`: the
 *  scratch folder whose files are the line's to delete. `since`: a file born later is the line's own. `jailed`: the line
 *  runs in the chat's sandbox (`sandbox.ts`), where Briefy's own home takes no write and a code host or registry no
 *  write at all, so neither is read off its words. `signal` ends its wait on the names being asked about. */
export const lineLimit = async (command: string, ctx: Place, o: Reading): Promise<string | null> => (await lineLimits(command, ctx, o))[0] ?? null;
type Reading = { readonly temp: string | null; readonly since: number; readonly jailed?: boolean; readonly signal?: AbortSignal | undefined };
/** Every such reason, the first the one its card says. */
const lineLimits = async (command: string, ctx: Place, o: Reading): Promise<readonly string[]> => {
  const door = o.jailed === true;
  const at = { ctx, there: await placesThere(ctx.cwd, command), door };
  let said = limitsOf(command, at);
  if (said[0] === READS_ASKED) {
    await namesAnswered(o.signal);
    said = limitsOf(command, at);
  }
  const takes = await Promise.all(linesIn(command).map((line) => takesYours(ctx.cwd, line, o)));
  return [
    // Still unanswered where the wait was cut short: a secret, as any value nobody has answered for.
    ...said.map((why) => (why === READS_ASKED ? READS_SECRET : why)),
    ...(!door && scan(command).unsure ? [UNREAD_LINE] : []),
    ...(!door && opensOwnHome(ctx.cwd, command) ? [OWN_HOME] : []),
    ...(takes.includes(true) ? ['it deletes or replaces a file of yours past the project'] : []),
  ];
};

/** **Why a line of the chat's asks first**, or null (`lineLimit`). */
export const hardLimit = (command: string, ctx: ToolContext, temp: string | null, jailed = false): Promise<string | null> =>
  lineLimit(command, ctx, { temp, since: turnBegan(ctx.cwd, ctx.turnId), jailed, signal: ctx.signal });
/** Whether a yes to this line, run as the person, may be kept (`MAY_STAND`). */
export const mayStand = async (command: string, ctx: ToolContext, temp: string | null): Promise<boolean> =>
  (await lineLimits(command, ctx, { temp, since: turnBegan(ctx.cwd, ctx.turnId), signal: ctx.signal })).every((why) => MAY_STAND.has(why));
