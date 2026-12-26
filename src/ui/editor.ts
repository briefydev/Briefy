// The input line as a pure reducer (R11): cursor, history, kill/yank-free editing keys, one text out on submit.
// No Ink here, so every key is testable; the component only maps keys to actions.
//
// **A row is a visual row now, not a logical line** (1.37). The draft soft-wraps, so `↑` and `↓` walk the rows
// you can see — `draft.ts` says where the breaks fall and this file asks it. The caller passes the width it
// drew at; one that does not know a width (a `set`, a paste, an eval) gets `NO_WRAP`, under which a visual row
// *is* a logical line and every function here does exactly what it did before.
//
// **`^A`, `^E`, `⌥↑` and `⌥↓` stay logical on purpose.** A chord must not mean something different because the
// terminal was resized: `^A` is the start of the line you typed and `⌥↑` the start of the draft, whatever the
// box is doing to them. `↑`/`↓` are the exception because walking what is drawn is the only thing they can
// honestly mean, and a goal column is a visual idea already. (In the cockpit the keymap takes both chords before
// they reach here — `^A` is its prefix and `^E` opens the draft in your editor, T19 row 3 — and hands `Home`,
// `End` and `^A ^A` on as the same two actions; the reducer's own table is unchanged.)
// **A selection is one number** (1.38): `anchor`, the end the pointer started at, with `cursor` as the end it
// is at now — so the caret is the focus and a drag has a visible direction. Three verbs cover all 24 actions:
// an edit that means "remove what is here" REPLACES the range, a kill chord KILLS it into the ring, and
// everything else DROPS it, which `at()` does for every one of them at once, the way it drops the goal column.
import { indexOfCell, NO_WRAP, placeOf, wrapDraft } from './draft.js';

export type Editor = {
  readonly text: string;
  readonly cursor: number;
  readonly history: readonly string[];
  /** Position in history while browsing with ↑/↓; null when editing a fresh line. */
  readonly index: number | null;
  /** The fresh line kept aside while browsing history. */
  readonly stash: string;
  /** Ctrl+K/U/W put text here; Ctrl+Y pastes it back. The head of the ring. */
  readonly killed: string;
  /** Every kill, newest first: ⌥Y after ^Y swaps the pasted text for the one before it (readline's kill ring). */
  readonly ring: readonly string[];
  /** Where the last yank landed, while nothing else has been typed — what ⌥Y replaces. */
  readonly yanked: { readonly from: number; readonly to: number } | null;
  /** Ctrl+_ walks back through edits. */
  readonly undo: readonly { readonly text: string; readonly cursor: number; readonly anchor: number | null; readonly pastes: Readonly<Record<string, string>> }[];
  /** Ctrl+S: a draft put aside; pressed again on an empty line it comes back. */
  readonly stashed: string | null;
  /** Long pastes collapse to a chip on the line; the text goes out whole on submit. */
  readonly pastes: Readonly<Record<string, string>>;
  /** The column ↑ and ↓ are trying to keep, **in cells** of the visual row. Stepping down through a short line
   *  and back up used to land where the short line ended and stay there — the column was lost the moment it was
   *  clamped, which is not what any editor does. Set by a vertical move, cleared by everything else, so it can
   *  never go stale (M1 (c)). Cells rather than characters since 1.37, because the rows it walks are wrapped by
   *  cell and a column that meant characters would drift on a line of wide glyphs. */
  readonly goal: number | null;
  /** The end of the selection the pointer **started** at; `cursor` is the end it is at now, so the caret is
   *  drawn at the focus and a drag has a direction you can see. Null, or equal to the cursor, is no selection.
   *  Set by pointer selection or Shift movement, restored by undo, and dropped by plain moves through at(). */
  readonly anchor: number | null;
};

