// The head of a skill, command or agent as the CLI reads it, and its top keys read as YAML by the parser Bun carries:
// node has none, and a dependency for it is one the program does not need. The one file allowed to reach for it
// (`eslint.config.mjs`).

const MARK = '---';

/** **The head of a file's text, as the CLI cuts it** (2.1.325 and 2.1.355, `/^---\s*\n([\s\S]*?)---\s*\n?/` once a
 *  leading byte-order mark is dropped): from past the last line break of the blank run after the opening `---` to the
 *  first `---` after it, anywhere in a line. '' where it has none. Cut by hand, as that pattern backtracks. */
export const headOf = (text: string): string => {
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (!body.startsWith(MARK)) return '';
  const blank = /^\s*/u.exec(body.slice(MARK.length))?.[0] ?? '', opened = blank.lastIndexOf('\n');
  if (opened < 0) return '';
  const from = MARK.length + opened + 1, end = body.indexOf(MARK, from);
  return end < 0 ? '' : body.slice(from, end);
};

/** A head's top keys, a merge key merged in; none for an empty head; null where it does not parse as one mapping: a
 *  list, a single value or several documents, and an alias bomb among them. */
export const headKeys = (head: string): readonly string[] | null => {
  try {
    const read: unknown = Bun.YAML.parse(head);
    if (read === null || read === undefined) return [];
    return typeof read === 'object' && !Array.isArray(read) ? Object.keys(read) : null;
  } catch {
    return null;
  }
};
