// Permission profiles per mode (R11, pain 7/8): what a worker may do without a card, what needs one, what is
// refused. Policy is data; the gate applies it before memory and before the user.
import type { Mode } from '../core/intent.js';
import type { Profile } from '../core/profile.js';
import { movesMoney } from '../core/money.js';
export { DIAL_MARK, type Profile } from '../core/profile.js';
export { movesMoney } from '../core/money.js';
import { SHELL_LINE } from '../core/budgets.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { changesTheWorldOn, overwrites, sessionReachOf } from '../workers/describe.js';
import { asRun } from '../core/shell-as-run.js';
import { carriesSecret, copiesOff, fetchesOff, sendsOff } from './carries.js';
import { pipedAfterCheck, type CheckForms } from './check-forms.js';
import { AGENT_REFUSAL, reachesTheMachine, spawnsAnAgent } from './machine.js';
import { bodiesRead, bodiless, BY_VERB, FETCHES, fetchingStages, foreignShellLines, gitVerbAt, headOf, howOf, inlineProgramOf, masked, oneSpaced, pipesFetchInto, pipesInto, readsAHead, runnerOf, sedWritesInPlace, segmentsOf, STAGE_START, unreadWith, writesAFile, stagesOf, unwrapped, withoutBodies, wordsOf, type Head } from './shell-line.js';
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

/** The two refusals that are the mode's whole point, and so hold on every dial. */
const REVIEW_REFUSAL = 'a review task may not change the code it judges — report the finding instead';
const RUN_REFUSAL = 'a run task reports what it ran; it does not commit or rewrite the history';
/** §12 phase 3: under the plan dial nothing is filed wrong — the developer asked for a plan — so the refusal
 *  says that, and never blames the task's own mode. */
const PLAN_REFUSAL = 'nothing is written while a plan is being made: the plan is the only output';

/** …and as the words that say what each position lets a worker do: what screen-reader mode reads beside each, and
 *  the line the settings dialog says under the one you are on. One table, so the two can never say it twice. */
export const DIAL_SAID: Readonly<Record<Profile, string>> = { manual: 'every edit, command and outside action asks you first', 'auto-edits': 'edits and safe commands run in the task’s own worktree · the rest asks first', 'full-auto': 'runs without asking · actions outside the project wait for you · on GitHub, Briefy pushes, opens the PR and merges it', plan: 'read only · makes a plan for you to approve' };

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

/** Every word an outward reading turns on, for a line the scan could not read whole (`unreadWith`): the verbs `OUTWARD`
 *  names, the remote tools and copies, and a method that sends (a body's flags are not words; a fetch there is read
 *  whole by `FETCHES`). */
const OUTWARD_WORDS = /\b(?:push|publish|deploy|apply|release|ssh|scp|rsync|kubectl|aws|gcloud|vercel|POST|PUT|DELETE|PATCH)\b/iu;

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

/** What a `run` task must never do, whatever the dial: its done-when says nothing is committed (§13 complaint
 *  10), so the history is the one thing that is not its to touch. */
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
const MUTATING = (one: string): boolean => EDITS_FILES(one) || HISTORY(one) || WRITES_THE_STORE(one) || segmentsOf(one).some(gitReadThatActs) || gitExpands(one) || /(^|[\s;&|])(mkdir|touch)\b|\byarn\b/iu.test(one) || readsAHead(one, INSTALLS);

/** **A check the repo declares, run as it declares it** (S92): its `run`, or its scoped or wider form on paths, alone
 *  or piped into a pipeline that only reads. A review judges a diff by these as the verifier does, and `npm run` read
 *  as an install refused every one of them. What a check writes to the checkout is still refused, where the review is
 *  verified: it changed nothing (`verify.ts reviewed`). */
const runsADeclaredCheck = (command: string, checks: readonly CheckForms[]): boolean => {
  const piped = checks.length === 0 ? null : pipedAfterCheck(checks, command);
  return piped !== null && (piped === '' || readOnlyShell(piped));
};

/** What the task's mode alone says about a command — `checks`, the ones its repo declares (`checks.ts taskChecks`). */
const modeRuling = (mode: Mode, command: string, checks: readonly CheckForms[]): Ruling => {
  if (mode === 'implement') return plainly('allow');
  // A run task exists to start the app and run the tests: `npm run dev` and `npm install` are its whole point.
  if (mode === 'run') return names(HISTORY, command) ? refuses(RUN_REFUSAL) : names(EDITS_FILES, command) ? beyondItsFiling(mode, CHANGES) : plainly('allow');
  if (!names(MUTATING, command)) return plainly('allow');
  if (mode === 'review' && runsADeclaredCheck(command, checks)) return plainly('allow');
  return mode === 'review' ? refuses(REVIEW_REFUSAL) : beyondItsFiling(mode, CHANGES);
};

