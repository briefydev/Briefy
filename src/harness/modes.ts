// Permission profiles per mode (R11, pain 7/8): what a worker may do without a card, what needs one, what is
// refused. Policy is data; the gate applies it before memory and before the user.
import type { Mode } from '../core/intent.js';
import type { Profile } from '../core/profile.js';
import { movesMoney } from '../core/money.js';
export { DIAL_MARK, type Profile } from '../core/profile.js';
export { movesMoney } from '../core/money.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { startsSubagent } from '../workers/subagents.js';
import { changesTheWorldOn, isUnjailed, OUTSIDE_TOOL_WIRE, overwrites, sessionReachOf } from '../workers/describe.js';
import { asRun } from '../core/shell-as-run.js';
import { carriesSecret, copiesOff, fetchesOff, sendsOff } from './carries.js';
import { gitVerbAt, headOf, masked, oneSpaced, readsAHead, sedWritesInPlace, segmentsOf, writesAFile, wordsOf, type Head } from './shell-line.js';
import { FILE_FLAGS, GIT_READ, gitExpands, gitReadThatActs, readOnlyShell, REDIRECT, runsPlainPrograms } from '../core/shell-reads.js';

export type Verdict = 'allow' | 'ask' | 'deny';

/** A mode's answer to one request: what to do, and — where the mode itself is the reason — the sentence that
 *  says so, in the words the worker is told and the developer reads. `scope` marks the refusals that are only
 *  about how the task was *filed*: a browse task that turns out to need to write files was misfiled, not caught
 *  breaking in, so the dial answers it like any other card. An integrity refusal is not one of those and no dial
 *  lifts it — a review that could edit the code it judges is not a review (the owner, 2026-09-03: eight silent
 *  `denied by the user` on a browse task whose whole job was writing files). */
export type Ruling = { readonly verdict: Verdict; readonly why: string; readonly scope: boolean };

const plainly = (verdict: Verdict): Ruling => ({ verdict, why: '', scope: false });
const refuses = (why: string): Ruling => ({ verdict: 'deny', why, scope: false });

/** What each mode was filed to do. One sentence per mode, so a refusal never has to be written twice (R7). */
const FILED_FOR: Readonly<Record<Mode, string>> = {
  implement: 'change this repo',
  investigate: 'read and report',
  review: 'judge a diff',
  browse: 'drive a browser',
  run: "run the project's own tooling",
};
const WRITES = 'write files';
const CHANGES = 'change the checkout';
const BROWSES = 'drive a browser';

/** `a browse task`, `an investigate task`: a person reads these sentences. */
const VOWELS = 'aeiou';
const article = (mode: Mode): string => (VOWELS.includes(mode.slice(0, 1)) ? 'an' : 'a');

/** The task is doing something its filing did not cover: a question, not a wall, and marked so the gate can say
 *  it once on the row rather than let a worker retry into silence. */
const beyondItsFiling = (mode: Mode, wants: string): Ruling => ({ verdict: 'ask', why: `${article(mode)} ${mode} task is filed to ${FILED_FOR[mode]}, not to ${wants}`, scope: true });

/** The filing sentence of a task that changed its checkout where no call of its was ruled to say it (`salvage.ts
 *  sayChanged`), in the words a single call past the filing is asked in. Null for a task filed to change the repo, and
 *  for a review, whose verifier refuses the change. */
export const filedNotToChange = (mode: Mode): string | null => (mode === 'implement' || mode === 'review' ? null : beyondItsFiling(mode, CHANGES).why);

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
/** The heads of a tool and its verbs, as data: `heads('gh', 'pr', 'release')`. */
const heads = (tool: string, ...verbs: readonly string[]): readonly Head[] => verbs.map((verb) => ({ tool, verb: verb.split(' ') }));

/** Commands that reach outside the worktree or the machine by their verb: a card in every mode. Two words each, so
 *  a path can never spell one — read past each tool's own options (`readsAHead`, 1.47). */
const OUTWARD: readonly Head[] = [
  ...heads('git', 'push'), ...heads('gh', 'pr', 'release', 'repo'), ...heads('npm', 'publish'), ...heads('pnpm', 'publish'), ...heads('yarn', 'publish'),
  ...heads('docker', 'push'), ...heads('terraform', 'apply'), ...heads('supabase', 'db', 'functions deploy'),
];

