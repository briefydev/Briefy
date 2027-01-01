// A card as it is shown (`seen-text.ts`). What runs, and what an answer means to whoever asked, stays as it was given.
import { pickedSaid } from './card-words.js';
import { seenText } from './seen-text.js';
import type { CardWords } from './card-effects.js';

type Plain = { readonly plain?: string | undefined; readonly said?: { readonly by: string; readonly text: string } | undefined };
/** A card's plain line and the CLI's words, as they are shown. */
const seenWords = ({ plain, said }: Plain): CardWords => ({ ...(plain === undefined ? {} : { plain: seenText(plain) }), ...(said === undefined ? {} : { said: { by: seenText(said.by), text: seenText(said.text) } }) });
/** …as the card carries them, in their one place (`card-effects.ts cardWords`): nothing where there are none. */
export const wordsOn = (of: Plain | undefined): { readonly cardWords?: CardWords } => (of?.plain === undefined && of?.said === undefined ? {} : { cardWords: seenWords(of) });
export const seenCall = <T extends { readonly what: string; readonly blastRadius: string } & Plain>(req: T): T => ({ ...req, what: seenText(req.what), blastRadius: seenText(req.blastRadius), ...seenWords(req) });
export const seenWhy = (why: string | undefined): { readonly why?: string } => (why === undefined ? {} : { why: seenText(why) });

export const seenCard = <T extends { readonly text: string; readonly options: readonly string[]; readonly detail?: { readonly run: string; readonly reach: string }; readonly cardWords?: Plain }>(card: T): T => ({
  ...card, text: seenText(card.text), options: card.options.map(seenText), ...wordsOn(card.cardWords),
  ...(card.detail === undefined ? {} : { detail: { ...card.detail, run: seenText(card.detail.run), reach: seenText(card.detail.reach) } }),
});
/** The option an answer names as it was shown, or the answer itself. */
const givenOption = (options: readonly string[], answer: string): string => options.find((o) => o === answer) ?? options.find((o) => seenText(o) === answer) ?? answer;
/** An answer, or each one picked, in the options as they were given. */
export const givenAnswer = (options: readonly string[], answer: string, picked?: readonly string[]): string => (picked === undefined ? givenOption(options, answer) : pickedSaid(picked.map((a) => givenOption(options, a))));
/** Each answer's value, under the answer as it is shown. */
export const seenKeys = <V>(of: Readonly<Record<string, V>>): Readonly<Record<string, V>> => Object.fromEntries(Object.entries(of).map(([answer, v]) => [seenText(answer), v]));
/** What is said of each answer, under the answer as it is shown. */
export const seenEach = (said: Readonly<Record<string, string>>): Readonly<Record<string, string>> => Object.fromEntries(Object.entries(said).map(([answer, words]) => [seenText(answer), seenText(words)]));

const HEX = 16, UNIT_DIGITS = 4;
const unitsOf = (hex: string): string => String.fromCodePoint(parseInt(hex, HEX)).split('').map((unit) => `\\u${unit.charCodeAt(0).toString(HEX).padStart(UNIT_DIGITS, '0')}`).join('');
/** A value as JSON to edit, each such character in JSON's own escape, which reads back as that character. A backslash in
 *  the value is two in JSON, so the same escape typed as text stays text. */
export const seenJson = (value: unknown): string => seenText(JSON.stringify(value)).replace(/\\\\|\\u\{([0-9a-f]+)\}/gu, (pair, hex?: string) => (hex === undefined ? pair : unitsOf(hex)));
