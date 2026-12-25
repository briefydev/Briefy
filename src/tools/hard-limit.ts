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
// no "always" ever covers one (`permissions.ts ONCE`). In the launch that runs as the person (`own-launch.ts`) only a
// publish, a secret, Briefy's own home and a deletion are read: the CLI's own permission mode decides the rest.
import { access } from 'node:fs/promises';
import { basename } from 'node:path';
import { bodiesRun, bodiless, gitVerbAt } from '../core/shell-line.js';
import { foldersOf, piecesOf, placeOf, runsIn } from '../core/shell-pieces.js';
import { scan } from '../core/shell-scan.js';
import { opened, secretReadIn } from '../harness/floors.js';
import { shellWords } from '../harness/shell.js';
import { turnBegan } from '../harness/turn-scratch.js';
import { sends } from '../harness/typed-reach.js';
import { describePermission } from '../workers/describe.js';
import { agentShared } from '../workers/agent-homes.js';
import { chatReads, liesIn, ownHome, secretPlace, secretToRead } from '../workers/jail.js';
import { ownSecret } from '../workers/own-secret.js';
import type { OwnCall } from '../providers/types.js';
import { inQuestion, namesAnswered, secretHeld } from '../workers/kept-out.js';
import type { ToolContext } from './types.js';
import { cliActs } from './cli-writes.js';
import { ghWrites } from './gh-writes.js';
import { projectAt } from './call-place.js';
import { takenSaid, takesYours } from './yours.js';

const word = (w: string): string => basename(w.replace(/^\\/u, ''));
const ADMIN: ReadonlySet<string> = new Set(['sudo', 'doas', 'su']);
/** The keychain's own program: what it prints is a login or a key. */
const KEYCHAIN = 'security';
/** Settings of the machine and the clipboard: past the project whatever the line's words say. Left as it was: it is all
 *  that stands before `diskutil eraseDisk`, `crontab -r` and `defaults delete` (the independent read, 2026-12-16). */
