// A reply while it streams (the addendum A1–A2; task row 81, the owner: "the front model pane should look extremely
// smooth extremely fast"). Recorded frame by frame on the real client, the pane drew a mark before it knew what the
// mark was — a bare `**`, a backtick, a `-`, a whole `| task | state |` row — and swapped it for its styling a frame
// later; it numbered a second list item `1.` and then `2.`; it re-aligned a table's columns with every row; it left a
// half-written word at a row's end and moved it to the next row as it grew; and it folded an answer you had just read
// down to its first line the moment it finished. Each of those is a thing on the screen changing after it was drawn.
// The rule here is the one every row above the cursor already kept: **what is drawn stays as it was drawn.**
//
// - Words arrive whole: the flow (`engine/motion.ts`) reveals the answer a few characters a frame, steady whatever the
//   wire's bursts, and a word still being written is drawn once it is done (or once the stream has paused on it).
// - A mark is drawn as what it opens: `**bold` is bold, an open code span is code, a list mark waits for its words.
// - A list's item wears the number it was written with, so an item's number is its number; a table is drawn once,
//   whole, and a line of its own counts its rows until then.
// - Where an answer folds is decided as it streams: nothing shown is taken back when it ends.
//
// The reply is read whole every frame, by the reading the finished reply gets (`blocks.ts`). That holds the rule only
// because nothing that reading does to a line reaches a block above it: a paragraph's marks are read a line at a time,
// an item's mark is as wide as itself, and the two things that would restyle what stands — a table's first row before
// its rule, a mark before its words — wait here until they are what they will be.
import { expandTabs } from '../markdown.js';
import { VOICE } from '../../core/voice.js';
import { c } from '../paint/model.js';
import { blocksOf, isFence, isTableLine, isTableRule, revealed } from './blocks.js';
import type { Block, Inner } from './reply.js';
import { CLOSES, IDEOGRAPH, OPENS } from './wrap.js';

/** A fence opens and closes: its lines come in pairs, and an odd count is one still open. */
const FENCE_PAIR = 2;

/** How many lines at the end hold the same kind of line. */
const trailing = (lines: readonly string[], is: (raw: string) => boolean): number => {
  let n = 0;
  while (n < lines.length && is(lines[lines.length - 1 - n] ?? '')) n += 1;
  return n;
};

/** How many of the finished lines at the end are **a table still growing** (A1) — one more row can widen every column
 *  above it. None inside a fence that has not closed: a pipe there is code. */
const tableRun = (lines: readonly string[]): number => (lines.filter(isFence).length % FENCE_PAIR === 1 ? -1 : trailing(lines, isTableLine));

/** A line that is only a mark — a list's, a heading's, a quote's, a fence half typed, a task's box, the name of a
 *  note — says nothing yet: it is drawn with its first word, never as a lone `-` that becomes a bullet, a bullet that
 *  becomes a box, or `[!WARN` that becomes a note's name. */
const MARK_ONLY = /^(?:(?:[-*+]|\d+[.)])(?:\s+\[[ xX]?\]?)?|-{2,}|#{1,6}|>(?:\s*\[!?\w*\]?)?|`{1,3}\w*)?$/u;

/** How often `mark` stands in `line`. */
const count = (line: string, mark: string): number => line.split(mark).length - 1;

/** A mark the partial line opened and has not closed, drawn as what it opens (`**bold` is bold, an open span is
 *  code, a link's words are its words and its address its address); one with nothing after it yet is not drawn. */
const closed = (line: string): string => {
  let out = line;
  for (const mark of ['`', '**', '~~']) {
    if (count(out, mark) % FENCE_PAIR === 0) continue;
    const at = out.lastIndexOf(mark);
    out = out.slice(at + mark.length).trim() === '' ? out.slice(0, at) : `${out}${mark}`;
  }
  return linked(out);
};

/** A link being written: its words before the address comes (`[the docs` is `the docs`), its address as far as it has
 *  come (`[docs](https://exa` closes on its own). A bracket the line goes on past is the line's own. */
