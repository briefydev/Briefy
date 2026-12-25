// **The model writing a call** (task row 100; the owner, of a chat row that said `thinking` for 19 of a turn's 49 s:
// "make user feel briefy is alive in every step"). A vendor that streams its calls says which tool the model has
// started and sends the input in pieces — measured on the session CLI (2.1.294): the block opens at once, an edit's
// input streams for three seconds, and only after its last byte does the call run. Read here into `calling`: the tool
// and the input as far as it is whole, in Briefy's words, and how many lines of a change are written so far — said
// again only when the words move or the count reaches its next step, so a long write is a handful of events, not one
// per piece, and its input is read once (`partial-json.ts`).
import type Anthropic from '@anthropic-ai/sdk';
import { openLines, scanned, UNREAD, type Fields, type Scan } from './partial-json.js';
import type { StreamEvent } from './types.js';

/** What a call is shown as while it is written: its tool and input in Briefy's words, the lines of a change so far. */
type Shown = { readonly name: string; readonly input: Readonly<Record<string, string>>; readonly lines: number };
/** How a path names a call it streams; null for one the chat pane never shows. */
export type Naming = (tool: string, fields: Fields, cwd: string) => Shown | null;

/** The lines a change holds: a closing newline ends its last line rather than starting one. */
export const linesIn = (text: string): number => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0));

/** What a change put in and took out, off its diff's own lines (task row 100): the row says `+2 −1`, never the patch. A
 *  unified diff's file headers stand before its first hunk; a hunk's own lines are all counted — a removed `-- note`
 *  is `--- note` there, and an added `++i` is `+++i`. */
export const deltaIn = (lines: readonly string[]): { readonly added: number; readonly removed: number } => {
  const hunk = lines.findIndex((l) => l.startsWith('@@'));
  const body = (hunk < 0 ? lines : lines.slice(hunk)).filter((l) => !l.startsWith('@@'));
  return { added: body.filter((l) => l.startsWith('+')).length, removed: body.filter((l) => l.startsWith('-')).length };
};

/** The lines written so far into the field a change's text goes in, whole or still open. */
export const changeLines = (f: Fields, key: string | undefined): number => {
  if (key === undefined) return 0;
  const whole = f.whole[key];
  if (whole !== undefined) return linesIn(whole);
  return f.open?.key === key ? openLines(f.open) : 0;
};

/** Briefy's own tools, by their own names: the field each change of theirs writes its text into. */
const CHANGES: ReadonlyMap<string, string> = new Map([['edit_file', 'new']]);
export const ownNaming: Naming = (tool, f) => ({ name: tool, input: f.whole, lines: changeLines(f, CHANGES.get(tool)) });

/** The most of one field a `calling` carries: a call's words are made of a path, a pattern, a command's first word — a
 *  field that was the change itself would ride along on every event. */
const FIELD_CHARS = 200;
const clipped = (input: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v.length > FIELD_CHARS ? v.slice(0, FIELD_CHARS) : v]));

/** The steps a count of lines is said at: each line to ten, each ten to a hundred, each hundred past that. */
const TEN = 10;
const HUNDRED = 100;
const stepOf = (lines: number): number => (lines < TEN ? lines : lines < HUNDRED ? Math.floor(lines / TEN) * TEN : Math.floor(lines / HUNDRED) * HUNDRED);

/** A call the stream is writing: its block, its id and tool, its input so far and how far it is read, and what was said
 *  of it last — its words, its count, and when (on the reader's clock, where it keeps one). */
export type Writing = { readonly index: number; readonly id: string; readonly tool: string; readonly json: string; readonly scan: Scan; readonly said: string; readonly lines: number; readonly saidAt: number };
export type Wrote = { readonly writing: Writing | null; readonly out: Extract<StreamEvent, { type: 'calling' }> | null };

/** **A count that moved is said again after this long, step or no step** (the owner, 2026-10-23: "everything should look
 *  alive"): past a hundred lines the steps are a hundred apart, and a file written at six lines a second sat on `100
 *  lines` for seventeen seconds (the session CLI, measured that day). About one event a second while a call is written. */
export const SAID_EVERY_MS = 1000;

/** How a stream's reader reads a call: how it names one, the folder its paths are read from, and the time now — absent,
 *  the count is said at its steps alone. */
type Reading = { readonly naming: Naming; readonly cwd: string; readonly now?: number };

/** A call just opened: nothing of its input read, nothing said of it. */
export const writing = (index: number, id: string, tool: string): Writing => ({ index, id, tool, json: '', scan: UNREAD, said: '', lines: -1, saidAt: -Infinity });

/** More of the call's input: the `calling` to say, or none where its words have not moved and its count has neither
 *  reached its next step nor moved for `SAID_EVERY_MS`. */
export const wrote = (w: Writing, piece: string, o: Reading): Wrote => {
  const json = w.json + piece;
  const scan = scanned(json, w.scan);
  const shown = o.naming(w.tool, scan, o.cwd);
  const read = { ...w, json, scan };
  if (shown === null) return { writing: read, out: null };
  const input = clipped(shown.input);
  const said = JSON.stringify([shown.name, input]);
  const late = o.now !== undefined && shown.lines !== w.lines && o.now - w.saidAt >= SAID_EVERY_MS;
  if (said === w.said && stepOf(shown.lines) === stepOf(w.lines) && !late) return { writing: read, out: null };
  return { writing: { ...read, said, lines: shown.lines, saidAt: o.now ?? w.saidAt }, out: { type: 'calling', id: w.id, name: shown.name, input, lines: shown.lines } };
};

/** One event of a Messages stream — the API's own, or the session CLI's partial messages — read for the call it
 *  writes: a call opening, more of its input, its end. */
export const writingStep = (e: Anthropic.Beta.BetaRawMessageStreamEvent, w: Writing | null, o: Reading): Wrote => {
  if (e.type === 'content_block_start' && e.content_block.type === 'tool_use') return wrote(writing(e.index, e.content_block.id, e.content_block.name), '', o);
  if (w === null || !('index' in e) || e.index !== w.index) return { writing: w, out: null };
  if (e.type === 'content_block_delta' && e.delta.type === 'input_json_delta') return wrote(w, e.delta.partial_json, o);
  return { writing: e.type === 'content_block_stop' ? null : w, out: null };
};
