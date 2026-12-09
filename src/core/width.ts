// How many terminal cells a string occupies (the surface list, 2.1b). This was `text.length` — JavaScript code
// units — which is right only for the ASCII subset and wrong in three different directions for everything else:
//
//   - a CJK ideograph is one code unit and two cells, so every column after it drifted left by one
//   - a combining mark is one code unit and *no* cells, so an accented name pushed columns right
//   - an emoji is two code units (a surrogate pair) and two cells, and a ZWJ sequence — a family, a flag, a
//     profession — is anywhere from four to eleven code units and still two cells
//
// Misaligned columns in a terminal are almost always this, and no renderer change fixes it: the renderer is
// laying out correctly against a wrong measurement. The table is the fix.
//
// This is deliberately not a dependency (R3). The ranges below are the load-bearing ones from Unicode's East
// Asian Width property plus the combining and emoji blocks; the long tail is rare enough in a code tool's
// surface that a table nobody can read would be the worse trade.

/** Code point ranges that occupy two cells: East Asian Wide (W) and Fullwidth (F). Written as text because they
 *  are *data* — a table of Unicode blocks — rather than constants some expression depends on, and a reader
 *  checking one against the standard should be able to read it off the line. */
const WIDE: readonly string[] = [
  '1100-115F', // Hangul Jamo initial consonants
  '2E80-303E', // CJK radicals, Kangxi, CJK symbols and punctuation
  '3041-33FF', // Hiragana, Katakana, Bopomofo, Hangul compatibility, CJK compatibility
  '3400-4DBF', // CJK Unified Ideographs Extension A
  '4E00-9FFF', // CJK Unified Ideographs
  'A000-A4CF', // Yi
  'AC00-D7A3', // Hangul syllables
  'F900-FAFF', // CJK compatibility ideographs
  'FE10-FE19', // vertical forms
  'FE30-FE6F', // CJK compatibility forms, small form variants
  'FF00-FF60', // fullwidth forms
  'FFE0-FFE6', // fullwidth signs
  '1F300-1F64F', // emoji: symbols, pictographs, emoticons
  '1F900-1F9FF', // emoji: supplemental symbols and pictographs
  '20000-2FFFD', // CJK Extension B and beyond
  '30000-3FFFD',
];

/** Ranges that occupy no cells at all: combining marks, and the format characters that join or modify. */
const ZERO: readonly string[] = [
  '0300-036F', // combining diacritical marks
  '0483-0489', // Cyrillic combining
  '0591-05BD', // Hebrew points
  '0610-061A', // Arabic marks
  '064B-065F', // Arabic diacritics
  '0E31-0E31', // Thai vowel above
  '0E34-0E3A',
  '1AB0-1AFF', // combining diacritical marks extended
  '1DC0-1DFF', // combining diacritical marks supplement
  '200B-200F', // zero-width space, ZWJ, ZWNJ, directional marks
  '20D0-20F0', // combining marks for symbols
  'FE00-FE0F', // variation selectors
  'FE20-FE2F', // combining half marks
  '1F3FB-1F3FF', // emoji skin-tone modifiers: they modify, they do not add a cell
  'E0020-E007F', // tag characters (subdivision flags)
];

/** Code points a terminal decides the width of **for itself**: the symbols that carry an emoji form. Unicode
 *  gives them no East Asian width worth the name, so one terminal draws them in a cell and the next draws them
 *  as an emoji in two, and there is no way to ask which — a query for the cursor's column after a glyph is a
 *  round trip inside the frame budget, and this table would still have to guess for the frame before it.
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

/** A wide glyph draws in two cells; everything else that draws at all uses one. */
const WIDE_CELLS = 2;
const HEX = 16;

/** `'1100-115F'` → the pair it names, parsed once at load rather than on every character. */
const parsed = (ranges: readonly string[]): readonly (readonly [number, number])[] =>
  ranges.map((r) => {
    const [lo = '', hi = ''] = r.split('-');
    return [parseInt(lo, HEX), parseInt(hi, HEX)] as const;
  });

const WIDE_RANGES = parsed(WIDE);
const ZERO_RANGES = parsed(ZERO);
const EMOJI_RANGES = parsed(EMOJI_FORM);