export type EditorAction =
  | { readonly type: 'insert'; readonly text: string }
  | { readonly type: 'set'; readonly text: string }
  | { readonly type: 'backspace' }
  | { readonly type: 'delete' }
  | { readonly type: 'extend'; readonly move: 'left' | 'right' | 'up' | 'down' | 'home' | 'end' | 'wordBack' | 'wordForward' | 'docStart' | 'docEnd' }
  | { readonly type: 'left' }
  | { readonly type: 'right' }
  | { readonly type: 'home' }
  | { readonly type: 'end' }
  /** The draft's own two ends, where `home` and `end` are the line's (M1 (c)). */
  | { readonly type: 'docStart' }
  | { readonly type: 'docEnd' }
  | { readonly type: 'wordBack' }
  | { readonly type: 'wordForward' }
  | { readonly type: 'killWordBack' }
  | { readonly type: 'killWordForward' }
  | { readonly type: 'killToStart' }
  | { readonly type: 'killToEnd' }
  | { readonly type: 'yank' }
  | { readonly type: 'yankPop' }
  | { readonly type: 'undo' }
  | { readonly type: 'stash' }
  | { readonly type: 'newline' }
  | { readonly type: 'up' }
  | { readonly type: 'down' }
  | { readonly type: 'clear' }
  /** The pointer, through the same reducer the keys use (1.38): a press collapses to a caret, a drag extends
   *  from the anchor, a double-click takes the word and a third click the **logical line** — a visual row is an
   *  accident of the width, which is why `^A` and `^E` are not one either (1.37). */
  | { readonly type: 'select'; readonly at: number; readonly how: SelectHow };

export type SelectHow = 'caret' | 'extend' | 'word' | 'line';

/** The subset of Ink's key flags the editor understands; named here so the reducer needs no Ink. */
export type KeyFlags = {
  readonly ctrl: boolean;
  readonly shift?: boolean;
  readonly meta: boolean;
  readonly backspace: boolean;
  readonly delete: boolean;
  readonly leftArrow: boolean;
  readonly rightArrow: boolean;
  readonly upArrow: boolean;
  readonly downArrow: boolean;
};

const HISTORY_MAX = 200;
// The last word starts where a word does (row 41): from inside a long one, before another word, ^W read it again from
// each of its letters.
const WORD = /(?<!\S)\S+\s*$/u;

const UNDO_MAX = 50;
const RING_MAX = 10;

export const emptyEditor = (): Editor => ({ text: '', cursor: 0, history: [], index: null, stash: '', killed: '', ring: [], yanked: null, undo: [], stashed: null, pastes: {}, goal: null, anchor: null });

