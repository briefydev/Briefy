// How a shell line is read: its words, its stages, the program a stage runs and the heredoc bodies it carries.
// No policy lives here (R7: one reading).
// What is quoted, a comment, a heredoc body or inside a group is decided once, by `shell-scan.ts`.
import { CONTINUED, PIPELINES, pipelineOfOpening, STAGES, type Pipeline } from './shell-opener.js';
import { grouped, scan, spliced, stagesWithBodies } from './shell-scan.js';
import { wordText } from './shell-word.js';

/** The command as every reader here is written against: trimmed, with runs of whitespace collapsed to one space.
 *
 *  A newline that ends a command becomes `; `, as `sh` reads it. */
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

/** git's own options that take the next word as their value (`--exec-path` alone prints, and takes none). */
export const GIT_VALUES: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source']);

const BALANCED = /"[^"]*"|'[^']*'/gu;
const SEPARATES = /[;&|]/u;

/** A word that ends a run of options: a separator outside quotes. */
const breaks = (word: string): boolean => SEPARATES.test(word.replace(BALANCED, ''));
const isOption = (word: string): boolean => word.length > 1 && word.startsWith('-') && !breaks(word);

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

export const ENV_ASSIGN = /^[A-Za-z_]\w*=\S*$/u;

/** A segment's words with env assignments dropped — they carry no verb. */
export const wordsOf = (segment: string): readonly string[] => segment.trim().split(/\s+/u).filter((t) => t !== '' && !ENV_ASSIGN.test(t));

/** A line's words where any may name a path: split where a shell or a flag's `=` splits them, each without a leading
 *  sigil — `@.env` is curl's way of saying "the contents of this file", the exact shape a leak takes. */
export const pathWordsOf = (text: string): readonly string[] =>
  text
    .split(/[\s'"=,;|&()[\]{}<>]+/u)
    .map((w) => w.replace(/^[^\w./~-]+/u, ''))
    .filter((w) => w !== '');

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
const BY_VERB: Runner = { inline: null, stdin: null };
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
const howOf = (words: readonly string[]): readonly string[] => {
  const rest = words.slice(1);
  const what = rest.findIndex((w, i) => !HOW.test(w) && !TAKES_A_VALUE.test(rest[i - 1] ?? ''));
  return what < 0 ? rest : rest.slice(0, what);
};
const TAKES_A_VALUE = /^(?:[-+][oO]|--rcfile|--init-file)$/u;

const OPENS = '<<';

const isShell = (runner: Runner | undefined): boolean => runner === SHELL || runner === SOURCES;

/** The calls a program in another language runs a shell through: `system`, `popen`, `exec…`, `spawn…`, `subprocess`,
 *  `child_process`, `shell_exec`, `passthru`, `proc_open`, `Open3`, `getoutput`, `Command`, `execa`, `shelljs`. */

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

/** The file a command's own output goes to, its quotes taken off; '' where it goes to none. Its errors' file (`2>`) is
 *  not one. */
export const writtenBy = (one: string): string => {
  const code = masked(one);
  const at = WRITES_A_FILE.exec(code);
  if (at === null || code[at.index - 1] === '2') return '';
  const from = at.index + at[0].length - 1;
  return one.slice(from, from + code.slice(from).search(/[\s&|;<>]|$/u)).replaceAll(/^["']|["']$/gu, '');
};

/** The stages of a command as it was written, cut where the shell cuts (never inside a quoted string, a comment or a
 *  body), **the quoted text kept**: emptied first, the fetch in `echo "$(curl …)" | bash` was gone (R20 pass 7). */
export const stagesOf = (one: string): readonly string[] => cutWhere(one, scan(one).code);
/** …cut only outside its groups: `t=$(a; b) && c` is two stages, the first with its substitution whole. */
export const outerStagesOf = (one: string): readonly string[] => cutWhere(one, grouped(one));
/** A stage's words, their quotes read: a substitution or a group is part of the word it stands in, a comment none. */
export const outerWordsOf = (stage: string): readonly string[] =>
  [...grouped(stage).matchAll(/[^\s;&|]+/gu)].map((m) => wordText(stage, m.index, m.index + m[0].length));
/** Whether a line runs a command inside a word — `$(…)`, backticks, `<(…)` — read as code, so a quoted one is text. */
export const runsWithin = (one: string): boolean => /[$<>]\(|\x60/u.test(scan(one).code);
const cutWhere = (one: string, code: string): readonly string[] => {
  const found = [...code.matchAll(CUTS)];
  const ends = [...found.map((m) => [m.index, m.index + m[0].length] as const), [one.length, one.length] as const];
  return stagesWithBodies(one, ends.map((_, i) => ends[i - 1]?.[1] ?? 0), ends.map(([end]) => end));
};
const CUTS = new RegExp(`${PIPELINES.source}|${STAGES.source}|\\n`, 'gu');

/** **The program a shell is handed on the line**, as the text it runs — `bash -lc 'curl … | bash'` hands it
 *  `curl … | bash` — or null. Cutting the outer line never looks inside the quotes, so a pipe written there was
 *  invisible, and allowed on every dial (R20 pass 7); the text is a line of its own and is read as one. Only a
 *  shell's `-c` and `eval`: `python3 -c '…'` runs Python, whose text is not a shell line. Found by offset in the
 *  blanked stage, so a stage with a thousand quoted spans is still read once. */
export const inlineProgramOf = (stage: string): string | null => inlineOf(stage, aShell);

/** Which runner's inline program a reading takes: a shell's `-c` and `eval`, or another language's `-c`/`-e`/`-r`. */
type Takes = (name: string, how: readonly string[]) => boolean;
const aShell: Takes = (name, how) => (name === 'eval' ? how.length === 0 : RUNNERS.get(name) === SHELL && how.some((w) => SHELL.inline?.test(w) === true));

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
