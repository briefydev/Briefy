// How many terminal cells a string occupies, and where it may be cut. This was `text.length` — JavaScript code
// units — which is right only for ASCII: a CJK ideograph is one code unit and two cells, a combining mark is one
// code unit and no cells, and a joined emoji — a family, a flag, a skin tone — is many code units and two cells.
// Misaligned columns in a terminal are almost always a wrong measurement, and no renderer change fixes that.
//
// Measured by `string-width`, the library terminal programs share, rather than a table of our own: it sums the
// cells of each grapheme the way terminals draw it — a Devanagari conjunct, a Thai vowel that takes a cell, an emoji
// sequence as one wide glyph. Cut by grapheme (`Intl.Segmenter`), so no cut ever lands inside one: a consonant never
// loses its vowel sign, a family never loses its children.
import stringWidth from 'string-width';

/** Code points a terminal decides the width of **for itself**: the symbols that carry an emoji form. Unicode
 *  gives them no East Asian width worth the name, so one terminal draws them in a cell and the next draws them
 *  as an emoji in two, and there is no way to ask which — a query for the cursor's column after a glyph is a
 *  round trip inside the frame budget, and a measurement would still have to guess for the frame before it.
 *
 *  This is not a claim about how wide they are: it is a list of the ones we do not know, and the emitter reads
 *  it to **stop trusting the cursor** after one (`engine/emit.ts`). Over-inclusion costs a cursor move; leaving
 *  one out costs the rest of the row. Box Drawing (2500–257F) and Block Elements (2580–259F) are deliberately
 *  out: every terminal draws them in one cell, and the cockpit draws them in runs a border long.
 *
 *  Found by driving P3: the dial cycled to `manual`, whose mark `⏸` is the one glyph on the status line with an
 *  emoji form, and the row kept the tail of the row before it until `^L` or a resize (§25). */
const EMOJI_FORM: readonly string[] = [
  '00A9-00AE', // copyright, registered
  '203C-2049', // double exclamation, interrobang
  '2122-2139', // trade mark, information
  '2190-24FF', // arrows, mathematical operators, misc technical (⌚ ⏸ ⏹ ⏺), enclosed alphanumerics
  '25A0-25FF', // geometric shapes (▪ ▶ ◀ ◻)
  '2600-27BF', // misc symbols and dingbats (☀ ★ ⚠ ✂ ✅ ❤ ➡)
  '2934-2935', // curved arrows
  '2B00-2BFF', // misc symbols and arrows (⬅ ⬛ ⭐)
  'FE0F-FE0F', // the emoji variation selector: the glyph before it is an emoji, whatever it was
  '1F000-1FAFF', // every emoji plane block
];

const HEX = 16;

/** `'2190-24FF'` → the pair it names, parsed once at load rather than on every character. */
const EMOJI_RANGES = EMOJI_FORM.map((r) => {
  const [lo = '', hi = ''] = r.split('-');
  return [parseInt(lo, HEX), parseInt(hi, HEX)] as const;
});

const CONTROL_END = parseInt('1F', HEX);
const DELETE = parseInt('7F', HEX);
/** The second control block, U+0080–U+009F. A terminal of the xterm family decodes them from UTF-8 and obeys
 *  them — U+009B *is* CSI — and gives them no columns. Pasting two of them put them straight into cells and left
 *  the emitter's cursor two columns adrift, so the row kept the tail of the frame before it: a second block cursor
 *  and a stray letter of the placeholder, until `^L` (2026-09-04, R27). */
const C1_START = parseInt('80', HEX);
const C1_END = parseInt('9F', HEX);

const isControlCode = (code: number): boolean => code <= CONTROL_END || code === DELETE || (code >= C1_START && code <= C1_END);

/** A control character — a newline, a tab, an escape. It measures zero cells like a combining mark does, but it
 *  must never be *joined* onto the glyph before it the way a mark is: a cell whose text carries a newline is
 *  written to the terminal verbatim, and the frame breaks from that column to the end of the screen. A worker's
 *  multi-line commit message reached a permission card and did exactly that (the owner, 2026-09-04). */
