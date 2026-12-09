// How a shell line is read: its words, its stages, the program a stage runs and the heredoc bodies it carries.
// No policy lives here — `modes.ts` judges what a line does, `carries.ts` what a fetch in it carries off the
// machine, and both read the line through these (R6: split out of `modes.ts` at its line limit; R7: one reading).
// What is quoted, a comment, a heredoc body or inside a group is decided once, by `shell-scan.ts`.
import { CONTINUED, PIPELINES, pipelineOfOpening, STAGES, type Pipeline } from './shell-opener.js';
import { pipedFrom, pipedFromInto, scan, spliced, stagesWithBodies, type Cut, type Scanned } from './shell-scan.js';
import { SHELL_LINE } from './budgets.js';
import { argvOf, commandQuotes } from './literals.js';
import { wordText } from './shell-word.js';

/** Commands that fetch over the network. A GET is **not** outward by itself, on purpose: `curl -O
 *  https://example.com/file.tgz` is an ordinary download, and a gate that cards on every one of those is a gate
 *  the owner switches off inside a week — the same reason row 1.39 was not fixed bluntly. The name as a whole word,
 *  or as what a `$`-expansion begins with — `$CURL_BIN -d …` names curl as surely as `$CURL` does, and `\bcurl\b`
 *  read neither the fetch nor the pipe it fed a shell; not as what any word begins with, since `CURL_CA_BUNDLE=…`
 *  and `curl_easy_setopt` name none, and read as one they parked a benign export on the secret floor (R20 review of
 *  sends-body, twice). One group, so a pattern built on this one reads the alternation whole. */
