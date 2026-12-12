// What a permission card says (R11), shared by every adapter that asks: the tool, what it touches, how far it
// reaches, whether git can undo it. Vendor tool names are normalised to Edit/Write/Bash so one policy applies.
import { existsSync, statSync, type Stats } from 'node:fs';
import { BRANCH_NS } from './worktree.js';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { paths } from '../core/paths.js';
import { canonicalPath } from '../core/repo.js';
import type { PermissionRequest } from './adapter.js';
import { headOf, masked, withoutBodies } from '../core/shell-line.js';
import { asRun } from '../core/shell-as-run.js';
import { programsIn } from '../core/shell-pieces.js';
import { shellOnlyReads } from '../core/shell-reads.js';
import { spliced } from '../core/shell-scan.js';
import { keptFromWorkers, scratchDirs, type Jail } from './jail.js';
import { reals } from './jail-paths.js';
import { scratchOf } from './scratch.js';

const FILE_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const ABSOLUTE_PATH = /(^|\s|=|"|')\/[\w./-]+/gu;
/** A name is a place only when its root directory exists on this machine: a JS comment (`// x`), a regex
 *  literal (`=/ab/u`) or a division names no place, and full-auto was interrupting for them (§13, the owner's
 *  screenshot). A real path to a root that does not exist reaches nothing either — and the jail denies the
 *  attempt itself, so the card loses no protection by staying quiet about it. */
const isPlace = (path: string): boolean => existsSync(`/${path.split('/')[1] ?? ''}`);
/** What the disk says of `path` now, or undefined where nothing is there: the one place this file stats. */
const statOf = (path: string): Stats | undefined => statSync(path, { throwIfNoEntry: false });
/** How far a call reaches. `own` is this worker's private vendor home — the directory Briefy made for it and
 *  the jail already keeps writable (`jail.ts` `vendor`). The CLI keeps its sessions, its cache and its own plan
 *  documents there, so every one of those writes read as "OUTSIDE the worktree", irreversible — and that is the
 *  one card no dial lifts, so full-auto stopped on Briefy's own plumbing (the owner, 2026-09-04, #49). It is not
 *  outside anything: it is the worker's own. Every other home stays outside, this daemon's and another worker's
 *  included. `scratch` is the temp folders the jail keeps writable for every process (`jail.ts` `scratchDirs`): a log,
 *  a probe or a backup in `/tmp` was "OUTSIDE the worktree" and asked more than 40 cards in one night (#192–#218). */
type Reach = 'worktree' | 'own' | 'scratch' | 'outside';
/** Passed by callbacks in the daemon: its environment is not the worker's environment. `shown` is the kept folders a
 *  reviewer is handed to read (`jail.ts`): a look into them reaches nothing outside (`lookReach`). */
type PermissionSpace = Pick<Jail, 'scratch' | 'goalFiles' | 'shown'> & { readonly own?: string; /** The person's tool caches a typed line writes as scratch (`harness/typed-reach.ts toolCaches`); never a cache's own root. */ readonly caches?: readonly string[] };

/** The root itself or a path below it — never a sibling whose name starts with the root's: `slot-10` is not in `slot-1`. */
const rootOf = (root: string): string => canonicalPath(root).replace(/(?<!\/)\/+$/u, '');
const under = (path: string, root: string): boolean => {
  const at = rootOf(root);
  return at !== '' && (path === at || path.startsWith(`${at}/`));
};

const absolutesIn = (text: string): readonly string[] =>
  [...text.matchAll(ABSOLUTE_PATH)]
    .map((m) => m[0].trim().replace(/^["'=]/u, ''))
    .filter((p) => !p.startsWith('//'))
    // `..` resolved first: `/tmp/../Users/me/.zshrc` is the home's file, never the jail's scratch (the R20 review of #223).
    .map((p) => canonicalPath(resolve(p)))
    .filter((p) => isPlace(p));

/** A redirect to the null device or a stream writes no file, so reading redirects does not card `2>/dev/null`. */
const NOWHERE = /^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/u;

/** A shell's output redirect and the word it writes to — `>`, `>>`, `>|`, `&>`, `2>`, glued to either side or not. A
 *  descriptor it copies (`2>&1`), a process it feeds (`>(grep x)`) and an arrow in code (`=>`, `->`) write no file.
 *  Read whether or not it stands inside quotes, as a path spelled from `/` already is. */
const REDIRECT = /(?<![<>&|=-])((?:\d|&)?>>?\|?)[ \t]*(?:"([^"`]*)"|'([^']*)'|([^\s"'`&|;<>()]+))/gu;
/** A `cd` or `pushd` before a redirect moves where its relative word lands, to a place this does not follow: after
 *  one, only a word that says where it is — from `/`, `~` or `$HOME` — is read (the R20 review of aside-tail). */
const MOVES = /(?:^|[;&|(`])\s*(?:cd|pushd)(?=\s|$)/u;
/** `$HOME` is where `~` is: a worker keeps the developer's (`env.ts`). */
const HOME_WORD = /^\$(?:HOME|\{HOME\})(?=\/|$)/u;

/** The word as the shell hands it over: single quotes keep it as written, double quotes expand `$HOME`, and a bare
 *  word expands `~` as well. A word still holding any other expansion names no place this can read. */
const wordOf = (m: RegExpExecArray): string | null => {
  const [, , doubled, single, bare] = m;
  if (single !== undefined) return single;
  const word = (doubled ?? bare ?? '').replace(HOME_WORD, homedir());
  const expanded = bare === undefined ? word : word.replace(/^~(?=\/|$)/u, homedir());
  return expanded.includes('$') ? null : expanded;
};

type Redirect = { readonly said: string; readonly path: string };

/** The redirect as it was written, without its quotes: what the card names. */
const saidOf = (m: RegExpExecArray): string => `${m[1] ?? ''} ${m[2] ?? m[3] ?? m[4] ?? ''}`;

/** A word naming a directory — ending in `/`, `.` or `..` — is no file a redirect can write. It is what a `>` beside a
 *  pattern's delimiter reads (`sed 's/ > / >= /'`), and a `>` closing a placeholder (`<base>..<head>`). */
const DIRECTORY = /(?:^|\/)\.{0,2}$/u;

/** Where one redirect writes, read from the worktree the shell starts in — or nothing, for a word that names no file
 *  this can place. */
const redirectAt = (command: string, m: RegExpExecArray, cwd: string): readonly Redirect[] => {
  const word = wordOf(m);
  if (word === null || DIRECTORY.test(word) || (!word.startsWith('/') && MOVES.test(command.slice(0, m.index)))) return [];
  const path = canonicalPath(resolve(cwd, word));
  return !isPlace(path) || NOWHERE.test(path) ? [] : [{ said: saidOf(m), path }];
};

const redirectsIn = (command: string, cwd: string): readonly Redirect[] => [...command.matchAll(REDIRECT)].flatMap((m) => redirectAt(command, m, cwd));

const belowScratch = (path: string, dirs: readonly string[]): boolean =>
  [...dirs, ...reals(dirs)].some((d) => under(path, d) && path !== rootOf(d));

/** Assigned scratch is the worker's own, root included (`ls $BRIEFY_GOAL_FILES`), even under Briefy's home — and only
 *  as the jail names it: the daemon's TMPDIR may hold Briefy's home (jail.ts, E55). Inside Briefy's hidden home, the
 *  goals' files folders and this checkout's mapped TMPDIR are scratch too; the broad platform roots still exclude
 *  places the jail hides. Resolve links too, and never grant a shared root itself: `rm -rf /tmp` takes other
 *  processes' files. */
const inScratch = (path: string, cwd: string, own: PermissionSpace): boolean => {
  const assigned = [own.scratch, own.goalFiles].filter((d): d is string => d !== undefined && isAbsolute(d));
  return [...assigned, ...reals(assigned)].some((d) => under(path, d)) || belowScratch(path, [paths.goalFiles])
    || (!keptFromWorkers(path) && belowScratch(path, [...scratchDirs(), ...(own.caches ?? [])])) || belowScratch(path, [scratchOf(cwd).dir]);
};

/** The widest reach any one place has wins: one path outside makes the call outside. */
const WIDEST: readonly Reach[] = ['outside', 'own', 'scratch'];
const placeReach = (path: string, cwd: string, own: PermissionSpace): Reach => (under(path, own.own ?? '') ? 'own' : under(path, cwd) ? 'worktree' : inScratch(path, cwd, own) ? 'scratch' : 'outside');

const reachOf = (places: readonly string[], cwd: string, own: PermissionSpace): Reach => {
  const reaches = places.map((p) => placeReach(p, cwd, own));
  return WIDEST.find((r) => reaches.includes(r)) ?? 'worktree';
};

/** **A shell line that replaces a file it does not own** (the review of task #687): a `>` over it, or a `cp` or an `mv`
 *  onto it. What the file held is gone, and git cannot give it back when the work in it is not committed: no
 *  reversible work (S8). The reach names the file, read as `OUTSIDE` is (`overwrites`). A word this cannot place (one
 *  holding an expansion, or a relative one after a `cd` it cannot follow) is read as such a file. An append replaces
 *  nothing, and the scratch and the worker's own home are not read: what is there is a log, a probe or the CLI's own. */
const OVERWRITING = ', overwriting ';
export const overwrites = (req: Pick<PermissionRequest, 'blastRadius'>): boolean => req.blastRadius.includes(OVERWRITING);
type Target = { readonly said: string; readonly path: string | null };

const unquoted = (word: string): string => word.replace(/^(["'])(.*)\1$/su, '$2');
const CD_TO = /(?:^|[;&|\n\r(`])[ \t]*(?:cd|pushd)(?=\s|$)[ \t]*([^\s;&|()`]*)/gu;
/** Where a relative word lands: the worktree, or the one `cd` before it when that names a place this can read. After
 *  any other move, nowhere this can say. */
const standsIn = (code: string, command: string, at: number, cwd: string): string | null => {
  const moves = [...code.slice(0, at).matchAll(CD_TO)];
  const [move] = moves;
  if (move === undefined) return cwd;
  const to = unquoted(command.slice(move.index + move[0].length - (move[1] ?? '').length, move.index + move[0].length));
  return moves.length > 1 || to === '' || /^[-~]|\$/u.test(to) ? null : resolve(cwd, to);
};
const placed = (word: string, from: string | null): Target => {
  const home = word.replace(HOME_WORD, homedir()).replace(/^~(?=\/|$)/u, homedir());
  const base = home.startsWith('/') ? '/' : from;
  return { said: word, path: home.includes('$') || base === null ? null : canonicalPath(resolve(base, home)) };
};

/** The words of each stage as written and where it starts, cut where the shell cuts the line with its quoted text
 *  blanked (`masked`): a `cp` inside a string is no copy. */
const wordsByStage = (code: string, command: string): readonly { readonly at: number; readonly words: string[] }[] => {
  const stages = [{ at: 0, words: Array<string>() }];
  for (const m of code.matchAll(/[;&|\n\r()`]+|[^\s;&|()`]+/gu)) {
    if (/^[;&|\n\r()`]/u.test(m[0])) stages.push({ at: m.index, words: [] });
    else stages.at(-1)?.words.push(unquoted(command.slice(m.index, m.index + m[0].length)));
  }
  return stages;
};

/** Where each `cp` and `mv` writes: its last word, or each file's own name under it when that is a directory. */
const copiedOnto = (code: string, command: string, cwd: string): readonly Target[] =>
  wordsByStage(code, command).flatMap(({ at, words: all }) => {
    const words = all.slice(Math.max(0, all.findIndex((w) => !/^\w+=/u.test(w))));
    const operands = words.slice(1).filter((w, i) => !w.startsWith('-') && !/[<>]/u.test(w) && !/[<>]$/u.test(words[i] ?? ''));
    const to = operands.at(-1);
    if (!['cp', 'mv'].includes(headOf(words)) || operands.length <= 1 || to === undefined) return [];
    const from = standsIn(code, command, at, cwd);
    const onto = placed(to, from);
    const isDirectory = onto.path !== null && statOf(onto.path)?.isDirectory() === true;
    return isDirectory ? operands.slice(0, -1).map((file) => placed(join(to, basename(file)), from)) : [onto];
  });

/** A `>` that is code and empties what it writes to: never an append, nor one inside a string. */
const truncates = (code: string, m: RegExpExecArray): boolean => {
  const op = m[1] ?? '';
  return !op.includes('>>') && code.slice(m.index, m.index + op.length) === op;
};

/** Where each `>` that truncates writes: never a stream or a directory. */
const redirectedOnto = (code: string, command: string, cwd: string): readonly Target[] =>
  [...command.matchAll(REDIRECT)].filter((m) => truncates(code, m)).flatMap((m) => {
    const word = wordOf(m);
    if (word !== null && DIRECTORY.test(word)) return [];
    const onto = word === null ? { said: m[2] ?? m[3] ?? m[4] ?? '', path: null } : placed(word, standsIn(code, command, m.index, cwd));
    return onto.path !== null && NOWHERE.test(onto.path) ? [] : [onto];
  });

const replaces = (t: Target, cwd: string, own: PermissionSpace): boolean =>
  t.path === null || (!['scratch', 'own'].includes(placeReach(t.path, cwd, own)) && statOf(t.path)?.isFile() === true);
const replacedBy = (command: string, cwd: string, own: PermissionSpace): Target | undefined => {
  const code = masked(command);
  return [...redirectedOnto(code, command, cwd), ...copiedOnto(code, command, cwd)].find((t) => replaces(t, cwd, own));
};

/** What the card says a call touches, so a reader is never told "the worktree" about a file that is not in it. */
const FILE_REACH: Readonly<Record<Reach, string>> = { worktree: 'one file in the worktree', own: "one file in this worker's own home", scratch: "one file in the jail's scratch", outside: 'a file OUTSIDE the worktree' };
const SHELL_REACH: Readonly<Record<Reach, string>> = { worktree: 'shell in the worktree', own: "shell in this worker's own home", scratch: "shell in the jail's scratch", outside: 'shell reaching OUTSIDE the worktree' };
/** Whether a call reaches the jail's scratch, read off its reach as `OUTSIDE` is — so the gate can hold a tainted
 *  task's write there, which the dial would otherwise rule as it rules the worktree. */
export const reachesScratch = (req: Pick<PermissionRequest, 'blastRadius'>): boolean => req.blastRadius === FILE_REACH.scratch || req.blastRadius.startsWith(SHELL_REACH.scratch);

/** **A browser act that changes the world**, in the reach the browser layer names — the way `OUTSIDE` names a path
 *  past the worktree. The layer that has the page is the one that read the control and looked ahead
 *  (`drive/simulate.ts`, `workers/browser-tool.ts`); the gate reads only this word, never the act's own words: a
 *  `delete` in a selector, a `pay` in a goal's URL are addressing, not consequence (task #81, 2026-09-20). */
const CHANGES = 'CHANGES ';
export const worldChangeReach = (origin: string): string => `${CHANGES}${origin}, and whatever follows`;
/** **A run outside the sandbox** (`outside.ts`): the reach its card carries, what the gate reads it by (`harness/modes.ts`,
 *  `judge.ts`), and the worker's tool that asks for one — named `mcp__briefy__outside` on an SDK worker's wire. */
export const UNJAILED = 'runs as you, outside the sandbox';
export const isUnjailed = (req: Pick<PermissionRequest, 'blastRadius'>): boolean => req.blastRadius.startsWith(UNJAILED);
export const OUTSIDE_TOOL = 'outside';
export const OUTSIDE_TOOL_WIRE = `mcp__briefy__${OUTSIDE_TOOL}`;

/** The origin a request's reach says it changes, or null for a request that changes nothing the gate need read. */
export const changesTheWorldOn = (req: Pick<PermissionRequest, 'blastRadius'>): string | null => (req.blastRadius.startsWith(CHANGES) ? (req.blastRadius.slice(CHANGES.length).split(',')[0] ?? '') : null);

/** The one thing a tool call is about — the file it writes, the command it runs, the pattern it searches — or
 *  nothing, when the call carries no such field. Never the whole input object: `JSON.stringify` of a Write put
 *  the entire new file on screen (§13, complaint 7). */
const NAMED_FIELDS = ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'notebook_path', 'prompt'] as const;

