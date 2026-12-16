// Permission profiles per mode (R11, pain 7/8): what a worker may do without a card, what needs one, what is
// refused. Policy is data; the gate applies it before memory and before the user.
import type { Mode } from '../core/intent.js';
import type { Profile } from '../core/profile.js';
import { movesMoney } from '../core/money.js';
export { DIAL_MARK, type Profile } from '../core/profile.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { startsSubagent } from '../workers/subagents.js';
import { changesTheWorldOn, isUnjailed, OUTSIDE_TOOL_WIRE, sessionReachOf } from '../workers/describe.js';
import { gitVerbAt, headOf, masked, oneSpaced, segmentsOf, wordsOf } from './shell-line.js';
import { readOnlyShell, REDIRECT, runsPlainPrograms } from '../core/shell-reads.js';

export type Verdict = 'allow' | 'ask' | 'deny';

/** A mode's answer to one request, and — where the mode itself is the reason — the sentence that says so, in the words
 *  the worker is told: a review that could edit the code it judges is not a review. */
export type Ruling = { readonly verdict: Verdict; readonly why: string };

const plainly = (verdict: Verdict): Ruling => ({ verdict, why: '' });
const refuses = (why: string): Ruling => ({ verdict: 'deny', why });

/** What each mode was filed to do. One sentence per mode, so a refusal never has to be written twice (R7). */
const FILED_FOR: Readonly<Record<Mode, string>> = {
  implement: 'change this repo',
  investigate: 'read and report',
  review: 'judge a diff',
  browse: 'drive a browser',
  run: "run the project's own tooling",
};
/** `a browse task`, `an investigate task`: a person reads these sentences. */
const VOWELS = 'aeiou';
const article = (mode: Mode): string => (VOWELS.includes(mode.slice(0, 1)) ? 'an' : 'a');

/** The filing sentence of a task that changed its checkout though it was filed for less (`salvage.ts sayChanged`). Null for
 *  a task filed to change the repo, and for a review, whose verifier refuses the change. */
export const filedNotToChange = (mode: Mode): string | null => (mode === 'implement' || mode === 'review' ? null : `${article(mode)} ${mode} task is filed to ${FILED_FOR[mode]}, not to change the checkout`);

/** The refusal that is the mode's whole point, and so holds on every dial. */
const REVIEW_REFUSAL = 'a review task may not change the code it judges — report the finding instead';
/** §12 phase 3: under the plan dial nothing is filed wrong — the developer asked for a plan — so the refusal
 *  says that, and never blames the task's own mode. */
const PLAN_REFUSAL = 'nothing is written while a plan is being made: the plan is the only output';

/** …and as the words that say what each position lets a worker do: what screen-reader mode reads beside each, and
 *  the line the settings dialog says under the one you are on. One table, so the two can never say it twice. */
export const DIAL_SAID: Readonly<Record<Profile, string>> = { manual: 'asks before every edit, command and outside action', 'auto-edits': 'edits and safe commands run freely · asks for the rest', 'full-auto': 'runs all project work · asks before anything outside it', plan: 'reads and proposes a plan · never changes files' };

export const PROFILES: readonly Profile[] = ['manual', 'auto-edits', 'full-auto', 'plan'];

/** A dial name that arrived as text, or null: the client and `/mode` both narrow it here, never by hand. */
export const asProfile = (name: string): Profile | null => PROFILES.find((p) => p === name) ?? null;
export const nextProfile = (p: Profile): Profile => PROFILES[(PROFILES.indexOf(p) + 1) % PROFILES.length] ?? 'auto-edits';

const FILE_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'file_change']);
/** `Task` was here — the vendor's sub-agent tool under its older name — so a worker's own agents were reads (row 9). */
const READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'StructuredOutput']);
/** A browser tool by its name: the SDK worker's in-process ones (`mcp__briefy__browser…`), a vendor's own, the
 *  raw worker's three goal tools (T5, `goal-tools.ts`), and the phone's three (T22) — one reading for every path
 *  a browser or a device call takes: the same table, the same cards. */