const ADDRESS = '](';
const linked = (line: string): string => {
  const open = line.lastIndexOf('[');
  if (open < 0) return line;
  const close = line.indexOf(']', open);
  if (close < 0) return `${line.slice(0, open)}${line.slice(open + 1)}`;
  const rest = line.slice(close);
  if (!rest.startsWith(ADDRESS) || rest.includes(')')) return line;
  return rest === ADDRESS ? `${line.slice(0, open)}${line.slice(open + 1, close)}` : `${line})`;
};

/** The partial line as it is drawn this frame: nothing while it is only a mark, or only a mark once what it left
 *  open is taken off it (`- [` is a bullet's line with a box begun). */
const partialOf = (line: string): string => {
  const shut = MARK_ONLY.test(line.trim()) ? '' : closed(line);
  return MARK_ONLY.test(shut.trim()) ? '' : shut;
};

/** The streamed text as a whole parse reads it — where the answer folds is decided on it: its partial line as the tail
 *  draws it, and a table row begun not yet. */
export const foldSource = (shown: string): string => {
  const at = shown.lastIndexOf('\n');
  const partial = shown.slice(at + 1);
  return `${shown.slice(0, at + 1)}${partial.trimStart().startsWith('|') ? '' : partialOf(partial)}`;
};

/** `table · 3 rows`: what a table still being written is, in one row of its own, until it is drawn whole — the row
 *  being written counted with the rest. */
const forming = (rows: readonly string[]): Block => {
  const body = rows.filter((r) => r !== '' && !isTableRule(r)).length - 1;
  return { kind: 'text', runs: [c('t4', body > 0 ? `table · ${String(body)} row${body === 1 ? '' : 's'}` : 'table')] };
};

/** **A reply still streaming, as its blocks** (the addendum A1–A2): every finished line and the one being written,
 *  read as the finished reply will be — so rows a reader has already read never move, and a stream's end changes
 *  nothing but the cursor. A table still being written stands as the one row that counts it: its rows so far with
 *  nothing after them, or a first row begun. `reveal`: frames since the last delta, for the newest word's ink. */
export const streamedBlocks = (source: string, o: { readonly reveal?: number } = {}): readonly Block[] => {
  // A line just ended says nothing yet of the next: the cursor stays at its end until a word comes, which then begins a
  // row under it. Drawn at once, the empty line stood as a block of its own — a blank and the cursor — and the next
  // word of the same paragraph pulled both back up.
  const lines = expandTabs(source.endsWith('\n') && !source.endsWith('\n\n') ? source.slice(0, -1) : source).split('\n');
  const partial = lines.at(-1) ?? '';
  const done = lines.slice(0, -1);
  const rows = tableRun(done);
  const row = partial.trimStart().startsWith('|');
  const table = rows > 0 ? partial === '' || row : rows === 0 && row;
  const blocks = table ? [...blocksOf(done.slice(0, done.length - rows).join('\n')), forming([...done.slice(done.length - rows), partial])] : blocksOf([...done, partialOf(partial)].join('\n'));
  return revealed(blocks, o.reveal ?? Infinity);
};

/** The fewest characters a frame reveals: a slow stream is drawn as it comes, never behind it. */
const FLOW_MIN = 6;
/** The frames a burst is laid out over: four hundred characters at once flow in for a seventh of a second. */
const FLOW_FRAMES = 4;

/** **One frame of the flow** (task row 81): a fourth of what is still owed, never less than a few characters. A reply
 *  lands on the wire in bursts — a token, nine at once, a whole answer from a path that never streamed — and the flow
 *  lays each burst out over a few frames, so the words arrive at a steady pace. The first frame of a reply is this
 *  from nothing: its first words are drawn in the frame that brought them. */
export const flowStep = (from: number, length: number): number => Math.min(length, from + Math.max(FLOW_MIN, Math.ceil((length - from) / FLOW_FRAMES)));

/** A character that ends a word where it stands: a blank, a character of a script written without blanks between its
 *  words — each is a word the wrap may break after (`wrap.ts`) — and the full-width marks that close and open them. */
