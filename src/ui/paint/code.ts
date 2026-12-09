// Syntax for a fenced block, in the screens' own inks (§4a C1). Highlighting happens once, when the fence closes
// — never per token — which is what keeps a long reply's parse under a millisecond.
//
// One rule worth stating: the space between two tokens of the same ink takes that ink, so `async function` is one
// run rather than three. Anywhere else whitespace is plain, and the run boundaries fall where a reader sees them.
import { KEYWORDS } from '../markdown.js';
import { c, type Cell, type Ink } from './model.js';

const TOKEN = /(\/\/.*|#.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b[A-Za-z_]\w*\b|\d+(?:\.\d+)?|\s+|.)/gu;
const COMMENT = /^(\/\/|#)/u;
const QUOTED = /^["'`]/u;
const NUMBER = /^\d/u;
const WORD = /^[A-Za-z_]\w*$/u;
const TYPE = /^[A-Z]/u;

/** `next` is the very next token, not the next word: `fn(req)` is a call, `for (` is a keyword. That one
 *  distinction is why a keyword list containing `fn` does not turn every call into a keyword. */
/** A fence says its language, and a language has its own words: `fn` is a keyword in one and a parameter name in
 *  another. Painting every fence from one global list is how `fn(req)` ends up bright in a TypeScript block. */
const TS = new Set(['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'import', 'export', 'from', 'class', 'new', 'async', 'await', 'try', 'catch', 'throw', 'type', 'interface', 'extends', 'implements', 'switch', 'case', 'break', 'continue', 'default', 'yield', 'as', 'in', 'of', 'true', 'false', 'null', 'undefined']);
const BY_LANG: Readonly<Record<string, ReadonlySet<string>>> = { ts: TS, tsx: TS, js: TS, jsx: TS };
const keywordsOf = (lang: string): ReadonlySet<string> => BY_LANG[lang] ?? KEYWORDS;

const inkOf = (token: string, next: string, words: ReadonlySet<string>): Ink => {
  if (COMMENT.test(token)) return 'cmt';
  if (QUOTED.test(token)) return 'str';
  if (NUMBER.test(token)) return 'num';
  if (!WORD.test(token)) return 'plain';
  if (next.startsWith('(')) return 'fn';
  if (words.has(token)) return 'kw';
  return TYPE.test(token) ? 'typ' : 'plain';
};

const isSpace = (text: string): boolean => text.trim() === '';

/** Code → cells. Adjacent cells of one ink are left adjacent; the caller's run-merging does the rest. */
export const highlight = (code: string, lang = ''): readonly Cell[] => {
  const words = keywordsOf(lang);
  const tokens = code.match(TOKEN) ?? [];
  const inkAt = (i: number): Ink => {
    const token = tokens[i];
    return token === undefined || isSpace(token) ? 'plain' : inkOf(token, tokens[i + 1] ?? '', words);
  };
  return tokens.map((token, i) => {
    if (!isSpace(token)) return c(inkAt(i), token);
    const left = inkAt(i - 1);
    return c(left === inkAt(i + 1) && left !== 'plain' ? left : 'plain', token);
  });
};
