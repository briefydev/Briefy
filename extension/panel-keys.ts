// What the composer's own keys mean, as the terminal's line keys mean it: `/clear`, Esc, and the arrows through the
// lines typed earlier. Pure of the page, so each rule is read from the text, the caret and what stands open.

/** Exactly `/clear` begins the chat anew, as New chat does; with words after it, it is a line like any other. */
export const isClearLine = (text: string): boolean => text === '/clear';

/** What Esc in the field meets: an answer under way, a word still being composed, and what takes Esc itself. */
export type EscState = { readonly running: boolean; readonly composing: boolean; readonly listOpen: boolean; readonly askOpen: boolean };
/** Esc stops the answer under way, the words in the field kept, where nothing else takes it. */
export const escStops = (s: EscState): boolean => s.running && !s.composing && !s.listOpen && !s.askOpen;

/** The field's words and where the caret stands in them; `above` and `below`, where the page could measure them, say
 *  whether a row as drawn stands above or below the caret, a line that wraps included. */
export type Field = { readonly text: string; readonly caret: number; readonly above?: boolean; readonly below?: boolean };
/** Whether the caret stands on the field's first row, or its last: by the line breaks in the text, and by the rows as
 *  drawn where they were measured. */
export const onFirstRow = (f: Field): boolean => !f.text.slice(0, f.caret).includes('\n') && f.above !== true;
export const onLastRow = (f: Field): boolean => !f.text.slice(f.caret).includes('\n') && f.below !== true;

/** The rows the field draws: how many, and the row of the character just before the caret and just after it, null where
 *  they were not measured. */
export type Drawn = { readonly rows: number; readonly before: number | null; readonly after: number | null };
const aboveOf = (caret: number, length: number, before: number | null): boolean | undefined => {
  if (caret === 0 || caret === length) return caret !== 0;
  return before === null ? undefined : before > 0;
};
const belowOf = (caret: number, length: number, after: number | null, last: number): boolean | undefined => {
  if (caret === 0 || caret === length) return caret !== length;
  return after === null ? undefined : after < last;
};
/** Whether a drawn row stands above or below the caret. A caret at a soft wrap is drawn at one row's end or the next
 *  one's start, and the page cannot tell which, so a row counts only where the character beside the caret is on it:
 *  whichever way it is drawn, the arrow refused there has a row to move to. Nothing measured says nothing. */
export const rowsAround = (caret: number, length: number, d: Drawn | null): Pick<Field, 'above' | 'below'> => {
  if (d === null || !Number.isInteger(d.rows) || d.rows < 1) return {};
  if (d.rows === 1) return { above: false, below: false };
  const above = aboveOf(caret, length, d.before), below = belowOf(caret, length, d.after, d.rows - 1);
  return { ...(above === undefined ? {} : { above }), ...(below === undefined ? {} : { below }) };
};

/** The lines typed earlier, walked with the arrows: up to older ones from the first row, down to newer ones from the last.
 *  A walk begins only on an empty field, so it never goes over words being written, and ends when the field is edited,
 *  a line is sent or the chat begins anew. */
export type History = {
  /** The field's words after the arrow, or null where the arrow is the field's own. */
  readonly arrow: (by: -1 | 1, field: Field) => string | null;
  readonly reset: () => void;
};
export const historyOf = (typed: () => readonly string[]): History => {
  /** Where the walk stands among the lines; null while there is none. */
  let at: number | null = null;
  /** A walk stands only while the field still holds the line it brought; words put there by another hand end it. */
  const standing = (field: Field): void => { if (at !== null && field.text !== typed()[at]) at = null; };
  const older = (field: Field): string | null => {
    standing(field);
    const to = (at ?? typed().length) - 1;
    if (!onFirstRow(field) || (at === null && field.text !== '') || to < 0) return null;
    at = to;
    return typed()[to] ?? null;
  };
  const newer = (field: Field): string | null => {
    standing(field);
    if (at === null || !onLastRow(field)) return null;
    const lines = typed(), to = at + 1;
    at = to < lines.length ? to : null;
    return lines[to] ?? '';
  };
  return { arrow: (by, field) => (by === -1 ? older(field) : newer(field)), reset: () => { at = null; } };
};

/** The composer as the keys reach it. */
export type Composer = {
  readonly field: () => Field | null;
  readonly put: (text: string) => void;
  readonly esc: () => Omit<EscState, 'composing'>;
  readonly stop: () => void;
  readonly history: History;
};
const ARROWS: Readonly<Record<string, -1 | 1>> = { ArrowUp: -1, ArrowDown: 1 };
type Key = { readonly key: string; readonly isComposing: boolean; readonly shiftKey: boolean; readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean };
/** An arrow held with a modifier selects or moves further, and one met while a word is composed moves among its
 *  candidates: both are the field's own. */
const plainArrow = (e: Key): -1 | 1 | undefined => (e.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey ? undefined : ARROWS[e.key]);
/** A key in the field: Esc stops the answer under way, an arrow walks the lines typed earlier. True where the key was
 *  taken, so the field does nothing more with it. */
export const composerKey = (c: Composer, e: Key): boolean => {
  if (e.key === 'Escape' && escStops({ ...c.esc(), composing: e.isComposing })) {
    c.stop();
    return true;
  }
  const by = plainArrow(e), field = by === undefined ? null : c.field(), recalled = by === undefined || field === null ? null : c.history.arrow(by, field);
  if (recalled === null) return false;
  c.put(recalled);
  return true;
};