/** Tools whose every run reaches another machine — **when they are run** (1.48). A word, never a path segment or a
 *  file name: `~/.ssh/config` names a directory, `aws.json` a file and `ssh-keygen` another program, and none of
 *  them is the tool being run. `\bssh\b` matched all three, so `reachesOutward` said true for `cat ~/.ssh/config`
 *  inside the function the floors, the judge and the gate all trust. `/usr/bin/ssh host` is still the tool, and so is
 *  `vercel@latest`: a package runner's version pin names the same program (R20 pass 7). */
const REMOTE_TOOLS = /(?:^|[\s;&|(`/])(?:ssh|kubectl|aws|gcloud|vercel)(?=$|[\s;&|)`@])/iu;

/** A whole word in quotes, unquoted: `"ssh" host` runs ssh as surely as `ssh host` does. 1.48 taught the remote
 *  readings that `~/.ssh` is a path and not ssh being run; a quote around the program is not a path (R20 pass 7).
 *  Only a word shaped like a program's name: `grep -E "vercel|netlify"` quotes a pattern, not a program. */
const QUOTED_WORD = /(^|[\s;&|(`])(["'])([\w./@+-]+)\2(?=$|[\s;&|)`])/gu;
const wordsUnquoted = (one: string): string => one.replaceAll(QUOTED_WORD, '$1$3');

/** Outward, for a shell command: what `OUTWARD` names, a remote tool run, a copy with a remote end, a fetch off
 *  this machine that sends — by its method or by the body it carries (`sendsOff`) — and a fetch off it that carries
 *  a secret. One reading, because all three of its readers must agree — the ruling that cards it in every mode, the
 *  judge's outward row and the secret floor behind it, and what an "always" on it is taken to cover. Each hands it
 *  the command as that caller had it, and the normalising happens here: which is what makes "they agree" a fact
 *  rather than an intention. Each reads the line as it runs (`asRun`): the messages git and `gh` only keep taken out —
 *  a commit whose message said "gh pr checkout" was parked twice as leaving the machine (task 8, 2026-11-15) — and each
 *  word as the shell hands it, so `"git" push` is the push it runs. */
const outwardShell = (command: string): boolean => {
  const own = asRun(command);
  const one = oneSpaced(own);
  return readsAHead(one, OUTWARD) || REMOTE_TOOLS.test(wordsUnquoted(one)) || copiesOff(wordsUnquoted(one)) || sendsOff(one) || carriesSecret(own, one, fetchesOff(one));
};
/** **One command pattern, read against one command** — and the normalising is *here*, never at the call (1.45,
 *  R7). `MUTATING`, `HISTORY` and `EDITS_FILES` all name commands in more than one word, and a pattern written
 *  with one space matches only one space: `git  commit -m x` was not `MUTATING`, so **a review task could
 *  commit** — the same defect `outwardShell` had, in the three readings left standing when that one was fixed
 *  (§25.73 row 4, filed deliberately rather than folded into that commit).
 *
 *  It is a function rather than three pre-normalised constants because the *command* is what varies and the
 *  patterns are fixed: normalising at each `.test` call is exactly the "second reading beside the first" that
 *  made the outward hole, and the day a fourth pattern is added it will be read through this or not at all. */
const names = (reading: (one: string) => boolean, command: string): boolean => reading(oneSpaced(command));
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
const browserChangesTheWorld = (req: PermissionRequest): boolean => changesTheWorldOn(req) !== null || (GOAL_TOOL.test(req.tool) && movesMoney(goalWordsOf(req)));

/** What changes git's history or its index: past what a `run` task was filed for, so a question the dial answers. */
const HISTORY = (one: string): boolean => readsAHead(one, heads('git', 'add', 'commit', 'checkout', 'switch', 'reset', 'rebase', 'merge', 'stash'));
/** The rest of `MUTATING`: it changes files a run task was not filed to change — a question the dial answers,
 *  not a wall, because `npm install` writes half a directory and nobody calls that a violation (R20 review:
 *  `Write src/index.ts` was allowed on full-auto while `sed -i src/index.ts` was refused, for the same task). */
/** **Read past the quotes** (tasks 2026-09-17 row 7): `echo "$b -> $u"` on an investigate task drew a `misfiled`
 *  card — "filed to read and report, not to change the checkout" — because `>{1,2}\s` read the quoted `->` as a
 *  redirect. The shell does not, and neither does this: the older spaced-redirect reading stands, on the command
 *  with its quoted strings blanked (`masked`), so `> /dev/null` is still an edit and a `>` in a string never is. */
const EDITS_FILES = (one: string): boolean => /(^|[\s;&|])(rm|mv|cp|chmod|chown)\b|>{1,2}\s/iu.test(masked(one)) || writesAFile(one) || sedWritesInPlace(one);
/** **git that writes its own store** (row 7, the other half): `git fsck --lost-found` writes `.git/lost-found/` and
 *  passed an investigate task silently, while the quoted `->` beside it was carded. A git verb the read list does
 *  not name is a write of the store — `fsck --lost-found`, `gc`, `prune`, `repack`, `update-ref`, `reflog expire`,
 *  `worktree add`, `branch -D`, `tag` — and a mode filed to read does not do it. The plain `fsck`, `branch` and
 *  `tag` listings read; a flag or a subverb that writes makes them writes (`gitWrites`). */
const GIT_LISTS: ReadonlySet<string> = new Set(['branch', 'tag', 'stash', 'worktree', 'remote', 'reflog', 'fsck', 'config', 'notes']);
// A short flag that writes is letters with one of these among them, looked for once: as two runs around it, a long
// flag cost the square of its letters (row 41).
const GIT_WRITING_WORD = /^(?:-(?=[a-zA-Z]*[dDmMcCfu])[a-zA-Z]+|--(?:delete|move|copy|force|edit|unset|add|lost-found|expire|expire-unreachable|set-upstream-to|unset-upstream|track|create-reflog)(?:=.*)?|add|remove|prune|move|lock|unlock|repair|drop|pop|apply|push|save|clear|create|delete|expire|append|rename|rm|set-url|set-branch|update)$/u;
const gitWrites = (segment: string): boolean => {
  const words = wordsOf(segment);
  if (headOf(words) !== 'git') return false;
  const at = gitVerbAt(words);
  const verb = words[at] ?? '';
  if (GIT_READ.has(verb)) return FILE_FLAGS.test(segment);
  return GIT_LISTS.has(verb) ? words.slice(at + 1).some((w) => GIT_WRITING_WORD.test(w)) : verb !== '';
};
const WRITES_THE_STORE = (one: string): boolean => segmentsOf(masked(one)).some(gitWrites);
const INSTALLS: readonly Head[] = [...heads('npm', 'install', 'i', 'ci', 'run'), ...heads('pnpm', 'install', 'add', 'run')];
/** Commands that change files or state inside the worktree: the two above, and what makes, installs or runs — a git read
 *  whose flags come from an expansion among them, since it may run a pager on every match (`shell-reads.ts gitExpands`). */
const CHANGES_THE_CODE = (one: string): boolean => EDITS_FILES(one) || HISTORY(one) || WRITES_THE_STORE(one) || segmentsOf(one).some(gitReadThatActs) || gitExpands(one);
const MUTATING = (one: string): boolean => CHANGES_THE_CODE(one) || /(^|[\s;&|])(mkdir|touch)\b|\byarn\b/iu.test(one) || readsAHead(one, INSTALLS);

/** What the task's mode alone says about a command. A review runs what it needs to prove a finding (an install, a test, a
 *  build), and changes neither the code it judges nor its history. */
const modeRuling = (mode: Mode, command: string): Ruling => {
  if (mode === 'implement') return plainly('allow');
  // A run task exists to start the app and run the tests: `npm run dev` and `npm install` are its whole point.
  if (mode === 'run') return names(HISTORY, command) || names(EDITS_FILES, command) ? beyondItsFiling(mode, CHANGES) : plainly('allow');
  if (mode === 'review') return names(CHANGES_THE_CODE, command) ? refuses(REVIEW_REFUSAL) : plainly('allow');
  return names(MUTATING, command) ? beyondItsFiling(mode, CHANGES) : plainly('allow');
};

const bashRuling = (mode: Mode, command: string): Ruling => {
  // **A mode's refusal outranks both cards below** (R20 pass 7, filed): a card is a question someone can answer
  // yes, and "never ask me" answers it for them — so `git commit -m x && git push` in a review task, or a commit
  // message that merely names a push, was one "yes" away from the one act the mode exists to refuse.
  const own = modeRuling(mode, command);
  if (own.verdict === 'deny') return own;
  // Outward is a card **in every mode**, this one included: a command that carries a secret to the network is
  // not a thing full-auto was ever given, and it is not a thing implement mode's "allow" was about either.
  return outwardShell(command) ? plainly('ask') : own;
};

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
const isReadShell = (req: PermissionRequest): boolean => (req.tool === 'Bash' || req.tool === 'command') && readOnlyShell(commandOf(req));
/** A call that only looks: a read tool, or a shell proven read-only. */
export const onlyLooks = (req: PermissionRequest): boolean => READ_TOOLS.has(req.tool) || isReadShell(req);

/** **A look with no way to write in it at all**: the one question that lets a call past a rule about changing a file
 *  (`judge.ts looksOnly`). `onlyLooks` answers the dial's question, where a write it misses still lands inside the jail's
 *  own walls; here a miss is a rule not kept. So: a tool that reads files, or a shell line `onlyLooks` passes whose every
 *  program has no writing form and no way to run another (`core/shell-reads.ts runsPlainPrograms`). */
const PLAIN_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'LS']);
export const plainlyLooks = (req: PermissionRequest): boolean => PLAIN_TOOLS.has(req.tool) || (isReadShell(req) && runsPlainPrograms(commandOf(req)));