const bashRuling = (mode: Mode, command: string, checks: readonly CheckForms[]): Ruling => {
  // **A mode's refusal outranks both cards below** (R20 pass 7, filed): a card is a question someone can answer
  // yes, and "never ask me" answers it for them — so `git commit -m x && git push` in a review task, or a commit
  // message that merely names a push, was one "yes" away from the one act the mode exists to refuse.
  const own = modeRuling(mode, command, checks);
  if (own.verdict === 'deny') return own;
  // Outward is a card **in every mode**, this one included: a command that carries a secret to the network is
  // not a thing full-auto was ever given, and it is not a thing implement mode's "allow" was about either.
  // So is a fetch that is run, for the opposite reason (1.44): nothing leaves, and what runs is not on the line.
  return outwardShell(command) || runsFetched(command) ? plainly('ask') : own;
};

export const commandOf = (req: PermissionRequest): string =>
  typeof req.input === 'object' && req.input !== null && 'command' in req.input ? String(req.input.command) : req.what;

// The programs that only look, and a line made of nothing but them, are read in `core/shell-reads.ts`: a worker's card
// reads a look as this gate does (R7).

// ── A fetch that is run (1.44) ───────────────────────────────────────────────────────────────────────────────
//
// `curl -fsSL https://get.example.com | sh` sends **nothing** out, so no reading of what leaves (`outwardShell`)
// will ever see it: it is a program a stranger chose, run as it arrives. It is its own reading beside that one
// rather than a clause inside it, because the two disagree about everything downstream — the judge's row, the
// allowlist, and whether an "always" can mean anything — and a reading that answered both would make one of
// those answers wrong.

/** An operand that names a program on disk: a path or a file name. **A bare word is not one** — `perl -
 *  App::cpanminus` names a module and `bash -o pipefail` an option's value — so an option that takes a value can
 *  never pass for a script, and the stdin device is never one either. Measured, not guessed: `curl … | python3
 *  rs.py` was two of the seven real commands the first cut of this reading carded, out of 1,242 (§25.83). */
const SCRIPT = /[./]/u;
const STDIN_DEVICE = /^\/dev\/(stdin|fd\/0)$/u;
/** A substitution whose own command is a fetch: `$(curl …)`, `<(wget …)`, or backticks. The program's own path may
 *  stand before its name (`$(/usr/bin/curl …)`), and nothing that opens another substitution may: a run of
 *  `$($($(…` is read once, not once from every opening (R20 pass 7). */
