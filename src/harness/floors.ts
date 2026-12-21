// The two floors (P12): the acts that are neither asked about nor done.
//
// Where nobody is asked, payments and secrets do not come back as questions: money past the budget the owner set, and a
// secret on its way out of the jail, are not done; the task parks with a default and a deadline, and the digest says in
// one line what lifts it — the `/budget` setting for money, a dial below full-auto for the rest.
import { BUDGET, WORKER } from '../core/budgets.js';
import { namedIn } from '../workers/describe.js';
import { hostsIn, isLoopback } from '../core/hosts.js';
import { movesMoney } from '../core/money.js';
import { spliced } from './shell-scan.js';
import { OPENS, optionsOf, piecesOf, type Piece } from '../core/shell-pieces.js';
import { asRun } from '../core/shell-as-run.js';
import { ENV_ASSIGN, gitVerbAt, masked, pathWordsOf, stagesOf } from './shell-line.js';
import { keyVariables } from '../providers/keys.js';
import { riskOf } from '../core/secrets.js';
import { settingIn } from '../core/setting.js';

/** A floor that fired: what would have happened, and the command that would have let it happen. */
export type Floor = { readonly kind: 'money'; readonly would: string; readonly lift: string };

/** How long a parked task waits before the park is the answer: the same wait a card has. */
export const PARK_MS = WORKER.askTimeoutMs;

const USD_DECIMALS = 2;
const usd = (n: number): string => `$${n.toFixed(USD_DECIMALS)}`;

/** The ceiling a goal may spend: the owner's setting (`/budget`), else the default. The day's ceiling is not this one:
 *  it bounds a different window. */
export const goalCeiling = (repo: string): number => settingIn('goalUsd', repo)?.value ?? BUDGET.perGoalUsd;

/** The command that lifts this spend, rounded **up** to a whole dollar: a ceiling at the exact overspend lifts this
 *  goal and nothing after it. */
const spendLift = (spentUsd: number): string => `/budget ${String(Math.ceil(spentUsd))}`;

/** **The money floor**: a goal past its ceiling, with the number it reached, the number it was given, and the command
 *  that raises the second. */
export const moneyFloor = (spentUsd: number, repo: string): Floor | null => {
  const ceiling = goalCeiling(repo);
  if (spentUsd <= ceiling) return null;
  return { kind: 'money', would: `would have paid ${usd(spentUsd)}, budget is ${usd(ceiling)}`, lift: spendLift(spentUsd) };
};

/** **A variable where it stands for its value** (S113): a shell's `$NAME`, `${NAME}` or `$env:NAME`, and a program's own
 *  read of its environment — `process.env.NAME`, `process.env['NAME']`, `ENV['NAME']`, `$ENV{NAME}`,
 *  `os.environ.get('NAME')`, `getenv("NAME")`, `env::var("NAME")`. Anywhere else the name is a word. */
const VARIABLE = String.raw`[A-Za-z_]\w*`;
const ENV_READ = String.raw`\b(?:env|ENV|Env|environ|getenv|Getenv|GetEnvironmentVariable)(?:(?:\.|::)(?:get|fetch|var|Get)\(\s*['"]?|\.|[[({]\s*['"]?)`;
/** Read apart, so `$ENV{NAME}` is both a shell's `$ENV` and perl's read of `NAME`. */
const VALUE_READS = [new RegExp(String.raw`(?:\$env:|\$\{?)(${VARIABLE})\b`, 'gu'), new RegExp(String.raw`${ENV_READ}(${VARIABLE})\b`, 'gu')];

/** A line that prints the whole environment: `env`, `printenv`, `set`, `export` bare, or `/proc/self/environ`. The
 *  wrapper read past, as `sudo` is, to the program it runs (`env -i printenv`). Only where a command starts
 *  (`commandsIn`), so a search for its words is still a search. `printenv NAME` prints that one. */
const WRAPPER = String.raw`(?:sudo|doas|env|command|exec|nohup|time|nice)\b`;
const WRAPPED = String.raw`(?:${WRAPPER}(?:\s+(?:-\S+(?:\s+(?!${WRAPPER})\w+)?|[A-Za-z_]\w*=\S*))*\s+)*`;
const START = String.raw`^[\s({!]*${WRAPPED}(?:(?:/[\w.-]+)*/)?`;
const PRINTS_ENV = new RegExp(String.raw`${START}(?:printenv|env|set|export|declare|typeset)(?:\s+-[px])?\s*(?:$|[|;&>)\x60])`, 'u');
const PRINTS_NAMED = new RegExp(String.raw`${START}printenv((?:\s+${VARIABLE})+)`, 'u');
const ENVIRON = /\/proc\/[^\s/]+\/environ\b/u;
const SEARCH = new RegExp(String.raw`${START}(?:grep|egrep|fgrep|rg|ag|ack|echo|printf|sed|awk|jq|yq|find|fd|log|diff|blame)(?:\s|$)`, 'u');