const BROWSER_TOOL = /^(?:mcp__[\w-]*(?:chrome|browser|device)|(?:browser|device)_(?:do|check|read)$)/iu;
/** A goal tool by its name (T5, T22): the one browser call whose own words are the worker's intent. */
const GOAL_TOOL = /(?:^|__)(?:browser|device)_do$/iu;

/** **What the gate reads of a browser act, and all it reads** (task #81, 2026-09-20). A click's selector, a URL,
 *  the JSON a call is described by are *addressing*: `button.delete` on the worker's own list app was three
 *  "outward" parks and a leash. Consequence is the browser layer's to name, where the page is — the control's
 *  own words, the origin, the look-ahead (D17) — and it arrives as the reach word `changesTheWorldOn` reads. The
 *  one word-reading kept is the owner's payment floor, on the words the worker *wrote* as its goal: "buy a
 *  ticket" is asked before the driver types anything (§13), never because a URL has `pay` in it. */
const goalWordsOf = (req: PermissionRequest): string => {
  const goal: unknown = typeof req.input === 'object' && req.input !== null ? Reflect.get(req.input, 'goal') : undefined;
  return typeof goal === 'string' ? goal : req.what;
};
/** A goal whose own words pay. */
export const paysByGoal = (req: PermissionRequest): boolean => GOAL_TOOL.test(req.tool) && movesMoney(goalWordsOf(req));
export const browserChangesTheWorld = (req: PermissionRequest): boolean => changesTheWorldOn(req) !== null || paysByGoal(req);

const isShell = (req: PermissionRequest): boolean => req.tool === 'Bash' || req.tool === 'command';

export const commandOf = (req: PermissionRequest): string =>
  typeof req.input === 'object' && req.input !== null && 'command' in req.input ? String(req.input.command) : req.what;

// The programs that only look, and a line made of nothing but them, are read in `core/shell-reads.ts`: a worker's card
// reads a look as this gate does (R7).

/** git and its verb as a grant names them: **with the options it was given**, because `git -C /other/repo status` is
 *  about that repository, and was granted as `run git -C` (1.47). With no options it is the two words it was. */
const gitProgram = (words: readonly string[]): string => {
  const at = gitVerbAt(words);
  return at < words.length ? ['git', ...words.slice(1, at + 1)].join(' ') : `git ${words[1] ?? ''}`.trim();
};

/** Every program in the command, one per pipeline segment; `git` carries its subcommand. */
const programsOf = (command: string): readonly string[] =>
  segmentsOf(command).flatMap((segment) => {
    const words = wordsOf(segment);
    const head = headOf(words);
    return head === '' ? [] : [head === 'git' ? gitProgram(words) : head];
  });

/** A shell line proven read-only (`core/shell-reads.ts readOnlyShell`): no redirection, every program named, and every
 *  segment's program only looks. Anything unproven is not. */
const isReadShell = (req: PermissionRequest): boolean => isShell(req) && readOnlyShell(commandOf(req));
/** A call that only looks: a read tool, or a shell proven read-only. */
export const onlyLooks = (req: PermissionRequest): boolean => READ_TOOLS.has(req.tool) || isReadShell(req);

/** **A look with no way to write in it at all**: the one question that lets a call past a rule about changing a file
 *  (`judge.ts looksOnly`). `onlyLooks` answers the dial's question, where a write it misses still lands inside the jail's
 *  own walls; here a miss is a rule not kept. So: a tool that reads files, or a shell line `onlyLooks` passes whose every
 *  program has no writing form and no way to run another (`core/shell-reads.ts runsPlainPrograms`). */
const PLAIN_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'LS']);
export const plainlyLooks = (req: PermissionRequest): boolean => PLAIN_TOOLS.has(req.tool) || (isReadShell(req) && runsPlainPrograms(commandOf(req)));

