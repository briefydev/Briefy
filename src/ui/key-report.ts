// `briefy keys` (§12 phase 0): the answer to "is this key broken, or is my terminal not sending it?". Every
// documented binding, what this build does with it, and — when bytes are piped in — the raw sequence a terminal
// actually sent, the key it parsed to, and the command it routed to. Pure, so the same table is what E39 asserts.
import { BINDINGS } from './keys.js';
import { MEANINGS } from './keymap-config.js';
import type { Caps } from './caps.js';
import { capsLine } from './caps.js';
import { foldRow } from './markdown.js';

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

/** The report, folded to `width` where there is one — a terminal's columns; a pipe keeps each row whole. */
export const keyReport = (caps: Caps, width?: number): readonly string[] => [
  ...foldRow(capsLine(caps), width, 0),
  '',
  'every key this build knows:',
  ...BINDINGS.flatMap((b) => foldRow(`${LEAD}${b.keys.padEnd(COLUMN)}${b.action}  (${b.when})`, width, SAYS_AT)),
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