/** What an "always" on a shell card covers: the exact command when it reaches outward — a `git push` grant must
 *  never cover `--force` (§12) — else the set of programs it runs, because the next `grep` of another file is
 *  the same question, and asking it four times taught nobody anything (R27, the owner, live). A redirect counts
 *  as a program of its own, so an "always" on a filter never quietly covers a write. */
export const shellGrantTarget = (command: string): string | null => {
  // The same normalising `outwardShell` does, from the one function that does it: a grant is written down and
  // matched later, so what it is written as has to be what the reading above calls it (R7).
  const exact = oneSpaced(command);
  // A fetch that carries a secret grants the **exact command**, never `run curl` (1.42). An "always" here has to
  // mean "always this one", because `run curl` would quietly cover every later fetch — including ones carrying a
  // different secret to a different host, which is the act the card was raised about and not the program that
  // performed it. It costs the owner a second card for a second such command, and that is the right price: the
  // grants that are worth widening are the ones where the next question is the *same* question, and two secrets
  // going out are not the same question.
  if (outwardShell(exact)) return exact;
  const programs = [...new Set([...programsOf(exact), ...(REDIRECT.test(masked(exact)) ? ['redirect'] : [])])].sort();
  return programs.length === 0 ? exact : `run ${programs.join(' + ')}`;
};