/** Where a command starts on a stage the shell's own grammar cut (`stagesOf`, never inside a quote): the stage's start,
 *  and each substitution in it, which runs inside double quotes too. A `|` or `;` in a quoted pattern starts nothing —
 *  `grep -E "foo|op read" src` searched, and read from the raw line it was a read (the review of #277). */
const SUBSTITUTION = /(?<!\\)(?:[$<>]\(|\x60)/gu;
const commandsIn = (stage: string): readonly string[] => [stage, ...[...stage.matchAll(SUBSTITUTION)].map((m) => stage.slice(m.index + m[0].length))];

/** What a call is about, as a floor has to read it: the fields it names its subject with, else the sentence the
 *  card would have drawn. The same reading the judge's table gets, so the two never disagree about one act. A message
 *  git or `gh` only keeps is no part of it (`asRun`): on 2026-11-15 `-m "stop tracking .env"` on a push read
 *  as `.env` sent, and a URL in a message named the host a permit then lifted the push for. */
const textOf = (req: Named): string => {
  const named = namedIn(req.input);
  return asRun(named.length > 0 ? named.join(' ') : req.what);
};

/** The two fields any of this reads: a call's input and the sentence that describes it. Named rather than taken
 *  as a whole `PermissionRequest`, because the **taint** asks the same question of a `worker.tool` event, which
 *  is a different shape carrying the same two facts (§25.66). A function that takes what it reads can be asked
 *  by both without either of them pretending to be the other. */
type Named = { readonly input: unknown; readonly what: string };

/** **What a line has read that is a secret**: a variable whose value is a key Briefy holds or a credential by its format
 *  (`keys.ts keyVariables`), read where it stands for its value or printed with the whole environment, or a secret's
 *  file that is there (`there`) and that the line opens, never one it only names (`opened`). A word `there` cannot
 *  settle — a glob — counts, the side to fail on. What a variable is called says nothing: `bun test token` reads none. */
export const secretReadIn = (req: Named, there: (path: string) => boolean): string | null => {
  const text = textOf(req), searched = withoutPatterns(text);
  const commands = stagesOf(text).flatMap((s) => commandsIn(s).map((c) => ({ stage: s, c })));
  const printed = commands.flatMap(({ c }) => PRINTS_NAMED.exec(c)?.[1]?.trim().split(/\s+/u) ?? []);
  const named = keyVariables([...VALUE_READS.flatMap((re) => [...searched.matchAll(re)].flatMap((m) => m[1] ?? [])), ...printed]).at(0);
  const whole = commands.filter(({ stage, c }) => PRINTS_ENV.test(c) || (c === stage && ENVIRON.test(stage) && !SEARCH.test(stage)));
  const all = whole.length > 0 || readsEnviron(text) ? keyVariables().at(0) : undefined;
  return named ?? all ?? pathWordsOf(opened(searched)).find((w) => riskOf(w) === 'secret' && there(w)) ?? null;
};

/** `/proc/…/environ` where a line reads it, never as a search's pattern: told by where the word stands, not its quotes. */
const readsEnviron = (text: string): boolean => ENVIRON.test(masked(text)) && ENVIRON.test(masked(withoutPatterns(text)));

/** The first site past this machine a text names, `''` where it names none, and null where each is this machine's own. */
export const openSite = (text: string): string | null => {
  const hosts = hostsIn(text);
  return hosts.length === 0 ? '' : (hosts.find((h) => !isLoopback(h)) ?? null);
};
/** The site a shell line pays at: a word that names one and a payment both, never a word that only talks of money. */
export const paysAt = (line: string): string | null =>
  asRun(line).split(/\s+/u).filter(movesMoney).map(openSite).find((h) => h !== null && h !== '') ?? null;


/** The programs that take a pattern before their paths. */
const SEARCHERS: ReadonlySet<string> = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'git grep']);
/** `-e`, `--regexp`, or a bundle ending in `e` (`-ie`): the pattern is the next word. `-eX`, `-ieX`, `--regexp=X`:
 *  it is this one. Either way no operand is the pattern then. */