const FETCHED_SUBSTITUTION = new RegExp(String.raw`(?:\$\(|<\(|\x60) ?[\w./"'-]*?` + FETCHES.source, 'giu');
const TRAILING_QUOTE = /["']\s*$/u;

/** A pipeline stage that runs its stdin as a program: a runner handed no program on the line — neither inline
 *  nor as a script on disk. An inline flag with **nothing after it** has its program handed in from elsewhere:
 *  `curl … | xargs -0 bash -c` makes the fetched bytes the program `-c` runs. */
const runsItsStdin = (stage: string): boolean => {
  const runner = runnerOf(stage);
  if (runner === undefined) return false;
  const all = unwrapped(wordsOf(stage));
  const words = runner === BY_VERB && all[1] === 'run' ? all.filter((_, i) => i !== 1) : all;
  const how = howOf(words);
  const said = (flag: RegExp | null): boolean => flag !== null && how.some((w) => flag.test(w));
  const operand = words[how.length + 1] ?? '';
  if (said(runner.inline)) return operand === '' || programRunsItsStdin(stage);
  return said(runner.stdin) || STDIN_DEVICE.test(operand) || !SCRIPT.test(operand);
};

/** A shell's program on the line that runs its stdin itself: `curl … | sh -c 'bash'` hands the fetch to `sh`, whose
 *  `bash` reads it (R20 review of `be2e813`). A strictly shorter line each time, so the reading ends. */
const programRunsItsStdin = (stage: string): boolean => {
  const program = inlineProgramOf(stage);
  return program !== null && stagesOf(oneSpaced(program)).some(runsItsStdin);
};

/** A fetch piped — through any stages between — into a stage that runs its stdin. `curl -o x.sh … && sh x.sh` is
 *  two pipelines, a download and then a run of a file on disk, and each is read on its own terms. */
const pipedIntoARunner = (one: string): boolean => pipesFetchInto(one, runsItsStdin);

/** Does a substitution opening after `before` stand where the program goes? It does when its stage is a runner
 *  followed by nothing but how-words: `bash -c "$(curl …)"`, `bash <(curl …)`, `eval "$(curl …)"` — the shapes
 *  the best-known installers are published in. After any other word — `python3 -c '…' "$(curl …)"` — the fetch
 *  is an argument, and the program is on the line. */
const opensAProgram = (before: string): boolean => {
  const stage = before.split(STAGE_START).at(-1)?.replace(TRAILING_QUOTE, '') ?? '';
  const words = unwrapped(wordsOf(stage));
  return runnerOf(stage) !== undefined && howOf(words).length === words.length - 1;
};

/** The files a fetch stage writes, by name: the word after an output option (`-o`, `-fsSLo`, wget's `-O`,
 *  `--output`, `--output-document`), a redirect's target, and the last path segment of every URL, which is the name
 *  curl's `-O` and a plain `wget` save under. More names than it writes costs nothing: a name only matters if a
 *  later stage runs it. */
const OUTPUT_OPTION = /^(?:-[a-z]*o|--output(?:-document)?)$/iu;
const GLUED_OUTPUT = /^(?:--output(?:-document)?=|>{1,2})(.+)$/u;
const URL_FILE = /:\/\/[^\s/'"]+(?:\/[^\s'"?#]*)?\/([^\s/'"?#]+)/gu;
/** A word as the file it names: past its quotes, and past a group's bracket glued to it — `(bash i.sh)` runs `i.sh`,
 *  and read as `i.sh)` the download it ran was never matched (the R20 review of `7c681e7`; pre-existing). The closing
 *  run is matched from its first mark only: tried from each, a name of 20k of them cost the square of it (row 41). */
const fileName = (word: string): string => {
  const bare = word.replace(/^["'({]+/u, '').replace(/(?<!["')};])["')};]+$/u, '');
  return (bare === '' ? word : bare).split('/').at(-1) ?? '';
};

const writtenBy = (stage: string): readonly string[] => {
  const words = wordsOf(stage);
  const named = words.flatMap((word, i) => [GLUED_OUTPUT.exec(word)?.[1] ?? '', OUTPUT_OPTION.test(words[i - 1] ?? '') || /^>{1,2}$/u.test(words[i - 1] ?? '') ? word : '']);
  return [...named, ...[...stage.matchAll(URL_FILE)].map((m) => m[1] ?? '')].map(fileName).filter((name) => name !== '' && name !== '-');
};

/** A stage that runs one of `files` as its program: a runner handed it as its script (`sh install.sh`,
 *  `. ./env.sh`), or the file itself as the program (`./install.sh`). A program that only mentions the file — `tar
 *  xzf f.tgz`, `python3 -c "…open('data.json')…"` — reads it as data. */
const runsAFile = (stage: string, files: ReadonlySet<string>): boolean => {
  const words = unwrapped(wordsOf(stage));
  if (startsUpFrom(stage, files)) return true;
  if (runnerOf(stage) === undefined) return (words[0] ?? '').includes('/') && files.has(fileName(words[0] ?? ''));
  return files.has(fileName(words[howOf(words).length + 1] ?? ''));
};

/** **A file a shell runs before its program**: the value of `--rcfile`/`--init-file`, and a `BASH_ENV=`/`ENV=` the
 *  stage sets. An option's value is no script to `howOf`, and so `curl -o i.sh … && bash --rcfile i.sh -i` ran the
 *  download unread (R20 review of `4fcaf2f`). Set anywhere, not only before a shell: an `export` reaches the next one. */