const MACHINE: ReadonlySet<string> = new Set(['launchctl', 'crontab', 'systemsetup', 'networksetup', 'pmset', 'diskutil', 'csrutil', 'spctl', 'pbpaste', 'nvram', 'scutil', 'dscl', 'kextload', 'tccutil']);
/** What `diskutil` erases a disk or a volume with, by its own verbs, compared in lower case. */
const ERASES: ReadonlySet<string> = new Set([
  'erasedisk', 'erasevolume', 'reformat', 'eraseoptical', 'zerodisk', 'randomdisk', 'secureerase', 'partitiondisk', 'splitpartition', 'mergepartitions',
  'apfs create', 'apfs createcontainer', 'apfs deletecontainer', 'apfs deletevolume', 'apfs deletevolumegroup', 'apfs erasevolume',
  'appleraid create', 'appleraid delete', 'ar create', 'ar delete', 'corestorage create', 'corestorage delete', 'corestorage deletelvg', 'cs create', 'cs delete', 'cs deletelvg',
]);
const erases = (run: readonly string[]): boolean => {
  const [verb = '', then = ''] = run.slice(1).map((w) => w.toLowerCase()).filter((w) => w !== 'quiet');
  return ERASES.has(verb) || ERASES.has(`${verb} ${then}`);
};
const DEFAULTS_WRITE: ReadonlySet<string> = new Set(['write', 'delete', 'import']);
/** Programs that act on another machine, or hand it files. */
const NETWORK: ReadonlySet<string> = new Set(['ssh', 'scp', 'sftp', 'ftp', 'nc', 'ncat', 'netcat', 'telnet', 'socat', 'mosh']);
/** A place on another machine, as rsync names one (`host:path`): one between two folders here is a copy. */
const AWAY = /^[^\s/:'"-][^\s/:'"]*:/u;
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

const pathish = (w: string): boolean => w.includes('/') || w.startsWith('.') || w.startsWith('~') || w.startsWith('$HOME');
const placesOf = (from: readonly string[], command: string): readonly string[] => shellWords(command).filter(pathish).flatMap((w) => from.map((dir) => placeOf(dir, w)));
const own = (place: string): boolean => ownHome(place) && !chatReads(place);
/** Every piece of a text between quotes, spaces, `=` and the shell's joins. */
const PIECES = /[\s'"=@:,;|&()<>`]+/u;

const PUBLISHING = 'it publishes';
/** Said of a coding CLI's own push, whose commits Briefy has no way to read first. */
const UNCHECKED_PUSH = 'Briefy could not check these commits for secrets. It publishes';
/** Said of a coding CLI's own command that posts, which may run a model besides. */
const POSTS = 'it posts what others can read';
export const SPENDS = 'it can spend money';
/** Between two reasons of one line. */
const AND = ', and ';
const reasonsIn = (why: string | null): readonly string[] => why?.split(AND) ?? [];
/** Whether a yes to this reason is one to the line's pushes too. One to a post is not: a push of the model it runs asks by itself. */
export const coversPushes = (why: string | null): boolean => { const said = reasonsIn(why); return !said.includes(POSTS) && (said.includes(PUBLISHING) || said.includes(UNCHECKED_PUSH)); };
/** Whether the line may run a model that edits files. */
export const mayRunModel = (why: string | null): boolean => reasonsIn(why).includes(POSTS);
/** Said of a line the scan could not read whole: a quote, a group or a heredoc left open, so a push may be hidden in it. */
export const UNREAD_LINE = 'it could not be read whole, and may publish';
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
type Place = Pick<ToolContext, 'cwd'>;
type At = { readonly ctx: Place; /** `foldersOf` the whole line, and each line inside it. */ readonly from: readonly string[]; readonly there: (path: string) => boolean; /** The line runs behind the code-host door (`chatSandbox`): a write there is refused at the request, so no word of one is read. */ readonly door: boolean; /** It runs in the person's own launch, where the CLI's own check decides the rest. */ readonly asYou: boolean; /** In a session with no sandbox. */ readonly own?: 'open' | undefined; /** The one folder of the CLI's home the line may read: this session's own long outputs. */ readonly saved: string | undefined };
type Limit = (command: string, at: At) => string | undefined;
// No word of a line shows that it pays, so none is read for it: the site a line reaches is the sandbox door's to ask
// (`egress-policy.ts`). A CLI's own command its vendor's page says can be billed is told by its name (`cli-writes.ts`).
const secretOf: Limit = (command, { ctx, from, there, door, saved, own: whose }) => {
  const req = describePermission('Bash', { command }, ctx.cwd);
  const secret = secretReadIn(req, there);
  if (secret !== null) {
    if (inQuestion(secret)) return READS_ASKED;
    secretHeld(secret);
    return READS_SECRET;
  }
  // A file the line opens in a folder of keys, never one it only names (`floors.ts opened`): `ls ~/.ssh` asks nothing.
  // In the sandbox it only reads there; outside it the line may change what it opens.
  const closed = door ? secretToRead : secretPlace, places = placesOf(from, opened(command));
  if (whose === 'open' && places.some(ownSecret)) return READS_SECRET;
  return places.some((p) => closed(p) && !agentShared(p) && (saved === undefined || !liesIn(p, [saved]))) ? KEYS : undefined;
};

/** git's verbs beside `push` that send work elsewhere, two of them by the word after. */
const GIT_SENDS: ReadonlySet<string> = new Set(['send-pack', 'http-push', 'send-email', 'imap-send', 'cvsexportcommit']);
const gitSends = (run: readonly string[]): boolean => {
  const at = gitVerbAt(run), verb = run[at] ?? '', then = run[at + 1];
  return GIT_SENDS.has(verb) || (verb === 'svn' && then === 'dcommit') || (verb === 'p4' && then === 'submit');
};

/** **One program the line runs, and why it asks** (2026-12-16): read of what runs, with its words. Read of the line's
 *  text, `grep "git push"`, `npm run security`, `git checkout -b ssh` and a script that says `.env` were each a card. */
export const gitPublishes = (run: readonly string[]): boolean => run[gitVerbAt(run)] === 'push' || gitSends(run);
/** Where a later push goes. */
const setsRemote = (run: readonly string[]): boolean => { const at = gitVerbAt(run); return word(run[0] ?? '') === 'git' && run[at] === 'remote' && ['add', 'set-url'].includes(run[at + 1] ?? ''); };
/** A map, since any word of a line is looked up in it: a plain object has entries of its own, such as `constructor`. */
const PUBLISHES: ReadonlyMap<string, (run: readonly string[]) => boolean> = new Map(Object.entries<(run: readonly string[]) => boolean>({
  git: gitPublishes,
  gh: ghWrites,
  docker: ([, verb]) => verb === 'push',
}));
/** Every word is tried as the program: a group, a loop or a wrapper can stand before the one that publishes. */
const anyFrom = (run: readonly string[], is: (from: readonly string[]) => boolean): boolean => run.some((_w, i) => is(run.slice(i)));
const publishes = (from: readonly string[]): boolean => sends(from) !== undefined || PUBLISHES.get(word(from[0] ?? ''))?.(from) === true;
/** No copy of the project holds its git store: a stash dropped is gone. */
const stashLost = (run: readonly string[]): boolean => { const at = gitVerbAt(run); return run[at] === 'stash' && ['drop', 'clear'].includes(run[at + 1] ?? ''); };
type Runs = Pick<At, 'door' | 'asYou' | 'own'>;
/** `always`: read in the person's own launch as well. `open`: read there in a session with no sandbox alone. */
const RUN_LIMITS: readonly (readonly [asks: (name: string, run: readonly string[], at: Runs) => boolean, why: string, read?: 'always' | 'open'])[] = [
  [(name) => ADMIN.has(name), 'it runs as the administrator'],
  [(_name, run, { door }) => !door && anyFrom(run, publishes), PUBLISHING, 'always'],
  [(_name, run, { door }) => !door && anyFrom(run, setsRemote), PUBLISHING],
  [(name) => name === KEYCHAIN, READS_KEYCHAIN, 'always'],
  [(name, run) => MACHINE.has(name) || (name === 'defaults' && DEFAULTS_WRITE.has(run[1] ?? '')), 'it reaches the machine’s settings or clipboard'],
  [(name, run) => name === 'diskutil' && erases(run), 'it erases a disk', 'always'],
  [(name, run) => NETWORK.has(name) || (name === 'rsync' && run.some((w) => AWAY.test(w))), 'it reaches another machine'],
  [(name, run) => name === 'git' && stashLost(run), 'it throws away stashed work, which ^Z cannot bring back', 'open'],
];
const runLimit = (run: readonly string[], at: Runs = { door: false, asYou: false }): string | undefined => RUN_LIMITS.find(([asks, , read]) => (!at.asYou || read === 'always' || (read === 'open' && at.own === 'open')) && asks(word(run[0] ?? ''), run, at))?.[1];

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
const limitOf = (command: string, at: At): string | undefined => {
  const text = bodiless(command), runs = runsIn(text);
  return runs.map((run) => runLimit(run, at)).find((why) => why !== undefined)
    ?? secretOf(text, at)
    ?? innerOf(command, runs).map((inner) => limitOf(inner, at)).find((why) => why !== undefined);
};
/** A line, and every line it runs inside it, each with its heredoc bodies. */
const wholeLinesIn = (command: string): readonly string[] => [command, ...innerOf(command, runsIn(bodiless(command))).flatMap(wholeLinesIn)];
/** The same without them. */
export const linesIn = (command: string): readonly string[] => wholeLinesIn(command).map(bodiless);
/** Whether a program the line runs publishes, runs as the administrator or leaves this machine, whatever its files: an
 *  "always" for one such line covers that line alone (`permissions.ts targetOf`). */
export const runsLimited = (command: string): boolean => scan(command).unsure || linesIn(command).flatMap((line) => runsIn(line)).some((run) => runLimit(run) !== undefined || cliActs(run).length > 0);
/** **Which of the places a line could name are on disk**, asked once, without blocking: every piece of its text between
 *  quotes, spaces, `=` and the shell's joins, as each of its folders places it. */
const placesThere = async (from: readonly string[], command: string): Promise<(path: string) => boolean> => {
  const pieces = [...new Set(command.split(PIECES).filter((p) => p !== ''))];
  const found = await Promise.all(pieces.flatMap((p) => from.map(async (dir) => ((await access(placeOf(dir, p)).then(() => true, () => false)) ? [placeOf(dir, p)] : []))));
  const there = new Set(found.flat());
  return (path) => from.some((dir) => there.has(placeOf(dir, path)));
};

const hidesPublish = (command: string, { door, asYou }: Runs): boolean => !door && !asYou && scan(command).unsure;
const opensOwnHome = (from: readonly string[], command: string): boolean => linesIn(command).some((line) => placesOf(from, line).some(own));

/** The files of the person's a line, or a line inside it, deletes or writes over, as the card says them; null for none. */
const takenIn = async (command: string, cwd: string, o: Parameters<typeof takesYours>[2]): Promise<string | null> => {
  for (const line of wholeLinesIn(command)) {
    const taken = await takesYours(cwd, line, o);
    if (taken !== null) return takenSaid(taken);
  }
  return null;
};

/** **What one line does that is the person's to allow**, or null: read off the line and the disk, with no rule of theirs
 *  asked. `ctx.cwd` is the folder it runs in, `project` the one kept for `^Z` where that is another. The chat's commands and a worker's run outside the sandbox (`permissions.ts`) are read here alike. `temp`: the
 *  scratch folder whose files are the line's to delete. `since`: a file born later is the line's own. `jailed`: the line
 *  runs in the chat's sandbox (`sandbox.ts`), where Briefy's own home takes no write and a code host or registry no
 *  write at all, so neither is read off its words. `asYou`: it runs in the person's own launch (`At`). `saved`: the
 *  session's own long outputs, which the line reads unasked. `own`: in a session with
 *  no sandbox, where of Briefy's own home its keys and tokens alone are asked about, and stashed work is. `signal` ends its wait on the names being asked about. */
const limitIn = async (command: string, ctx: Place, o: { readonly temp: string | null; readonly since: number; readonly project?: string; readonly jailed?: boolean; readonly asYou?: boolean; readonly own?: 'open'; readonly saved?: string | undefined; readonly signal?: AbortSignal | undefined }): Promise<string | null> => {
  const door = o.jailed === true, asYou = o.asYou === true;
  const from = foldersOf(ctx.cwd, linesIn(command));
  const at = { ctx, from, there: await placesThere(from, command), door, asYou, own: o.own, saved: o.saved };
  let said = limitOf(command, at);
  if (said === READS_ASKED) {
    await namesAnswered(o.signal);
    said = limitOf(command, at);
  }
  // Still unanswered where the wait was cut short: a secret, as any value nobody has answered for.
  if (said !== undefined) return said === READS_ASKED ? READS_SECRET : said;
  if (hidesPublish(command, at)) return UNREAD_LINE;
  if (!door && o.own !== 'open' && opensOwnHome(from, command)) return OWN_HOME;
  return takenIn(command, ctx.cwd, o);
};
/** Whether the line publishes, posts or may spend, whichever reason its card gives first. */
export const sendsOrSpends = (command: string): boolean => linesIn(command).flatMap(runsIn).some((run) => anyFrom(run, publishes) || cliActs(run).length > 0);
/** `limitIn`, and every reason a coding CLI's own commands in the line give, beside a publish alone. */
export const lineLimit = async (command: string, ctx: Place, o: Parameters<typeof limitIn>[2]): Promise<string | null> => {
  const why = await limitIn(command, ctx, o);
  if (o.jailed === true || (why !== null && why !== PUBLISHING)) return why;
  const acts = new Set(linesIn(command).flatMap(runsIn).flatMap(cliActs)), both = acts.has('posts and bills');
  const reasons = [acts.has('commits') ? UNCHECKED_PUSH : why, both || acts.has('posts') ? POSTS : null, both || acts.has('bills') ? SPENDS : null].filter((one) => one !== null);
  return reasons.length === 0 ? null : reasons.join(AND);
};

/** **Why a line of the chat's asks first**, or null (`lineLimit`). `run`: how its call runs it. The session's own long
 *  outputs are open to it where the sandbox opens them, and in the person's own launch, where the CLI's own check decides. */
export const hardLimit = async (command: string, ctx: ToolContext, temp: string | null, run: Pick<Extract<OwnCall, { readonly kind: 'shell' }>, 'jailed' | 'asYou' | 'saved' | 'from'> = {}): Promise<string | null> =>
  lineLimit(command, { ...ctx, cwd: run.from ?? ctx.cwd }, { temp, since: turnBegan(ctx.cwd, ctx.turnId), project: await projectAt(ctx.cwd, run.from), jailed: run.jailed === true, asYou: run.asYou === true, saved: run.jailed === true || run.asYou === true ? run.saved : undefined, signal: ctx.signal });
