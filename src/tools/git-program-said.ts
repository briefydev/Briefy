// **What a git line's card says first where the line hands git a program, or may** (`git.ts programIn`): the words of the
// line that do it, since such a line can otherwise look like a local change. Values are left to the line itself, shown
// beside.
const NAMES_A_PROGRAM = 'and a setting can name a program for git to run outside the sandbox';
/** git's own options that carry a setting for the one command. */
const SETTING: ReadonlySet<string> = new Set(['-c', '--config-env']);

const optionOf = (word: string): string => (word.startsWith('-') ? word.split('=')[0] ?? word : word);

/** For an option before the verb, from that option on: one that carries a setting is said with the setting's name. Of any
 *  other, what is known is only that it is not one of those that change how git's output looks (`git.ts LOOKS`). */
export const optionSaid = ([word = '', next = '']: readonly string[]): string => {
  const option = optionOf(word);
  if (!SETTING.has(option)) return `Briefy does not know that “${option}” only changes how git’s output looks, and an option before the git command can have git run another program, outside the sandbox`;
  const setting = word === option ? next : word.slice(option.length + 1);
  return `“${`${option} ${setting.split('=')[0] ?? ''}`.trim()}” gives git a setting, ${NAMES_A_PROGRAM}`;
};

/** For a verb, and the word after it that does it ('' where the verb alone does). */
export const programSaid = (verb: string, word: string): string => {
  const words = `git ${verb} ${optionOf(word)}`.trim();
  return verb === 'config' ? `“${words}” changes git’s settings, ${NAMES_A_PROGRAM}` : `“${words}” can have git run another program, outside the sandbox`;
};