const NAMES_NEXT = /^(?:-[A-Za-z]*e|--regexp)$/u;
const NAMES_HERE = /^(?:-[A-Za-z]*e.|--regexp=)/u;
/** A file of patterns (`-f`, `--file`, in a bundle too): a read, so that search is read whole, as it always was. */
const PATTERN_FILE = /^(?:-[A-Za-z]*f|--file(?:=|$))/u;
/** A command's own name, git's with its verb (`/usr/bin/grep` is grep, `git -C x grep` is `git grep`), and its words. */
const calledAs = (words: readonly Piece[]): readonly [string, readonly Piece[]] => {
  const program = words.findIndex((w) => !OPENS.has(w.said) && !ENV_ASSIGN.test(w.said));
  const name = words[program]?.said.split('/').at(-1) ?? '';
  const verb = name === 'git' ? program + gitVerbAt(words.slice(program).map((w) => w.said)) : program;
  return [name === 'git' ? `git ${words[verb]?.said ?? ''}` : name, words.slice(verb + 1)];
};
/** The words of a search that are its pattern: what `-e`/`--regexp` name, else its first operand. Options end at
 *  `--`: in `grep -- -e id.key` the pattern is `-e` and `id.key` is read. */
const patternsIn = (words: readonly Piece[]): readonly Piece[] => {
  const [name, args] = calledAs(words);
  if (!SEARCHERS.has(name)) return [];
  const { ended, options } = optionsOf(args);
  if (options.some((w) => PATTERN_FILE.test(w.said))) return [];
  const named = options.flatMap((w, i) => (NAMES_NEXT.test(w.said) ? [args[i + 1]] : NAMES_HERE.test(w.said) ? [w] : [])).filter((w) => w !== undefined);
  if (named.length > 0) return named;
  const operand = args.find((w, i) => (ended < 0 || i < ended ? !w.said.startsWith('-') : i > ended));
  return operand === undefined ? [] : [operand];
};
/** **What takes a file's name and shows nothing in it** (2026-12-16): `ls -la .env`, `git check-ignore .env` and
 *  `echo .env >> .gitignore` were each a card that said a secret was read. Read whole where the line hands names on. */
const LISTS: readonly string[] = ['ls', 'echo', 'printf', 'test', '[', '[[', 'stat', 'basename', 'dirname', 'realpath', 'git check-ignore', 'git ls-files', 'git status'];
const NAMES_ONLY: ReadonlySet<string> = new Set([...LISTS, 'find', 'touch', 'chmod', 'chown', 'rm', 'git rm']);
const HANDS_ON = /\$\(|`|[<>]\(|\b(?:xargs|(?:ba|z)?sh)\b|\s-(?:exec|ok)/u;
const namesIn = (words: readonly Piece[]): readonly Piece[] => {
  const [name, args] = calledAs(words);
  return NAMES_ONLY.has(name) ? args : name === 'cp' ? args.slice(-1) : [];
};
/** The line with those words of each command blanked, and the target of each redirect that has `sign` in it. */
const blanked = (line: string, pick: (words: readonly Piece[]) => readonly Piece[], sign = 'none'): string => {
  const commands: Piece[][] = [[]], targets: Piece[] = [];
  let into = '';
  for (const piece of piecesOf(line)) {
    if (piece.kind === 'end') commands.push([]);
    else if (piece.kind === 'word') (into === '' ? commands.at(-1) : into.includes(sign) ? targets : [])?.push(piece);
    into = piece.kind === 'redirect' ? piece.said : '';
  }
  const blanks = [...commands.flatMap(pick), ...targets].map((w) => [w.from, w.to] as const).sort((a, b) => a[0] - b[0]);
  return spliced(line, blanks, (from, to) => ' '.repeat(to - from));
};
/** **A search's pattern blanked, its paths kept** (#2188): `grep -E "…(.*\.key)…" src/ui` reads no key file. */
const withoutPatterns = (line: string): string => blanked(line, patternsIn);
export const opened = (line: string): string => (HANDS_ON.test(line) ? line : blanked(line, namesIn, '>'));
/** **The line a kept rule is read against**: without the words of what only lists, or, for a rule about an act, only shows
 *  (2026-12-16: "never push" refused `grep "git push"`). What it writes to is kept. */
const LISTERS: ReadonlySet<string> = new Set(LISTS), SHOWERS: ReadonlySet<string> = new Set([...LISTS, ...SEARCHERS, 'cat', 'head', 'tail', 'wc', 'git log', 'git show', 'git diff']);
export const ruledOn = (line: string, rule: { readonly runs: boolean }): string => {
  const left = rule.runs ? SHOWERS : LISTERS;
  return HANDS_ON.test(line) ? line : blanked(line, (words) => (left.has(calledAs(words)[0]) ? calledAs(words)[1] : []));
};
