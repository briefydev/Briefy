// The end of a reply still being written, as it can be shown now: a mark whose other half has not come is held back or
// closed, so that nothing drawn changes its look when the rest arrives. What is held back is drawn with the next piece
// that settles it, and all of it when the reply ends.

/** A last line of nothing but marks: a bullet, a heading, a rule or a fence that is not known yet. */
const MARKS_ONLY = /^\s*(?:[-+*#>`~|=_:]+|\d+[.)]?)\s*$/u;
const FENCE = /^\s*(?:`{3}|~{3})/u;
const INLINE_MARKS = '*_~`';
/** What a `[` follows where it opens a link rather than an index. */
const BEFORE_LINK = ' (*_';
/** A table is known by its first row and the rule under it. */
const TABLE_LINES = 2;

const withoutTrailingMarks = (line: string): string => {
  let end = line.length;
  while (end > 0 && INLINE_MARKS.includes(line.charAt(end - 1))) end -= 1;
  return line.slice(0, end);
};

/** The backticks that close the line's open code, or none. */
const codeEnd = (line: string): string => {
  let open = '';
  for (const [run] of line.matchAll(/`+/gu)) {
    if (open === '') open = run;
    else if (open === run) open = '';
  }
  return open;
};

/** A link whose address is still coming is its words. */
const linkWords = (line: string): string => {
  const at = line.lastIndexOf('[');
  if (at === -1 || (at > 0 && !BEFORE_LINK.includes(line.charAt(at - 1)))) return line;
  const words = line.slice(at + 1);
  const end = words.indexOf(']');
  if (end === -1) return line.slice(0, at) + words;
  const after = words.slice(end + 1);
  return after === '' || (after.startsWith('(') && !after.includes(')')) ? line.slice(0, at) + words.slice(0, end) : line;
};

/** Where a table that is not known yet begins, or the text's end. */
const tableFrom = (lines: readonly string[]): number => {
  const end = lines.at(-1) === '' ? lines.length - 1 : lines.length;
  let from = end;
  while (from > 0 && lines[from - 1]?.trimStart().startsWith('|') === true) from -= 1;
  const rows = end - from;
  const whole = end < lines.length;
  return rows === 1 || (rows === TABLE_LINES && !whole) ? from : lines.length;
};

export const shownOf = (text: string): string => {
  const lines = text.split('\n');
  const from = tableFrom(lines);
  if (from < lines.length) return lines.slice(0, from).join('\n');
  const last = lines.pop() ?? '';
  const above = lines.map((l) => `${l}\n`).join('');
  if (MARKS_ONLY.test(last) || FENCE.test(last)) return above;
  const line = withoutTrailingMarks(last);
  const code = codeEnd(line);
  return above + (code === '' ? linkWords(line) : line + code);
};
