// `briefy keys` (§12 phase 0): the answer to "is this key broken, or is my terminal not sending it?". Every
// documented binding, what this build does with it, and — when bytes are piped in — the raw sequence a terminal
// actually sent, the key it parsed to, and the command it routed to. Pure, so the same table is what E39 asserts.
import { BINDINGS } from './keys.js';
import { MEANINGS } from './keymap-config.js';
import type { Caps } from './caps.js';
import { capsLine } from './caps.js';
import { foldRow } from './markdown.js';
import { keysScreen } from './screens/keys.js';

const COLUMN = 22;
const ESC = '\u001b';
/** Control codes print as `^A`: the letter is the code plus this, which is how a terminal shows them. */
const CONTROL_OFFSET = 64;

/** What a byte sequence looks like when it is printed rather than obeyed. */
export const visible = (bytes: string): string =>
  Array.from(bytes, (c) => (c === ESC ? '\\e' : c < ' ' ? `^${String.fromCharCode(c.charCodeAt(0) + CONTROL_OFFSET)}` : c)).join('');

/** The two blanks a binding's row opens on, and where its words begin: what a row that runs on is set in to (`foldRow`). */
const LEAD = '  ';
const SAYS_AT = LEAD.length + COLUMN;

/** The columns the keys sheet is laid out to where there are none: a pipe, a file. */
const PIPED_COLS = 120;

/** The report, folded to `width` where there is one — a terminal's columns; a pipe is laid out to `PIPED_COLS`. Every key
 *  is the `?` sheet's (`keysScreen`): start here, then each place under its own heading, below its head (its `esc back` is
 *  the overlay's). A row a key wrote with `(input)` at its end, padded to a column long keys ran into (`^Jnewline`), made
 *  ~70 rows hard to learn (developer drive, 2026-12-10). */
export const keyReport = (caps: Caps, width?: number): readonly string[] => [
  ...foldRow(capsLine(caps), width, 0),
  '',
  'every key this build knows — start here, then where each one works:',
  ...keysScreen(BINDINGS, width ?? PIPED_COLS).rows.slice(1).map((row) => row.cells.map((cell) => cell.text).join('').trimEnd()),
  '',
  'chords that mean two things, and what decides which:',
  ...MEANINGS.flatMap((m) => foldRow(`${LEAD}${m.chord.padEnd(COLUMN)}${m.action} — ${m.note}`, width, SAYS_AT)),
  '',
  ...foldRow('the key that leaves a terminal is rebound in ~/.briefy/keys.json, e.g. { "^E": "leave" }; the rest are fixed for now.', width, 0),
  ...foldRow('pipe a terminal\'s bytes in to see what it actually sends: briefy keys - < /dev/tty', width, 0),
];

/** Bytes in, one line out per sequence: what arrived, and what it parses to. */
export const bytesReport = (raw: string): readonly string[] =>
  raw
    .split(/(?=\u001b)/u)
    .filter((s) => s !== '')
    .map((seq) => `  ${visible(seq).padEnd(COLUMN)}${String(seq.length)} byte${seq.length === 1 ? '' : 's'}`);