/** Every string field a tool call names its subject with, in order. `all` is what a never-rule has to match
 *  against; the first is what the screen draws. */
export const namedIn = (input: unknown): readonly string[] => {
  if (typeof input === 'string') return [input];
  if (typeof input !== 'object' || input === null) return [];
  const o: Record<string, unknown> = Object.fromEntries(Object.entries(input));
  return NAMED_FIELDS.map((k) => o[k]).filter((v): v is string => typeof v === 'string' && v !== '');
};

/** The worktrees live at `<home>/worktrees/<repo>-<hash>/<slot>/…` (workers/worktree.ts): the two segments after the
 *  root are the worktree, and what follows is the path the worker means. */
/** A path inside a worktree, as the worker sees it — `src/a.ts`, never `/Users/…/worktrees/<repo>/<slot>/src/a.ts`:
 *  on the owner's worker screen every write row was the same forty-five characters of prefix and an ellipsis
 *  (2026-09-02). A target that is not under the worktrees root — a command, a pattern, a path outside — is untouched.
 *
 *  A checkout is `<root>/<repo-hash>/<branch>/…`, and the branch is two segments when it is Briefy's own
 *  (`briefy/slot-…`, `briefy/task-N`): counting two segments off the front left the slot on every row — `read
 *  slot-61465-5adaed6d-1/src/app.js` on the owner's screen (2026-09-14, W3). The slug is plumbing, not narrative. */
