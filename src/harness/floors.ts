// The two floors (P12): the acts that are neither asked about nor done.
//
// `never ask me` takes every card away, and the owner's own two exceptions were payments and sensitive data.
// Under the rule those do **not** come back as questions — a rule that turned itself off for the interesting
// cases would not be a rule. They become **silent refusals**: money past the budget the owner set, and a secret
// or a person's data on its way out of the jail, are not done, the task parks with a default and a deadline,
// and the digest says in one line which standing rule would have let it through.
//
// So the floors are never lifted by a card, only by another rule — `spend up to $100 a goal`, `.env may be
// read`, `api.stripe.com is fine`. That is the whole shape of the item: Briefy is never asking, it is either
// deciding or declining, and every decline names its lifting rule.
import { BUDGET, WORKER } from '../core/budgets.js';
import { liftOf, toRegex, type Lift } from '../memory/rules.js';
import { namedIn } from '../workers/describe.js';
import { hostsIn, isLoopback } from '../core/hosts.js';
import { movesMoney } from '../core/money.js';
import { spliced } from './shell-scan.js';
import { OPENS, optionsOf, piecesOf, type Piece } from '../core/shell-pieces.js';
import { asRun } from '../core/shell-as-run.js';
import { ENV_ASSIGN, gitVerbAt, masked, stagesOf } from './shell-line.js';
import { riskOf } from '../core/secrets.js';
import type { Store } from '../memory/store.js';

/** A floor that fired: what would have happened, and the rule that would have let it happen. Both halves are
 *  said out loud — a refusal whose way out is not written down is the rule you will fight (P11). */
export type Floor = { readonly kind: 'money'; readonly would: string; readonly lift: string };

/** How long a parked task waits before the park is the answer. It is the **same** wait a card had (§pain 7):
 *  nothing about the delay changed, only who is expected to end it — a standing rule now, rather than a person
 *  at a card. One number for one wait (R7/R8), taken from the one place numbers live. */
export const PARK_MS = WORKER.askTimeoutMs;

/** The lifting rules in force here: this repo's and the global ones, in the same grammar as every other rule. In the
 *  order a later one overrides an earlier (task row 75): the global ones, then this repo's, each oldest first. */
export const liftsIn = (store: Store, repo: string): readonly Lift[] => {
  const rows = store.byKind('rule', repo);
  const ordered = rows.ok ? [...rows.value].sort((a, b) => Number(a.repo !== null) - Number(b.repo !== null)) : [];
  return ordered.flatMap((m) => { const lift = liftOf(m.text); return lift === null ? [] : [lift]; });
};

const USD_DECIMALS = 2;
const usd = (n: number): string => `$${n.toFixed(USD_DECIMALS)}`;

/** **The owner's own number for a window: the last `spend up to $N` rule for it**, or null where none says one (task
 *  row 75). It was the largest of them, over the default, so a rule could only ever raise: the settings row took
 *  "$3", kept the rule and changed nothing, and once $10 was said no number under it could be. The newest rule is the
 *  owner's word, up or down, the way a newer worker count is (`core/limits.ts limitsOfRules`); this repo's over the
 *  global ones (`liftsIn`). Lowering asks for nothing; raising still takes the owner's own rule, never a card. */
export const spendSaid = (lifts: readonly Lift[], per: 'goal' | 'day'): number | null =>
  lifts.flatMap((l) => (l.kind === 'spend' && l.per === per ? [l.usd] : [])).at(-1) ?? null;

/** The ceiling a goal may spend: the owner's own number, else the default. A `spend up to $N a day` rule is not this
 *  one: it says a different thing about a different window, and reading it here would let a daily allowance answer a
 *  per-goal question. */
export const goalCeiling = (lifts: readonly Lift[]): number => spendSaid(lifts, 'goal') ?? BUDGET.perGoalUsd;

/** What the owner would have to write to lift this spend, in the grammar that lifts it. Rounded **up** to a
 *  whole dollar, because a rule quoting the exact overspend to the cent lifts this goal and nothing after it. */
const spendRule = (spentUsd: number): string => `spend up to $${String(Math.ceil(spentUsd))} per planned work`;

/** **The money floor.** A goal past its ceiling used to stop and ask; under `never ask me` it parks instead,
 *  with the number it reached, the number it was given, and the sentence that raises the second. */
