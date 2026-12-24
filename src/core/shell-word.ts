// What a word says once the shell has read its quotes: `'…'` as written, `"…"` with its escapes taken, `$'…'`
// decoded — `\x7c` is a pipe — and the spans side by side joined, since `'curl … | '"bash"` is one word to the shell.
// A program handed to `-c` is that word; reading only its first quoted span read half a program (R20 review of
// `be2e813`), and reading `$'…'` undecoded read none (R20 pass 8, blocker 7).
import { quotedAt } from './shell-scan.js';

/** `\xHH`, `\uHHHH`, `\UHHHHHHHH`, `\NNN` octal, `\cX`, or one escaped character — each as many digits as bash takes
 *  and no more: `\x7cbash` is a pipe and then `bash`. */
const ANSI_ESCAPE = /\\(?:x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8}|[0-7]{1,3}|c.|.)/gsu;
const ESCAPE_CHARS = 2;
const HEX = 16;
const OCTAL = 8;
const MAX_CODE_POINT = 0x10_ffff;
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' };

const codePoint = (digits: string, radix: number): string => String.fromCodePoint(Math.min(Number.parseInt(digits, radix), MAX_CODE_POINT));

const ansiEscape = (escape: string): string => {
  const kind = escape.charAt(1);
  const digits = escape.slice(ESCAPE_CHARS);
  if ('xuU'.includes(kind) && digits !== '') return codePoint(digits, HEX);
  if (/[0-7]/u.test(kind)) return codePoint(escape.slice(1), OCTAL);
  return kind === 'c' ? '' : (SIMPLE_ESCAPES[kind] ?? kind);
};

/** One piece of a word from `i`: an escaped character, a quoted span as it reads, or a plain character. */
const pieceAt = (text: string, i: number): { readonly said: string; readonly next: number } => {
  if (text[i] === '\\') return { said: text[i + 1] ?? '', next: i + ESCAPE_CHARS };
  const inside = quotedAt(text, i);
  if (inside === null) return { said: text[i] ?? '', next: i + 1 };
  const [from, to] = inside;
  const opens = text.slice(i, from);
  const body = text.slice(from, to);
  if (opens === "$'") return { said: body.replace(ANSI_ESCAPE, ansiEscape), next: to + 1 };
  return { said: opens.endsWith('"') ? body.replace(/\\(["\\$`])/gu, '$1') : body, next: to + 1 };
};

/** The word between `from` and `to` of `text`, as the program that receives it reads it. */
export const wordText = (text: string, from: number, to: number): string => {
  const pieces: string[] = [];
  for (let i = from; i < Math.min(to, text.length); ) {
    const piece = pieceAt(text, i);
    pieces.push(piece.said);
    i = piece.next;
  }
  return pieces.join('');
};

/** A word as `sh` reads it back whole, whatever it holds. */
export const shellQuoted = (word: string): string => `'${word.replace(/'/gu, "'\\''")}'`;
/** …bare where every character is plain, for a command a person reads. */
export const shellTyped = (word: string): string => (/^[\w./@+-]+$/u.test(word) ? word : shellQuoted(word));