export const inWorktree = (target: string): string => {
  const root = `${paths.worktrees}/`;
  if (!target.startsWith(root)) return target;
  const [, branch, ...rest] = target.slice(root.length).split('/');
  const path = branch === BRANCH_NS ? rest.slice(1) : rest;
  return branch === undefined || path.length === 0 ? target : path.join('/');
};

/** A call started in the background — a sub-agent or a `Bash` command whose input says `run_in_background: true`: its
 *  result comes back at launch, and its end comes later as the CLI's `task_notification`. Only the input says so: a
 *  call that merely runs long is not one (design #286 slice 10). */
export const inBackground = (input: unknown): boolean => typeof input === 'object' && input !== null && 'run_in_background' in input && input.run_in_background === true;

/** The vendor's structured-output call is the worker's report, not a tool: it reads as a note saying the summary
 *  (`struc` with nothing after it was the owner's worker screen, 2026-09-02). Briefy's own API worker hands its report
 *  back through a `report` call (`workers/raw-tools.ts REPORT_TOOL`): it drew as `⏺ Repor` (2026-10-13). A report
 *  does nothing, so the judge reads it as nothing done (S95): one reading for the screen and the rules (R7). */
export const isReport = (name: string): boolean => name === 'report' || name.toLowerCase().startsWith('structured');