/** A path outside the worktree never reaches here: `ruleFor` cards it above, whatever the tool and the mode. */
const fileRuling = (mode: Mode): Ruling => {
  if (mode === 'implement') return plainly('allow');
  return mode === 'review' ? refuses(REVIEW_REFUSAL) : beyondItsFiling(mode, WRITES);
};

/** **One approval for a whole session** (T61), ruled by what that session may do and never by the tool's name.
 *  A read-only one is a read in every mode; an editing one is a write, so it is allowed exactly where the
 *  worktree's own writes are — refused to a review, whatever the dial (A3), and a question where the task was
 *  filed for less. The profile bends it below (`rulingUnder`): `manual` asks once, and `auto-edits` and
 *  `full-auto` grant the very reach they are named for instead of asking leave to write inside the sandbox, to a
 *  task filed for less as to a build task (`sessionAsked`). The question carries no misfiled mark: it is asked before
 *  the task has done anything, so it says what the CLI asks of every task and not that this one went past its filing
 *  (189 of 189 read-only tasks were called misfiled by it). Such a CLI asks for no act after it, so what a read-only
 *  task then changed is said once, where its report arrives (`salvage.ts sayChanged`). */
const sessionRuling = (mode: Mode, kind: 'edits' | 'reads'): Ruling => {
  if (kind === 'reads') return plainly('allow');
  const ruling = fileRuling(mode);
  return ruling.scope ? plainly(ruling.verdict) : ruling;
};

