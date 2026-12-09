// An ASCII twin for every glyph (§4a D1, "a mode, not a tier"): under a locale that cannot show the spec's
// characters, every one has a one-cell stand-in, so columns hold and nothing is lost but delight. A glyph this
// table does not know still degrades to something printable rather than to a box of tofu.
const TWINS: Readonly<Record<string, string>> = {
  // the spine, rules and corners — the rounded set is the asking dialog's (`asking.ts`)
  '╭': '+', '╮': '+', '╰': '+', '╯': '+', '├': '+', '│': '|', '└': '+', '─': '-', '┃': '|', '╿': '|', '╽': '|', '━': '=',
  // calls, results, marks
  '⏺': '*', '⎿': '>', '▌': '|', '▍': '_', '▏': '|', '›': '>', '▾': 'v', '▼': 'v', '▶': '>',
  // the six states and the two marks that are not states (plan.md 31.3). The page's own twins for the first and
  // the last are `(!)` and `<>`; both are wider than the cell they stand in, and a twin that changes a row's
  // width drifts every column after it — the exact failure this table exists to prevent. So each is the one
  // letter of the page's twin that fits, and the reader mode says the state in words instead (`reader.ts`).
  '◉': '!', '●': '*', '↑': '^', '○': 'o', '✓': 'v', '✕': 'x', '▸': '>', '⇄': '=', '❯': '>',
  // marks that are not the floor's, and the retired ones other screens still draw
  '✗': 'x', '◆': '!', '⋯': '.', '∙': '.', '⚠': '!', '✽': '*',
  // the working star's breath (UITodo C5, `living.ts`): one still twin, as the star has one still glyph
  '✢': '*', '✳': '*', '✶': '*', '✻': '*',
  // meters: the gauge, the braille burn, the block ramps, held marks
  '▰': '#', '▱': '-', '⣀': '.', '⣄': ':', '⣤': '-', '⣦': '=', '⣶': '+', '⣷': '*', '⣿': '#',
  '▁': '.', '▂': ':', '▃': '-', '▄': '=', '▅': '+', '▆': '*', '▇': '#', '█': '#', '░': '-', '▪': '#',
  // The glass's corners and sides (task rows 115, 117): a box in the oldest characters there are.
  '▗': '.', '▖': '.', '▝': "'", '▘': "'", '▐': '|', '▀': '-',
  // the dial and the hint bars
  '⏸': '=', '⇡': '^', '⏵': '>', '⇧': 'S', '⇥': 'T', '⌥': 'M', '↓': 'v', '←': '<', '→': '>', '↵': 'J', '↳': '>',
  // punctuation the screens use
  '⋮': ':', '↻': '~', '✱': '*', '⏎': 'J', '✔': '+', '✖': 'x', '≡': '=', '‹': '<', '╌': '-', '┊': ':', '◐': '*', '⌕': '/',
  '’': "'", '‘': "'", '·': '.', '…': '~', '×': 'x', '—': '-', '–': '-', '−': '-', '⟶': '>', '⟵': '<', '≤': '<', '≥': '>',
};

const LAST_ASCII = 0x7e;
const FALLBACK = '?';

/** The same text, every non-ASCII character replaced by its one-cell twin. */
export const asciiTwin = (text: string): string => Array.from(text, (ch) => (ch.codePointAt(0) ?? 0) > LAST_ASCII ? (TWINS[ch] ?? FALLBACK) : ch).join('');

/** True when nothing in the text needs a twin — what E62 asserts of every row under a non-UTF-8 locale. */
export const isAscii = (text: string): boolean => Array.from(text).every((ch) => (ch.codePointAt(0) ?? 0) <= LAST_ASCII);