/** **A call whose input is words for a reader is no act on what those words name** (decision 11: a rule judges the
 *  action, not words inside a message). Two walks, 2026-11-28, under `never change package.json`: first the chat's
 *  ledger entry quoting the owner's line was refused ("the same rule also refused the ledger entry"); then, with only
 *  the record tools let through, a brief telling a worker to LEAVE package.json alone was refused as a change to it,
 *  and so was the card that would have asked the owner which one holds ("the rule stopped that card too"). A brief is
 *  read by a worker, a question by the owner, a note by memory: what comes of them is judged when it acts — a worker's
 *  write at its own hook, in its jail. The tools the registry marks so (`tools/types.ts message`), by name, bare or
 *  through the door that hosts them (`mcp__briefy__…`). */
const MESSAGES: ReadonlySet<string> = new Set(['record_ledger', 'suggest_next', 'delegate', 'ask_user', 'remember', 'recall']);
export const saysOnly = (name: string): boolean => MESSAGES.has(name.replace(/^mcp__[\w-]+__/u, ''));

export const targetOf = (input: unknown): string => inWorktree((namedIn(input)[0] ?? '').replace(/\s+/gu, ' '));

/** What the card is about: the file a write names, the command a shell runs, else the call itself. */
const subjectOf = (input: Record<string, unknown>): string => {
  const file = input['file_path'];
  if (typeof file === 'string') return file;
  const command = input['command'];
  return typeof command === 'string' ? command : JSON.stringify(input);
};

