// A shell line as the pieces its programs are handed: each word as the program reads it, each redirect's operator, and
// each end of a command. Read off the scanned line (`shell-scan.ts`), where a quote's inside and an escaped character
// are blanks and so never cut a word. The reading of a line as it runs (`shell-as-run.ts`) and the words it runs as
// programs (`programsIn`, read by `workers/describe.ts`) cut a line the same way.
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { scan, spliced } from './shell-scan.js';
import { wordText } from './shell-word.js';

/** What may stand before a program: the card's `run:`, or a word that only opens one. */
export const OPENS: ReadonlySet<string> = new Set(['run:', 'then', 'do', 'else', 'if', '!', 'time']);

/** A redirect's operator, what ends a command, or a word — read off the scanned line, where a quote's inside and an
 *  escaped character are blanks and so never cut a word. */
const PIECES = /(<<<|<<-?|<>|[<>]&|>>|>\||&>>?|[<>])|([;&|()`\n])|[^\s;&|()<>`]+/gu;
/** The descriptor a redirect names, glued to it (`2>`, `{fd}>`): the redirect's, never an argument. */
const DESCRIPTOR = /^(?:\d+|\{[A-Za-z_]\w*\})$/u;
/** A line continuation, which the shell takes out before it reads a word. */
const CONTINUATION = /\\\n/gu;
const CONTINUED_ONLY = /^(?:\\\n)+$/u;
/** What a substitution stands beside when it is part of the word: `$(echo payhost)/checkout` is one word. */
const JOINS = /[)`]/u;
const joinedAt = (read: string, from: number, to: number): boolean => JOINS.test(read[from - 1] ?? '') || JOINS.test(read[to] ?? '');
/** A match that is no word the program is handed: a continuation alone, or a redirect's descriptor. */
const noWordAt = (line: string, read: string, from: number, to: number): boolean =>
  CONTINUED_ONLY.test(line.slice(from, to)) || (DESCRIPTOR.test(read.slice(from, to)) && '<>'.includes(read[to] ?? ' '));

/** A program's arguments up to `--`, which ends its options, and where that `--` stands (-1 where none does). */
export const optionsOf = (args: readonly Piece[]): { readonly ended: number; readonly options: readonly Piece[] } => {
  const ended = args.findIndex((w) => w.said === '--');
  return { ended, options: ended < 0 ? args : args.slice(0, ended) };
};

/** A word each character of which means itself to the shell, quoted or not: no blank, expansion, glob, `~`, or `=` — a
 *  quoted `"A=b"` names a program, where a bare one is an assignment. */
const PLAIN = /^[\w./@+:,%-]+$/u;
/** **A word as the shell hands it, where its quoting changed nothing** (PR #229 follow-up, 2026-11-16): `"git"`, `'git'`,
 *  `\git`, `g"i"t` and `$'git'` are each the program git, and `git "push"` is a push — read by their spelling, `git
 *  commit -m x && "git" push` was allowed on full-auto. Null where the word is already so spelled, or quoting it
 *  changes what it is. */
export const plainSpelling = (line: string, word: Piece): string | null => {
  const said = wordText(line, word.from, word.to);
  return said !== line.slice(word.from, word.to) && PLAIN.test(said) ? said : null;
};

/** One piece of a shell line, `[from, to)`: a word as its program reads it, a redirect, or the end of a command. */
export type Piece = { readonly from: number; readonly to: number; readonly said: string; readonly kind: 'word' | 'redirect' | 'end'; readonly joined: boolean };
export const piecesOf = (line: string): readonly Piece[] => {
  const { code, comments } = scan(line);
  const read = spliced(code, comments, (from, to) => ' '.repeat(to - from));
  const continued = [...line.matchAll(CONTINUATION)].filter((m) => read[m.index] === '\\').map((m) => [m.index, m.index + m[0].length] as const);
  const unbroken = spliced(line, continued, () => '""');
  return [...read.matchAll(PIECES)].flatMap((m): Piece[] => {
    const [from, to] = [m.index, m.index + m[0].length];
    if (m[1] !== undefined || m[2] !== undefined) return [{ from, to, said: m[0], kind: m[1] === undefined ? 'end' : 'redirect', joined: false }];
    if (noWordAt(line, read, from, to)) return [];
    return [{ from, to, said: wordText(unbroken, from, to), kind: 'word', joined: joinedAt(read, from, to) }];
  });
};

/** One command's pieces: its words, the words a redirect names (with the operator), and where it runs from and to. */
export type Command = { readonly words: readonly Piece[]; readonly targets: readonly (readonly [Piece, string])[]; readonly from: number; readonly to: number };
export const commandsOf = (line: string): readonly Command[] => {
  const pieces = piecesOf(line);
  const ends = [...pieces.flatMap((p, i) => (p.kind === 'end' ? [i] : [])), pieces.length];
  return ends.flatMap((end, k) => commandOf(pieces.slice((ends[k - 1] ?? -1) + 1, end), pieces[end]?.from ?? line.length));
};
/** The pieces between two ends as a command, or none where no word stands among them. */
const commandOf = (run: readonly Piece[], to: number): readonly Command[] => {
  const operator = (i: number): string => (run[i - 1]?.kind === 'redirect' ? (run[i - 1]?.said ?? '') : '');
  const words = run.filter((p, i) => p.kind === 'word' && operator(i) === '');
  const targets = run.flatMap((p, i) => (p.kind === 'word' && operator(i) !== '' ? [[p, operator(i)] as const] : []));
  const from = run[0]?.from;
  return from === undefined || !run.some((p) => p.kind === 'word') ? [] : [{ words, targets, from, to }];
};

/** A program's name: the word past its path. */
export const nameOf = (word: Piece | undefined): string => word?.said.split('/').at(-1) ?? '';

/** An `A=b` before a program: it sets the program's environment and runs nothing. */
const ASSIGNS = /^[A-Za-z_]\w*=/u;
/** Programs that run the program named after their own options and settings — so that word is a program too. */
const WRAPPERS: ReadonlySet<string> = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'nice', 'time', 'timeout', 'xargs', 'stdbuf', 'caffeinate', 'sandbox-exec']);
/** A number a wrapper takes before its program — `timeout 10s`, `nice -n 5` — which is never one. */
const COUNT = /^\d+(?:\.\d+)?[smhd]?$/u;
/** Where a wrapper's program stands, from `from`: past its options, its settings and its numbers. A word after an option
 *  may be that option's value or the program — `sudo -u bob git`, `sandbox-exec -p '(…)' /usr/bin/true` — and is read
 *  as the program only where it names one by its path. -1 where none stands. */
const wrappedAt = (words: readonly Piece[], from: number): number => {
  for (let i = from; i < words.length; i += 1) if (standsAsWrapped(words, i)) return i;
  return -1;
};
const standsAsWrapped = (words: readonly Piece[], i: number): boolean => {
  const said = words[i]?.said ?? '-';
  return !said.startsWith('-') && !ASSIGNS.test(said) && !COUNT.test(said) && (said.startsWith('/') || !(words[i - 1]?.said.startsWith('-') ?? false));
};

/** **The words a command runs as programs**: its first past what only opens one or sets its environment, and past a
 *  wrapper, the program it runs (decided 2026-11-16: the program run is no place the command acts on). */
const programsOfCommand = (words: readonly Piece[]): readonly Piece[] => {
  const found: Piece[] = [];
  for (let at = words.findIndex((w) => !OPENS.has(w.said) && !ASSIGNS.test(w.said)); at >= 0; at = wrappedAt(words, at + 1)) {
    const word = words[at];
    if (word === undefined) break;
    found.push(word);
    if (!WRAPPERS.has(nameOf(word))) break;
  }
  return found;
};
/** **What a line runs**: each program with the words it is handed, a wrapper's program as its own. A word inside quotes, a
 *  comment or a heredoc is text, never a program. */
export const runsIn = (line: string): readonly (readonly string[])[] =>
  commandsOf(line).flatMap((c) => programsOfCommand(c.words).map((p) => c.words.slice(c.words.indexOf(p)).map((w) => w.said)));
/** A path-like word as the shell will reach it from `cwd`. */
export const placeOf = (cwd: string, w: string): string => resolve(cwd, w.replace(/^~(?=\/|$)/u, homedir()).replace(/^\$\{?HOME\}?(?=\/|$)/u, homedir()));
/** A word written wholly in quotes the shell reads nothing in. */
export const literal = (line: string, word: Piece): boolean => /^(?:'[^']*'|\\'|"[^"$`\\]*")+$/u.test(line.slice(word.from, word.to));
/** Where a word of a line leads, from a folder. */
const leadsTo = (line: string, word: Piece): ((dir: string) => string) => (dir) => (literal(line, word) ? resolve(dir, word.said) : placeOf(dir, word.said));
type Move = (dir: string) => string;
/** What a line does to the folder it works in: a `cd`, or a bracket of a shell of its own. */
type Step = { readonly from: number; readonly does: Move | '(' | ')' };
const movesOf = ({ words: all, from }: Command, line: string): readonly Step[] => {
  const words = all.slice(all.findIndex((w) => w.said !== '{'));
  return programsOfCommand(words).filter((p) => p.said === 'cd').map((p) => {
    const to = words.slice(words.indexOf(p) + 1).find((w) => !w.said.startsWith('-'));
    return { from, does: to === undefined ? () => homedir() : leadsTo(line, to) };
  });
};
const stepsOf = (line: string): readonly Step[] => [
  ...commandsOf(line).flatMap((c) => movesOf(c, line)),
  ...piecesOf(line).flatMap(({ kind, said, from }): Step[] => (kind === 'end' && (said === '(' || said === ')') ? [{ from, does: said }] : [])),
].sort((a, b) => a.from - b.from);
/** The most folders a line is followed through in every order its `cd`s could work in. */
const MOST_FOLDERS = 32;
/** Where a `cd` leaves a line that may be in any of `now`, and the most folders it is followed through. */
type Going = { readonly to: (now: readonly string[], move: Move) => readonly string[]; readonly most: number };
/** Every folder a line can work in from `start`: a shell in brackets keeps its own. */
const through = (start: readonly string[], steps: readonly Step[], going: Going): readonly string[] => {
  const seen = new Set(start), held: (readonly string[])[] = [];
  let now = start;
  for (const { does } of steps) {
    if (does === '(') held.push(now);
    else now = does === ')' ? held.pop() ?? now : going.to(now, does);
    for (const dir of now) seen.add(dir);
    if (seen.size > going.most) break;
  }
  return [...seen];
};
/** A `cd` that may have failed, or not been run. */
const either: Going = { to: (now, move) => [...new Set([...now, ...now.map(move)])], most: MOST_FOLDERS };
/** One that worked. */
const entered: Going = { to: (now, move) => now.map(move), most: Infinity };
/** Where the words of these lines may be placed from: the folder they start in, and each one a `cd` in them can lead to,
 *  whichever of the others it starts from. Where those are too many to read: each `cd` from the start, and from the one
 *  before it. */
export const foldersOf = (cwd: string, lines: readonly string[]): readonly string[] => {
  const steps = lines.map(stepsOf);
  const all = steps.reduce<readonly string[]>((dirs, line) => (dirs.length > MOST_FOLDERS ? dirs : through(dirs, line, either)), [cwd]);
  if (all.length <= MOST_FOLDERS) return all;
  const alone = steps.flat().flatMap(({ does }) => (typeof does === 'string' ? [] : [does(cwd)]));
  return [...new Set([cwd, ...alone, ...through([cwd], steps.flat(), entered)])];
};
export const programsIn = (line: string): readonly Piece[] => commandsOf(line).flatMap((c) => programsOfCommand(c.words));