export const FETCHES = /(?:\b(?:curl|wget2?)\b|\$\{?(?:curl|wget)(?![a-z\d]))/iu;

/** The command as every reader here is written against: trimmed, with runs of whitespace collapsed to one space.
 *
 *  **`OUTWARD` names its commands in two words** — `git push`, `npm publish`, `terraform apply` — and a pattern
 *  written with one space matches only one space. `git  push origin main` and `git\tpush origin main` are the
 *  same act and were not the same string, so the outward card was skipped in **every** mode, full-auto included,
 *  while `shellGrantTarget` — which normalised at its own call site — called that very command outward and
 *  granted it as one (R20 review, §25.73 row 3). The answer is not a second normalisation beside the first: it is that
 *  the normalisation lives **inside the one reading**, where no reader can hold it differently by holding it at
 *  all (R7).
 *
 *  A backslash before a newline is not a character either: the shell deletes the two, so `curl … | \⏎ bash` is
 *  `curl … | bash` — and `echo a\⏎#` is the word `a#`, not a comment, which a space in its place made one (R20 review
 *  of `be2e813`).
 *
 *  **Any other newline ends a command, as `;` does** (R20 pass 7, filed): collapsed to a space, `curl … | bash⏎
 *  ./configure` read `./configure` as the script bash was handed — allow on full-auto — and a line after a pipeline
 *  was read as one more word of its last stage. Not after what carries a command on to the next line — a pipe,
 *  `&&`/`||`, an opening `(`, a `;` already there — even with a comment between. **A comment is kept and read as
 *  code**: deleted, every `#` wrongly taken for one deleted a command (the R20 review of `c0f4999`); the newline that
 *  ends it stays a newline, as the one after a heredoc's delimiter does, and both still cut as `;` does.
 *
 *  **Inside a quote or a heredoc body, a newline is kept**, and with it the indentation after it; only the blanks
 *  between two words on a line close up. A `-c` program is a quoted line, and joined into one it lost where its
 *  comments end — `sh -c "⏎# fetch⏎curl … | sh⏎"` read as a comment to the end — and a body joined into the line was
 *  no longer a body to the next reader. So this is idempotent: read again, it reads the same (R20 review of
 *  `be2e813`, blockers 2 and 3), and `git  push` inside a quote is still `git push`. */
export const oneSpaced = (command: string): string => {
  const joined = carriedPast(command.replace(CONTINUED, '$1'));
  const scanned = scan(joined);
  const lines: Lines = { code: scanned.code, kept: new Set([...scanned.heredocs.map((h) => h.end), ...scanned.comments.map(([, to]) => to)]), commented: new Map(scanned.comments.map(([from, to]) => [to, from])) };
  return joined.replace(BLANKS, (run: string, at: number) => spacing(lines, { at, run }));
};
/** The line's code, the offsets whose newline stays one (a body's end, a comment's), and where each comment began. */
type Lines = { readonly code: string; readonly kept: ReadonlySet<number>; readonly commented: ReadonlyMap<number, number> };
/** A run of blanks, tried once per run: without the lookbehind `\s+` restarted inside every run, and a long one cost
 *  its length squared — a second on one real 30 KB command. */
const BLANKS = /(?<!\s)\s+/gu;
/** What carries a command on past the end of its line: a pipe, `&&`/`||`, a `(`, or a `;` already there. Not a `{`:
 *  `echo {⏎bash <(curl …)` is an argument and then a command. */
const CARRIES_ON = /[|&(;]/u;
/** What makes the next line part of this command: all of those but the `;`, which only saves writing a second one —
 *  a comment after a `;` is a comment on its own, read again or not. */
const CONTINUES = /[|&(]/u;

/** The line with the one comment dropped that is certain and in the way: one after a blank, on a line whose code carries
 *  on past it — `curl … | # a note⏎eval "$(cat)"` is a pipe into `eval`, and left in, the note read as the program the
 *  pipe went to (bash as the oracle, R20 review of `c0f4999`). */
const carriedPast = (text: string): string => {
  if (!text.includes('#')) return text;
  const { code, comments } = scan(text);
  const carried = comments.filter(([from, to]) => /\s/u.test(text[from - 1] ?? '') && text[to] === '\n' && CONTINUES.test(lastNonBlank(code, from)));
  return spliced(text, carried, () => '');
};

/** The last character before `at` that is not a blank — walked back from `at`, never sliced from the start: sliced,
 *  a line of 150,000 short lines cost the square of its length. */
const lastNonBlank = (code: string, at: number): string => {
  let i = at - 1;
  while (i >= 0 && /\s/u.test(code[i] ?? '')) i -= 1;
  return code[i] ?? '';
};

/** Whether the line before the newline at `at` carries on into the next: past a comment that ends there, only what
 *  continues a command does — a `;` before a comment ended the command before the comment began. */
const carriesOn = (lines: Lines, at: number): boolean => {
  const from = lines.commented.get(at);
  return from === undefined ? CARRIES_ON.test(lastNonBlank(lines.code, at)) : CONTINUES.test(lastNonBlank(lines.code, from));
};

/** What a run of blanks that reaches into a quote or a body becomes: its newlines and what follows them as written, one
 *  space between two words on a line. */
const spacingInside = (inCode: number, kept: string): string => `${inCode > 0 ? ' ' : ''}${kept.includes('\n') ? kept : ' '}`;

/** What a run of blanks becomes: nothing at either end of the line, `; ` where a newline in it ends a command, one
 *  space otherwise. */
const spacing = (lines: Lines, { at, run }: { readonly at: number; readonly run: string }): string => {
  const inCode = /^\s*/u.exec(lines.code.slice(at, at + run.length))?.[0].length ?? 0;
  if (inCode < run.length) return spacingInside(inCode, run.slice(inCode));
  if (at === 0 || at + run.length === lines.code.length) return '';
  if (!run.includes('\n') || carriesOn(lines, at)) return ' ';
  // After a delimiter or a comment the newline stays one: `EOF; next` is no delimiter line, and `# c; next` a comment
  // over the next command to whoever reads it again.
  return lines.kept.has(at) ? '\n' : '; ';
};

// ── A tool's own options, between its name and its verb (1.47) ───────────────────────────────────────────────
//
// `git push`, `npm publish`, `terraform apply`: the patterns name commands in two words, and every tool they name
// takes options of its own between the two. `gh -R o/r pr create`, `npm --prefix ./app publish`, `docker --context
// prod push`, `terraform -chdir=infra apply` were each **allow on full-auto** — the two-space `git  push` again,
// spelled with a flag. `3960d41` lifted git's options out with a pattern; this reads every tool's.
//
// **One reading, with one fact that differs by tool: which of its options take the next word** (ruled 1.47).
//  - **git's set is closed.** git refuses an option it does not know and only the few in `GIT_VALUES` take a
//    separate value, so git is read exactly: `--no-pager` never swallows the verb, `-C`'s directory is never one.
//  - **Every other tool's set is open.** cobra's flags (`gh`, `docker`, `supabase`) and npm's config run to
//    hundreds, per version and per plugin; a list of them would be a guess that fails toward **silence**, since a
//    value-taking option it missed would leave its value read as the verb and the verb unseen. So no list: an option
//    not glued to its value may take the next word or not, **and both are read** — `docker --context push` and
//    `docker --context prod push` both answer push. The only cost is a card where a value could itself be the verb.
//  - **sed's verb is an option**, and GNU sed reads options anywhere on its stage: `sed -E -i`, `sed 's/a/b/' -i f`.
//
// It is a walk over the words, **right to left, once per verb**, and not a pattern: a pattern that let options stand
// between a tool and its verb re-read the same run of options from every place a tool's name appeared in it, and a
// crafted line (`git -C git -C …`) took seconds. Here every word is looked at a fixed number of times.

/** git's own options that take the next word as their value (`--exec-path` alone prints, and takes none). */
export const GIT_VALUES: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source']);
/** The closed option sets. A tool not here has an open one. */
const CLOSED: ReadonlyMap<string, ReadonlySet<string>> = new Map([['git', GIT_VALUES]]);

/** A command named by a tool and the words of its verb: `git push`, `supabase functions deploy`. */
export type Head = { readonly tool: string; readonly verb: readonly string[] };

const WORD_CHAR = /\w/u;
const BALANCED = /"[^"]*"|'[^']*'/gu;
const SEPARATES = /[;&|]/u;

/** A word that ends a run of options: a separator outside quotes. */
const breaks = (word: string): boolean => SEPARATES.test(word.replace(BALANCED, ''));
const isOption = (word: string): boolean => word.length > 1 && word.startsWith('-') && !breaks(word);
/** The word names this tool, as `\btool` before a space did: `git`, `/usr/bin/git`, `$(git`, `"git` — and
 *  `<code>git` and `.git` too, which the plain two words have always matched and still do. */
export const isTool = (word: string, tool: string): boolean => {
  const lower = word.toLowerCase();
  return lower.endsWith(tool) && !WORD_CHAR.test(lower.slice(-tool.length - 1, -tool.length));
};
/** Where a program can start: the whole word, or after a path, a subshell or a separator. Options are read only
 *  past a tool standing there, as `3960d41`'s pattern read git's: `>git` is a redirect's target, `.git` a directory,
 *  and `<code>git -C /x push</code>`, `` `gh -R o/r pr create` `` in a note and `'npm --prefix x publish'` in a
 *  script are prose — measured, five real heredocs and scripts carded on a first cut that took a quote or a backtick
 *  for a program's start. A shell's own inline program is read as a line of its own instead (`readsAHead`). A newline is
 *  a start: `oneSpaced` keeps the one after a delimiter, and `EOF⏎git -C /repo push` read `EOF⏎git` as no program (R20
 *  review of `6e291ce`). */
const PROGRAM_START = /(?:^|[/(;&|\n])$/u;
const standsAsProgram = (word: string, tool: string): boolean => isTool(word, tool) && PROGRAM_START.test(word.slice(0, -tool.length));
/** The word starts with this verb, as `verb\b` did: `push`, `push;`, `run-script`. */
const isVerb = (word: string, verb: string): boolean => word.toLowerCase().startsWith(verb) && !WORD_CHAR.test(word.slice(verb.length, verb.length + 1));

/** How many words a value starting at each word covers: one, or up to the word that closes a quote it opens —
 *  `-c "user.name=A B"`. Paired left to right in one pass. */
const opensOrCloses = (word: string): boolean => /^[^"']*["'][^"']*$/u.test(word.replace(BALANCED, ''));

const spansOf = (words: readonly string[]): readonly number[] => {
  const spans = words.map(() => 1);
  let open = -1;
  words.forEach((word, i) => {
    if (!opensOrCloses(word)) return;
    if (open < 0) open = i;
    else [spans[open], open] = [i - open + 1, -1];
  });
  return spans;
};

/** The words after the option at `i`, as the tool's grammar reads them: is the verb reachable past it? A closed set
 *  says whether the option takes the next word; an open one tries it both ways, unless the option carries its
 *  value glued (`-chdir=infra`) or the next word is itself an option or a separator. */
type Walk = { readonly words: readonly string[]; readonly spans: readonly number[]; readonly reach: readonly boolean[]; readonly takes: ReadonlySet<string> | undefined };

/** Could the word after the option at `i` be that option's value? Never after `-chdir=infra`, and never an option or
 *  a separator itself. */
const mayTakeNext = (words: readonly string[], i: number): boolean => {
  const next = words[i + 1] ?? '';
  return !(words[i] ?? '').includes('=') && next !== '' && !isOption(next) && !breaks(next);
};

const pastOption = ({ words, spans, reach, takes }: Walk, i: number): boolean => {
  const pastValue = reach[i + 1 + (spans[i + 1] ?? 1)] === true;
  if (takes !== undefined) return takes.has(words[i] ?? '') ? pastValue : reach[i + 1] === true;
  return reach[i + 1] === true || (mayTakeNext(words, i) && pastValue);
};

/** For every word, whether the verb (a head's verb from its `at`th word on) is reachable from it past the tool's
 *  own options. */
const reachOf = (words: readonly string[], spans: readonly number[], head: Head, at = 0): readonly boolean[] => {
  const verb = head.verb[at] ?? '';
  const rest = at + 1 < head.verb.length ? reachOf(words, spans, head, at + 1) : null;
  const reach = words.map(() => false).concat(false);
  const walk: Walk = { words, spans, reach, takes: CLOSED.get(head.tool) };
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const word = words[i] ?? '';
    reach[i] = (isVerb(word, verb) && (rest === null || rest[i + 1] === true)) || (isOption(word) && pastOption(walk, i));
  }
  return reach;
};

/** **Does the line run one of these heads**, whatever the tool's own options between its name and its verb? */
const namesAHead = (one: string, heads: readonly Head[]): boolean => {
  const lower = one.toLowerCase();
  const named = heads.filter((head) => lower.includes(head.tool));
  if (named.length === 0) return false;
  const words = one.split(' ');
  const spans = spansOf(words);
  return named.some((head) => {
    const reach = reachOf(words, spans, head);
    const [first = ''] = head.verb;
    const adjacent = (i: number): boolean => isVerb(words[i + 1] ?? '', first) && (head.verb.length === 1 || reach[i + 1] === true);
    return words.some((word, i) => (isTool(word, head.tool) && adjacent(i)) || (standsAsProgram(word, head.tool) && reach[i + 1] === true));
  });
};

/** **The heads a line runs, and those its shells run**: `bash -c "git -C . push"` hands a shell a line of its own, and
 *  that line is read as one — however deep the quotes go, once per level (R20 pass 7's reading, 1.47's heads). */
export const readsAHead = (one: string, heads: readonly Head[], nested = 0): boolean =>
  nested > SHELL_LINE.nesting ||
  namesAHead(one, heads) ||
  bodiesRun(one).some((body) => readsAHead(oneSpaced(body), heads, nested + 1)) ||
  stagesOf(one).some((stage) => {
    const program = inlineProgramOf(stage);
    return program !== null && readsAHead(oneSpaced(program), heads, nested + 1);
  });

/** Where git's verb is among a segment's words, past git's own options; `words.length` when it has none. */
export const gitVerbAt = (words: readonly string[]): number => {
  const spans = spansOf(words);
  let at = 1;
  while (at < words.length && isOption(words[at] ?? '')) at += GIT_VALUES.has(words[at] ?? '') ? 1 + (spans[at + 1] ?? 1) : 1;
  return Math.min(at, words.length);
};

/** **A git read that acts** (security pass 2026-09-25, measured on git 2.50): `grep -O<cmd>` hands <cmd> to the shell,
 *  tty or not — so do `-iO<cmd>` in a bundle and `--op=<cmd>`, git taking any unambiguous prefix of
 *  `--open-files-in-pager` — and `--output[=]<file>` writes, on log, show, diff, diff-tree, blame, shortlog and
 *  rev-list. Read with the word's quotes gone, since `'-O<cmd>'` is the same flag to git. One reading for the front's
 *  git tool and a worker's shell (`tools/git.ts`, `modes.ts`); the tool carries the pager past a write (`grepPager`). */
const unquoted = (word: string): string => word.replace(/['"\\]/gu, '');
/** A long flag as git's option parser takes it: the whole name, or any prefix of it down to `shortest`. */
export const spells = (word: string, flag: string, shortest: string): boolean => {
  const name = word.split('=')[0] ?? '';
  return name.length >= shortest.length && flag.startsWith(name);
};
/** `grep`'s pager flag, which runs its value: `-O<cmd>`, in a bundle, or `--open-files-in-pager` spelled short. */
export const grepPager = (word: string): boolean => {
  const bare = unquoted(word);
  return /^-[a-zA-Z]*O/u.test(bare) || spells(bare, '--open-files-in-pager', '--op');
};
export const gitReadActs = (verb: string, word: string): boolean => unquoted(word).split('=')[0] === '--output' || (verb === 'grep' && grepPager(word));

/** sed writing in place: `-i`, BSD's `-I`, `--in-place`, or an `i` in a run of short flags (`-Ei`). */
export const inPlace = (word: string): boolean => /^-(?:[a-z]*i|-in-place)/iu.test(word);

/** **A sed that writes in place, wherever on its stage it was told to.** `\bsed -i\b` read the flag only beside the
 *  name, so `sed -E -i s/a/b/ f` in a review task was allow. One pass from the right, as the heads are read. */
export const sedWritesInPlace = (one: string): boolean => {
  const words = one.split(' ');
  const ahead = words.map(() => false).concat(false);
  for (let i = words.length - 1; i >= 0; i -= 1) ahead[i] = inPlace(words[i] ?? '') || (!breaks(words[i] ?? '') && ahead[i + 1] === true);
  return words.some((word, i) => isTool(word, 'sed') && ahead[i + 1] === true);
};

export const ENV_ASSIGN = /^[A-Za-z_]\w*=\S*$/u;

/** A segment's words with env assignments dropped — they carry no verb. */
export const wordsOf = (segment: string): readonly string[] => segment.trim().split(/\s+/u).filter((t) => t !== '' && !ENV_ASSIGN.test(t));

export const headOf = (words: readonly string[]): string => words[0]?.toLowerCase().split('/').at(-1) ?? '';

/** What runs a program it is handed rather than one written on the line. `inline` is the flag that writes the
 *  program on the line instead: with it the fetched bytes are **data** to a program anyone can read — `curl -s … |
 *  python3 -c 'import json, sys; …'` is a worker reading an API, and a card on it is 1.39's failure again. `stdin`
 *  is a shell's `-s`, which says the words after it are arguments and the program is still stdin — the exact
 *  shape of a published installer, `curl -fsSL https://deno.land/install.sh | sh -s v2.1.4`. */
type Runner = { readonly inline: RegExp | null; readonly stdin: RegExp | null };
const SHELL: Runner = { inline: /^-[a-z]*c/iu, stdin: /^-[a-z]*s/iu };
const PYTHON: Runner = { inline: /^-[a-z]*[cm]/iu, stdin: null };
const EVALS: Runner = { inline: /^-[a-z]*e/iu, stdin: null };
const PHP: Runner = { inline: /^-[a-z]*r/iu, stdin: null };
const SOURCES: Runner = { inline: null, stdin: null };
/** A runner whose program follows a verb of its own: `deno run -` reads it from stdin, `deno run main.ts` from disk. */
export const BY_VERB: Runner = { inline: null, stdin: null };
const RUNNERS: ReadonlyMap<string, Runner> = new Map<string, Runner>([
  ['sh', SHELL], ['bash', SHELL], ['zsh', SHELL], ['dash', SHELL], ['ksh', SHELL],
  ['python', PYTHON], ['python3', PYTHON], ['node', { inline: /^(-[a-z]*[ep]|--(eval|print))/iu, stdin: null }],
  ['perl', EVALS], ['ruby', EVALS], ['php', PHP],
  ['eval', SOURCES], ['source', SOURCES], ['.', SOURCES], ['deno', BY_VERB], ['bun', BY_VERB],
]);
/** What only wraps a program, peeled off to find the program when no runner is named: `$(sudo cat x)` runs `cat`. */
const WRAPPERS: ReadonlySet<string> = new Set(['sudo', 'doas', 'env', 'exec', 'command', 'nohup', 'nice', 'time']);
/** Programs whose words are only ever data to them — a pattern, a file, a string — never a program to start:
 *  `curl … | grep -c bash` searches for a word. **Closed on purpose, and argued into only**: a program missing here
 *  costs a card, never a run, which is the side `WRAPPERS` was on the wrong side of (R20 pass 7). */
const DATA_PROGRAMS: ReadonlySet<string> = new Set([
  'grep', 'egrep', 'fgrep', 'rg', 'jq', 'yq', 'head', 'tail', 'cut', 'sort', 'uniq', 'wc', 'tr', 'tee', 'cat', 'less',
  'awk', 'sed', 'echo', 'printf', 'column', 'base64', 'shasum', 'sha256sum', 'md5sum', 'xmllint', 'od', 'xxd',
]);
/** The builtins that run their words only where the program goes — `jq .` and `grep -r x .` hand `.` over as data. */
const BUILTIN_RUNNERS: ReadonlySet<string> = new Set(['eval', 'source', '.']);
/** A word that says how a program runs rather than what it runs: an option — a shell's `+x` and `+O extglob` as surely
 *  as its `-x`, and read only as `-` they hid the program `-c` ran and the script run after them (R20 review of
 *  `4fcaf2f`) — or stdin from somewhere. */
const HOW = /^([-+]|<+$)/u;
export const STAGE_START = /[;&|(\x60\n]/u;

/** A word as the program it names: `/usr/bin/bash`, `'bash'`, `"bash"` and a group's `(bash)` all start `bash` — a
 *  glued parenthesis hid the runner a fetch was piped into (R20 pass 8, blocker 7). Its closing run is matched from
 *  its first mark, as `modes.ts fileName`'s is (row 41). */
const programName = (word: string): string => headOf([word.replace(/^["'({]+/u, '').replace(/(?<!["')}])["')}]+$/u, '')]);

/** **Where a stage's program is: what actually runs, not what stands in front of it** (R20 pass 7). A runner named
 *  anywhere in a stage whose own program is neither a runner nor a data program is what runs: `timeout 60 bash`,
 *  `stdbuf -o0 bash`, `busybox sh`, `xargs -0 bash -c`, `sudo -u bob bash`. 1.44 peeled a closed list of wrappers
 *  instead, and every wrapper it did not know — they keep arriving — hid the runner behind it: the reading failed
 *  **open**, and a piped installer ran on full-auto with an "always" offered. Asked this way, what fails is a card
 *  on a program nobody listed, which is the side to be wrong on. With no runner named, a wrapper is still peeled to
 *  find the program (`$(sudo cat x)` prints what `cat` prints). One pass forward, however many wrappers. */
const programAt = (words: readonly string[]): number => {
  const opens = words.findIndex((word) => !OPENING_WORDS.has(programName(word)));
  return opens <= 0 ? programPast(words) : opens + programPast(words.slice(opens));
};
/** What only opens a group or a condition before a command: `{ . ./i.sh; }`, `( . ./i.sh )`, `then source i.sh` —
 *  where a `.` was never found, since a builtin is left out of the search for a runner (R20 review of `8f4cf85`). */
const OPENING_WORDS: ReadonlySet<string> = new Set(['', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'time']);

const programPast = (words: readonly string[]): number => {
  const head = programName(words[0] ?? '');
  if (RUNNERS.has(head) || DATA_PROGRAMS.has(head)) return 0;
  const runner = words.findIndex((w) => RUNNERS.has(programName(w)) && !BUILTIN_RUNNERS.has(programName(w)));
  if (runner >= 0) return runner;
  let at = 0;
  while (at < words.length && WRAPPERS.has(programName(words[at] ?? ''))) {
    at += 1;
    while (words[at]?.startsWith('-') === true) at += 1;
  }
  return at;
};

/** A program word the line cannot read — a substitution or an expansion standing where the program goes: `$(which
 *  curl) …`, `` `which curl` … ``, `"$BIN" …`. What runs is whatever it expands to, and no reading of the line can
 *  name it (R20 review of sends-body). */
export const UNREAD_PROGRAM = /^["']?[$\x60]/u;

/** A stage's words from the program it actually runs. */
export const unwrapped = (words: readonly string[]): readonly string[] => words.slice(programAt(words));

/** The runner a stage starts, if it starts one. */
export const runnerOf = (stage: string): Runner | undefined => RUNNERS.get(programName(unwrapped(wordsOf(stage))[0] ?? ''));

/** The how-words straight after the program, up to the first word that is not one — a shell option's value is one:
 *  `bash -o pipefail i.sh` runs `i.sh`, and read as running `pipefail` the download it ran went unmatched (R20 review of
 *  `8f4cf85`). */
export const howOf = (words: readonly string[]): readonly string[] => {
  const rest = words.slice(1);
  const what = rest.findIndex((w, i) => !HOW.test(w) && !TAKES_A_VALUE.test(rest[i - 1] ?? ''));
  return what < 0 ? rest : rest.slice(0, what);
};
const TAKES_A_VALUE = /^(?:[-+][oO]|--rcfile|--init-file)$/u;

/** Which heredoc bodies to drop. `data`: every body its opening line does not run — `cat > README.md <<'EOF'`
 *  writing an install line into a README is a worker documenting, not installing; two of the seven real commands
 *  the first cut of 1.44 carded were exactly that (§25.83). `literal`: only the bodies behind a quoted delimiter,
 *  which the shell never expands, so a `$(…)` in one is text (1.48). `bash <<'EOF'` keeps its body either way,
 *  because there the body runs. */
type Bodies = 'data' | 'literal';

type Heredoc = Scanned['heredocs'][number];

const runsItsBody = (command: string, h: Heredoc): boolean => pipelineOfOpening(command, h).stages.some((stage) => runnerOf(stage) !== undefined);

/** The line with those bodies gone — and their openers with them, all but the `<<`: an opener left whole opened a body
 *  again on the next reading, over the lines under it, as far as the next line that happened to hold its tag. */
export const withoutBodies = (command: string, which: Bodies): string => {
  const dropped = scan(command).heredocs.filter((h) => !((which === 'literal' && h.quote === '') || runsItsBody(command, h)));
  return spliced(command, dropped.flatMap((h) => [[h.at + OPENS.length, h.rest], [h.body, h.end]] as const), () => '');
};
const OPENS = '<<';

/** **The programs a shell is handed on a heredoc**, each a line of its own — a shell's, not `python3 - <<'PY'`'s, whose
 *  body is Python, and read as a shell line it carded ten real commands on the corpus: `bash -s <<'EOF'⏎curl -o i.sh …⏎sh
 *  i.sh⏎EOF` runs its body, and read as one joined word of the opener it went quiet (R20 review of `be2e813`). */
/** **Every body read as a line of its own**, where it is a shell's or nobody's program — only `python3 - <<'PY'` and its
 *  kind hand theirs to another language. Four reviews found a body taken for data that bash then ran: inside a group
 *  piped on (`(cat <<'EOF'…) | bash`), a keyword group (`if …; then cat <<'EOF'…; fi | bash`), a function, a `$(cat
 *  <<'EOF'…)` handed to `-c`, a file it was written to and then run. Guessing where a body's text goes stopped here:
 *  whatever it goes to, a body that holds a fetch run is a line that holds one. The cost is a card on a README heredoc
 *  that quotes an installer, which 1.44 had taken away (§25.83). */
export const bodiesRead = (command: string): readonly string[] => bodiesWhere(command, shellsBody);

const isShell = (runner: Runner | undefined): boolean => runner === SHELL || runner === SOURCES;
/** **A body is another language's in two shapes, and a shell's line in every other**: that language's runner opens it
 *  (`python3 - <<'PY'`), or bare `cat`s hand it straight on to one (`cat <<'EOF' | node`) — a runner that reads it as its
 *  program, not one handed `-c` or a script, to which the body is data. The readings before this named what makes a body
 *  a shell's instead, and each missed one bash then ran: a shell elsewhere on the line (R20 review of `4fcaf2f`), a `tee`
 *  copying it (of `4c307bc`), then `cat > s.sh <<'EOF' | node`, `command tee`, `env tee` and `dd of=` (of `7bb0666`).
 *  Named this way round, a shape it misses costs a card. */
const shellsBody = ({ stages, opener, sure }: Pipeline): boolean => {
  const at = stages.findIndex((stage, i) => i >= opener && !BARE_CAT.test(stage));
  return !sure || at < 0 || !takesItsProgram(stages[at] ?? '');
};
const BARE_CAT = /^\s*cat\s*$/u;
/** Another language's runner reading its program from stdin: no inline flag, and no script named after its options. */
const takesItsProgram = (stage: string): boolean => {
  const runner = runnerOf(stage);
  if (runner === undefined || isShell(runner)) return false;
  const words = unwrapped(wordsOf(stage));
  const how = howOf(words);
  const operand = words[how.length + 1] ?? '';
  return !how.some((w) => runner.inline?.test(w) === true) && (operand === '' || operand.startsWith('<') || how.includes('-'));
};

/** **The programs in another language on the line** — a body handed to one, and the text after `python3 -c`, `node -e`,
 *  `perl -e` — as the shell lines they may hand a shell: `execSync('curl … | sh')` and `os.system("…")` run their string
 *  as one (R20 review of `4fcaf2f`). Only a program that names a way to run a shell is read, and only its quoted text,
 *  never its code: a Python comment quoting an installer is Python, and on the corpus seven scripts that wrote docs and
 *  tests quoting one named no such way. Read two ways, each a line of its own: every line's quoted pieces, paired
 *  afresh on each line so no apostrophe in a comment pairs the rest wrongly, and its string literals as words, those
 *  only a comma apart as one command's — `subprocess.run(["sh", "i.sh"])` runs `sh i.sh`. What such a program does in
 *  its own language — a fetch it `exec`s itself — is its own, and no shell line's. */
export const foreignShellLines = (command: string, stages: readonly string[]): readonly string[] =>
  [...foreignBodies(command), ...stages.flatMap((stage) => foreignInline(stage))].filter(runsAShell).flatMap(({ program }) => [quotedPieces(program), argvOf(program), commandQuotes(program).join('\n')]);

/** A program in another language, and whether a backtick in it runs a shell — Perl's, Ruby's and PHP's does. */
type Foreign = { readonly program: string; readonly backticks: boolean };
const BACKTICKS_RUN: ReadonlySet<Runner> = new Set([EVALS, PHP]);
const foreignBodies = (command: string): readonly Foreign[] =>
  scan(command).heredocs.flatMap((h) => {
    const pipeline = pipelineOfOpening(command, h);
    return shellsBody(pipeline) ? [] : [{ program: command.slice(h.body + 1, h.close), backticks: pipeline.stages.some((stage) => BACKTICKS_RUN.has(runnerOf(stage) ?? SHELL)) }];
  });
const FOREIGN_RUNNER = /python|node|perl|ruby|php/iu;
const foreignInline = (stage: string): readonly Foreign[] => {
  const program = FOREIGN_RUNNER.test(stage) ? inlineOf(stage, anotherLanguage) : null;
  return program === null ? [] : [{ program, backticks: /\b(?:perl|ruby|php)\b/u.test(stage) }];
};
/** The calls a program in another language runs a shell through: `system`, `popen`, `exec…`, `spawn…`, `subprocess`,
 *  `child_process`, `shell_exec`, `passthru`, `proc_open`, `Open3`, `getoutput`, `Command`, `execa`, `shelljs`. */
/** Bounded by letters and digits, not `\b`: `_` is a word character, and `create_subprocess_shell` and `posix_spawn` named
 *  no call (R20 review of `6e291ce`). */
const SHELL_CALLS = /(?<![A-Za-z\d])(?:system|popen|exec\w*|spawn\w*|subprocess|child_process|shell_exec|passthru|proc_open|Open3|getoutput|Command|execa|shelljs)(?![A-Za-z\d])/u;
const runsAShell = ({ program, backticks }: Foreign): boolean => SHELL_CALLS.test(program) || (backticks && (program.includes('`') || commandQuotes(program).length > 0));
/** Each line's pieces inside a quote: every second piece, counted from the line's own start. */
const quotedPieces = (program: string): string => program.split('\n').flatMap((line) => line.split(/["'`]/u).filter((_, i) => i % QUOTES_PAIR === 1)).join('\n');
const QUOTES_PAIR = 2;

const bodiesWhere = (command: string, keep: (pipeline: Pipeline) => boolean): readonly string[] =>
  scan(command).heredocs.filter((h) => keep(pipelineOfOpening(command, h))).map((h) => command.slice(h.body + 1, h.close));

/** A line with its heredoc bodies blanked: what a stage says in code, not in the text it hands a program. */
export const bodiless = (text: string): string => (text.includes(OPENS) ? spliced(text, scan(text).heredocs.map((h) => [h.body, h.end] as const), (from, to) => ' '.repeat(to - from)) : text);

export const bodiesRun = (command: string): readonly string[] => bodiesWhere(command, ({ stages }) => stages.some((stage) => isShell(runnerOf(stage))));

/** The line with every quoted span, comment and body blanked and its length kept, so an offset found in it is the same
 *  offset in the line. */
/** The command with every quoted string blanked to its length: what the shell's own grammar sees. A `>` inside
 *  quotes is a character — `echo "$b -> $u"` redirects nothing (tasks 2026-09-17 row 7). */
export const masked = (text: string): string => scan(text).code;

/** The command as pipeline segments, subshells opened into segments of their own; a newline separates too. */
export const segmentsOf = (command: string): readonly string[] => command.replaceAll('$(', ';').replaceAll('`', ';').replaceAll(')', ' ').split(/[;&|\n\r]+/u);

/** **A redirect that writes a file**, outside quotes: `>`, `>>`, `>|`, `&>`, a descriptor's `2>` — glued to its file or
 *  not, and never into `/dev/null` or another descriptor (`2>&1`). `MUTATING`'s `>{1,2}\s` read only the spaced
 *  spelling, so `echo x >notes.md` in a review task wrote a file unasked (pass7-modes). That older reading still
 *  stands beside this one, so nothing it called an edit — a spaced `> /dev/null`, a `> ` inside quotes — reads as
 *  none: 48,231 cells of 67,138 real commands would loosen, and that is the owner's call, not a filed row's.
 *
 *  A descriptor's digits are not read (row 41): the `>` after them is where the write is, and it holds after a digit
 *  as after anything else but `<` or `>`. Read, they were tried from every digit of a run, the square of the run. */
const WRITES_A_FILE = /(?<![<>])(?:&>>?|>>?\|?)[ \t]*(?!\/dev\/(?:null|stdout|stderr|tty)(?![\w./-]))[^\s&|;<>]/u;
export const writesAFile = (one: string): boolean => WRITES_A_FILE.test(masked(one));

/** The line cut at every separator outside quotes, comments and bodies, **the quoted text kept** — 1.44 emptied the
 *  quotes and then cut, so the fetch in `echo "$(curl …)" | bash` was gone before any stage was asked whether it
 *  fetched (R20 pass 7) — and between each two stages, the cut: a pipe or not, and how deep in groups it stands. */
const cutsOf = (one: string): { readonly stages: readonly string[]; readonly cuts: readonly Cut[] } => {
  const { code, depth } = scan(one);
  const found = [...code.matchAll(CUTS)];
  const ends = [...found.map((m) => [m.index, m.index + m[0].length] as const), [one.length, one.length] as const];
  const stages = stagesWithBodies(one, ends.map((_, i) => ends[i - 1]?.[1] ?? 0), ends.map(([end]) => end));
  return { stages, cuts: found.map((m) => ({ pipe: STAGES_ONLY.test(m[0]), depth: depth.get(m.index) ?? 0 })) };
};
const CUTS = new RegExp(`${PIPELINES.source}|${STAGES.source}|\\n`, 'gu');
const STAGES_ONLY = new RegExp(`^(?:${STAGES.source})$`, 'u');

/** The stages of a command as it was written, cut where the shell cuts — never inside a quoted string. */
export const stagesOf = (one: string): readonly string[] => cutsOf(one).stages;

/** **Is a stage that `from` names piped into one that `into` names**, through any stages between and any groups
 *  around them: `{ curl …; } | bash`, `curl … | (bash)`, `curl … | { cat; bash; }` — and never across a `;` at the
 *  pipe's own depth, so `curl -o f …; echo | bash` is a download and then an echo. */
export const pipesInto = (one: string, from: (stage: string) => boolean, into: (stage: string) => boolean): boolean => {
  const { stages, cuts } = cutsOf(one);
  return pipedFromInto(cuts, stages.map(from), stages.map(into));
};

/** **Is a fetch's output piped into a stage that runs it**: a stage whose code fetches — not a body it hands on, since
 *  `cat <<'EOF' | bash⏎curl … | jq⏎EOF` pipes text — or one that runs what holds a fetch, its own body or one handed down
 *  the pipe to it: `bash <<'EOF' | bash⏎curl …⏎EOF` and `cat <<'EOF' | bash | bash` pipe what the fetch sent (R20 review
 *  of `6e291ce`). `runs` says which stages run what they are handed. */
export const pipesFetchInto = (one: string, runs: (stage: string) => boolean): boolean => {
  const { stages, cuts } = cutsOf(one);
  const into = stages.map(runs);
  return pipedFromInto(cuts, sendsFetched(stages, cuts, into), into);
};
/** **Each stage whose output is what a fetch sent**, as `pipesFetchInto` reads it — for a reader that follows the output
 *  into a file: `bash <<'EOF' > i.sh⏎curl …⏎EOF⏎bash i.sh` saves a download and runs it (R20 review of `4c307bc`). */
export const fetchingStages = (one: string, runs: (stage: string) => boolean): readonly boolean[] => {
  const { stages, cuts } = cutsOf(one);
  return sendsFetched(stages, cuts, stages.map(runs));
};
const sendsFetched = (stages: readonly string[], cuts: readonly Cut[], runs: readonly boolean[]): readonly boolean[] => {
  const handed = pipedFrom(cuts, stages.map((stage) => FETCHES.test(stage)));
  return stages.map((stage, i) => FETCHES.test(bodiless(stage)) || (runs[i] === true && handed[i] === true));
};

/** **The program a shell is handed on the line**, as the text it runs — `bash -lc 'curl … | bash'` hands it
 *  `curl … | bash` — or null. Cutting the outer line never looks inside the quotes, so a pipe written there was
 *  invisible, and allowed on every dial (R20 pass 7); the text is a line of its own and is read as one. Only a
 *  shell's `-c` and `eval`: `python3 -c '…'` runs Python, whose text is not a shell line. Found by offset in the
 *  blanked stage, so a stage with a thousand quoted spans is still read once. */
export const inlineProgramOf = (stage: string): string | null => inlineOf(stage, aShell);

/** Which runner's inline program a reading takes: a shell's `-c` and `eval`, or another language's `-c`/`-e`/`-r`. */
type Takes = (name: string, how: readonly string[]) => boolean;
const aShell: Takes = (name, how) => (name === 'eval' ? how.length === 0 : RUNNERS.get(name) === SHELL && how.some((w) => SHELL.inline?.test(w) === true));
const anotherLanguage: Takes = (name, how) => {
  const runner = RUNNERS.get(name);
  return runner !== undefined && !isShell(runner) && how.some((w) => runner.inline?.test(w) === true);
};

/** The inline program a stage's runner is handed, where `takes` says that runner's is one to read. */
const inlineOf = (stage: string, takes: Takes): string | null => {
  // Only an inline flag or `eval` hands one on: a stage with neither is not scanned for it.
  if (!stage.includes('-') && !stage.includes('eval')) return null;
  const spans = [...masked(stage).matchAll(/\S+/gu)].filter((m) => !ENV_ASSIGN.test(m[0]));
  const words = spans.map((m) => m[0]);
  const at = programAt(words);
  const how = howOf(words.slice(at));
  const operand = spans[at + how.length + 1];
  if (!takes(programName(words[at] ?? ''), how) || operand === undefined) return null;
  return wordText(stage, operand.index, operand.index + operand[0].length);
};

/** **A line the scan could not read whole, naming what the scan exists to catch** — a quote or a backtick never closed,
 *  an opener with no delimiter, a group left open, with a fetch, a program that runs what it is handed, or one of
 *  `named` (the caller's outward words) anywhere in it. Every hole this grammar had was a guess past something like
 *  that, so such a line is read as the worst it could be (delete-79's envelope). The cost is a card on a malformed
 *  line, most of which the shell refuses anyway. A stray closer — `case`'s `a)` — is not unsure. */
export const unreadWith = (command: string, named: RegExp): boolean => scan(command).unsure && (FETCHES.test(command) || RUNNER_WORD.test(command) || named.test(command));
const RUNNER_WORD = new RegExp(`(?:^|[^\\w.-])(?:${[...RUNNERS.keys()].filter((name) => name !== '.').join('|')})(?![\\w-])`, 'u');