/** **A literal heredoc body is text written, not places reached** (the owner's run, 2026-09-26): an app's route
 *  `'/users'` inside `cat > nav.ts <<'EOF'` named `/Users` on a case-blind disk, the write read as reaching OUTSIDE,
 *  and the `e.key` beside it as a secret leaving. A body a shell runs is still read (`withoutBodies`). Nor is a message
 *  git keeps (`asRun`): `git commit -m "read /etc/hosts lazily"` reached nothing outside (2026-11-16). */
const asReached = (whole: string): string => withoutBodies(asRun(whole), 'literal');

/** A place inside one of the kept folders a reviewer is handed (`space.shown`): the jail opens each to read and never to
 *  write (`jail.ts JailSpec.shown`, among `shared`). The folder itself and what lies below it — nothing beside it — and
 *  only what is there: a name not there yet is one the line would make, a write (`ffmpeg -i K/a.mp4 K/b.mp4`). */
const inHanded = (place: string, space: PermissionSpace): boolean =>
  (space.shown ?? []).some((folder) => under(place, folder)) && statOf(place) !== undefined;

/** How far a shell reaches, and **the redirect by name when that is what writes outside** (aside-tail row 4): the
 *  command on the card is long, and its `>` is the one word of it a reader has to see. **A place it names in a kept folder
 *  it was handed is no reach past its checkout** (the plan of 2026-11-30: a film's review carded `ffprobe K && ffmpeg -i K
 *  … $TMPDIR/f%d.png`, frames of the take it was handed): the jail lets it read there and nothing more, and `verify.ts`
 *  refuses any change a review makes. A redirect into one stays OUTSIDE, and asks: that is a write, said by name. */