/** What an "always" on a shell card covers: the programs it runs, because the next `grep` of another file is the same
 *  question (R27, the owner, live). A redirect counts as a program of its own, so an "always" on a filter never quietly
 *  covers a write. A command outside the sandbox is kept exact (`permissions.ts targetOf`). */
export const shellGrantTarget = (command: string): string => {
  const exact = oneSpaced(command);
  const programs = [...new Set([...programsOf(exact), ...(REDIRECT.test(masked(exact)) ? ['redirect'] : [])])].sort();
  return programs.length === 0 ? exact : `run ${programs.join(' + ')}`;
};

/** **What a mode refuses is told by the tool, never read off a command's words** (2026-12-16): a file tool writes, so a
 *  review has none. A command runs inside the system's own wall (`workers/jail.ts`) — its own copy to write, no login or
 *  key to read, and every new site a question at the one door out (`egress-policy.ts`) — so it runs. What a review's
 *  command changed is refused where its report arrives (`verify.ts`), and a task filed for less is said once there
 *  (`salvage.ts sayChanged`). */
const writes = (req: PermissionRequest): boolean => sessionReachOf(req) === 'edits' || FILE_TOOLS.has(req.tool);

/** By the reach the request names: a run outside the sandbox, a file past the worktree, or the first commit on your checkout. */ const reachesPast = (req: PermissionRequest): boolean => isUnjailed(req) || req.blastRadius.includes('OUTSIDE');
/** Held by the wall, or doing nothing itself: a sub-agent's own calls are ruled here, and `outside` only asks. */ const walled = (req: PermissionRequest): boolean => isShell(req) || READ_TOOLS.has(req.tool) || sessionReachOf(req) !== null || req.tool === OUTSIDE_TOOL_WIRE || startsSubagent(req.tool);

/** **Every mode but review holds the browser**: an act the browser layer says changes the world, or a goal whose own words
 *  pay, asks whatever the mode; a review judges a diff and drives nothing. */
const browserRuling = (mode: Mode, req: PermissionRequest): Ruling => plainly(mode === 'review' || browserChangesTheWorld(req) ? 'ask' : 'allow');

/** What one mode says about one request, and why. `ask` means a card, `deny` means the worker is told no. */
export const ruleFor = (mode: Mode, req: PermissionRequest): Ruling => {
  if (mode === 'review' && writes(req)) return refuses(REVIEW_REFUSAL);
  if (reachesPast(req)) return plainly('ask');
  if (writes(req) || walled(req)) return plainly('allow');
  return BROWSER_TOOL.test(req.tool) ? browserRuling(mode, req) : plainly('ask');
};

/** full-auto leaves to the gate what reaches past the worktree or changes the world on a page. */
const underFullAuto = (base: Ruling, req: PermissionRequest): Ruling => (base.verdict === 'ask' && !reachesPast(req) && !browserChangesTheWorld(req) ? plainly('allow') : base);

/** Nothing of the person's is written while a plan is made: a file tool is refused in the plan's own words. */
const underPlan = (req: PermissionRequest): Ruling => {
  const base = ruleFor('review', req);
  return base.verdict === 'deny' ? refuses(PLAN_REFUSAL) : base;
};

/** The profile bends the verdict: manual asks for every side effect, and full-auto for what nothing fences. */
export const rulingUnder = (profile: Profile, mode: Mode, req: PermissionRequest): Ruling => {
  const base = profile === 'plan' ? underPlan(req) : ruleFor(mode, req);
  // Manual asks for every side effect — and a provably read-only command is not one.
  if (profile === 'manual') return base.verdict === 'allow' && !onlyLooks(req) ? { ...base, verdict: 'ask' } : base;
  if (profile === 'full-auto') return underFullAuto(base, req);
  return base;
};