const STARTS_UP = /^--(?:rcfile|init-file)$/u;
const STARTUP_VARIABLE = /^(?:BASH_ENV|ENV)=["']?([^"'\s]+)/u;
const startsUpFrom = (stage: string, files: ReadonlySet<string>): boolean => {
  const words = stage.trim().split(/\s+/u);
  return words.some((word, i) => files.has(fileName(STARTUP_VARIABLE.exec(word)?.[1] ?? (STARTS_UP.test(words[i - 1] ?? '') ? word : ''))));
};

/** **A download run on the same line** is the pipe with a file in the middle: `curl -o i.sh https://x && sh i.sh`
 *  runs what a stranger's server sent, exactly as `curl https://x | sh` does, and 1.44 let it through because a
 *  run of a file "later" is its own command. Later on another line is; later on this one is not (R20 pass 7). A
 *  download alone, and a run of the file in a command of its own, are each still read as themselves. */
const downloadedThenRun = (command: string, lines: readonly string[]): boolean => {
  // …and a download inside a line of its own — a shell's body, one written to a script, or a line another language hands
  // a shell — is a download on the line: `bash <<'EOF'⏎curl -o i.sh …⏎EOF⏎bash i.sh` runs it (R20 reviews of `4fcaf2f`
  // and `6e291ce`).
  const files = new Set(savedInBodies(lines));
  // A newline ends a command — `oneSpaced` cuts it as `;` — so `cat > run.mjs <<'EOF'` beside a `curl` on the next
  // line never lends the fetch the file the heredoc writes.
  const one = oneSpaced(withoutBodies(command, 'data'));
  // A stage fetches by its code, not by the text a body in it hands on: `(./i.sh <<'EOF'⏎use curl⏎EOF⏎)` runs the file.
  // A stage fetches by its code, or by running what holds a fetch and printing it — into a file it names, as often as not.
  const fetching = fetchingStages(one, runsItsStdin);
  const ran = stagesOf(one).some((stage, i) => {
    const fetches = fetching[i] === true;
    if (fetches) for (const name of writtenBy(stage)) files.add(name);
    return files.size > 0 && !fetches && runsOneOf(stage, files);
  });
  // …or poured into a runner: `curl -fsSLo i.sh … && cat i.sh | bash` (R20 review of `be2e813`).
  return ran || (files.size > 0 && pipesInto(one, (stage) => !FETCHES.test(stage) && wordsOf(stage).some((word) => files.has(fileName(word))), runsItsStdin));
};

/** **Does a stage run one of `files`**: as its program, or inside a line it hands a shell — a body it runs, a `-c`, a line
 *  another language hands one — read as a line of its own, however deep. The names were only ever matched on the line's
 *  own stages, so `curl -o i.sh …⏎bash <<'B'⏎bash i.sh⏎B`, `… && bash -c 'bash i.sh'` (R20 review of `6e291ce`) and `… &&
 *  python3 -c "import os; os.system('bash i.sh')"` (of `4c307bc`) ran the download unread. */
const runsOneOf = (stage: string, files: ReadonlySet<string>, nested = 0): boolean =>
  runsAFile(bodiless(stage), files) ||
  linesHandedOn(stage).some((line) => nested >= SHELL_LINE.nesting || stagesOf(oneSpaced(line)).some((inner) => runsOneOf(inner, files, nested + 1)));

/** The lines a stage hands a shell: the bodies it runs or writes down, its `-c`, and another language's shell calls. */
const linesHandedOn = (stage: string): readonly string[] => {
  const code = bodiless(stage);
  const program = inlineProgramOf(code);
  return [...bodiesRead(stage), ...(program === null ? [] : [program]), ...foreignShellLines(stage, [code])];
};

/** **A fetch that is run**: piped into a runner, substituted in as its program, or saved and run on the same line. One reading, asked by the
 *  ruling that cards it in every mode, the dial that may not silence it, the judge's row and the grant table —
 *  normalised here, inside it, for the reason `oneSpaced` gives (§25.73 row 3). Each caller hands it the command
 *  as it had it, newlines included, because a heredoc is only a heredoc before they are collapsed. */
const runsFetched = (command: string): boolean => runsFetchedIn(asRun(command));
/** A message is read as no line: `git commit -F - <<'EOF'` with a body that quotes `curl … | sh` runs nothing. */
const runsFetchedIn = (command: string, nested = 0): boolean => {
  // The envelope is the command's own: a body read as a line of its own may be any language's text, and JavaScript's
  // backticks read as an unclosed shell group carded 27 real commands that wrote a `.mjs` file.
  if (nested > SHELL_LINE.nesting || (nested === 0 && unreadWith(command, OUTWARD_WORDS))) return true;
  const one = oneSpaced(withoutBodies(command, 'data'));
  const bodies = bodiesRead(command);
  const stages = stagesOf(one);
  const foreign = foreignShellLines(command, stages);
  if (pipedIntoARunner(one) || downloadedThenRun(command, [...bodies, ...foreign]) || [...one.matchAll(FETCHED_SUBSTITUTION)].some((m) => opensAProgram(one.slice(0, m.index)))) return true;
  // A shell's inline program, a heredoc a shell is handed, and the lines another language's program hands a shell are
  // each a line of their own: read as one, however deep.
  const own = [...bodies, ...stages.flatMap((stage) => inlineProgramOf(stage) ?? []), ...foreign];
  return own.some((line) => runsFetchedIn(line, nested + 1));
};

/** The files named in the bodies read as lines that fetch — theirs and every body's inside them, in one pass over the
 *  text, since a body holds its own bodies whole. More names than a fetch saves cost nothing: a name only matters if a
 *  stage runs it. */
const savedInBodies = (bodies: readonly string[]): readonly string[] => bodies.filter((body) => FETCHES.test(body)).flatMap(writtenBy);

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
  // **No "always" ever covers a fetch that is run — ruled deliberately (1.44), and `null` is that ruling.** Every
  // grant here is a promise about what the line says: the exact command when it leaves, the programs it runs
  // otherwise, so the next line that reads the same is the same question. A fetch that is run breaks that at
  // the root, because its program is not on the line: `curl -fsSL https://get.example.com | sh`, byte for byte
  // the same, runs whatever that server sends *that day* — the next release, or a hijacked one. Narrowing the
  // grant to the exact command, 1.42's answer, narrows the string and not the act, so "always this one" is a
  // promise nobody can keep. So the card offers no "always", no grant already held covers it (a `run curl + sh`
  // must not either), and the price is one card per run — small, because a tool is installed once. The road to an
  // "always" stays open and honest: write the fetch to a file, which asks nothing, and run that file in a command of
  // its own, where its program is on disk to be read and is judged as itself. Saved and run on one line, it is the
  // pipe again, and has no "always" either (R20 pass 7).
  if (runsFetched(command)) return null;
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

/** What one mode says about one request, and why. `ask` means a card, `deny` means the worker is told no — and
 *  is told the rule, never that a developer who saw nothing refused it. */
/** **Before every other reading, in every mode** (rows 6 and 9): a sub-agent, a browser binary, an app, the
 *  machine's own folders. Read by what the program is, not where its file sits, so no copy into the worktree
 *  and no read-only program (`strings -a` a browser) gets past it — and refused, never carded: a card a worker
 *  cannot lift was sixteen launches on #77 (`machine.ts`). */
const offLimits = (req: PermissionRequest): Ruling | null => {
  if (spawnsAnAgent(req.tool)) return refuses(AGENT_REFUSAL);
  const machine = req.tool === 'Bash' || req.tool === 'command' ? reachesTheMachine(commandOf(req)) : null;
  return machine === null ? null : refuses(machine);
};

/** `checks`: the ones the task's repo declares, which a review may run (S92); none, and a review runs none. */
export const ruleFor = (mode: Mode, req: PermissionRequest, checks: readonly CheckForms[] = []): Ruling => {
  const refused = offLimits(req);
  if (refused !== null) return refused;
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
  if (req.tool === 'Bash' || req.tool === 'command') return bashRuling(mode, commandOf(req), checks);
  if (BROWSER_TOOL.test(req.tool)) return browserRuling(mode, req);
  return plainly('ask');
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

/** A shell call that runs what it fetches (1.44): `runsFetched`, asked of a request. Not outward — nothing leaves —
 *  and so not folded into `reachesOutward`, whose readers (the secret floor, the allowlist) are about what goes
 *  out and would each be wrong about this. */
export const runsWhatItFetches = (req: PermissionRequest): boolean => (req.tool === 'Bash' || req.tool === 'command') && runsFetched(commandOf(req));

/** The profile bends the verdict: manual asks for every write, full-auto only refuses what policy refuses —
 *  except outward, and a fetch that is run, which no profile may turn into silence. */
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
 *  replaces no file it does not own (`overwrites`). Read only of a scope question, which is never outward, past the
 *  worktree or a fetch that is run — those are plain cards. */
export const undoable = (req: PermissionRequest): boolean => {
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

/** full-auto asks only what goes outward, and a fetch that is run. */
const underFullAuto = (base: Ruling, req: PermissionRequest): Ruling =>
  base.verdict === 'ask' && !reachesOutward(req) && !runsWhatItFetches(req) ? { ...base, verdict: 'allow' } : base;

/** `checks` reach the task's own mode and never the plan dial's: a check is run, and nothing runs while a plan is made. */
export const rulingUnder = (profile: Profile, mode: Mode, req: PermissionRequest, checks: readonly CheckForms[] = []): Ruling => {
  const base = profile === 'plan' ? underPlan(req) : ruleFor(mode, req, checks);
  // Manual asks for every side effect — and a provably read-only command is not one.
  if (profile === 'manual') return base.verdict === 'allow' && !onlyLooks(req) ? { ...base, verdict: 'ask' } : base;
  if (profile === 'full-auto') return underFullAuto(base, req);
  return profile === 'auto-edits' ? underAutoEdits(base, req) : base;
};

export const policyUnder = (profile: Profile, mode: Mode, req: PermissionRequest): Verdict => rulingUnder(profile, mode, req).verdict;