/** More than this collapses to `[Pasted text #n +lines]`, like the CLI developers know. */
export const PASTE_CHARS = 800;
const PASTE_LINES = 2;
const CHIP = /\[Pasted text #(\d+) \+\d+ lines\]/gu;

const chipOf = (n: number, text: string): string => `[Pasted text #${String(n)} +${String(text.split('\n').length)} lines]`;

/** Chips back to their text. */
export const expandPastes = (e: Editor): string => e.text.replace(CHIP, (chip, n: string) => e.pastes[n] ?? chip);

/** Every move and every edit comes through here, so this is where a selection ends: one place drops it, exactly
 *  as one place drops the goal column, and no action can forget to (1.38). `select` and `undo` are the two that
 *  put an anchor back, after calling this. */
const at = (e: Editor, text: string, cursor: number): Editor => ({ ...e, text, cursor: Math.max(0, Math.min(text.length, cursor)), goal: null, anchor: null });

/** A vertical move keeps the column it is aiming for; every other move is `at`, which drops it. */
const atGoal = (e: Editor, cursor: number, goal: number): Editor => ({ ...at(e, e.text, cursor), goal });

/** An edit that changes the text remembers what it replaced — **the text, the caret, the selection and the
 *  pastes**, which is what makes one `^_` put back the range that produced the edit (1.38) and keeps `pastes`
 *  in step with the chips actually on the line: the two are saved and restored together, so they can never
 *  disagree about what a chip means. */
const edit = (e: Editor, text: string, cursor: number): Editor =>
  text === e.text ? at(e, text, cursor) : { ...at(e, text, cursor), pastes: kept(e.pastes, text), yanked: null, undo: [...e.undo.slice(-(UNDO_MAX - 1)), { text: e.text, cursor: e.cursor, anchor: e.anchor, pastes: e.pastes }] };

/** `pastes` keeps only the chips still on the line. An entry whose chip has been deleted is unreachable — and
 *  worse than unreachable once keys are allocated from what is there: see `inserted`. */
const kept = (pastes: Readonly<Record<string, string>>, text: string): Readonly<Record<string, string>> => {
  const keys = Object.keys(pastes);
  if (keys.length === 0) return pastes;
  const live = new Set([...text.matchAll(CHIP)].map((m) => m[1] ?? ''));
  return keys.every((k) => live.has(k)) ? pastes : Object.fromEntries(keys.filter((k) => live.has(k)).map((k) => [k, pastes[k] ?? '']));
};

const kill = (e: Editor, text: string, cursor: number, removed: string): Editor => ({ ...edit(e, text, cursor), killed: removed, ring: [removed, ...e.ring].slice(0, RING_MAX) });

/** The stretch a selection covers, or null when there is none. Exported because the frame draws it and the
 *  pointer reads it back; it is derived from the two ends rather than stored, so it cannot go stale. */
export const rangeOf = (e: Editor): { readonly from: number; readonly to: number } | null => {
  const a = e.anchor;
  if (a === null || a === e.cursor) return null;
  return { from: Math.min(a, e.cursor), to: Math.max(a, e.cursor) };
};

/** The draft with the range taken out and the caret where it began — **as plain values, not as an edit**. A
 *  replace has to be one entry on the undo stack, or one `^_` would put the deleted text back and leave what
 *  was typed over it (1.38). */
const without = (e: Editor): { readonly text: string; readonly cursor: number } => {
  const r = rangeOf(e);
  return r === null ? { text: e.text, cursor: e.cursor } : { text: e.text.slice(0, r.from) + e.text.slice(r.to), cursor: r.from };
};

/** Both ends widened to cover any chip they cut. **A chip is one thing on the line the way a two-cell glyph is
 *  one character**, and this repo already answers that question the same way — `indexOfCell` puts a press on the
 *  right half of a glyph *before* it. Half a chip left on the line is text the model is sent that nobody wrote;
 *  expanding a cut chip to its text instead would put the four thousand characters back on the line, which is
 *  the thing the chip exists to prevent. */
const snapped = (text: string, from: number, to: number): { readonly from: number; readonly to: number } => {
  let out = { from, to };
  for (const m of text.matchAll(CHIP)) {
    const start = m.index;
    const end = start + m[0].length;
    out = { from: out.from > start && out.from < end ? start : out.from, to: out.to > start && out.to < end ? end : out.to };
  }
  return out;
};

/** What a double-click takes: letters, digits and underscores. Punctuation beside a word is not part of it, and
 *  a path is not one word — those are a drag or a third click. Conventional on purpose; a double-click that took
 *  more than every other editor takes is a surprise in a gesture nobody looks at while making. */
const WORD_CHAR = /[\p{L}\p{N}_]/u;

const wordAround = (text: string, index: number): { readonly from: number; readonly to: number } => {
  let from = index;
  let to = index;
  while (from > 0 && WORD_CHAR.test(text.charAt(from - 1))) from -= 1;
  while (to < text.length && WORD_CHAR.test(text.charAt(to))) to += 1;
  return { from, to };
};

/** What a third click takes: the **logical** line, not the visual row. A row is an accident of how wide the box
 *  is this second, which is the same reason `^A` and `^E` are not rows either (1.37). */
const lineAround = (text: string, index: number): { readonly from: number; readonly to: number } => {
  const nl = text.indexOf('\n', index);
  return { from: index <= 0 ? 0 : text.lastIndexOf('\n', index - 1) + 1, to: nl === -1 ? text.length : nl };
};

/** A range with the caret at the end the pointer is at, so a drag keeps the direction it was made in. */
const spanned = (e: Editor, from: number, to: number): Editor => {
  const r = snapped(e.text, Math.min(from, to), Math.max(from, to));
  const back = to < from;
  return { ...at(e, e.text, back ? r.from : r.to), anchor: back ? r.to : r.from };
};

/** The pointer's one action. A press collapses the selection to a caret and leaves the anchor there for the
 *  drag that may follow; `extend` moves the caret and keeps it. */
const selected = (e: Editor, a: { readonly at: number; readonly how: SelectHow }): Editor => {
  const index = Math.max(0, Math.min(e.text.length, a.at));
  if (a.how === 'word') {
    const w = wordAround(e.text, index);
    return spanned(e, w.from, w.to);
  }
  if (a.how === 'line') {
    const l = lineAround(e.text, index);
    return spanned(e, l.from, l.to);
  }
  if (a.how === 'extend') return spanned(e, e.anchor ?? e.cursor, index);
  return { ...at(e, e.text, index), anchor: index };
};

/** Which **logical line** the cursor is on and how far into it — what `^A` and `^E` are the ends of. Kept split
 *  on `\n` alone after 1.37, which is the whole of why those two chords survive soft-wrap unchanged. */
const lineOf = (text: string, cursor: number): { row: number; col: number; rows: string[] } => {
  const rows = text.split('\n');
  let seen = 0;
  for (const [row, line] of rows.entries()) {
    if (cursor <= seen + line.length) return { row, col: cursor - seen, rows };
    seen += line.length + 1;
  }
  return { row: rows.length - 1, col: rows.at(-1)?.length ?? 0, rows };
};

/** The width one row of the draft is drawn at. An options object, not a third number, so that passing this
 *  reducer straight to `Array.prototype.reduce` — which would hand it the array index — is a type error rather
 *  than a wrap two cells wide. */
type Wrap = { readonly cols: number };
const WHOLE: Wrap = { cols: NO_WRAP };

/** ↑/↓ move inside the draft first; on the edge row they browse history — which is deliberate and stays
 *  (§4a C3). They walk **visual** rows since 1.37: on a draft that wraps, the row above is usually the same
 *  sentence, and a ↑ that left it for the history would be the composer forgetting what is on screen. The
 *  column they aim for survives a short row, which is what the goal is for (M1 (c)). */
const vertical = (e: Editor, step: number, w: Wrap): Editor => {
  const rows = wrapDraft(e.text, w.cols);
  const { row, cell } = placeOf(rows, e.cursor);
  const goal = Math.max(e.goal ?? 0, cell);
  const target = row + step;
  if (target < 0 || target >= rows.length) return browse(e, step);
  return atGoal(e, indexOfCell(rows, target, goal), goal);
};

const wordStart = (text: string, cursor: number): number => cursor - (WORD.exec(text.slice(0, cursor))?.[0].length ?? cursor);
const wordEnd = (text: string, cursor: number): number => cursor + (/^\s*\S+/u.exec(text.slice(cursor))?.[0].length ?? text.length - cursor);

const browse = (e: Editor, step: number): Editor => {
  if (e.history.length === 0) return e;
  const from = e.index ?? e.history.length;
  const index = Math.max(0, Math.min(e.history.length, from + step));
  if (index === e.history.length) return { ...at(e, e.stash, e.stash.length), index: null };
  const text = e.history[index] ?? '';
  return { ...at(e, text, text.length), index, stash: e.index === null ? e.text : e.stash };
};

/** Terminals and Ink versions differ on whether a control key arrives as ^X with `ctrl` or as the raw byte; both work. */
const RAW_CTRL: Readonly<Record<string, string>> = { '\u0001': 'a', '\u0005': 'e', '\u0015': 'u', '\u000b': 'k', '\u0017': 'w', '\u0019': 'y', '\u001f': '_', '\u0010': 'p', '\u000e': 'n', '\u0013': 's', '\n': 'j' };

const CTRL_KEYS: Readonly<Record<string, EditorAction>> = { a: { type: 'home' }, e: { type: 'end' }, u: { type: 'killToStart' }, k: { type: 'killToEnd' }, w: { type: 'killWordBack' }, y: { type: 'yank' }, _: { type: 'undo' }, p: { type: 'up' }, n: { type: 'down' }, s: { type: 'stash' }, j: { type: 'newline' } };
const META_KEYS: Readonly<Record<string, EditorAction>> = { b: { type: 'wordBack' }, f: { type: 'wordForward' }, d: { type: 'killWordForward' }, y: { type: 'yankPop' } };

/** A modifier makes a move bigger: a word instead of a character, the whole draft instead of a row (M1 (c)). */
const arrowAction = (key: KeyFlags): { readonly type: Extract<EditorAction, { type: 'extend' }>['move'] } | null => {
  const bigger = key.meta || key.ctrl;
  if (key.leftArrow) return bigger ? { type: 'wordBack' } : { type: 'left' };
  if (key.rightArrow) return bigger ? { type: 'wordForward' } : { type: 'right' };
  if (key.upArrow) return key.meta ? { type: 'docStart' } : { type: 'up' };
  return key.downArrow ? (key.meta ? { type: 'docEnd' } : { type: 'down' }) : null;
};

/** The draft's one line break is `\n`: a terminal's `\r` and `\r\n` become it. */
const lines = (text: string): string => text.replace(/\r\n?/gu, '\n');

/** What a keypress means to the line; null when the key is not the editor's (Enter, Tab, Esc, ^L…). */
const deleteAction = (input: string, key: KeyFlags): EditorAction => {
  if (key.meta) return { type: 'killWordBack' };
  return key.delete && !key.backspace && input !== '' ? { type: 'delete' } : { type: 'backspace' };
};

/** ^X and ⌥X, whether the terminal sent the letter with a flag or the raw control byte; undefined when neither applies. */
const modifierAction = (input: string, key: KeyFlags): EditorAction | null | undefined => {
  const raw = RAW_CTRL[input];
  if (raw !== undefined) return CTRL_KEYS[raw] ?? null;
  if (key.ctrl) return CTRL_KEYS[input] ?? null;
  return key.meta ? (META_KEYS[input] ?? null) : undefined;
};

export const keyToAction = (input: string, key: KeyFlags): EditorAction | null => {
  if (key.backspace || key.delete) return deleteAction(input, key);
  const arrow = arrowAction(key);
  if (arrow) return key.shift ? { type: 'extend', move: arrow.type } : arrow;
  const modified = modifierAction(input, key);
  if (modified !== undefined) return modified;
  // A paste arrives as one chunk; its line breaks stay, a trailing one goes.
  return input === '' ? null : { type: 'insert', text: lines(input).replace(/\n$/u, '') };
};

const MOVES: Readonly<Record<string, (e: Editor, w: Wrap) => Editor>> = {
  left: (e) => at(e, e.text, e.cursor - 1),
  right: (e) => at(e, e.text, e.cursor + 1),
  // **The line, not the draft, and not the row** (M1 (c), held through 1.37). `^A` and `^E` come from readline,
  // where they mean the start and end of the *line*; on a multi-line draft they jumped to the top and bottom of
  // the whole thing, which is neither what the chord means anywhere else nor what anyone pressing it wants. ⌥↑
  // and ⌥↓ reach the draft's own ends — the same grammar ⌥← and ⌥→ already use, where the modifier makes the
  // move bigger. Soft-wrap does not touch any of the four: what they reach is what you typed, not what the box
  // happens to be doing to it this second.
  home: (e) => at(e, e.text, e.cursor - lineOf(e.text, e.cursor).col),
  end: (e) => {
    const { col, row, rows } = lineOf(e.text, e.cursor);
    return at(e, e.text, e.cursor - col + (rows[row]?.length ?? 0));
  },
  docStart: (e) => at(e, e.text, 0),
  docEnd: (e) => at(e, e.text, e.text.length),
  wordBack: (e) => at(e, e.text, wordStart(e.text, e.cursor)),
  wordForward: (e) => at(e, e.text, wordEnd(e.text, e.cursor)),
  up: (e, w) => vertical(e, -1, w),
  down: (e, w) => vertical(e, 1, w),
};

/** ⌥Y right after ^Y: the pasted text goes, the kill before it comes in, and the ring turns one notch. */
const yankPop = (e: Editor): Editor => {
  if (e.yanked === null || e.ring.length < RING_MIN) return e;
  const ring = [...e.ring.slice(1), e.ring[0] ?? ''];
  const next = ring[0] ?? '';
  const { from } = e.yanked;
  return { ...edit(e, e.text.slice(0, from) + next + e.text.slice(e.yanked.to), from + next.length), ring, killed: next, yanked: { from, to: from + next.length } };
};
const RING_MIN = 2;

/** **A kill chord kills the selection when there is one**, and its own extent when there is not (1.38). Not
 *  readline's answer — readline has no region to consult — and taken deliberately: it makes a selection into
 *  cut-and-paste with keys the product already has (drag · `^K` · `^Y`), and the alternative is worse rather
 *  than merely different, because the caret after a drag sits at the focus end, so a `^K` measured from it
 *  would kill the text *beside* what you had just highlighted. The state that changes what the chord means is
 *  **drawn on the screen in inverse video**; a chord that turns on visible state is predictable in a way one
 *  that turns on hidden state never is.
 *
 *  **Replacing a selection by typing does not fill the ring** — only a kill chord does. The ring is the record
 *  of what you asked to take, and if a correction overwrote it every typo fixed would destroy your paste
 *  buffer, which is the "quietly breaks the kill ring" failure by another road. */
const ranged = (e: Editor, whole: (e: Editor) => Editor): Editor => {
  const r = rangeOf(e);
  return r === null ? whole(e) : kill(e, without(e).text, r.from, e.text.slice(r.from, r.to));
};

/** An edit that replaces the range, in **one** `edit()` so one `^_` undoes the whole of it: the range goes, and
 *  whatever the action puts in goes where it was. */
const replacing = (e: Editor, put: (b: { readonly text: string; readonly cursor: number }) => { readonly text: string; readonly cursor: number }): Editor => {
  const next = put(without(e));
  return edit(e, next.text, next.cursor);
};

const inserting = (e: Editor, text: string): Editor => replacing(e, (b) => ({ text: b.text.slice(0, b.cursor) + text + b.text.slice(b.cursor), cursor: b.cursor + text.length }));

const KILLS: Readonly<Record<string, (e: Editor, w: Wrap) => Editor>> = {
  killWordBack: (e) => ranged(e, (x) => kill(x, x.text.slice(0, wordStart(x.text, x.cursor)) + x.text.slice(x.cursor), wordStart(x.text, x.cursor), x.text.slice(wordStart(x.text, x.cursor), x.cursor))),
  killWordForward: (e) => ranged(e, (x) => kill(x, x.text.slice(0, x.cursor) + x.text.slice(wordEnd(x.text, x.cursor)), x.cursor, x.text.slice(x.cursor, wordEnd(x.text, x.cursor)))),
  killToStart: (e) => ranged(e, (x) => kill(x, x.text.slice(x.cursor), 0, x.text.slice(0, x.cursor))),
  killToEnd: (e) => ranged(e, (x) => kill(x, x.text.slice(0, x.cursor), x.cursor, x.text.slice(x.cursor))),
  // The range *is* the deletion, and it does not enter the ring: Backspace over a selection is not a kill.
  backspace: (e) => (rangeOf(e) === null ? (e.cursor === 0 ? e : edit(e, e.text.slice(0, e.cursor - 1) + e.text.slice(e.cursor), e.cursor - 1)) : replacing(e, (b) => b)),
  delete: (e) => (rangeOf(e) === null ? edit(e, e.text.slice(0, e.cursor) + e.text.slice(e.cursor + 1), e.cursor) : replacing(e, (b) => b)),
  // `^Y` over a selection is a paste over it; what it replaced is *not* killed, so the ring is unchanged and
  // `yanked` is where the paste landed — a range the editor put there, never the one the person made.
  yank: (e) => (e.killed === '' ? e : { ...inserting(e, e.killed), yanked: { from: without(e).cursor, to: without(e).cursor + e.killed.length } }),
  yankPop,
  newline: (e) => inserting(e, '\n'),
  clear: (e) => ({ ...e, text: '', cursor: 0, index: null, stash: '', undo: [], anchor: null }),
};


/** `^_` puts back the text, the caret, **the selection that produced the edit** and the pastes that went with
 *  it: undoing a replace leaves the replaced range selected again, which is what makes one press of it enough
 *  to see what you had (1.38). */
const undo = (e: Editor): Editor => {
  const last = e.undo.at(-1);
  return last ? { ...at(e, last.text, last.cursor), anchor: last.anchor, pastes: last.pastes, undo: e.undo.slice(0, -1) } : e;
};

const stash = (e: Editor): Editor => {
  if (e.text !== '') return { ...edit(e, '', 0), stashed: e.text };
  return e.stashed === null ? e : { ...edit(e, e.stashed, e.stashed.length), stashed: null };
};

/** Text typed or pasted in at the cursor. A paste long enough to be a document collapses to a chip on the line
 *  and is kept whole in `pastes`; it goes out expanded on submit. A bracketed paste comes here without passing
 *  `keyToAction`, so its line breaks are made `\n` here, or a `\r` paste is one glued row and reaches the model so. */
const inserted = (e: Editor, raw: string): Editor => {
  const text = lines(raw);
  const long = text.length > PASTE_CHARS || text.split('\n').length > PASTE_LINES;
  // **One more than the highest, not one more than how many there are.** With chips #1 and #2 on the line,
  // deleting #1 leaves one entry, and a count would hand the next paste the number #2 is already wearing —
  // a collision the pruning in `edit()` would otherwise have created (1.38).
  const n = String(Math.max(0, ...Object.keys(e.pastes).map((k) => Number(k) || 0)) + 1);
  const shown = long ? chipOf(Number(n), text) : text;
  const next = inserting(e, shown);
  return long ? { ...next, pastes: { ...next.pastes, [n]: text } } : next;
};

/** A keyboard range reaches whole code points and whole paste chips in either direction. */
const BMP_LAST = 0xffff;
const selectionReach = (e: Editor, to: number): number => {
  const forward = to > e.cursor;
  const index = (e.text.codePointAt(to - 1) ?? 0) > BMP_LAST ? to + (forward ? 1 : -1) : to;
  const chip = snapped(e.text, index, index);
  return forward ? chip.to : chip.from;
};

/** Shift moves within this draft, never into history at its edges. */
const extended = (e: Editor, move: Extract<EditorAction, { type: 'extend' }>['move'], w: Wrap): Editor => {
  const moved = MOVES[move]?.({ ...e, history: [], index: null }, w) ?? e;
  return { ...spanned(e, e.anchor ?? e.cursor, selectionReach(e, moved.cursor)), goal: moved.goal };
};

export const reduceEditor = (e: Editor, a: EditorAction, w: Wrap = WHOLE): Editor => {
  if (a.type === 'insert') return inserted(e, a.text);
  if (a.type === 'select') return selected(e, a);
  if (a.type === 'extend') return extended(e, a.move, w);
  if (a.type === 'set') return edit(e, a.text, a.text.length);
  if (a.type === 'undo') return undo(e);
  if (a.type === 'stash') return stash(e);
  return (MOVES[a.type] ?? KILLS[a.type] ?? ((x: Editor): Editor => x))(e, w);
};

/** Enter: the text goes out and into history; a line ending in a backslash wants a newline instead. */
/** **A secret's line, sent** (task row 125): emptied as any send empties it, but never kept for ↑ — a key typed into its
 *  card came back in the clear from the history. */
export const submitSecret = (e: Editor): { readonly editor: Editor; readonly text: string | null } => {
  const r = submitEditor(e);
  return r.text === null ? r : { ...r, editor: { ...r.editor, history: e.history } };
};

/** A line sent, kept newest in the history for ↑ — once, however often it was sent. */
export const remembered = (e: Editor, text: string): Editor => ({ ...e, history: [...e.history.filter((h) => h !== text), text].slice(-HISTORY_MAX) });

/** Lines sent before this editor was made, oldest first, put behind its own for ↑, each once. The line being browsed
 *  stays the one shown. */
export const filled = (e: Editor, lines: readonly string[]): Editor => {
  const older = [...new Set(lines.toReversed())].reverse().filter((l) => !e.history.includes(l));
  if (older.length === 0) return e;
  const history = [...older, ...e.history].slice(-HISTORY_MAX);
  return { ...e, history, index: e.index === null ? null : e.index + history.length - e.history.length };
};

/** Whether the draft is a line ↑ brought back, not edited since. */
export const recalled = (e: Editor): boolean => e.index !== null && e.text === e.history[e.index];

export const submitEditor = (e: Editor): { readonly editor: Editor; readonly text: string | null } => {
  if (e.text.endsWith('\\')) return { editor: reduceEditor(at(e, e.text.slice(0, -1), e.text.length - 1), { type: 'newline' }), text: null };
  const text = expandPastes(e).trim();
  if (text === '') return { editor: e, text: null };
  return { editor: { ...emptyEditor(), history: remembered(e, text).history, killed: e.killed, ring: e.ring, stashed: e.stashed }, text };
};
