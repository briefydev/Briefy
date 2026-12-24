// **What a git line's card says first where the line hands git a program** (`git.ts programIn`): the words of the line
// that do it, since such a line can otherwise look like a local change. Values are left to the line itself, shown beside.
import { GIT_VALUES } from '../harness/shell-line.js';

const optionOf = (word: string): string => (word.startsWith('-') ? word.split('=')[0] ?? word : word);
const givesSetting = (words: string): string => `“${words}” gives git a setting, and a setting can name a program for git to run outside the sandbox`;

/** For an option before the verb, from that option on: `-c` and the like with the setting they name. */
export const settingSaid = ([option = '', value = '']: readonly string[]): string =>
  givesSetting(GIT_VALUES.has(option) ? `${option} ${value.split('=')[0] ?? ''}`.trim() : optionOf(option));

/** For a verb, and the word after it that does it ('' where the verb alone does). */
export const programSaid = (verb: string, word: string): string => {
  const words = `git ${verb} ${optionOf(word)}`.trim();
  return verb === 'config' ? givesSetting(words) : `“${words}” can have git run another program, outside the sandbox`;
};