const within = (ranges: readonly (readonly [number, number])[], code: number): boolean => ranges.some(([lo, hi]) => code >= lo && code <= hi);

const ZWJ = parseInt('200D', HEX);
const CONTROL_END = parseInt('1F', HEX);
const DELETE = parseInt('7F', HEX);
/** The second control block, U+0080–U+009F. A terminal of the xterm family decodes them from UTF-8 and obeys
 *  them — U+009B *is* CSI — and gives them no columns, while this model gave them one. Pasting two of them put
 *  them straight into cells and left the emitter's cursor two columns adrift, so the row kept the tail of the
 *  frame before it: a second block cursor and a stray letter of the placeholder, until `^L` (2026-09-04, R27). */
const C1_START = parseInt('80', HEX);
const C1_END = parseInt('9F', HEX);

const isControlCode = (code: number): boolean => code <= CONTROL_END || code === DELETE || (code >= C1_START && code <= C1_END);

/** One code point's cells. Control characters draw nothing; everything unlisted is one cell, which is the right
 *  default — the alternative is claiming to know about scripts this table has never been tested against. */
const cellsOf = (code: number): number => {
  if (isControlCode(code)) return 0;
  // Every zero and wide range starts above the Latin letters, and a pasted draft is measured a character at a time
  // on every key (row 41): the guard keeps prose off the range walk, as `disputedWidth`'s keeps a frame of ASCII off.
  if (code < FIRST_RANGED) return 1;
  if (within(ZERO_RANGES, code)) return 0;
  return within(WIDE_RANGES, code) ? WIDE_CELLS : 1;
};

/** The first code point any zero or wide range holds, read off the tables: a range added below it moves it. */
const FIRST_RANGED = Math.min(...[...ZERO_RANGES, ...WIDE_RANGES].map(([lo]) => lo));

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
    if (code >= FIRST_DISPUTED && within(EMOJI_RANGES, code)) return true;
  }
  return false;
};

const FIRST_DISPUTED = parseInt('A9', HEX);

/** **Plain printable ASCII** (U+0020–U+007E): one cell a character and one glyph a character, exactly — every zero
 *  and wide range starts at U+0300 and no control is in it, so a pair like CR LF never is. Most of a frame is this, and
 *  each of its strings was walked a code point at a time, and split by the Unicode segmenter, on every keystroke: a
 *  third of a key's cost, measured on a 200-row board (2026-10-23). */
const PLAIN = /^[\x20-\x7e]*$/u;
/** **A string's cells, once** (2026-10-23): a board row says `·`, `…` or `✓`, so it misses the ASCII path, and every row
 *  of every pane was walked a code point at a time on every keystroke — a sixth of a key's cost on a 200-row board.
 *  A frame's strings are the last frame's, nearly all of them; short ones are kept, and the whole table let go at the
 *  cap rather than ever grow. */
const MEASURED_CHARS = 512;
const MEASURED_MOST = 16_384;
const measured = new Map<string, number>();
export const plainAscii = (text: string): boolean => PLAIN.test(text);

/** A string a code point at a time: each character, the cells it draws on its own, and whether it is **joined** —
 *  the part after a joiner, drawn inside the same glyph as the part before it, so it adds nothing to the string's
 *  cells. One walk for `cellsIn` and for a reader that needs a line's cells *and* every tail's, each character
 *  measured once: the draft's wrap (`ui/draft.ts`, row 41). */
export const eachCell = (text: string, visit: (char: string, cells: number, joined: boolean) => void): void => {
  let joined = false;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    visit(char, code === ZWJ ? 0 : cellsOf(code), joined);
    joined = code === ZWJ;
  }
};

/** The cells a string occupies. Iterated by code *point*, so a surrogate pair is one character, and a ZWJ
 *  sequence collapses to the width of its first joined part — which is what a terminal that understands the
 *  sequence draws, and close enough on one that does not. */
export const cellsIn = (text: string): number => {
  if (plainAscii(text)) return text.length;
  const known = measured.get(text);
  if (known !== undefined) return known;
  let cells = 0;
  eachCell(text, (_, own, joined) => {
    if (!joined) cells += own;
  });
  if (text.length <= MEASURED_CHARS) {
    if (measured.size >= MEASURED_MOST) measured.clear();
    measured.set(text, cells);
  }
  return cells;
};
