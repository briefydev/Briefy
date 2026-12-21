// What a permission card says (R11), shared by every adapter that asks: the tool, what it touches, how far it
// reaches, whether git can undo it. Vendor tool names are normalised to Edit/Write/Bash so one policy applies.
import { existsSync } from 'node:fs';
import { BRANCH_NS } from './worktree.js';
import { isAbsolute, resolve } from 'node:path';
import { paths } from '../core/paths.js';
import { canonicalPath } from '../core/repo.js';
import type { PermissionRequest } from './adapter.js';
import { shellOnlyReads } from '../core/shell-reads.js';
import { keptFromWorkers, scratchDirs, type Jail } from './jail.js';
import { reals } from './jail-paths.js';
import { scratchOf } from './scratch.js';

const FILE_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** A name is a place only when its root directory exists on this machine. */
const isPlace = (path: string): boolean => existsSync(`/${path.split('/')[1] ?? ''}`);
/** How far a call reaches. `own` is this worker's private vendor home — the directory Briefy made for it and
 *  the jail already keeps writable (`jail.ts` `vendor`). The CLI keeps its sessions, its cache and its own plan
 *  documents there, so every one of those writes read as "OUTSIDE the worktree", irreversible — and that is the
 *  one card no dial lifts, so full-auto stopped on Briefy's own plumbing (the owner, 2026-09-04, #49). It is not
 *  outside anything: it is the worker's own. Every other home stays outside, this daemon's and another worker's
 *  included. `scratch` is the temp folders the jail keeps writable for every process (`jail.ts` `scratchDirs`): a log,
 *  a probe or a backup in `/tmp` was "OUTSIDE the worktree" and asked more than 40 cards in one night (#192–#218). */
type Reach = 'worktree' | 'own' | 'scratch' | 'outside';
/** Passed by callbacks in the daemon: its environment is not the worker's environment. */
type PermissionSpace = Pick<Jail, 'scratch' | 'goalFiles'> & { readonly own?: string };

/** The root itself or a path below it — never a sibling whose name starts with the root's: `slot-10` is not in `slot-1`. */
const rootOf = (root: string): string => canonicalPath(root).replace(/(?<!\/)\/+$/u, '');
const under = (path: string, root: string): boolean => {
  const at = rootOf(root);
  return at !== '' && (path === at || path.startsWith(`${at}/`));
};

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
    || (!keptFromWorkers(path) && belowScratch(path, scratchDirs())) || belowScratch(path, [scratchOf(cwd).dir]);
};

const reachOf = (path: string, cwd: string, own: PermissionSpace): Reach => (under(path, own.own ?? '') ? 'own' : under(path, cwd) ? 'worktree' : inScratch(path, cwd, own) ? 'scratch' : 'outside');
/** How far a file tool's own path reaches, `..` resolved first: `/tmp/../Users/me/.zshrc` is the home's file (#223). */
const fileReach = (file: string, cwd: string, own: PermissionSpace): Reach => {
  const path = canonicalPath(resolve(cwd, file));
  return cwd === '' || !isPlace(path) ? 'worktree' : reachOf(path, cwd, own);
};

/** What the card says a call touches, so a reader is never told "the worktree" about a file that is not in it. */
const FILE_REACH: Readonly<Record<Reach, string>> = { worktree: 'one file in the worktree', own: "one file in this worker's own home", scratch: "one file in the jail's scratch", outside: 'a file OUTSIDE the worktree' };
/** A command's reach is the wall's to hold (`jail.ts`), so the card says where it runs and reads no path off its words. */
const SHELL_REACH = 'shell in the worktree';

/** **A browser act that changes the world**, in the reach the browser layer names — the way `OUTSIDE` names a path
 *  past the worktree. The layer that has the page is the one that read the control and looked ahead
 *  (`drive/simulate.ts`, `workers/browser-tool.ts`); the gate reads only this word, never the act's own words: a
 *  `delete` in a selector, a `pay` in a goal's URL are addressing, not consequence (task #81, 2026-09-20). */
const CHANGES = 'CHANGES ';
export const worldChangeReach = (origin: string): string => `${CHANGES}${origin}, and whatever follows`;
/** The same reach for a press that pays: what the gate holds as money, read from this word and never from a card's text. */
export const paymentReach = (origin: string): string => `${CHANGES}${origin}, and pays there`;
/** **A run outside the sandbox** (`outside.ts`): the reach its card carries, what the gate reads it by (`harness/modes.ts`,
 *  `judge.ts`), and the worker's tool that asks for one — named `mcp__briefy__outside` on an SDK worker's wire. */
export const UNJAILED = 'runs as you, outside the sandbox';
export const isUnjailed = (req: Pick<PermissionRequest, 'blastRadius'>): boolean => req.blastRadius.startsWith(UNJAILED);
export const OUTSIDE_TOOL = 'outside';
export const OUTSIDE_TOOL_WIRE = `mcp__briefy__${OUTSIDE_TOOL}`;

/** The origin a request's reach says it changes, or null for a request that changes nothing the gate need read. */
export const changesTheWorldOn = (req: Pick<PermissionRequest, 'blastRadius'>): string | null => (req.blastRadius.startsWith(CHANGES) ? (req.blastRadius.slice(CHANGES.length).split(',')[0] ?? '') : null);
export const paysOn = (req: Pick<PermissionRequest, 'blastRadius'>): boolean => req.blastRadius === paymentReach(changesTheWorldOn(req) ?? '');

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
const MESSAGES: ReadonlySet<string> = new Set(['delegate', 'ask_user', 'remember', 'recall']);
export const saysOnly = (name: string): boolean => MESSAGES.has(name.replace(/^mcp__[\w-]+__/u, ''));

export const targetOf = (input: unknown): string => inWorktree((namedIn(input)[0] ?? '').replace(/\s+/gu, ' '));

/** The file a file tool names, by its own field. */
const placeOf = (input: Record<string, unknown>): string => [input['file_path'], input['notebook_path']].find((v): v is string => typeof v === 'string') ?? '.';

/** What the card is about: the file a write names, the command a shell runs, else the call itself. */
const subjectOf = (input: Record<string, unknown>): string => {
  const file = input['file_path'];
  if (typeof file === 'string') return file;
  const command = input['command'];
  return typeof command === 'string' ? command : JSON.stringify(input);
};

export const describePermission = (tool: string, input: Record<string, unknown>, cwd = '', own: string | PermissionSpace = ''): PermissionRequest => {
  const space = typeof own === 'string' ? { own } : own;
  const target = subjectOf(input);
  if (FILE_TOOLS.has(tool)) {
    const reach = fileReach(placeOf(input), cwd, space);
    return { tool, input, what: `${tool} ${target}`, blastRadius: FILE_REACH[reach], reversible: reach !== 'outside' };
  }
  if (tool === 'Bash') return { tool, input, what: `run: ${target}`, blastRadius: SHELL_REACH, reversible: shellOnlyReads(target) };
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