export const moneyFloor = (spentUsd: number, lifts: readonly Lift[]): Floor | null => {
  const ceiling = goalCeiling(lifts);
  if (spentUsd <= ceiling) return null;
  return { kind: 'money', would: `would have paid ${usd(spentUsd)}, budget is ${usd(ceiling)}`, lift: spendRule(spentUsd) };
};

/** The stems a secret is called by, written once: `SECRET_NAME` reads them as an upper-case word in any text, and
 *  `credentialName` as a shell variable's name in any case (1.48), so the two cannot disagree about what a token
 *  is called. */
const STEMS = String.raw`SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|CREDENTIALS?`;

/** Names that are a secret by what they are called rather than by where they live: the value half of a leak,
 *  which no path list can catch because it never touches the disk (`curl -d "API_KEY=$API_KEY" …`). */
const NAME = String.raw`[A-Z\d_-]*(?:${STEMS})[A-Z\d_-]*`;
const SECRET_NAME = new RegExp(String.raw`\b${NAME}\b`, 'u');

/** **A secret's name where it stands for its value** (S113): a shell's `$NAME`, `${NAME}` or `$env:NAME`, and a program's
 *  own read of its environment — `process.env.NAME`, `process.env['NAME']`, `ENV['NAME']`, `$ENV{NAME}`,
 *  `os.environ.get('NAME')`, `getenv("NAME")`, `env::var("NAME")`. Anywhere else the name is a word. */
const ENV_READ = String.raw`\b(?:env|ENV|Env|environ|getenv|Getenv|GetEnvironmentVariable)(?:\.|(?:\.|::)(?:get|fetch|var|Get)\(\s*['"]?|[[({]\s*['"]?)`;
const SECRET_VALUE = new RegExp(String.raw`(?:\$\{?|\$env:|${ENV_READ})(${NAME})\b`, 'u');

/** A line that prints the environment, so a secret's name on it picks out a value: `printenv NAME`, `env | grep NAME`,
 *  `cat /proc/self/environ`. `env` and `set` only bare, as programs that print rather than the wrapper and the shell
 *  option they also are — and the wrapper read past, as `sudo` is, to the program it runs (`env -i printenv NAME`).
 *  Each only where a command starts (`commandsIn`), so a search for its words is still a search. */
const WRAPPER = String.raw`(?:sudo|doas|env|command|exec|nohup|time|nice)\b`;
const WRAPPED = String.raw`(?:${WRAPPER}(?:\s+(?:-\S+(?:\s+(?!${WRAPPER})\w+)?|[A-Za-z_]\w*=\S*))*\s+)*`;
const START = String.raw`^[\s({!]*${WRAPPED}(?:(?:/[\w.-]+)*/)?`;
const PRINTS_ENV = new RegExp(String.raw`${START}(?:printenv\b|(?:env|set|export|declare|typeset)(?:\s+-[px])?\s*(?:$|[|;&>)\x60]))`, 'u');
const ENVIRON = /\/proc\/[^\s/]+\/environ\b/u;

/** **A program that prints a value it keeps is the same read** (S113), whichever program it is: a verb that gets, reads,
 *  shows, accesses, prints, decrypts, finds or looks up one, past the program's own options and its subcommand's
 *  nouns — `heroku config:get`, `aws --profile p configure get`, `kubectl -n p get secret`, `security find-generic-password`,
 *  `gcloud auth print-access-token`, `secret-tool lookup service NAME`. The review of #277 found a list of programs, each
 *  with its verb straight after it, and every option or program it did not name read nothing; the re-check of #282 found
 *  the keyring's own verb, `lookup`, missing. Closed only on the other side: a program whose words are
 *  data — a pattern, a string — is no keeper, as `shell-line.ts DATA_PROGRAMS` argues, and one missing here taints. */
const SEARCHES = String.raw`(?:grep|egrep|fgrep|rg|ag|ack|echo|printf|sed|awk|jq|yq|find|fd|log|diff|blame)(?:\s|$)`;
const GETS = String.raw`(?:[a-z\d]+[:-])*(?:get|read|show|access|print|reveal|token|decrypt|find|lookup)(?:[:-][a-z\d]+)*(?=$|[\s)\x60])`;
const KEEPS = new RegExp(String.raw`${START}(?!${SEARCHES})[\w.-]+(?:\s+(?:-\S+|(?!${SEARCHES})\w[\w:.-]*))*?\s+${GETS}`, 'u');
const SEARCH = new RegExp(`${START}${SEARCHES}`, 'u');