export const isControl = (text: string): boolean => isControlCode(text.codePointAt(0) ?? 0);

/** Whether a glyph's width is the terminal's to decide rather than ours: it carries an emoji form, so what
 *  `cellsIn` answers for it may be one cell short of what the screen shows. The caller's job is then to place
 *  the next cell rather than to assume where the last one left the cursor — one glyph may be drawn wrong; the
 *  rest of the row must not be. */
export const disputedWidth = (text: string): boolean => {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    // Every disputed range starts above the Latin-1 letters, and this is asked of every cell the emitter
    // writes: the guard keeps a frame of ASCII off the range walk entirely.
    if (code >= FIRST_DISPUTED && EMOJI_RANGES.some(([lo, hi]) => code >= lo && code <= hi)) return true;
  }
  return false;
};

const FIRST_DISPUTED = parseInt('A9', HEX);

/** **Plain printable ASCII** (U+0020–U+007E): one cell a character and one glyph a character, exactly — no mark and
 *  no control is in it, so a pair like CR LF never is. Most of a frame is this, and each of its strings was measured,
 *  and split by the Unicode segmenter, on every keystroke: a third of a key's cost, measured on a 200-row board
 *  (2026-10-23). */
const PLAIN = /^[\x20-\x7e]*$/u;
export const plainAscii = (text: string): boolean => PLAIN.test(text);

/** **A string's cells, once** (2026-10-23): a board row says `·`, `…` or `✓`, so it misses the ASCII path, and every row
 *  of every pane was measured again on every keystroke — a sixth of a key's cost on a 200-row board. A frame's strings
 *  are the last frame's, nearly all of them; short ones are kept, and the whole table let go at the cap rather than
 *  ever grow. */
const MEASURED_CHARS = 512;
const MEASURED_MOST = 16_384;
const measured = new Map<string, number>();

/** U+00AD, the soft hyphen. `string-width` counts it as nothing, being invisible inside a word in a document; a
 *  terminal prints it, one cell wide (xterm with its Unicode 11 widths, as the driven screens are read back). */
const SOFT_HYPHEN = /­/gu;

/** The cells a string occupies, as a terminal draws it: `string-width`, which strips nothing here — an escape
 *  sequence that reached a row is drawn cell for cell by the grid (its controls dropped), so it is measured so. */
export const cellsIn = (text: string): number => {
  if (plainAscii(text)) return text.length;
  const known = measured.get(text);
  if (known !== undefined) return known;
  const cells = stringWidth(text, { countAnsiEscapeCodes: true }) + (text.match(SOFT_HYPHEN)?.length ?? 0);
  if (text.length <= MEASURED_CHARS) {
    if (measured.size >= MEASURED_MOST) measured.clear();
    measured.set(text, cells);
  }
  return cells;
};

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** A string as its graphemes: a base character with its marks, a conjunct, a ZWJ sequence, a flag — what the eye
 *  sees as one glyph and the terminal draws in one cell or more. Every cut and every cell is made of whole ones. */
export const graphemes = (text: string): readonly string[] => (plainAscii(text) ? text.split('') : Array.from(segmenter.segment(text), (s) => s.segment));

/** A string a grapheme at a time, each with the cells it draws. One walk for a reader that needs a line's cells
 *  *and* every tail's, each glyph measured once: the draft's wrap (`ui/draft.ts`, row 41). */
export const eachCell = (text: string, visit: (glyph: string, cells: number) => void): void => {
  for (const glyph of graphemes(text)) visit(glyph, cellsIn(glyph));
};

/** The cells `ch` adds when a program prints it right behind `before`, the glyph already in the cell before the
 *  cursor: none where the two draw as one glyph no wider than `before` was — a skin tone, a flag's second half,
 *  the rest of a joined emoji, a mark — and its own cells otherwise. A terminal that reads a program's bytes a code
 *  point at a time (`core/vt.ts`) keeps in one cell what the program measured as one glyph. */
export const cellsAfter = (before: string, ch: string): number => (cellsIn(`${before}${ch}`) === cellsIn(before) ? 0 : cellsIn(ch));