const shellReach = (whole: string, cwd: string, own: PermissionSpace): string => {
  const command = asReached(whole);
  const redirects = redirectsIn(command, cwd);
  const spill = redirects.find((r) => reachOf([r.path], cwd, own) === 'outside');
  if (spill !== undefined) return `shell writing OUTSIDE the worktree: ${spill.said}`;
  const named = absolutesIn(withoutPrograms(command)).filter((place) => !NOWHERE.test(place) && !inHanded(place, own));
  const reach = SHELL_REACH[reachOf([...named, ...redirects.map((r) => r.path)], cwd, own)];
  const lost = reach === SHELL_REACH.outside ? undefined : replacedBy(command, cwd, own);
  return lost === undefined ? reach : `${reach}${OVERWRITING}${lost.said}`;
};

/** The directories programs are installed in: the PATH's, and the four launchd hands every process. */
const PROGRAM_DIRS: ReadonlySet<string> = new Set([...(process.env['PATH'] ?? '').split(':').filter((d) => isAbsolute(d)).map((d) => d.replace(/(?<!\/)\/+$/u, '')), '/bin', '/usr/bin', '/sbin', '/usr/sbin']);
/** **The program a command runs is no place it acts on; its arguments are** (decided 2026-11-16): `sandbox-exec -p '…'
 *  /usr/bin/true` was parked three times on the 2026-11-15/16 bench as "it reaches past the worktree", and `/usr/bin/git
 *  status` reaches what `git status` does. Only a program where programs are installed: a script elsewhere, run by its
 *  path, is a file outside the worktree, as it is when `bash` is handed it; and a write into a program directory is a
 *  place (`cp x /usr/local/bin/y`). The program a wrapper runs counts (`shell-pieces.ts programsIn`). */
