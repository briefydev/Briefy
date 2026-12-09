// **A line as it runs**: what every reading of an act's kind reads — where it reaches, what it pays, what it sends — in
// place of the line as it was typed. Two things differ between the two, and both made the guard read an act wrongly.
//
// **A message is words, not an act** (task 8 of the 2026-11-15 bench, Briefy with an agent worker). A local `git commit`
// whose message said "gh pr checkout" was parked twice, about 418k tokens over four turns: first as money ("would have
// paid at a site briefy cannot name", `checkout` in the message), then, reworded, as outward ("this leaves the machine",
// `gh PR` in the message). The outward reading (`modes.ts outwardShell`) reads a tool and its verb as two words anywhere
// on the line — on purpose, so `watch "git push"` and `git rebase -x "git push"` are still read — and a message held
// both words. Nothing a commit stores is ever run or sent by that command, so that text is taken out. **Closed, by
// program and argument**: git's message on the verbs that store one, and `gh`'s title, body and notes. Only where it is
// literal — single-quoted, a quoted heredoc's body, or text with no `$` or backtick — since `-m "$(git push)"` runs its
// substitution, and `-m "$API_KEY"` puts a secret's value in what is kept. The one substitution read as literal is the
// common `"$(cat <<'EOF' … EOF)"`, which prints its body as written.
//
// **A word is what the shell hands its program** (PR #229 follow-up, 2026-11-16): `git commit -m x && "git" push` was
// allowed on full-auto, because every reading compared the word as typed. A plain word is handed on unquoted
// (`shell-pieces.ts plainSpelling`), which the shell reads the same.
//
// A shell's `-c` program and a body a shell runs are read the same way, each as a line of its own: the Codex CLI hands
// every command as `zsh -c '…'`.
//
// **What a line keeps is read off the same reading** (`keptBy`): a co-author trailer is no word inside a message but what
// the commit adds to the history, so the rule on it reads the messages this takes out (task rows 93 and 97; refused
// again after PR #244 first took the message away from every rule, 2026-11-16).
import { SHELL_LINE } from './budgets.js';
import { commandsOf, nameOf, OPENS, optionsOf, plainSpelling, type Command, type Piece } from './shell-pieces.js';
import { scan, spliced, type Scanned } from './shell-scan.js';
import { bodiesRun, ENV_ASSIGN, gitVerbAt, inlineProgramOf } from './shell-line.js';
import { wordText } from './shell-word.js';

/** Where a program keeps a message: the verbs that store one, the flags whose next word is it, the flags that carry it
 *  glued, and the flags that read it from a file, which is the message only when that file is stdin (`-F -`). */
type Keeps = { readonly verbs: ReadonlySet<string>; readonly next: RegExp; readonly glued: RegExp; readonly file: RegExp; readonly fileGlued: RegExp };
const KEEPS: ReadonlyMap<string, Keeps> = new Map([
  ['git', { verbs: new Set(['commit', 'tag', 'merge', 'notes', 'stash', 'commit-tree']), next: /^(?:--message|-[a-zA-Z]*m)$/u, glued: /^(?:--message=|-[a-zA-Z]*m.)/u, file: /^(?:--file|-[a-zA-Z]*F)$/u, fileGlued: /^(?:--file=|-[a-zA-Z]*F)(?:-|\/dev\/stdin)$/u }],
  ['gh', { verbs: new Set(['pr', 'issue', 'release']), next: /^(?:--(?:title|body|subject|notes)|-[tbn])$/u, glued: /^--(?:title|body|subject|notes)=/u, file: /^(?:--(?:body|notes)-file|-F)$/u, fileGlued: /^--(?:body|notes)-file=(?:-|\/dev\/stdin)$/u }],
]);
const STDIN: ReadonlySet<string> = new Set(['-', '/dev/stdin']);
/** What a message becomes: an empty word, so the command keeps its shape and says nothing. */
const NOTHING = "''";

/** The program's index past what only opens or wraps one: `run:`, `then`, `command`, an `A=b` before it. */
const programAt = (words: readonly Piece[]): number => words.findIndex((w) => !OPENS.has(w.said) && w.said !== 'command' && !ENV_ASSIGN.test(w.said));

/** The verb's index among a program's words: git's past git's own options, any other's its first operand. */
const verbAt = (name: string, said: readonly string[]): number => (name === 'git' ? gitVerbAt(said) : said.findIndex((w, i) => i > 0 && !w.startsWith('-')));

