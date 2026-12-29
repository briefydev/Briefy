// The card that asks which model answers this folder's chat, while the first line waits on it. A model chosen in a list
// meanwhile is its answer, so the line goes on with that one.
import { randomUUID } from 'node:crypto';
import type { Candidate } from './index.js';
import { rowsCalled } from './models.js';
import { err, tryCatch, type Result } from '../core/result.js';

export type CardDoor = {
  readonly ask: (text: string, options: readonly string[], /** The card's name, for `answers`. */ id?: string) => Promise<string>;
  /** Closes the card of that name with an answer: false where it is closed already. */
  readonly answers?: (id: string, answer: string) => boolean;
};
type Choices = { readonly keep: (id: string) => Promise<void>; readonly available: () => readonly Candidate[] };
type Said = Result<string, string>;

/** What closes the card that is up, by the chat whose choice it is: how the choice went, or null where it was closed. */
const up = new WeakMap<Choices['keep'], (row: Candidate) => Promise<Said> | null>();

/** The choice of `word` as the answer to the card that is up. Null where none is, or where the word names no one row. */
export const answersChoice = (o: Choices, word: string): Promise<Said> | null => {
  const rows = rowsCalled(o.available(), word), [row] = rows;
  return row === undefined || rows.length > 1 ? null : up.get(o.keep)?.(row) ?? null;
};

/** A row's option on the card: its short name, or its id where another row shares that name. */
const labelOf = (c: Candidate, rows: readonly Candidate[]): string => (rows.some((r) => r !== c && r.short === c.short) ? c.id : c.short);

/** The card raised, and its answer handed to `chosen` as a row's id. */
export const onChoiceCard = async (o: Choices & CardDoor, { text, rows }: { readonly text: string; readonly rows: readonly Candidate[] }, chosen: (id: string) => Promise<Said>): Promise<Said> => {
  const card = `chat-${randomUUID()}`, went = Promise.withResolvers<Said>();
  const listed: { id?: string } = {};
  up.set(o.keep, (row) => {
    // Kept only where the card closes with it: one answered already goes on with its own answer.
    if (o.answers?.(card, labelOf(row, o.available())) !== true) return null;
    listed.id = row.id;
    return went.promise;
  });
  const answer = await tryCatch(() => o.ask(text, rows.map((c) => labelOf(c, rows)), card));
  up.delete(o.keep);
  const said = answer.ok ? await chosen(listed.id ?? rows.find((c) => labelOf(c, rows) === answer.value || c.id === answer.value)?.id ?? answer.value) : err(answer.error.message);
  went.resolve(said);
  return said;
};
