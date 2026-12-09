// **A call's input read while it streams** (task row 100): the top-level string fields of a JSON object that is still
// arriving in pieces, read on from where the last piece left off. Read whole at every piece, a 104 KB write cost 3 s of
// CPU (the row 100 review); read on, each byte is read once — but for a field whose key, colon or non-string value is
// cut by a piece, which is read again from its start, and is short. The value being written carries its line count as it
// grows, so counting the lines of a change never reads the change again.

/** The field still being written: its words so far, the line breaks in them, and whether they end on one — what its
 *  lines are counted from without reading it again (`openLines`). */
type Open = { readonly key: string; readonly value: string; readonly breaks: number; readonly broken: boolean };
/** A call's input while it streams in: the top-level string fields already whole, and the one still being written.
 *  Numbers, flags, lists and objects are passed over — no call's words are made of them. */
export type Fields = { readonly whole: Readonly<Record<string, string>>; readonly open: Open | null };
/** …and where reading picks up again: -1 before the object's brace. */
export type Scan = Fields & { readonly at: number };
export const UNREAD: Scan = { whole: {}, open: null, at: -1 };

const ESCAPED: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
const HEX = 16;
const HEX_DIGITS = 4;
const UNICODE = 'u';
/** A backslash and the letter after it. */
const ESCAPE_CELLS = 2;

/** One escape at `at` (its backslash): the character it stands for and how many it spans, or null where the stream
 *  has not sent all of it yet. */
const escapeAt = (json: string, at: number): { readonly ch: string; readonly spans: number } | null => {
  const next = json[at + 1];
  if (next !== UNICODE) return next === undefined ? null : { ch: ESCAPED[next] ?? next, spans: ESCAPE_CELLS };
  const hex = json.slice(at + ESCAPE_CELLS, at + ESCAPE_CELLS + HEX_DIGITS);
  return hex.length < HEX_DIGITS ? null : { ch: String.fromCharCode(Number.parseInt(hex, HEX)), spans: ESCAPE_CELLS + HEX_DIGITS };
};

/** A JSON string from `from` (past its opening quote, or where an earlier piece stopped inside it): its text, where it
 *  ended — -1 while it is still open — and where reading stopped: the end, or the backslash of an escape cut in half. */
const stringAt = (json: string, from: number): { readonly text: string; readonly end: number; readonly stop: number } => {
  let text = '';
  for (let i = from; i < json.length; ) {
    const ch = json[i] ?? '';
    if (ch === '"') return { text, end: i + 1, stop: i + 1 };
    const escaped = ch === '\\' ? escapeAt(json, i) : { ch, spans: 1 };
    if (escaped === null) return { text, end: -1, stop: i };
    text += escaped.ch;
    i += escaped.spans;
  }
  return { text, end: -1, stop: json.length };
};

const OPENS: Readonly<Record<string, string>> = { '{': '}', '[': ']' };

/** Past one value that is not a string — a number, a flag, a list, an object, strings inside them skipped whole —
 *  to where it ends; -1 while it is still open. */
const pastValue = (json: string, from: number): number => {
  const shut: string[] = [];
  for (let i = from; i < json.length; i += 1) {
    const ch = json[i] ?? '';
    if (ch === '"') {
      const s = stringAt(json, i + 1);
      if (s.end < 0) return -1;
      i = s.end - 1;
    } else if (OPENS[ch] !== undefined) shut.push(OPENS[ch]);
    else if (ch === shut.at(-1)) shut.pop();
    else if (shut.length === 0 && (ch === ',' || ch === '}')) return i;
  }
  return -1;
};

const SPACE = /[\s,]/u;
const skipped = (json: string, from: number): number => {
  let i = from;
  while (i < json.length && SPACE.test(json[i] ?? '')) i += 1;
  return i;
};

const BREAK = /\n/gu;
const breaksIn = (text: string): number => text.match(BREAK)?.length ?? 0;
/** The lines a field's words hold, as a person counts them: a closing line break ends the last line, it opens none. */
export const openLines = (o: Pick<Open, 'value' | 'breaks' | 'broken'>): number => o.breaks + (o.value.length > 0 && !o.broken ? 1 : 0);
const opened = (key: string, value: string): Open => ({ key, value, breaks: breaksIn(value), broken: value.endsWith('\n') });
/** The field with more of its words: only the new ones are read — the old ones may be a long run, joined, not copied. */
const grown = (o: Open, more: string): Open => (more === '' ? o : { key: o.key, value: o.value + more, breaks: o.breaks + breaksIn(more), broken: more.endsWith('\n') });

/** The fields from `from` on, beside the whole ones read before: a field not all here yet is read again from its start
 *  next time, and the one whose words are still coming is open. */
const fieldsFrom = (json: string, from: number, known: Readonly<Record<string, string>>): Scan => {
  const whole: Record<string, string> = { ...known };
  let i = skipped(json, from);
  while (i < json.length && json[i] === '"') {
    const start = i;
    const key = stringAt(json, i + 1);
    const colon = key.end < 0 ? -1 : json.indexOf(':', key.end);
    const at = colon < 0 ? json.length : skipped(json, colon + 1);
    if (at >= json.length) return { whole, open: null, at: start };
    if (json[at] !== '"') {
      const end = pastValue(json, at);
      if (end < 0) return { whole, open: null, at: start };
      i = skipped(json, end);
      continue;
    }
    const value = stringAt(json, at + 1);
    if (value.end < 0) return { whole, open: opened(key.text, value.text), at: value.stop };
    whole[key.text] = value.text;
    i = skipped(json, value.end);
  }
  return { whole, open: null, at: i };
};

/** The scan carried over the input as it now stands: only what came since is read. */
export const scanned = (json: string, s: Scan): Scan => {
  if (s.open !== null) {
    const more = stringAt(json, s.at);
    const open = grown(s.open, more.text);
    if (more.end < 0) return { whole: s.whole, open, at: more.stop };
    return fieldsFrom(json, more.end, { ...s.whole, [open.key]: open.value });
  }
  if (s.at >= 0) return fieldsFrom(json, s.at, s.whole);
  const brace = json.indexOf('{');
  return brace < 0 ? s : fieldsFrom(json, brace + 1, s.whole);
};
