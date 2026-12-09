// What lies ahead in a text a reader walks once from its start (row 41). A regex tried from each of many places reads
// on to the end of the text from every one where what it looks for is not there — `[^)]*\)` from each `(` of a file
// with no `)` — and costs the square of the text. A walk that asks in order keeps what it found instead.

/** The first `ch` at or after each position asked, -1 where there is none — asked in order, so each character is
 *  passed over once in all. */
export const firstFrom = (text: string, ch: string): ((at: number) => number) => {
  let found: number | null = null;
  return (at) => {
    if (found === null || (found >= 0 && found < at)) found = text.indexOf(ch, at);
    return found;
  };
};

/** What an escape may not take: a line's end, as a regex's `.` reads one. */
const LINE_END = /[\n\r\u2028\u2029]/u;
/** A backslash and the character it escapes. */
const ESCAPE = 2;

/** Where a string a `quote` opens at each position asked closes — its closing quote, -1 where it never does — as
 *  `"(?:[^"\\]|\\.)*"` reads one, or `[^"\\\n]` where it may not `cross` a line break. Asked in order: a quote inside a
 *  string that never closed opens one that reads on as that one did, to the same place, so no string is read twice. */
export const closingQuote = (text: string, quote: string, o: { readonly cross: boolean }): ((at: number) => number) => {
  let unclosed = 0;
  const goesOn = (i: number): boolean => text[i] !== quote && (text[i] !== '\n' || o.cross) && (text[i] !== '\\' || !LINE_END.test(text[i + 1] ?? '\n'));
  return (at) => {
    if (at < unclosed) return -1;
    let i = at + 1;
    while (i < text.length && goesOn(i)) i += text[i] === '\\' ? ESCAPE : 1;
    if (text[i] === quote) return i;
    unclosed = i;
    return -1;
  };
};