/** **Every mode but review holds the browser** (tasks 2026-09-17 row 2, the design's table): investigate reads a
 *  page, implement and run check what they built, browse drives it. An act the browser layer says changes the
 *  world, or a goal whose own words pay, asks whatever the mode; a review judges a diff and drives nothing. */
const browserRuling = (mode: Mode, req: PermissionRequest): Ruling =>
  mode === 'review' ? beyondItsFiling(mode, BROWSES) : plainly(browserChangesTheWorld(req) ? 'ask' : 'allow');

/** A run outside the sandbox is the person's yes or full-auto's judge, even a read: no jail fences what it reaches. The
 *  worker's call that asks for one only asks — that card is raised when it is answered (`workers/outside.ts`). */
const outsideRuling = (req: PermissionRequest): Ruling | null => (isUnjailed(req) ? plainly('ask') : req.tool === OUTSIDE_TOOL_WIRE ? plainly('allow') : null);

/** A worker's own sub-agent: starting one does nothing, and every call it makes is ruled here as the worker's own. */
const otherRuling = (tool: string): Ruling => plainly(startsSubagent(tool) ? 'allow' : 'ask');

/** What one mode says about one request, and why. `ask` means a card, `deny` means the worker is told no — and
 *  is told the rule, never that a developer who saw nothing refused it. */
export const ruleFor = (mode: Mode, req: PermissionRequest): Ruling => {
  const outside = outsideRuling(req);
  if (outside !== null) return outside;
  // A browser, an app or the machine's folders are the jail's to bound, never a refusal read off the program's name.
  // A read tool, and a command that only looks, is a read wherever its paths point: the OS jail already fences the
  // secret paths (M11-A), and four cards for four greps taught the owner nothing (R27, live). Only what is
  // *provably* read-only passes — arbitrary code, a redirect, or an -exec still asks below.
  if (onlyLooks(req)) return plainly('allow');
  // Whatever the tool and whatever the mode, a path outside the worktree is a card (M11.2): implement mode had
  // been allowing a shell command that named one, and full-auto turned that into silence.
  if (req.blastRadius.includes('OUTSIDE')) return plainly('ask');
  const session = sessionReachOf(req);
  if (session !== null) return sessionRuling(mode, session);
  if (FILE_TOOLS.has(req.tool)) return fileRuling(mode);
  if (req.tool === 'Bash' || req.tool === 'command') return bashRuling(mode, commandOf(req));
  if (BROWSER_TOOL.test(req.tool)) return browserRuling(mode, req);
  return otherRuling(req.tool);
};

/** The verdict alone, for every reader that does not need the reason. */
export const policy = (mode: Mode, req: PermissionRequest): Verdict => ruleFor(mode, req).verdict;

/** **What a park on the dial is lifted by** (tasks 2026-09-17 row 6): the programs a shell call runs, or the tool
 *  itself — the thing a permit in the owner's grammar names: `"strings" is fine`. The first is what the park
 *  quotes as its lift, so the owner writes the rule that lifts it and never moves the dial to get one call through. */
export const programsOfRequest = (req: PermissionRequest): readonly string[] => (req.tool === 'Bash' || req.tool === 'command' ? programsOf(commandOf(req)) : [req.tool]);
export const programLift = (req: PermissionRequest): string => `"${programsOfRequest(req)[0] ?? req.tool}" is fine`;

/** Leaving the worktree or the machine — a push, a publish, a deploy, a purchase — asks whatever the dial says.
 *  `full-auto` means a worker may act on your code without being asked; it never means a *worker* may publish it
 *  (§13). Briefy itself does, on GitHub, since row 1 of 2026-09-24: full-auto pushes, opens the PR and merges it
 *  (`pr-auto.ts`), judged by the owner's rules — "never push" keeps it local. */
