// **The one reading of which commands ask first**, on every route and every dial (the owner, 2026-12-15): a line that
// publishes or sends, spends, reads a secret, deletes past the project, runs as the administrator, or acts on another
// machine. Read in code, before anything runs; a fetch, an app opened, a screenshot, a setting of the machine and a
// script are ordinary work, and run. A line that names Briefy's own home asks only where no wall keeps that home
// read-only for it (`namesOwnHome`).
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { bodiesRun, bodiless, gitVerbAt } from '../core/shell-line.js';
import { piecesOf, runsIn } from '../core/shell-pieces.js';
import { scan } from '../core/shell-scan.js';
import { floorOf, liftsIn, opened, permits, secretReadIn } from '../harness/floors.js';
import { rulesSay } from '../harness/judge.js';
import { shellWords } from '../harness/shell.js';
import { turnBegan } from '../harness/turn-scratch.js';
import { sends } from '../harness/typed-reach.js';
import { describePermission } from '../workers/describe.js';
import { ownHome, ownLog, secretPlace } from '../workers/jail.js';
import type { ToolContext } from './types.js';
import { takesYours } from './yours.js';

const word = (w: string): string => basename(w.replace(/^\\/u, ''));
const ADMIN: ReadonlySet<string> = new Set(['sudo', 'doas', 'su']);
/** The keychain's own program: what it prints is a login or a key. */
const KEYCHAIN = 'security';
/** Programs that act on another machine, or hand it files. */
const NETWORK: ReadonlySet<string> = new Set(['ssh', 'scp', 'sftp', 'ftp', 'nc', 'ncat', 'netcat', 'telnet', 'socat', 'mosh']);
/** A place on another machine, as rsync names one (`host:path`): one between two folders here is a copy. */
const AWAY = /^[^\s/:'"-][^\s/:'"]*:/u;
const GH_MAKES: ReadonlySet<string> = new Set(['pr', 'issue', 'gist', 'repo']);
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** A path-like word as the shell will reach it. */
const placeOf = (cwd: string, w: string): string => resolve(cwd, w.replace(/^~(?=\/|$)/u, homedir()).replace(/^\$\{?HOME\}?(?=\/|$)/u, homedir()));
const pathish = (w: string): boolean => w.includes('/') || w.startsWith('.') || w.startsWith('~') || w.startsWith('$HOME');
/** Where the path-like words of a line lead. */
const placesOf = (cwd: string, command: string): readonly string[] => shellWords(command).filter(pathish).map((w) => placeOf(cwd, w));
/** A place in Briefy's own home (`jail.ts ownHome`) past its logs. */
const own = (place: string): boolean => ownHome(place) && !ownLog(place);
/** Every piece of a text between quotes, spaces, `=` and the shell's joins. */
const PIECES = /[\s'"=@:,;|&()<>`]+/u;

const READS_SECRET = 'it reads a secret', KEYS = 'it opens a folder where keys and logins are kept', READS_KEYCHAIN = 'it reads the keychain';
/** Said of a line that names Briefy's own home where nothing walls it (`jail.ts ownHomeWall`). */
const OWN_HOME = 'it opens Briefy’s own settings and records';
/** **A look or a secret is never a card that waits on full-auto** (the owner, 2026-12-16): the call is answered at once
 *  that it was not run, with how the work goes on without it (`weighed.ts skipped`). Every other reason here is a card. */
export const AT_ONCE: Readonly<Record<string, string>> = {
  [READS_SECRET]: 'The user can run it themselves, or keep a rule that names the secret, as “.env may be read” does.',
  [KEYS]: 'The user can run it themselves.',
  [READS_KEYCHAIN]: 'The user can run it themselves.',
  [OWN_HOME]: 'Look there with read_file or Briefy’s own tools instead; a change there is the user’s to make.',
};

/** One reading of a line in code: why it always takes the card, or nothing. */
/** `there`: whether a path the line names is on disk, read before (`placesThere`). */
type At = { readonly ctx: ToolContext; readonly there: (path: string) => boolean };
type Limit = (command: string, at: At) => string | undefined;
const secretOrMoney: Limit = (command, { ctx, there }) => {
  const req = describePermission('Bash', { command }, ctx.cwd);
  const lifts = liftsIn(ctx.store, ctx.repo);
  const floor = floorOf(req, lifts, there);
  if (floor?.kind === 'money') return 'it spends money';
  // A rule of the person's that lifts a secret lifts its read too (`floors.ts permits`): the yes that lasts.
  const read = secretReadIn(req, there);
  if (floor !== null || (read !== null && !permits(lifts, read))) return READS_SECRET;
  // A file the line opens in a folder of keys, never one it only names (`floors.ts opened`): `ls ~/.ssh` asks nothing.
  return placesOf(ctx.cwd, opened(command)).some((p) => secretPlace(p)) ? KEYS : undefined;
};

/** **One program the line runs, and why it asks** (2026-12-16): read of what runs, with its words. Read of the line's
 *  text, `grep "git push"`, `npm run security`, `git checkout -b ssh` and a script that says `.env` were each a card. */
const gitPublishes = (run: readonly string[]): boolean => {
  const verb = gitVerbAt(run), then = run[verb + 1] ?? '';
  return run[verb] === 'push' || (run[verb] === 'remote' && (then === 'add' || then === 'set-url'));
};
const PUBLISHES: Readonly<Record<string, (run: readonly string[]) => boolean>> = {
  git: gitPublishes,
  gh: ([, what, verb]) => verb === 'create' && GH_MAKES.has(what ?? ''),
  docker: ([, verb]) => verb === 'push',
};
/** No copy of the project holds its git store: a stash dropped is gone. */
const stashLost = (run: readonly string[]): boolean => { const at = gitVerbAt(run); return run[at] === 'stash' && ['drop', 'clear'].includes(run[at + 1] ?? ''); };
const RUN_LIMITS: readonly (readonly [(name: string, run: readonly string[]) => boolean, string])[] = [
  [(name) => ADMIN.has(name), 'it runs as the administrator'],
  [(name, run) => sends([name, ...run.slice(1)]) !== undefined || PUBLISHES[name]?.(run) === true, 'it publishes'],
  [(name) => name === KEYCHAIN, READS_KEYCHAIN],
  [(name, run) => NETWORK.has(name) || (name === 'rsync' && run.some((w) => AWAY.test(w))), 'it reaches another machine'],
  [(name, run) => name === 'git' && stashLost(run), 'it throws away stashed work, which ^Z cannot bring back'],
];
const runLimit = (run: readonly string[]): string | undefined => RUN_LIMITS.find(([asks]) => asks(word(run[0] ?? ''), run))?.[1];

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
  return runs.map(runLimit).find((why) => why !== undefined)
    ?? secretOrMoney(text, at)
    ?? innerOf(command, runs).map((inner) => limitOf(inner, at)).find((why) => why !== undefined);
};
/** A line, and every line it runs inside it. */
const linesIn = (command: string): readonly string[] => { const text = bodiless(command); return [text, ...innerOf(command, runsIn(text)).flatMap(linesIn)]; };
/** **Which of the places a line could name are on disk**, asked once, without blocking: every piece of its text between
 *  quotes, spaces, `=` and the shell's joins, as the folder places it. */
const placesThere = async (cwd: string, command: string): Promise<(path: string) => boolean> => {
  const pieces = [...new Set(command.split(PIECES).filter((p) => p !== ''))];
  // As the shell will reach each: `~/x/.env` is in the home, never a folder named `~` here (`placeOf`).
  const found = await Promise.all(pieces.map(async (p) => ((await access(placeOf(cwd, p)).then(() => true, () => false)) ? [placeOf(cwd, p)] : [])));
  const there = new Set(found.flat());
  return (path) => there.has(placeOf(cwd, path));
};

/** Whether a line that runs names a place in Briefy's own home, in itself or in a line it runs inside it. */
const opensOwnHome = (cwd: string, command: string): boolean => linesIn(command).some((line) => placesOf(cwd, line).some(own));
/** **Whether a line is to run behind the wall that keeps Briefy's own home read-only** (`jail.ts ownHomeWall`,
 *  `tools/shell.ts`): it names a place there anywhere in its text, a program written on it and a heredoc's too. Behind
 *  the wall a look is free and a change is refused by the system, so a line too many loses nothing. */
export const namesOwnHome = (cwd: string, command: string): boolean => opensOwnHome(cwd, command) || command.split(PIECES).some((p) => pathish(p) && own(placeOf(cwd, p)));

/** **Why this line asks first**, or null. `temp`: the turn's own scratch folder, whose files are the line's to delete.
 *  `walled`: the line runs with Briefy's own home read-only, so naming it asks nothing. */
export const hardLimit = async (command: string, ctx: ToolContext, temp: string | null, walled = false): Promise<string | null> => {
  const rule = rulesSay(ctx.store, { tool: 'Bash', input: { command } });
  if (rule.kind === 'ask') return `your rule says to ask first: ${rule.rule}`;
  const said = limitOf(command, { ctx, there: await placesThere(ctx.cwd, command) });
  if (said !== undefined) return said;
  if (!walled && opensOwnHome(ctx.cwd, command)) return OWN_HOME;
  const since = turnBegan(ctx.cwd, ctx.turnId);
  for (const line of linesIn(command)) {
    if (await takesYours(ctx.cwd, line, { temp, since })) return 'it deletes or replaces a file of yours past the project';
  }
  return null;
};