/** The message words among a verb's arguments, and whether stdin is one. */
const messagesIn = (keeps: Keeps, args: readonly Piece[]): { readonly words: readonly Piece[]; readonly stdin: boolean } => {
  const { options } = optionsOf(args);
  const words = options.flatMap((w, i) => (keeps.next.test(w.said) ? [options[i + 1]] : keeps.glued.test(w.said) ? [w] : [])).filter((w) => w !== undefined);
  const stdin = options.some((w, i) => keeps.fileGlued.test(w.said) || (keeps.file.test(w.said) && STDIN.has(options[i + 1]?.said ?? '')));
  return { words, stdin };
};

/** A word in the parts the shell reads it in: a single-quoted span, an escaped character, a double-quoted span, a run
 *  of plain characters — or one character, which is how a quote that never closes is read: as plain text after it. */
const PART = /'[^']*'|\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|[^'"\\]+|[\s\S]/gu;
const ESCAPED = /\\[\s\S]/gu;
/** **Text the shell neither runs nor expands**: no `$` and no backtick, but inside single quotes or escaped. */
const literal = (raw: string): boolean => [...raw.matchAll(PART)].every(([part]) => part.startsWith("'") || part.startsWith('\\') || !/[$`]/u.test(part.replace(ESCAPED, '')));

/** `$(cat <<'TAG'` and the newline that ends its line: a substitution that prints a quoted heredoc's body as written. */
const CAT_OPENS = /\$\(\s*cat\s+<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)")[ \t]*\n/gu;
const SPECIAL = /[.*+?^${}()|[\]\\]/gu;
const SHUT = /^\s*\)/u;
/** Each `$(cat <<'TAG' … TAG)`, to its `)`: the body runs to the **first** line that is its tag, as bash reads it, and
 *  only a `)` may follow — any command after the body is no cat's output, and is read. */
const catsOf = (line: string): readonly (readonly [number, number])[] =>
  [...line.matchAll(CAT_OPENS)].flatMap((m) => {
    const body = m.index + m[0].length - 1;
    const tag = (m[2] ?? m[3] ?? '').replace(SPECIAL, String.raw`\$&`);
    const end = new RegExp(String.raw`\n${m[1] === '-' ? String.raw`\t*` : ''}${tag}(?=\n|$)`, 'u').exec(line.slice(body));
    const after = end === null ? -1 : body + end.index + end[0].length;
    const shut = after < 0 ? null : SHUT.exec(line.slice(after));
    return shut === null ? [] : [[m.index, after + shut[0].length] as const];
  });

/** The line with each `$(cat <<'TAG' … TAG)` blanked to its length, so its body's quotes cut no word. */
const catsBlanked = (line: string): string => spliced(line, catsOf(line), (from, to) => '_'.repeat(to - from));

/** A replacement: `[from, to)` of the line, what stands there instead, and the messages it takes out ('' where none). */
type Swap = readonly [number, number, string, string];
/** A line as it runs, and the messages its programs keep, one to a line ('' where it keeps none). */
type Read = { readonly run: string; readonly kept: string };
const asTyped = (line: string): Read => ({ run: line, kept: '' });
type Heredoc = Scanned['heredocs'][number];
/** How one line is read: as typed, with its cats blanked, how deep in lines handed on it stands, the bodies a shell
 *  runs, and each command's bodies by where it starts. Each worked out once per line, never once per command. */
type Reading = { readonly line: string; readonly read: string; readonly nested: number; readonly run: ReadonlySet<string>; readonly bodies: ReadonlyMap<number, readonly Heredoc[]> };

/** Each command's bodies — those whose opener stands in it — in one pass over both, which are in the line's order. */
const bodiesByCommand = (heredocs: readonly Heredoc[], commands: readonly Command[]): ReadonlyMap<number, readonly Heredoc[]> => {
  const by = new Map<number, Heredoc[]>();
  let k = 0;
  for (const h of heredocs) {
    while (k < commands.length && (commands[k]?.to ?? 0) <= h.at) k += 1;
    const command = commands[k];
    if (command === undefined || h.at < command.from) continue;
    const list = by.get(command.from) ?? [];
    list.push(h);
    by.set(command.from, list);
  }
  return by;
};
const bodiesOf = (r: Reading, command: Command): readonly Heredoc[] => r.bodies.get(command.from) ?? [];

/** The bodies and here-strings a command's stdin is, where each is literal. */
const stdinOf = (r: Reading, command: Command): readonly Swap[] => [
  ...bodiesOf(r, command).filter((h) => h.quote !== '' || literal(r.read.slice(h.body, h.close))).map((h): Swap => [h.body + 1, h.close, '', r.line.slice(h.body + 1, h.close)]),
  ...command.targets.filter(([w, operator]) => operator === '<<<' && literal(r.read.slice(w.from, w.to))).map(([w]): Swap => [w.from, w.to, NOTHING, wordText(r.line, w.from, w.to)]),
];

/** What one command keeps as a message, as the swaps that take it out — or, for a shell's `-c` program, the program
 *  read as a line of its own and handed back in single quotes. */
const keptIn = (r: Reading, command: Command): readonly Swap[] => {
  const at = programAt(command.words);
  const keeps = KEEPS.get(nameOf(command.words[at]));
  if (keeps === undefined) return inlineSwaps(r, command);
  const args = command.words.slice(at);
  const verb = verbAt(nameOf(args[0]), args.map((w) => w.said));
  if (!keeps.verbs.has(args[verb]?.said ?? '')) return [];
  const found = messagesIn(keeps, args.slice(verb + 1));
  const words = found.words.filter((w) => literal(r.read.slice(w.from, w.to))).map((w): Swap => [w.from, w.to, NOTHING, wordText(r.line, w.from, w.to)]);
  return [...words, ...(found.stdin ? stdinOf(r, command) : [])];
};

const inlineSwaps = (r: Reading, command: Command): readonly Swap[] => {
  const program = inlineProgramOf(r.line.slice(command.from, command.to));
  if (program === null) return [];
  const operand = command.words.find((w, i) => i > 0 && wordText(r.line, w.from, w.to) === program);
  const own = readAt(program, r.nested + 1);
  return operand === undefined || own.run === program ? [] : [[operand.from, operand.to, `'${own.run.replaceAll("'", String.raw`'\''`)}'`, own.kept]];
};