export const reachesOutward = (req: PermissionRequest): boolean =>
  ((req.tool === 'Bash' || req.tool === 'command') && outwardShell(commandOf(req))) ||
  (BROWSER_TOOL.test(req.tool) && browserChangesTheWorld(req)) ||
  // A path outside the worktree is outward whatever the tool: full-auto auto-allowed it (M11.2, plan §0c).
  req.blastRadius.includes('OUTSIDE');

/** The profile bends the verdict: manual asks for every write, full-auto only refuses what policy refuses —
 *  except outward, which no profile may turn into silence. */
/** Plan mode is read-only whatever the task thinks it is: nothing is written and nothing is committed while a
 *  plan is being made, which is the whole promise of the banner (§12 phase 3). The task's own mode is not the
 *  reason here, so neither its sentence nor its `scope` mark travels — and a scope *question* becomes a refusal,
 *  because "how was this task filed" is not a question the plan dial has: a card that could authorise a browser
 *  purchase is not what "nothing is written while a plan is made" promises (R20 review). */
const underPlan = (req: PermissionRequest): Ruling => {
  const r = ruleFor('review', req);
  if (r.verdict === 'allow') return r;
  return r.scope || r.verdict === 'deny' ? refuses(PLAN_REFUSAL) : plainly('ask');
};

/** A shell line that deletes, rewrites a file in place, or rewrites git's history or its store: nothing there for git
 *  to take back. A `sed -i` always rewrites a file that is there, which is the review of task #687's case. */
const LOSES = (one: string): boolean => HISTORY(one) || WRITES_THE_STORE(one) || sedWritesInPlace(one) || /(^|[\s;&|])(rm|rmdir|unlink|shred)\b/iu.test(masked(one));

/** **Undone where it stands** (S8: "Reversible work inside the worktree or the jail's scratch never asks"): a file
 *  written in the worktree, the worker's own home or the jail's scratch, and a shell line that loses nothing and
 *  replaces no file it does not own (`overwrites`). Read only of a scope question, which is never outward or
 *  past the worktree — those are plain cards. */
const undoable = (req: PermissionRequest): boolean => {
  if (FILE_TOOLS.has(req.tool)) return req.reversible;
  return (req.tool === 'Bash' || req.tool === 'command') && !names(LOSES, commandOf(req)) && !overwrites(req);
};

/** **The one editing session a CLI asks for at spawn, asked of a task filed to read** (the owner, 2026-11-25: on the
 *  default dial such a task "starts without the 'may edit files' card, as a build task already does"). It is the
 *  session a build task is granted — the same checkout, the same jail — so the card held every planner at its first
 *  turn and fenced nothing a build task's start fences. Only the question `sessionRuling` leaves is read here: a
 *  review's is a refusal and never reaches this, and a single call is never a session. */
const sessionAsked = (base: Ruling, req: PermissionRequest): boolean => base.verdict === 'ask' && sessionReachOf(req) === 'edits';

/** auto-edits runs edits in the worktree for any filing: a task filed for less asks only what it cannot undo (S8),
 *  and keeps the mark, so its row still says the filing (`permissions.ts sayMisfiled`). Its whole session is granted
 *  as a build task's is (`sessionAsked`); `manual` still asks that once. */
const underAutoEdits = (base: Ruling, req: PermissionRequest): Ruling =>
  sessionAsked(base, req) || (base.verdict === 'ask' && base.scope && undoable(req)) ? { ...base, verdict: 'allow' } : base;

/** full-auto asks only what goes outward. */
const underFullAuto = (base: Ruling, req: PermissionRequest): Ruling =>
  base.verdict === 'ask' && !reachesOutward(req) && !isUnjailed(req) ? { ...base, verdict: 'allow' } : base;

export const rulingUnder = (profile: Profile, mode: Mode, req: PermissionRequest): Ruling => {
  const base = profile === 'plan' ? underPlan(req) : ruleFor(mode, req);
  // Manual asks for every side effect — and a provably read-only command is not one.
  if (profile === 'manual') return base.verdict === 'allow' && !onlyLooks(req) ? { ...base, verdict: 'ask' } : base;
  if (profile === 'full-auto') return underFullAuto(base, req);
  return profile === 'auto-edits' ? underAutoEdits(base, req) : base;
};

export const policyUnder = (profile: Profile, mode: Mode, req: PermissionRequest): Verdict => rulingUnder(profile, mode, req).verdict;
