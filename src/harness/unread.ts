// The words a command never read (S22): a line that starts with a /command and goes on with sentences ran the command
// bare and dropped the words. They are said back with its answer, read off the handler as it reads them — never off
// its grammar, which `/review`, `/drive` and a dozen handlers that read what they are handed read past. The grammar
// only keeps its own: the words a command declares are its arguments, even where a refusal stopped before them.
import { err, ok, type Result } from '../core/result.js';

const INDEX = /^\d+$/u;

/** The words as a handler is handed them, and the ones after the last it reached or the `declared` it takes, whichever
 *  is later. Reading one word reads every word before it: a handler that looked at the third never dropped the second,
 *  and only a tail can go unread. */
export const watched = (words: readonly string[], declared: number): { readonly words: readonly string[]; readonly unread: () => readonly string[] } => {
  const reached = { at: declared - 1 };
  const seen = new Proxy(words, {
    get: (target, key, receiver): unknown => {
      if (typeof key === 'string' && INDEX.test(key)) reached.at = Math.max(reached.at, Number(key));
      const value: unknown = Reflect.get(target, key, receiver);
      return value;
    },
  });
  return { words: seen, unread: () => words.slice(reached.at + 1) };
};

/** The answer, then the words it ran without — on a refusal as on an answer, which keeps whether it worked. */
export const withUnread = (said: string | Result<string, string>, name: string, unread: readonly string[]): string | Result<string, string> => {
  if (unread.length === 0) return said;
  const note = `not read: “${unread.join(' ')}” — ${name} ran without these words; say them on a line of their own`;
  if (typeof said === 'string') return `${said}\n${note}`;
  return said.ok ? ok(`${said.value}\n${note}`) : err(`${said.error}\n${note}`);
};