/** Each body a shell runs, read as a line of its own: it is a script, and its words are a script's. */
const runSwaps = (r: Reading, command: Command): readonly Swap[] =>
  bodiesOf(r, command).flatMap((h): Swap[] => {
    const body = r.line.slice(h.body + 1, h.close);
    const own = r.run.has(body) ? readAt(body, r.nested + 1) : asTyped(body);
    return own.run === body ? [] : [[h.body + 1, h.close, own.run, own.kept]];
  });

/** One command as it runs: its messages out, its program handed on, and each plain word as the shell spells it. */
const swapsIn = (r: Reading, command: Command): readonly Swap[] => {
  const spelled = command.words.flatMap((w): Swap[] => {
    const said = plainSpelling(r.line, w);
    return said === null ? [] : [[w.from, w.to, said, '']];
  });
  return [...keptIn(r, command), ...runSwaps(r, command), ...spelled];
};

/** Only a line with a quote, an escape or a message in it reads any differently as it runs. */
const MAY_DIFFER = /["'\\]|\bgh\b|\bgit\b/u;

const readAt = (line: string, nested: number): Read => {
  if (nested > SHELL_LINE.nesting || !MAY_DIFFER.test(line)) return asTyped(line);
  const read = catsBlanked(line);
  const commands = commandsOf(read);
  const { heredocs } = scan(read);
  const r: Reading = { line, read, nested, run: new Set(heredocs.length === 0 ? [] : bodiesRun(line)), bodies: bodiesByCommand(heredocs, commands) };
  const by = new Map<number, Swap>();
  for (const swap of commands.flatMap((command) => swapsIn(r, command))) if (!by.has(swap[0])) by.set(swap[0], swap);
  const swaps = [...by.values()].sort((a, b) => a[0] - b[0]);
  const kept = swaps.map((s) => s[3]).filter((k) => k !== '').join('\n');
  return swaps.length === 0 ? asTyped(line) : { run: spliced(line, swaps.map(([from, to]) => [from, to] as const), (from) => by.get(from)?.[2] ?? ''), kept };
};

/** The last few lines read: the floors and the outward reading each ask this of the same two strings of one call — its
 *  command and its card's sentence — and the reading is pure, as `shell-scan.ts scan` is. */
const recent = new Map<string, Read>();
const REMEMBERED = 8;

const readOf = (line: string): Read => {
  const known = recent.get(line);
  if (known !== undefined) return known;
  const own = readAt(line, 0);
  if (recent.size >= REMEMBERED) recent.delete(recent.keys().next().value ?? '');
  recent.set(line, own);
  return own;
};

/** **The line as its programs act on it**: every literal message git or `gh` only keeps taken out, and every plain word
 *  as the shell hands it. What a line does is read off this; the line as typed is what the card shows. */
export const asRun = (line: string): string => readOf(line).run;

/** **What the line's programs keep**: each word or body that carries a message `asRun` takes out, as its program
 *  receives it, one to a line — what a commit, a tag or a PR will carry. Read for a rule's words, not to the byte: the
 *  `$(cat <<'EOF' … EOF)` idiom comes back as that text, its body inside it. A message the shell builds as it runs
 *  (`-m "$(…)"`) is never taken out, so it is still read in `asRun`'s line. */
export const keptBy = (line: string): string => readOf(line).kept;