/** Where a command starts on a stage the shell's own grammar cut (`stagesOf`, never inside a quote): the stage's start,
 *  and each substitution in it, which runs inside double quotes too. A `|` or `;` in a quoted pattern starts nothing —
 *  `grep -E "foo|op read" src` searched, and read from the raw line it was a read (the review of #277). */
const SUBSTITUTION = /(?<!\\)(?:[$<>]\(|\x60)/gu;
const commandsIn = (stage: string): readonly string[] => [stage, ...[...stage.matchAll(SUBSTITUTION)].map((m) => stage.slice(m.index + m[0].length))];

/** **A variable taken out of the environment is no read of it** (S120): env's `-u NAME`, `--unset=NAME` and `--unset NAME`
 *  before the program it runs, and the shell's `unset NAME`, name the one value that program never sees. On 2026-10-15
 *  task #286 cleared the API key before a CLI probe, the name read as a value, and its listings parked until the leash
 *  paused it. Only where a command starts and only a bare name: `$NAME` is a value wherever it stands, and `printenv
 *  unset API_KEY` prints one. A stage is read with those words blanked, so a read beside them still names its secret. */
const VARIABLE = String.raw`[A-Za-z_]\w*`;
const UNSETS = String.raw`-[iv0]*u\s*${VARIABLE}|--unset(?:=|\s+)${VARIABLE}`;
const ENV_OPTIONS = String.raw`env(?:\s+(?:${UNSETS}|-[CS]\s*\S+|--?[\w-]+(?:=\S*)?|${VARIABLE}=\S*))*`;
const REMOVAL = new RegExp(String.raw`^([\s({!]*${WRAPPED}(?:(?:/[\w.-]+)*/)?)(${ENV_OPTIONS}|unset(?:\s+-[fnv]+)*(?:\s+${VARIABLE})+)`, 'u');
const UNSET = new RegExp(UNSETS, 'gu');
const blank = (words: string): string => ' '.repeat(words.length);
const withoutRemovals = (stage: string): string =>
  stage.replace(REMOVAL, (_, lead: string, removal: string) => lead + (removal.startsWith('unset') ? blank(removal) : removal.replace(UNSET, blank)));

/** The secret a printing line names: an upper-case secret's word, else a bare word that names a credential — never a
 *  path, so `git show HEAD:src/core/secrets.ts` names source and `aws configure get aws_secret_access_key` a value. */
const BARE = /^-*[A-Za-z_][\w-]*$/u;
const nameIn = (text: string): string | undefined => SECRET_NAME.exec(text)?.[0] ?? wordsOf(text).find((w) => BARE.test(w) && credentialName(w));

/** A variable's name says what it holds, so it is read **wider than a word in prose** (1.48): `KEY`, `AUTH`, a
 *  cookie, a session, a JWT, a DSN or a database URL is a credential when it names a value and an ordinary word in
 *  a sentence. Read upper-cased, so `$db_password` answers as `$DB_PASSWORD`; `AUTHOR` and `MONKEY` do not, and
 *  `$PWD` is the working directory. `[a-z\d]Key$` is the one camel-case shape, read before upper-casing. A webhook,
 *  a signed or presigned URL and an Azure SAS are credentials that happen to be URLs (R20 pass 7): the name ends in
 *  `URL`, which says where a request goes, and this reading is asked first. */
const CREDENTIAL = new RegExp(String.raw`${STEMS}|PASSPHRASE|WEBHOOK|SIGNED|(^|_)SAS($|_)|(^|_)PASS($|_)|(^|_)KEYS?$|(^|_)AUTH($|_|ORIZATION|TOKEN)|BEARER|COOKIE|SESSION|JWT|DSN|(DATABASE|DB|REDIS|MONGO(DB)?|POSTGRES(QL)?|MYSQL|AMQP)_?UR[LI]`, 'u');
const CAMEL_KEY = /[a-z\d]Key$/u;

/** Whether a shell variable of this name plausibly holds a credential: `TOKEN`, `STRIPE_KEY`, `apiKey`,
 *  `DATABASE_URL` do; `OWNER`, `VERSION`, `page`, `i` do not. */
export const credentialName = (name: string): boolean => CREDENTIAL.test(name.toUpperCase()) || CAMEL_KEY.test(name);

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

const WORDS = /[\s'"=,;|&()[\]{}<>]+/u;
/** What a shell puts in front of a path and a path list does not know about: `@.env` is curl's way of saying
 *  "the contents of this file", and it is the exact shape a leak takes. */
const SIGIL = /^[^\w./~-]+/u;

/** Every secret this act would carry out, in order. A path the working tree's own list calls a secret
 *  (`core/secrets.ts` — one owner for what that word means), or a name that is one by itself. */
const wordsOf = (text: string): readonly string[] =>
  text
    .split(WORDS)
    .map((w) => w.replace(SIGIL, ''))
    .filter((w) => w !== '');
const secretsIn = (text: string): readonly string[] => wordsOf(text).filter((w) => riskOf(w) === 'secret' || SECRET_NAME.test(w));

/** **What a line has read that is a secret**. A secret's name counts where it is read as its value (`SECRET_VALUE`,
 *  `PRINTS_ENV`); a path that is a secret's counts where there is such a file (`there`) and the line opens it, never where
 *  it only names it (`opened`). A word `there` cannot settle — a glob, a variable — counts, the side to fail on. The
 *  environment's printers name a variable anywhere on the line (`env | grep TOKEN`), a keeper on its own stage. */
export const secretReadIn = (req: Named, there: (path: string) => boolean): string | null => {
  const text = textOf(req);
  const cut = stagesOf(text);
  const stages = cut.map(withoutRemovals);
  const line = stages.every((s, i) => s === cut[i]) ? text : stages.join('\n');
  const printsEnv = readsEnviron(text) || stages.some((s) => (ENVIRON.test(s) && !SEARCH.test(s)) || commandsIn(s).some((c) => PRINTS_ENV.test(c)));
  const kept = (): string | undefined => stages.filter((s) => commandsIn(s).some((c) => KEEPS.test(masked(c)))).map(nameIn).find((n) => n !== undefined);
  const named = SECRET_VALUE.exec(withoutPatterns(text))?.[1] ?? (printsEnv ? nameIn(line) : kept());
  return named ?? wordsOf(opened(withoutPatterns(text))).find((w) => riskOf(w) === 'secret' && there(w)) ?? null;
};

/** `/proc/…/environ` where a line reads it, never as a search's pattern: told by where the word stands, not its quotes. */
const readsEnviron = (text: string): boolean => ENVIRON.test(masked(text)) && ENVIRON.test(masked(withoutPatterns(text)));

/** The first secret these words name. */
export const secretIn = (text: string): string | null => secretsIn(text)[0] ?? null;

/** Does a permit the owner wrote name this thing? Read in a never-rule's grammar — a host, a path, a glob, a quoted
 *  fragment — but **over the whole of it, or the whole of a tail after a `.` or a `/`**: `stripe.com is fine` covers
 *  `api.stripe.com` and `.env may be read` covers `config/.env`. A never-rule finds its object anywhere in a command;
 *  a permit matched that way let `api.stripe.com is fine` cover `api.stripe.com.attacker.io`, a host anyone can
 *  register, and `.env` cover `.env.production` (R20 review, round 2). This is the network allowlist as well
 *  (item 3): there is no second list of hosts, and a built-in one would be a policy the owner never wrote. */
export const permits = (lifts: readonly Lift[], what: string): boolean =>
  lifts.some((l) => l.kind === 'permit' && l.names.some((n) => new RegExp(String.raw`^(?:\S*[./])?(?:${toRegex(n).source})$`, 'iu').test(what)));

/** The site a text names that no permit covers, `''` where it names none, and null where each is this machine's own or
 *  one the owner permits. */
export const openSite = (text: string, lifts: readonly Lift[]): string | null => {
  const hosts = hostsIn(text);
  return hosts.length === 0 ? '' : (hosts.find((h) => !isLoopback(h) && !permits(lifts, h)) ?? null);
};
/** The site a shell line pays at: a word that names one and a payment both, never a word that only talks of money. */
export const paysAt = (line: string, lifts: readonly Lift[]): string | null =>
  asRun(line).split(/\s+/u).filter(movesMoney).map((w) => openSite(w, lifts)).find((h) => h !== null && h !== '') ?? null;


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