const withoutPrograms = (command: string): string => {
  const installed = programsIn(command).filter((w) => w.said.startsWith('/') && PROGRAM_DIRS.has(dirname(w.said)));
  return installed.length === 0 ? command : spliced(command, installed.map((w) => [w.from, w.to] as const), (from, to) => ' '.repeat(to - from));
};

/** **A line that only reads says so** (the reviewer's look, 2026-11-30: `ls <kept> 2>&1 | head; git show … | cat` was carded
 *  "shell reaching OUTSIDE the worktree · irreversible", nobody answered, and the review paused). It writes nothing, so a look
 *  past the worktree reads OUTSIDE it and is never worded as a write. The kept folders a reviewer is handed
 *  (`space.shown`, `harness/kept-shown.ts keptFoldersFor`) are its to read: a look whose only places past its checkout lie
 *  in them reaches nothing outside. Only a look: a line that writes, redirects or deletes is read by `shellReach`, where
 *  a redirect into those folders is outside as any other is. */
const READS_OUTSIDE = 'shell reading OUTSIDE the worktree';
const READS_HANDED = 'shell reading the kept files it was handed';
const lookReach = (whole: string, cwd: string, space: PermissionSpace): string => {
  // The null and stream devices are nowhere: `2> /dev/null`, spaced, read as a place OUTSIDE (the read of 2026-11-30).
  const places = absolutesIn(withoutPrograms(asReached(whole))).filter((place) => !NOWHERE.test(place));
  // A handed folder's own shard folder counts too: the live look listed `artifacts/b9/`, the folder above the one it was
  // handed, and the jail opens nothing else of that shard (`jail.ts`). A sibling in the shard is outside, as any other is.
  const handed = (place: string): boolean => (space.shown ?? []).some((folder) => under(place, folder) || rootOf(place) === rootOf(dirname(folder)));
  const reach = reachOf(places.filter((place) => !handed(place)), cwd, space);
  if (reach === 'outside') return READS_OUTSIDE;
  return places.some(handed) ? READS_HANDED : SHELL_REACH[reach];
};

/** **What a shell call's card says**: how far it reaches, and whether anything is there to take back. A line that reads and
 *  writes nothing (`core/shell-reads.ts shellOnlyReads`) is undone by nothing, so it is never irreversible — the drive's
 *  rule for a whole session (`describeSession`), now said of a single call. Every other line stays irreversible. */
const shellCard = (command: string, cwd: string, space: PermissionSpace): Pick<PermissionRequest, 'blastRadius' | 'reversible'> => {
  const reads = shellOnlyReads(command);
  if (cwd === '') return { blastRadius: SHELL_REACH.worktree, reversible: reads };
  return { blastRadius: reads ? lookReach(command, cwd, space) : shellReach(command, cwd, space), reversible: reads };
};

export const describePermission = (tool: string, input: Record<string, unknown>, cwd = '', own: string | PermissionSpace = ''): PermissionRequest => {
  const space = typeof own === 'string' ? { own } : own;
  const target = subjectOf(input);
  const reach: Reach = cwd === '' ? 'worktree' : reachOf(absolutesIn(target), cwd, space);
  if (FILE_TOOLS.has(tool)) return { tool, input, what: `${tool} ${target}`, blastRadius: FILE_REACH[reach], reversible: reach !== 'outside' };
  if (tool === 'Bash') return { tool, input, what: `run: ${target}`, ...shellCard(target, cwd, space) };
  return { tool, input, what: `${tool} ${target}`, blastRadius: tool.startsWith('Web') ? 'network' : 'unknown', reversible: false };
};