const ENDS_WORD = /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303F\uFF00-\uFFEF]/u;

/** What of a streaming reply is drawn this frame (task row 81): as far as the flow has reached, cut back to its last
 *  whole word — a word still being written is never drawn, not even while the stream pauses on it, so none is ever
 *  moved to the next row half-way. The reply's end draws its last word (`done`). */
export const shownOf = (text: string, reach: number): string => {
  const upto = text.slice(0, Math.min(reach, text.length));
  let word = upto.length;
  while (word > 0 && !ENDS_WORD.test(upto.charAt(word - 1))) word -= 1;
  const next = text.charAt(upto.length);
  // Whole where it ends on a word's end, or where what follows it ends the word.
  const whole = word === upto.length || (next !== '' && ENDS_WORD.test(next)) ? upto : upto.slice(0, word);
  return heldMark(whole, text.charAt(whole.length));
};

/** An ideograph waits for the character after it, which may be the mark that closes on it (`成` then `，`: the two wrap
 *  as one), and a mark that opens a phrase waits for the phrase. */
const heldMark = (shown: string, next: string): string => {
  const last = Array.from(shown).at(-1) ?? '';
  const waits = (IDEOGRAPH.test(last) && (next === '' || CLOSES.test(next))) || OPENS.test(last);
  return waits ? shown.slice(0, -last.length) : shown;
};

/** A first line that only introduces what follows — "Yes, two bugs:" — is no answer on its own: folding the rest
 *  left the drive of 2026-09-24 reading a colon with the two bugs behind `why ▸`. */
const leadIn = (runs: readonly { readonly text: string }[]): boolean => runs.map((r) => r.text).join('').trimEnd().endsWith(':');

/** The lines a block says, as its writer wrote them: what a reader reads before the fold. */
const saidIn = (b: Block): number => {
  switch (b.kind) {
    case 'text':
    case 'heading':
      return 1;
    case 'lines':
      return b.lines.length;
    case 'code':
      return b.lines.length + 1;
    case 'table':
      return b.rows.length + 1;
    case 'list':
      return b.items.reduce((n, item) => n + Math.max(1, saidInner(item.inner)), 0);
    case 'quote':
      return saidInner(b.inner);
    case 'callout':
      return saidInner(b.inner) + 1;
  }
};
const saidInner = (inner: readonly Inner[]): number => inner.reduce((n, x) => n + saidIn(x.block), 0);

/** The lines of an answer shown before its tail folds: twice what the chat is asked to hold an explained answer to
 *  (`core/voice.ts`). At that length itself, a how-to of two steps, two commands and a note hid its one closing line —
 *  the offer of the next step — behind a fold as tall as the line (the live room, 2026-11-26). */
const FOLD_AFTER = VOICE.explainedLines + VOICE.explainedLines;

/** **Where the answer folds** (T19 row 6, D12), decided as it streams so nothing shown is ever taken back (task row
 *  81). An answer shows what it is made of — its table, its list, its steps, its note (the owner, 2026-11-26: 59 of
 *  the 72 saved answers that held a table had it behind `why ▸`). Only a long one folds: past `FOLD_AFTER` lines, the
 *  blocks that follow go behind `why ▸` — at a block's start, never inside one, and never straight after a line that
 *  introduces what follows (task row 107). null: the reply folds nothing — it is not that long, or it opens with no
 *  answer of its own (a heading, a list, a command's lines). */
export const foldAt = (blocks: readonly Block[]): number | null => {
  if (!headed(blocks[0])) return null;
  let said = 0;
  for (const [i, b] of blocks.entries()) {
    if (said >= FOLD_AFTER && !introduced(blocks[i - 1])) return i;
    said += saidIn(b);
  }
  return null;
};

/** A paragraph that ends on a colon: what follows it is what it promised. */
const introduced = (b: Block | undefined): boolean => b?.kind === 'text' && leadIn(b.runs);

/** An answer's head: a paragraph or a table that is no lead-in. */
const headed = (b: Block | undefined): boolean => b?.kind === 'table' || (b?.kind === 'text' && !leadIn(b.runs));
