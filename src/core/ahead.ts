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