/** **A whole session's approval, in one table** (T61). One adapter asks once at spawn for everything its session
 *  will ever do, and the two shapes it spawns in are not the same act: one edits and runs, the other only looks.
 *  The sentence, the reach and the undo were written apart, so a reviewer's card read *"may edit files and run
 *  commands … — read-only shell · irreversible"* — three contradictions in one line (the drive, 2026-09-21, #4).
 *  One row each here, and **a reach that only reads is never irreversible**: there is nothing for git to take back.
 *
 *  An editing session stays irreversible on purpose: it covers every command the session runs, a push among
 *  them, and declared reversible the gate called it routine and the digest folded it in with the edits (R20 pass
 *  7). The reach names the *kind* of reach and never this worker's own checkout — it is what a remembered
 *  "always" is keyed on, and a path that would never exist twice made every new worker ask again (R27 session,
 *  §13). `input` still carries the exact worktree, which is what the card shows under `v`. */
type SessionKind = 'edits' | 'reads';
const SESSION: Readonly<Record<SessionKind, { readonly does: string; readonly reach: string; readonly reversible: boolean }>> = {
  edits: { does: 'edit files and run commands', reach: 'files and shell in the worktree', reversible: false },
  reads: { does: 'run read-only commands', reach: 'read-only shell in the worktree', reversible: true },
};
const KINDS: readonly SessionKind[] = ['edits', 'reads'];

/** The card one worker raises for its whole session. `said` is what the sentence calls it — the vendor's own
 *  name, which only an adapter is allowed to know (R18). */
export const describeSession = (said: string, o: { readonly tool: string; readonly cwd: string; readonly readOnly: boolean }): PermissionRequest => {
  const row = SESSION[o.readOnly ? 'reads' : 'edits'];
  return { tool: o.tool, input: { cwd: o.cwd }, what: `${said} may ${row.does} for the whole session`, blastRadius: row.reach, reversible: row.reversible };
};

/** Which of the two a card is, read off its reach — the way `OUTSIDE` and `CHANGES` are read — so the mode that
 *  rules it, the grant that remembers it and the card the developer sees all read the one word. Null for
 *  everything else, which is every card that is about a single call. */
export const sessionReachOf = (req: Pick<PermissionRequest, 'blastRadius'>): SessionKind | null => KINDS.find((k) => SESSION[k].reach === req.blastRadius) ?? null;

/** The card a goal in the paired Chrome raises (T5, D6): a plan that leaves the goal's scope for an origin it did
 *  not name and writes there. Said like every other card — what, how far, whether it can be undone — and its
 *  reach is the network: a write on a site is nothing git takes back. */
/** The two words a goal's card needs of its hands (`drive/plan.ts Words`): their name, and what they reach. */
type Hands = { readonly hands: string; readonly reach: string };

export const describeGoalWrite = (w: Hands, o: { readonly goal: string; readonly origin: string; readonly steps: string }): PermissionRequest => ({ tool: w.hands, input: { url: o.origin, goal: o.goal }, what: `${w.hands}: leave the goal's sites for ${o.origin} and act there — ${o.steps}`, blastRadius: worldChangeReach(o.origin), reversible: false });

/** …and the one a profile that asks raises when the plan stalls (D7): the first change of strategy is a question. */
export const describeGoalRetry = (w: Hands, o: { readonly goal: string; readonly error: string }): PermissionRequest => ({ tool: w.hands, input: { goal: o.goal }, what: `${w.hands}: the plan for “${o.goal}” stalled — ${o.error}; try another way?`, blastRadius: w.reach, reversible: false });
