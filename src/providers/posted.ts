// Words Briefy sends out in a person's name: a pull request's title and body, a comment, a review, a merge's message, a
// line to Slack or Telegram. Many come from a worker, which may have quoted a key it met. Each is sent with a secret
// Briefy knows, or a credential in its format, said as `[secret hidden]`: hidden where it stands, and never held for it.
import { secretsHidden } from './keys.js';

/** The `gh` options whose value is words people read, and the fields of an API call that are. The rest names things (a
 *  repo, a branch, a commit) and goes as it is: hidden, it would name nothing. */
const WORDS: ReadonlySet<string> = new Set(['--title', '--body', '--subject']);
const FIELDS: ReadonlySet<string> = new Set(['body', 'b']);
const FIELD = '-f';

/** Where a text's words end and its hidden marks begin, by which Briefy knows its own words again: read apart, as a
 *  private key with no end line hides all that follows it. */
const wordsEnd = (text: string): number => {
  let end = text.trimEnd().length;
  while (text.endsWith('-->', end)) {
    const opens = text.lastIndexOf('<!--', end - 1);
    if (opens < 0) break;
    end = text.slice(0, opens).trimEnd().length;
  }
  return end;
};
const safe = (text: string): string => {
  const end = wordsEnd(text);
  return `${secretsHidden(text.slice(0, end))}${secretsHidden(text.slice(end))}`;
};

const isField = (arg: string): boolean => FIELDS.has(arg.slice(0, Math.max(0, arg.indexOf('='))));

/** `gh`'s arguments with the words among them safe to post. */
export const postedArgs = (args: readonly string[]): readonly string[] =>
  args.map((arg, i) => {
    const option = args[i - 1] ?? '';
    return WORDS.has(option) || (option === FIELD && isField(arg)) ? safe(arg) : arg;
  });

/** What an API call posts from a file, as JSON, with the words in it safe to post. */
export const postedJson = (payload: unknown): string => JSON.stringify(payload, (key, value: unknown) => (FIELDS.has(key) && typeof value === 'string' ? safe(value) : value));
