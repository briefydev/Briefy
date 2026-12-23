// **A key is typed inside its own card** (task row 125; the owner: "while asking for api key for any flow, the modal itself
// should have a composer (its very very important)"). A secret card — an API key, a token, a password — drew its question
// and a "Type your answer" row while the key went into the composer under it, two places to look at for one line. Now the
// card holds the field: what it asks in bold, where to get one quiet under it, and the line you type into as dots with its
// caret. The keys still reach the one editor (`lines.ts secretTakes` routes its line to the card), so paste and editing
// are the composer's own; only where it is drawn moved.
import { c, type Cell } from '../paint/model.js';
import { inkOf } from '../theme.js';
import { BLANK, chipsRow, quiet, sentence, type Key } from './dialog.js';
import { GUTTER, inGutter } from './card-gutter.js';
import { fieldRows } from './dialog-rows.js';
import type { Question } from '../state.js';
import type { Modal } from './cockpit.js';

/** A secret is drawn as one dot per character, as every key field does (`new-form-modal.ts`). */
const SECRET_DOT = '•';

/** What the empty field says. */
const PASTE_HERE = 'paste it here';

const KEYS: readonly Key[] = [
  { key: '↵', word: 'save' },
  { key: 'esc', word: 'back' },
];

/** **The page that makes the key, as a link** (the owner, 2026-11-27: "extremely smooth with links"): each whole web
 *  address the card says, in the link's ink. Its `https://` is what a terminal finds to open — the cockpit's canvas
 *  keeps a column's ink and no hyperlink (`canvas.ts Mark`), so the cell's own `link` is read only where a row is
 *  painted as it was built. Only an address said whole on one row: a part of one cut at a narrow card's edge would open
 *  another page. The mark that ends its sentence is the sentence's, never the address's. */
const ADDRESS = /(https:\/\/\S*[^\s.,;:!?)\]}'"’”])/u;
const linked = (rows: readonly (readonly Cell[])[], text: string): readonly (readonly Cell[])[] => {
  const whole = new Set(text.match(new RegExp(ADDRESS.source, 'gu')) ?? []);
  if (whole.size === 0) return rows;
  return rows.map((row) => row.flatMap((cell) => cell.text.split(ADDRESS).filter((part) => part !== '').map((part): Cell => (whole.has(part) ? { ...c(inkOf('accent'), part), link: part } : { ...cell, text: part }))));
};

/** The card: the first line of the question bold, the rest quiet under it, then the field. `typed` is the line the card
 *  holds now — empty until it is the card's. Nothing in it is a choice, so no row is a pick. */
export const secretCard = (q: Question, o: { readonly typed: string; readonly title: string; readonly room: number; readonly scroll?: number }): Modal => {
  const room = o.room - GUTTER;
  const [ask = '', ...where] = q.text.split('\n');
  const said = linked([...sentence(ask, { room, kind: 'question' }), ...(where.length === 0 ? [] : quiet(where.join(' '), { room, kind: 'question' }))], q.text);
  const field = [BLANK, ...fieldRows({ text: SECRET_DOT.repeat(o.typed.length), placeholder: PASTE_HERE, room: o.room })];
  return { id: 'card', kind: 'question', title: o.title, mark: 'accent', cells: inGutter(said), pinned: [...field, BLANK, ...inGutter([chipsRow(['Save', 'Back'], 0)])], picks: [...[...said, ...field, BLANK].map(() => null), 0], keys: KEYS, ...(o.scroll === undefined ? {} : { scroll: o.scroll }) };
};
