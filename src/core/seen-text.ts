// A card's words as they are read before a yes: a character that is not seen, or that turns the text around it, is
// written out, so what is read is what runs.

const HEX = 16;
/** The scripts whose letters join, where a joiner or a non-joiner between two letters, or their marks, shapes them. */
const JOINING = ['Arabic', 'Syriac', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala'];
const LETTER = `(?=[\\p{L}\\p{M}])[${JOINING.map((script) => `\\p{scx=${script}}`).join('')}]`;
/** What stays where it shapes what is seen. */
const SHAPES = [
  // A joiner between two emoji, which it makes one, and the choice of an emoji's or a keycap's look.
  String.raw`(?<=\p{Extended_Pictographic}(?:\u{fe0f}|\p{Emoji_Modifier})?)\u{200d}(?=\p{Extended_Pictographic})`,
  String.raw`(?<=\p{Extended_Pictographic})[\u{fe0e}\u{fe0f}]`,
  String.raw`(?<=[0-9#*])[\u{fe0e}\u{fe0f}](?=\u{20e3})`,
  String.raw`(?<=${LETTER})[\u{200c}\u{200d}](?=${LETTER})`,
  // The choice of a Han or a Mongolian letter's form.
  String.raw`(?<=\p{Unified_Ideograph})[\u{e0100}-\u{e01ef}]`,
  String.raw`(?<=(?=\p{L})\p{sc=Mongolian})[\u{180b}-\u{180f}]`,
];
/** Any other character that is not seen, by its own Unicode property. A tab and a line's end are seen. */
const UNSEEN = String.raw`(?!\t|\r?\n)([\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}])`;
const HIDDEN = new RegExp([...SHAPES, UNSEEN].join('|'), 'gu');

/** `text` with each such character as `\u{…}`. Written out twice, it is the same. */
export const seenText = (text: string): string => text.replace(HIDDEN, (kept, hidden?: string) => (hidden === undefined ? kept : `\\u{${(hidden.codePointAt(0) ?? 0).toString(HEX)}}`));
