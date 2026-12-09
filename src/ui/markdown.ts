// Text for the terminal (R3: ours, no dependency): the span every line is made of, word-wrap that never cuts a
// word, and the two ways to cut a string that is too long. The markdown a reply carries is read by
// `screens/blocks.ts` — the one place a library reads for us (`markdown-it`, the owner's word, 2026-11-26) — and
// drawn by `screens/reply.ts` in the screens' own inks — nothing here names a colour.
import { eachCell } from '../core/width.js';
import type { Moving } from '../core/cell.js';
import type { Icon } from './paint/model.js';

export type Span = { readonly icon?: Icon; readonly text: string; readonly color?: string; readonly bold?: boolean; readonly dim?: boolean; readonly italic?: boolean; readonly underline?: boolean; readonly inverse?: boolean; readonly blink?: boolean; readonly bg?: string; /** A URL the span links to (T18 row 7). */ readonly link?: string; /** What on it moves by the clock alone (`paint/moving.ts`), its sweep's inks as colours. */ readonly live?: Moving };
export type Line = readonly Span[];

/** The words a fenced block lights up when its fence names no language `paint/code.ts` knows. */
export const KEYWORDS: ReadonlySet<string> = new Set(['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'import', 'export', 'from', 'class', 'new', 'async', 'await', 'try', 'catch', 'throw', 'type', 'interface', 'extends', 'implements', 'def', 'lambda', 'yield', 'with', 'as', 'in', 'not', 'and', 'or', 'elif', 'except', 'finally', 'raise', 'pass', 'true', 'false', 'null', 'None', 'True', 'False', 'switch', 'case', 'break', 'continue', 'default', 'fn', 'pub', 'struct', 'enum', 'match', 'echo', 'exit', 'then', 'fi', 'do', 'done', 'esac']);

const width = (line: Line): number => line.reduce((n, s) => n + s.text.length, 0);

/** **A word wider than a whole line, in pieces that each fit one** (the owner, 2026-10-14: "it hides instead of
 *  adapting"). JSON, a URL, a hash or a path has no space to break at; kept whole, its line ran past the pane and the
 *  pane cut it, so a 401's body read `{"type":"error","error":{"type":"authenticati` with the rest gone. The pieces are
 *  measured in cells, so a wide glyph is never split across the edge; the space after the word stays on its last one.
 *  Only such a word pays for this: the rest of the wrap is the loop it always was (A/B by CPU time, 2026-10-14). */
const piecesOf = (word: string, room: number): string[] => {
  const bare = word.trimEnd();
  const out: string[] = [];
  let current = '';
  let used = 0;
  eachCell(bare, (char, cells, joined) => {
    if (!joined && used + cells > room && current !== '') {
      out.push(current);
      current = '';
      used = 0;
    }
    current += char;
    if (!joined) used += cells;
  });
  return [...out, `${current}${word.slice(bare.length)}`];
};

/** Word-wrap spans to `cols`, continuing lines with `indent` spaces (hanging indent for lists). */
const wrapLine = (line: Line, cols: number, indent: number): Line[] => {
  if (cols <= 0 || width(line) <= cols) return [line];
  const out: Line[] = [];
  let current: Span[] = [];
  let used = 0;
  const flush = (): void => {
    out.push(current);
    current = [{ text: ' '.repeat(indent) }];
    used = indent;
  };
  const room = cols - indent;
  // A word too wide for any line: each piece on a line of its own.
  const inPieces = (span: Span, word: string): void => {
    for (const piece of piecesOf(word, room)) {
      if (used > indent) flush();
      current.push({ ...span, text: piece });
      used += piece.length;
    }
  };
  for (const span of line) {
    for (const word of span.text.split(/(?<=\s)/u)) {
      const wide = word.trimEnd().length;
      if (wide > room && room > 0) {
        inPieces(span, word);
        continue;
      }
      if (used + wide > cols && used > indent) flush();
      current.push({ ...span, text: word });
      used += word.length;
    }
  }
  if (current.length > 0) out.push(current);
  return out;
};

const TAB_STOP = 4;

/** A tab is one character and eight columns wide: measuring it as one is what pushed tab-indented code past the
 *  frame and shoved every row after it sideways (R27 session, on a repo that indents with tabs). */
const expandLine = (line: string): string => {
  let out = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charAt(i);
    out += ch === '\t' ? ' '.repeat(TAB_STOP - (out.length % TAB_STOP)) : ch;
  }
  return out;
};

export const expandTabs = (text: string): string => (text.includes('\t') ? text.split('\n').map(expandLine).join('\n') : text);

/** One line, cut to fit, never through a word: `guously t` is what a raw slice leaves on the screen (§13,
 *  complaint 8). A word longer than the room left gets cut anyway — there is nowhere else to break it — and the
 *  ellipsis always says something was dropped. */
const ELLIPSIS = '…';

/** A label's words on one line: every run of blanks — a newline among them — one space. `clip` reads its text so,
 *  and so does a row that wraps to its pane rather than cut: a worker's summary written over three lines is one
 *  row's words, never a `\n` inside a cell (design 286, slice 5). */
export const flat = (text: string): string => text.replace(/\s+/gu, ' ').trim();

export const clip = (text: string, cols: number): string => {
  const one = flat(text);
  if (cols <= 0) return '';
  if (one.length <= cols) return one;
  if (cols <= ELLIPSIS.length) return one.slice(0, cols);
  const room = cols - ELLIPSIS.length;
  const cut = one.slice(0, room + 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : one.slice(0, room)).trimEnd()}${ELLIPSIS}`;
};

/** Plain text wrapped at word boundaries to `cols` columns; continuation lines carry no indent. */
export const wrapPlain = (text: string, cols: number): string[] => wrapEach(text, cols, NO_HANG);

/** **A command line's row folded to the terminal** (`briefy doctor`, `briefy keys`): wrapped at word boundaries to `cols`,
 *  each row it runs on set in `hang` columns — under its second column, where its words began. A row printed past the
 *  terminal is wrapped by the terminal itself, inside a word and back at column one: `bro` / `wser tool` (the
 *  first-time walk, 2026-11-28, at 139 columns). No width — a pipe, a file — is the row whole. */
export const foldRow = (text: string, cols: number | undefined, hang: number): readonly string[] =>
  cols === undefined || cols <= hang ? [text] : wrapEach(text, cols, () => hang).map((row) => row.trimEnd());

/** The same, where a card's own list item (`harness/openings.ts startCard`) goes on under its first word, not its bullet. */
export const wrapHung = (text: string, cols: number): string[] => wrapEach(text, cols, bulletHang);

const wrapEach = (text: string, cols: number, hang: (line: string) => number): string[] =>
  expandTabs(text).split('\n').flatMap((l) => wrapLine([{ text: l }], cols, hang(l)).map((line) => line.map((s) => s.text).join('')));
const NO_HANG = (): number => 0;
const BULLET = '· ';
const bulletHang = (line: string): number => (line.startsWith(BULLET) ? BULLET.length : 0);
