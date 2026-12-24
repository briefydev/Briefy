// Git on the existing dial. A line that changes the checkout runs after the project is kept for ^Z (`snapshot.ts`), as
// the shell's lines do; the chat's own small change, a new branch, staged and committed, and pushed with a PR when the
// model says `pr` and the push's card is answered yes.
import { access, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { GIT_VALUES, gitReadActs, grepPager, spells } from '../harness/shell-line.js';
import { err, tryCatch, type Result } from '../core/result.js';
import { defineTool, toolOk, type Permission, type ToolContext } from './types.js';
import type { UndoableEdit } from '../harness/dispatch.js';
import { quoted } from '../core/shell.js';
import { checkoutLine } from '../harness/checkout-now.js';
import { nobodyAskedFor } from '../harness/never.js';
import { settleSnap, takeSnap } from '../harness/snapshot.js';
import { gh, type Gh } from '../harness/gh.js';
import { notOnGithub } from '../harness/pr-publication.js';
import { pushedOnly } from '../harness/pr-publication-remote.js';
import { lfsFirst, NESTED, plantedConfig, shutEnv, shutGit } from '../harness/git-shut.js';
import { gitPlaces } from './held-places.js';
import { optionSaid, programSaid } from './git-program-said.js';
import { pushSaid } from './git-push-said.js';
import { pushHeld } from './push-secrets.js';

const OUTPUT_CHARS = 12_000;

/** Verbs with no form that writes or runs a program but a file named by `--output` and grep's pager (`gitReadActs`), read
 *  off their synopses (git 2.55). The drivers a config names are shut where a line could change them (`shutGit`).
 *  `help` is not here: it runs `man`, `info` or a browser its config names. */
const READS: ReadonlySet<string> = new Set(['log', 'show', 'diff', 'status', 'rev-parse', 'ls-files', 'ls-tree', 'blame', 'grep', 'shortlog', 'describe', 'cat-file', 'rev-list', 'merge-base', 'name-rev', 'for-each-ref', 'diff-tree', 'count-objects', 'check-ignore', 'var', 'version']);
/** Verbs that list in some shapes and write in others: `branch` lists, `branch -D x` deletes. */
const LISTS_UNLESS: ReadonlySet<string> = new Set(['branch', 'tag', 'stash', 'worktree', 'remote', 'reflog', 'config', 'submodule', 'notes']);
/** **The subverbs each list verb reads by**, '' for the verb alone, off its synopsis: any other writes, runs a program or
 *  reaches out (`remote set-branches` sets the config, `submodule foreach` runs a command). */
const READING_SUBS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['stash', new Set(['list', 'show'])],
  ['worktree', new Set(['list'])],
  ['remote', new Set(['', 'show', 'get-url'])],
  ['reflog', new Set(['', 'show', 'exists', 'list'])],
  ['submodule', new Set(['', 'status', 'summary'])],
  ['notes', new Set(['', 'list', 'show', 'get-ref'])],
]);
/** **`branch` and `tag` in their listing form**: the options that only choose or shape what is listed. Any other is no
 *  list: `--edit-description` runs an editor, `-u` sets an upstream, and a tag's `-v` runs the signature's program. */
const LIST_SHAPES = '|--(?:list|ignore-case|omit-empty|no-color|no-column)|--(?:sort|format|color|column|contains|no-contains|merged|no-merged|points-at)(?:=.*)?';
const LIST_OPTIONS: ReadonlyMap<string, RegExp> = new Map([
  ['branch', new RegExp(`^(?:-[arlvi]+|--(?:all|remotes|verbose|show-current|no-abbrev)|--abbrev(?:=\\d+)?${LIST_SHAPES})$`, 'u')],
  ['tag', new RegExp(`^(?:-[li]+|-n\\d*${LIST_SHAPES})$`, 'u')],
]);
/** Verbs that reach past this machine, and the `remote` subverbs that do; `daemon` and `instaweb` serve the repo on it. */
const OUTWARD: ReadonlySet<string> = new Set(['push', 'fetch', 'pull', 'clone', 'ls-remote', 'send-email', 'request-pull', 'svn', 'daemon', 'instaweb']);
const OUTWARD_SUB: ReadonlySet<string> = new Set(['add', 'set-url', 'update', 'prune']);
/** A list verb's flag that writes. `-d`/`-D`/`-m`/`-M`/`-c`/`-C`/`-f`/`--delete`/`--move`/`--edit`… */
const WRITING_FLAG = /^-(?:[dDmMcCfu]|-delete|-move|-copy|-force|-edit|-unset|-add|-replace-all|-set-upstream-to|-unset-upstream|-track|-no-track|-create-reflog|-expire|-expire-unreachable)$/u;

