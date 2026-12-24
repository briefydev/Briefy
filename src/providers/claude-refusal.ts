// What the CLI says of a call it did not run, in the words a person reads: the chat's rows and a worker's both use it.
import { stripVTControlCharacters } from 'node:util';

/** The CLI's words on one line, with no terminal codes: they can carry a file's or a command's. */
export const plainWords = (words: string | undefined): string => stripVTControlCharacters(words ?? '').replace(/\s+/gu, ' ').trim();

/** The CLI's own refusal in the words a person reads: its `<tool_use_error>` wrapping gone. */
const refusal = (content: unknown): unknown => (typeof content === 'string' ? content.replace(/<\/?tool_use_error>/gu, '').trim() : content);

/** …with the reason the CLI gave for refusing it by itself, set after `between`, where those words leave it out. */
export const refusedFor = (content: unknown, why = '', between = '\n'): unknown => {
  const words = refusal(content);
  return typeof words !== 'string' || plainWords(words).includes(why) ? words : `${words}${between}${why}`;
};