/** Anything git would write with: an output flag, or `-C`/`--git-dir` pointing it at another repo entirely. */
const ELSEWHERE = /^(?:-C|--git-dir(?:=.*)?|--work-tree(?:=.*)?)$/u;
/** …or into a nested repo, whose config a shell line can write (`git-shut.ts NESTED`). */
const elsewhere = (args: readonly string[]): boolean => args.some((a) => ELSEWHERE.test(a) || NESTED.test(a));
const WRITES_A_FILE = /^(?:-o|--output(?:=.*)?)$/u;

/** git's own options that only change how it looks. Any other before the verb — `-c`, `--config-env`, `--exec-path`,
 *  `--attr-source` — hands git a program or a place to find one: `-c core.fsmonitor=<cmd> status` runs <cmd>. */
const LOOKS: ReadonlySet<string> = new Set(['--no-pager', '-P', '--no-replace-objects', '--no-optional-locks', '--no-lazy-fetch', '--no-advice', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs']);

type Line = { readonly verb: string; readonly lead: readonly string[]; readonly rest: readonly string[] };

/** The verb, past git's own leading options and the values the closed set says they take: `-c k=v push` is a push. */
const verbOf = (args: readonly string[]): Line => {
  let at = 0;
  while (at < args.length && (args[at] ?? '').startsWith('-')) at += 1 + Number(GIT_VALUES.has(args[at] ?? ''));
  return { verb: args[at] ?? '', lead: args.slice(0, at), rest: args.slice(at + 1) };
};

/** What one git line needs of the dial. Unknown verbs are writes: a verb this table has not read is not proven to
 *  only look, and the price of a card on `git gc` is one card. */
const leaves = (verb: string, rest: readonly string[]): boolean => OUTWARD.has(verb) || (verb === 'remote' && OUTWARD_SUB.has(rest[0] ?? ''));
/** A list verb in a shape it reads in: `branch` and `tag` by every option, the rest by their subverb. */
const listsOnly = (verb: string, rest: readonly string[]): boolean => {
  const options = LIST_OPTIONS.get(verb);
  if (options !== undefined) return rest.every((a) => !a.startsWith('-') || options.test(a));
  const subs = READING_SUBS.get(verb);
  return !rest.some((a) => WRITING_FLAG.test(a)) && (subs?.has(rest.find((a) => !a.startsWith('-')) ?? '') ?? true);
};

/** **A list verb reads only in the shape that lists** (security pass 2026-09-25). `config k v` writes the file git
 *  reads its programs from — `config core.fsmonitor <cmd>` then `status` ran <cmd> in two silent reads — a bare
 *  `stash` puts the developer's uncommitted work away, and `branch x` or `tag x` makes a ref. */
const LISTING_FLAG = /^(?:-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at|--get(?:-all|-regexp|-urlmatch|-color|-colorbool)?)(?:=.*)?$/u;
const CONFIG_WRITES = /^(?:-e|--unset-all|--rename-section|--remove-section|set|unset|rename-section|remove-section|edit)$/u;
const configReads = (rest: readonly string[], names: readonly string[]): boolean =>
  !rest.some((a) => CONFIG_WRITES.test(a)) && (rest.some((a) => LISTING_FLAG.test(a)) || names.length <= 1 || names[0] === 'get' || names[0] === 'list');
const listing = (verb: string, rest: readonly string[]): boolean => {
  const names = rest.filter((a) => !a.startsWith('-'));
  if (verb === 'config') return configReads(rest, names);
  if (verb === 'stash') return names[0] === 'list' || names[0] === 'show';
  return verb === 'branch' || verb === 'tag' ? rest.some((a) => LISTING_FLAG.test(a)) || names.length === 0 : true;
};

/** git config's options whose value is the next word, so the key is read past them (`--comment x core.fsmonitor`). */
const CONFIG_VALUES: ReadonlySet<string> = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url']);
/** Keys git never runs and that point nowhere: who you are, how its output looks, how history is joined. */
const PLAIN_KEY = /^(?:(?:user|color|advice|status|log|column|blame|grep|pull|fetch|rebase|branch)\..+|init\.defaultbranch|push\.(?:default|autosetupremote)|merge\.(?:ff|conflictstyle)|core\.(?:autocrlf|eol|safecrlf|ignorecase|filemode|quotepath|whitespace))$/iu;
/** Another file (`--file ~/.bashrc` runs at the next shell), or a section renamed into force (`user` → `alias`). */
const CONFIG_ELSEWHERE = /^(?:-f|--file|--rename-section|rename-section)(?:=.*)?$/u;
const CONFIG_REMOVES = /^(?:--unset|--unset-all|unset|--remove-section|remove-section)$/u;
const configKey = (rest: readonly string[]): string => {
  const names: string[] = [];
  for (let at = 0; at < rest.length; at += 1) {
    const a = rest[at] ?? '';
    if (CONFIG_VALUES.has(a)) at += 1;
    else if (!a.startsWith('-')) names.push(a);
  }
  return (names[0] === 'set' ? names[1] : names[0]) ?? '';
};
/** The option or the key by which a `config` line sets what could name a program, '' where it names neither (`config -e`);
 *  undefined where it sets none. */
const configSetsAProgram = (rest: readonly string[]): string | undefined => {
  if (listing('config', rest)) return undefined;
  const key = configKey(rest);
  return rest.find((a) => CONFIG_ELSEWHERE.test(a)) ?? (rest.some((a) => CONFIG_REMOVES.test(a)) || PLAIN_KEY.test(key) ? undefined : key);
};

/** **A line that hands git a program** (security pass 2026-09-25, measured on git 2.50): `grep -O<cmd>`, `rebase -x
 *  <cmd>`, `-c alias.x='!<cmd>' x`, or `config core.fsmonitor <cmd>` and then any `status` — Briefy's own included —
 *  runs <cmd> as the owner, unjailed, where a worker's runs in its jail. A card on every dial, as a push is: <cmd> can
 *  leave the machine, and full-auto was never consent to that (§13). Never a phone's, whose `!` line is refused for
 *  the same reason. Only look-only options may come before the verb: `-c`, `--config-env`, `--exec-path` name one. */
const PROGRAM_VERBS: ReadonlySet<string> = new Set(['difftool', 'mergetool', 'filter-branch']);
/** By verb, the word of the line that does it; '' where the verb alone does. */
const PROGRAM_FLAGS: ReadonlyMap<string, (rest: readonly string[]) => string | undefined> = new Map<string, (rest: readonly string[]) => string | undefined>([
  ['grep', (rest) => rest.find(grepPager)],
  ['rebase', (rest) => rest.find((a) => /^-[a-zA-Z]*x/u.test(a) || spells(a, '--exec', '--ex'))],
  ['archive', (rest) => rest.find((a) => /^--(?:remote|exec)(?:=|$)/u.test(a))],
  ['bisect', (rest) => (rest[0] === 'run' ? rest[0] : undefined)],
  ['submodule', (rest) => rest.find((a) => a === 'foreach')],
  ['config', configSetsAProgram],
]);
/** **What in a line hands git a program**, as its card says it, or null where nothing does: one reading, so a line that is
 *  asked about for this always says so. */
const programIn = ({ verb, lead, rest }: Line): string | null => {
  const at = lead.findIndex((a) => !LOOKS.has(a));
  if (at !== -1) return optionSaid(lead.slice(at));
  const word = PROGRAM_VERBS.has(verb) ? '' : PROGRAM_FLAGS.get(verb)?.(rest);
  return word === undefined ? null : programSaid(verb, word);
};
const handsAProgram = (line: Line): boolean => programIn(line) !== null;

/** A fetch that can take no branch of yours: git refuses one that would lose commits unless `+` forces it, and only a prune
 *  deletes those a `from:to` names. */
const losesNoBranch = (rest: readonly string[]): boolean => {
  const named = rest.filter((a) => !a.startsWith('-'));
  return named.every((a) => !a.startsWith('+')) && (!rest.some((a) => a === '--prune' || a === '-p') || named.slice(1).every((a) => !a.includes(':')));
};
/** A plain clone or fetch: its addresses and folders, and no option but these. Any other can name a program to run
 *  (`--upload-pack`, clone's `-c` and `--template`), as an `ext::` address is one, and a fetch that says which
 *  branch of yours to write over (`+main:work`) can lose one. */
const BRINGS_IN: ReadonlySet<string> = new Set(['-q', '--quiet', '--all', '--tags', '--no-tags', '--prune', '-p', '--single-branch', '--bare', '--depth', '--branch', '-b']);
const bringsIn = ({ verb, lead, rest }: Line): boolean =>
  lead.length === 0 && (verb === 'clone' || verb === 'fetch') && rest.every((a) => (a.startsWith('-') ? BRINGS_IN.has(a) || /^--depth=\d+$/u.test(a) : !a.includes('::'))) && (verb === 'clone' || losesNoBranch(rest));

/** What a folder that is not a repo answers to everything but `init` — and where the one way through is. */
export const NO_REPO = 'this folder is not a git repo — nothing to run git in. `git init` (this tool, no arguments) sets one up through briefy’s own card, and every other verb works from then on';
const INIT_ALONE = 'nothing ran: the steps chained after `git init` were the problem. Send `git init` alone first (this tool, no arguments, no other steps): it sets the repo up through briefy’s own card, with a first commit; then send the other steps';

export const gitPermission = (args: readonly string[]): Permission => {
  const line = verbOf(args);
  const { verb, rest } = line;
  if (leaves(verb, rest) || handsAProgram(line)) return 'outward';
  // `git init`, alone, is the offer's own card (`/init`, T32): a question with its own consent — or the dial's
  // word that nobody is asked — and never a permission card on top of it. With arguments it is an ordinary write.
  if (verb === 'init' && rest.length === 0) return 'ask';
  // A file named by `--output` is written whatever the verb: a stash's, a reflog's and a note's listings take log options.
  if (rest.some((a) => WRITES_A_FILE.test(a) || gitReadActs(verb, a))) return 'write';
  if (LISTS_UNLESS.has(verb)) return listsOnly(verb, rest) && listing(verb, rest) ? 'read' : 'write';
  return READS.has(verb) ? 'read' : 'write';
};

/** Closed administration verbs: an unfamiliar command cannot become a checkout-write escape on full-auto.
 *  gitPermission remains the dial classifier. */
const ADMIN: ReadonlySet<string> = new Set(['branch', 'tag', 'worktree', 'remote', 'config', 'reflog', 'fetch', 'push', 'ls-remote', 'gc', 'prune', 'repack', 'pack-refs', 'maintenance', 'update-ref']);
const STASH_ADMIN: ReadonlySet<string> = new Set(['list', 'show', 'drop', 'clear']);
const WORKTREE_ADMIN: ReadonlySet<string> = new Set(['list', 'remove', 'prune', 'move', 'lock', 'unlock', 'repair']);
const softReset = (rest: readonly string[]): boolean => {
  const [mode, revision, ...paths] = rest;
  return mode === '--soft' && paths.length === 0 && !revision?.startsWith('-');
};
/** **The chat's own change, committed here** (the fifth 17-job matrix, 2026-12-01: "add a --json flag and open a PR" went
 *  to a worker, a reviewer and a card for minutes, where a plain agent CLI made it, ran the tests and pushed in 59 s).
 *  Three shapes, each losing nothing git cannot give back: a new branch from where the checkout stands (`switch -c x`,
 *  `checkout -b x`), staging (`add` of paths, `-A`, `-u`), and a commit with a message (`commit -m …`). No option before
 *  the verb, no amend, no `--no-verify` (no hook runs for this tool at all: `git-shut.ts`). Behind the dial as the chat's own edits are (`dispatch.ts undoable`). */
const STAGES = /^(?:-A|--all|-u|--update|--)$/u;
const NEW_BRANCH: ReadonlyMap<string, string> = new Map([['switch', '-c'], ['checkout', '-b']]);
/** `-m <message>`, once or more, and nothing else. */
const messagesOnly = (rest: readonly string[]): boolean => {
  const [flag, message, ...more] = rest;
  return flag === '-m' && message !== undefined && (more.length === 0 || messagesOnly(more));
};
const newBranch = (verb: string, rest: readonly string[]): boolean => {
  const [flag, name, ...more] = rest;
  return more.length === 0 && flag === NEW_BRANCH.get(verb) && name !== undefined && !name.startsWith('-');
};
const ownChange = (args: readonly string[]): boolean => {
  const { verb, lead, rest } = verbOf(args);
  if (lead.length > 0) return false;
  if (NEW_BRANCH.has(verb)) return newBranch(verb, rest);
  if (verb === 'add') return rest.length > 0 && rest.every((a) => STAGES.test(a) || !a.startsWith('-'));
  return verb === 'commit' && messagesOnly(rest);
};

/** Branches a push with its PR never goes onto: where work lands, or no branch named. */
const LANDS: ReadonlySet<string> = new Set(['main', 'master', 'HEAD']);
const ownBranch = (name: string): boolean => !name.startsWith('-') && !/[:+^~]/u.test(name) && !LANDS.has(name);
/** `push [-u] origin <branch>`, the branch a name of its own: no force, no delete, no refspec, no other remote. */
const prPush = (args: readonly string[]): string | null => {
  const { verb, lead, rest } = verbOf(args);
  const [remote, branch, ...more] = rest.filter((a) => a !== '-u' && a !== '--set-upstream');
  const plain = verb === 'push' && lead.length === 0 && remote === 'origin' && more.length === 0;
  return plain && branch !== undefined && ownBranch(branch) ? branch : null;
};

/** **The PR the line asked for, after its push** (`pr-open.ts pushOnly` says the same of a task's): where origin is a
 *  folder or a host that is no GitHub, the push alone and why there is no PR; on GitHub, the PR opened as the person. */
const prAfter = async (o: { readonly repo: string; readonly branch: string; readonly gh: Gh }): Promise<string> => {
  const plain = await notOnGithub(o.gh, o.repo);
  if (plain !== null) return pushedOnly(o.branch, plain);
  // `--fill` reads the commits through a git gh starts, as the person: with the git tool's own settings (`git-shut.ts`).
  const made = await o.gh(o.repo, ['pr', 'create', '--head', o.branch, '--fill'], { env: shutEnv() });
  return made.ok ? `pushed ${o.branch} to origin and opened its pull request: ${made.value.trim()}` : `pushed ${o.branch} to origin — the pull request was not opened: ${made.error}`;
};

const changesCheckout = (args: readonly string[]): boolean => {
  const line = verbOf(args);
  if (handsAProgram(line)) return true;
  if (gitPermission(args) === 'read') return false;
  if (line.verb === 'init' && line.rest.length === 0) return false;
  if (line.verb === 'reset') return !softReset(line.rest);
  if (line.verb === 'stash') return !STASH_ADMIN.has(line.rest[0] ?? '');
  if (line.verb === 'worktree') return !WORKTREE_ADMIN.has(line.rest[0] ?? '');
  return !ADMIN.has(line.verb);
};
/** A line that changes the checkout and is no change of the chat's own (`ownChange`): kept for ^Z first (`keptRun`). */
const gitChangesCheckout = (args: readonly string[]): boolean => !ownChange(args) && changesCheckout(args);

/** **Several git commands in one call** (2026-12-03). On Opus 5.5 a plain agent CLI branched, staged and committed in one
 *  shell command where the chat took a call a git verb (matrix run 7, devjson: 20 calls against 3). Letting the shell run
 *  that git was tried three ways and dropped — `.git` opened to the jail, the line cut into steps, a stand-in `git` asking
 *  Briefy from the jail: each gave code in the jail a way to git outside it (a planted config, a nested repo, a hook). So
 *  the batch is this tool's: commands as words, run in order until one fails, the batch asking what its strictest
 *  command alone would ask. */
const ELSEWHERE_SAID = 'git runs in this repo only: -C, --git-dir, --work-tree and --recurse-submodules are not taken';
const ARG_LIST = z.array(z.string().min(1)).min(1);
type Chain = { readonly args: readonly string[]; readonly then?: readonly (readonly string[])[] | undefined; readonly pr?: boolean | undefined };
const commandsIn = (input: Chain): readonly (readonly string[])[] => [input.args, ...(input.then ?? [])];
/** The commands as one shell line. */
const typedAs = (input: Chain): string => commandsIn(input).map((args) => `git ${args.map((a) => (/^[\w./:=@%+,-]+$/u.test(a) ? a : quoted(a))).join(' ')}`).join(' && ');
const chained = (input: Chain): boolean => (input.then?.length ?? 0) > 0;
/** Each command the chat's own change (`ownChange`) or a read: a batch ^Z undoes, or one before a PR's push. */
const allOwnOrReads = (commands: readonly (readonly string[])[]): boolean => commands.every((args) => !elsewhere(args) && (ownChange(args) || gitPermission(args) === 'read'));
const ownOrReads = (input: Chain): boolean => allOwnOrReads(commandsIn(input));
/** A batch that ends in a push of a branch of its own, after the chat's own change and reads: that branch, else null. */
const prTail = (input: Chain): string | null => {
  const commands = commandsIn(input);
  const last = commands.at(-1);
  return chained(input) && last !== undefined && allOwnOrReads(commands.slice(0, -1)) ? prPush(last) : null;
};
/** A batch asks what its strictest command asks: a push or a program's card over a write, a write over a read. */
const RANK: readonly Permission[] = ['read', 'ask', 'write', 'outward'];
const chainPermission = (input: Chain): Permission =>
  commandsIn(input).map(gitPermission).reduce((was, p) => (RANK.indexOf(p) > RANK.indexOf(was) ? p : was), 'read');
/** Why the line, where it is a push, must not go (`push-secrets.ts`); null for any other line. */
const heldPush = (repo: string, args: readonly string[]): Promise<string | null> => {
  const line = verbOf(args);
  return line.verb === 'push' ? pushHeld(repo, line) : Promise.resolve(null);
};
/** git as this tool runs it: a push only once what it would publish holds no secret. */
const ranGit = async (repo: string, args: readonly string[]): ReturnType<typeof shutGit> => {
  const held = await heldPush(repo, args);
  return held === null ? shutGit(repo, args) : err(new Error(`not pushed: ${held}`));
};
/** The hooks git would have run for a verb, by its own names for them (`git help hooks`). */
const HOOKS_OF: ReadonlyMap<string, readonly string[]> = new Map([
  ['commit', ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']],
  ['merge', ['pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-merge']],
  ['push', ['pre-push']],
]);
/** **The repo's own hooks this line went past**, named on its answer: none runs here (`git-shut.ts`), and a commit that
 *  reads as if its pre-commit had passed is no proof of anything. '' where the repo has none for it. */
const hooksPassed = async (repo: string, args: readonly string[]): Promise<string> => {
  const names = HOOKS_OF.get(verbOf(args).verb) ?? [];
  const places = names.length === 0 ? null : await gitPlaces(repo);
  if (!places?.ok) return '';
  const { hooks } = places.value;
  const there = await Promise.all(names.map(async (name) => ((await tryCatch(() => access(join(hooks, name), constants.X_OK))).ok ? [name] : [])));
  const found = there.flat();
  return found.length === 0 ? '' : `\nnot run: this repo’s own ${found.join(', ')} (in ${hooks}). No hook runs in this tool: run what it checks yourself, and do not say it passed`;
};
/** The commands run in order; the first that fails ends them. What each said, and whether all went through. */
const ranInOrder = async (repo: string, commands: readonly (readonly string[])[]): Promise<{ readonly said: string; readonly ok: boolean }> => {
  const said: string[] = [];
  for (const args of commands) {
    const ran = await ranGit(repo, args);
    said.push(`$ git ${args.join(' ')}\n${ran.ok ? (ran.value.trim() === '' ? 'ok (no output)' : clip(ran.value, { again: gitPermission(args) === 'read' })) : clip(ran.error.message)}${ran.ok ? await hooksPassed(repo, args) : ''}`);
    if (!ran.ok) return { said: [...said, 'stopped: the rest did not run'].join('\n'), ok: false };
  }
  return { said: said.join('\n'), ok: true };
};
/** The batch run in order, and the checkout after it read once. */
const chainRan = async (repo: string, input: Chain): Promise<string> => `${(await ranInOrder(repo, commandsIn(input))).said}\n${await afterIt(repo)}`;

/** What a line printed, from the character asked, one part at a time; `again`: a read, which may be run again for the rest. */
const clip = (text: string, { from = 0, again = false }: { readonly from?: number | undefined; readonly again?: boolean } = {}): string => {
  const part = text.slice(from, from + OUTPUT_CHARS), left = text.length - from - part.length;
  return left <= 0 ? part : `${part}\n… (${String(left)} more characters${again ? `: the same line alone with from: ${String(from + OUTPUT_CHARS)} reads on` : ''})`;
};

/** **What a write left, read after it** (S16): a merge that failed half way left MERGE_HEAD and a conflict while the
 *  chat said "main is unchanged" off git's own words. Every write, failed or not, is followed by the checkout now. */
const afterIt = async (repo: string): Promise<string> => {
  const now = await checkoutLine(repo);
  return now === '' ? 'the checkout after it could not be read: say nothing of where it stands until git status shows it' : `the checkout after it, read just now: ${now}`;
};

/** What one line said, and after a write the checkout as it stands; `more`, what follows a write that went through. */
const ranSaid = async (repo: string, args: readonly string[], { more, from }: { readonly more?: () => Promise<string>; readonly from?: number | undefined } = {}): Promise<string> => {
  // No hook runs here, git-lfs's pre-push among them: a repo's LFS files are sent first, or the push does not go. What
  // the push would publish is read for secrets before either.
  const { verb, rest } = verbOf(args);
  const held = await heldPush(repo, args);
  if (held !== null) return `not pushed: ${held}`;
  const lfs = await lfsFirst(repo, verb, rest);
  if (lfs !== null) return lfs;
  const ran = await shutGit(repo, args);
  const read = gitPermission(args) === 'read';
  const said = ran.ok ? (ran.value.trim() === '' ? 'ok (no output)' : clip(ran.value, { from, again: read })) : clip(ran.error.message);
  if (read) return said;
  const then = ran.ok && more !== undefined ? `\n${await more()}` : '';
  return `${said}${ran.ok ? await hooksPassed(repo, args) : ''}${then}\n${await afterIt(repo)}`;
};
/** A push with its PR, after its card: the push, then the PR or why there is none. */
const pushedForPr = (ctx: ToolContext, args: readonly string[], o: { readonly branch: string; readonly gh: Gh }): Promise<string> =>
  ranSaid(ctx.repo, args, { more: () => prAfter({ repo: ctx.repo, branch: o.branch, gh: o.gh }) });

/** The verbs that can throw away work nobody committed. */
const DISCARDS: ReadonlySet<string> = new Set(['clean', 'reset', 'restore', 'checkout', 'checkout-index', 'switch', 'rm', 'stash']);
/** …and giving up a merge or a rebase throws away what was settled of its conflicts. */
const discards = (args: readonly string[]): boolean => DISCARDS.has(verbOf(args).verb) || args.includes('--abort');
/** Whether git holds everything a line could lose: no file here is changed, or new, and uncommitted. */
const allCommitted = async (repo: string): Promise<boolean> => {
  const now = await shutGit(repo, ['status', '--porcelain', '--untracked-files=normal']);
  return now.ok && now.value.trim() === '';
};

/** **A checkout change kept first** (the owner, 2026-12-05: "Briefy may add proof, never replace what the agent knows"):
 *  a merge, rebase, reset, restore, stash, switch or amend runs on the person's checkout once the project is kept as a
 *  shell line's is (`snapshot.ts`), and ^Z takes it back. Where nothing keeps it — no snapshot, or a `clean`, which
 *  deletes the build and package folders a snapshot leaves out — one that throws work away (`DISCARDS`) is the card, where
 *  the dial asked nobody already; git itself refuses a merge or a rebase that would write over yours. With
 *  nothing uncommitted there is nothing to lose, and no card. */
const keptRun = async (ctx: ToolContext, commands: readonly (readonly string[])[], run: () => Promise<string>): Promise<Result<string, string>> => {
  if (!commands.some(gitChangesCheckout)) return toolOk(await run());
  const line = commands.map((args) => `git ${args.join(' ')}`).join(' && ');
  const snap = await takeSnap(ctx.cwd).then((kept) => (kept.ok ? kept.value : null));
  const unkept = commands.some((args) => verbOf(args).verb === 'clean') || (snap === null && commands.some(discards) && !(await allCommitted(ctx.repo)));
  if (unkept && nobodyAskedFor(ctx.tasks.profile()) && (await ctx.ask(`run “${line}”? ^Z cannot take all of it back.`, ['y', 'n'])) !== 'y') return err('denied by user: git');
  const said = await run();
  const changed = snap === null ? 0 : await settleSnap(snap, line, ctx.bus, ctx.turnId);
  return toolOk(changed === 0 ? said : `${said}\n^Z takes it back: ${String(changed)} kept as they were`);
};

/** **A config that reads a file a shell line writes is refused** before any git of this tool runs (`git-shut.ts`). */
const planted = async (ctx: ToolContext, commands: readonly (readonly string[])[], run: () => Promise<string>): Promise<Result<string, string>> => {
  const refused = await plantedConfig(ctx.repo);
  return refused === null ? keptRun(ctx, commands, run) : err(refused);
};
/** A batch, ending in a push where it does: the rest first, the push only once all went through, with its PR where asked. */
const batchRan = async (ctx: ToolContext, input: Chain, g: Gh): Promise<string> => {
  const branch = prTail(input);
  if (branch === null) return chainRan(ctx.repo, input);
  const commands = commandsIn(input);
  const push = commands.at(-1) ?? [];
  const first = await ranInOrder(ctx.repo, commands.slice(0, -1));
  if (!first.ok) return `${first.said}\n${await afterIt(ctx.repo)}`;
  const pushed = input.pr === true ? await pushedForPr(ctx, push, { branch, gh: g }) : await ranSaid(ctx.repo, push);
  return `${first.said}\n$ git ${push.join(' ')}\n${pushed}`;
};

/** A line this tool does not run, said before any git runs: one aimed at another repo, or a `from` on more than one read. */
const refusedLine = (input: Chain & { readonly from?: number | undefined }): Result<string, string> | null => {
  if (commandsIn(input).some(elsewhere)) return toolOk(ELSEWHERE_SAID);
  return input.from !== undefined && (chained(input) || gitPermission(input.args) !== 'read') ? err('`from` reads on in one line that only reads; nothing was run') : null;
};

const ARGS = z.object({ args: z.array(z.string()), then: z.array(z.array(z.string())).optional() });
/** The tool on a `gh` of its own: the real one, or a test's. */
export const gitWith = (g: Gh): UndoableEdit => ({ ...defineTool({
  name: 'git',
  description:
    'Git in this repo. Reads run silently; writes stay behind the dial; push, fetch, remote changes and a line that hands git a program keep their cards. Merge, rebase, reset, restore, stash, switch and the like run on this checkout after the project is kept for ^Z. Your own change: `switch -c <new>`, `add`, `commit -m <msg>`; `push -u origin <new>` with pr: true, where the person asked for a pull request, opens one once its push card is answered yes, where origin is on GitHub. Arguments after `git`, one per array entry, never a shell line; `then`: more commands, run in order until one fails. Without a repo, `init` alone uses your own setup card (as /init).',
  schema: z.object({ args: ARG_LIST, then: z.array(ARG_LIST).optional(), pr: z.boolean().optional().describe('open a pull request for the branch this push sends; only where the person asked for one'), from: z.number().int().positive().optional().describe('the character to read on from, of one line that only reads: the one its last answer named') }),
  permission: 'write',
  cost: 'io',
  // **A line this tool refuses never raises a card** (task row 102): `-C <path>` was asked of the owner, taken, and then
  // refused by the handler below — a yes for something that was never going to run. This tool's alone: `gitPermission`
  // also judges the lines a model's own harness runs unjailed (`own.ts gitRead`), where no handler refuses anything.
  permissionOf: (input) => (commandsIn(input).some(elsewhere) ? 'read' : prTail(input) !== null ? gitPermission(commandsIn(input).at(-1) ?? []) : chainPermission(input)),
  // The line as it would be typed (task row 102): the card printed its JSON. A push says where it goes (`git-push-said.ts`).
  // One that hands git a program says first what in it does, since the line alone can look like a local change.
  asked: (input, place) => {
    const why = commandsIn(input).map((args) => programIn(verbOf(args))).find((said) => said !== null) ?? null;
    const line = `${why === null ? 'run' : `${why}. Run`} “${typedAs(input)}” in this checkout?`;
    const push = commandsIn(input).map(verbOf).find((l) => l.verb === 'push' && l.lead.length === 0);
    const asked = input.pr === true && push !== undefined ? line.replace(/\?$/u, ', then open a pull request for it?') : line;
    return push === undefined || place === undefined ? asked : pushSaid(place.repo, push.rest).then((said) => `${asked}${said}`);
  },
  bringsIn: (input) => commandsIn(input).every((args) => bringsIn(verbOf(args))),
  // A phone's turn hands git no program: its `!` line is refused, and this is the same one.
  program: (input) => (commandsIn(input).some((args) => handsAProgram(verbOf(args))) ? 'a git line that runs a program' : null),
  handler: async (input, ctx) => {
    const refused = refusedLine(input);
    if (refused !== null) return refused;
    if (chained(input)) return ctx.repo === '' ? toolOk(commandsIn(input).some((args) => verbOf(args).verb === 'init') ? INIT_ALONE : NO_REPO) : planted(ctx, commandsIn(input), async () => batchRan(ctx, input, g));
    // **`init` where there is no repo is the offer** (T32): the same card `/init` raises, the same first commit,
    // the same `repo.initialised` that moves this session onto an attachment with a pool. Refused here, the model
    // read "not a git repo" from the very tool it was told to use, and the owner typed `git init` by hand.
    if (ctx.repo === '') return verbOf(input.args).verb === 'init' ? ctx.command('/init') : toolOk(NO_REPO);
    // This repo, and only this repo: `-C ~/other` or `--git-dir` would make every reading above about the wrong store.
    const branch = prPush(input.args);
    if (branch !== null && input.pr === true) return planted(ctx, [], () => pushedForPr(ctx, input.args, { branch, gh: g }));
    return planted(ctx, [input.args], () => ranSaid(ctx.repo, input.args, { from: input.from }));
  },
}), undoable: (raw: unknown) => { const read = ARGS.safeParse(raw); return read.success && (chained(read.data) ? ownOrReads(read.data) : ownChange(read.data.args)); } });

export const git = gitWith(gh);
