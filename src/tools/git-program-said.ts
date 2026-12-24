// **A git line taken apart**: its verb, and what before it Briefy does not know to be harmless; and what the card says
// first where the line may hand git a program (`git.ts programIn`): the words of the line that do it, since such a line
// can otherwise look like a local change. Values are left to the line itself, shown beside.
import { SHUT } from '../harness/git-shut.js';
import { GIT_VALUES } from '../harness/shell-line.js';

/** git's own options that only change how it looks. Any other before the verb, but one that gives a plain setting
 *  (`git.ts PLAIN_KEY`), may hand git a program or a place to find one. */
const LOOKS: ReadonlySet<string> = new Set(['--no-pager', '-P', '--no-replace-objects', '--no-optional-locks', '--no-lazy-fetch', '--no-advice', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs']);

export type Line = { readonly verb: string; readonly lead: readonly string[]; readonly rest: readonly string[] };

/** The options git itself reads as a verb. */
const AS_VERB: ReadonlyMap<string, string> = new Map([['--version', 'version'], ['-v', 'version'], ['--help', 'help'], ['-h', 'help']]);
/** The names git runs one command by. */
const SAME: ReadonlyMap<string, string> = new Map([...AS_VERB, ['submodule--helper', 'submodule']]);
/** The verb, past git's own leading options and the values the closed set says they take: `-c k=v push` is a push, and the
 *  program behind `submodule` is it. */
export const verbOf = (args: readonly string[]): Line => {
  let at = 0;
  while (at < args.length && (args[at] ?? '').startsWith('-') && !AS_VERB.has(args[at] ?? '')) at += 1 + Number(GIT_VALUES.has(args[at] ?? ''));
  const word = args[at] ?? '';
  return { verb: SAME.get(word) ?? word, lead: args.slice(0, at), rest: args.slice(at + 1) };
};

/** Plain by name, yet asked about when given for one command: the settings Briefy itself keeps closed (`git-shut.ts SHUT`),
 *  and one whose value git carries out. */
const ASKED_HERE: ReadonlySet<string> = new Set([...SHUT.filter((a) => a !== '-c').map((kv) => (kv.split('=')[0] ?? '').toLowerCase()), 'rebase.instructionformat']);

const optionOf = (word: string): string => (word.startsWith('-') ? word.split('=')[0] ?? word : word);
/** The setting `-c key=value` or `--config-env=key=NAME` gives, '' for any other option. */
const keyOf = (word: string, next: string): string => {
  if (word === '-c' || word === '--config-env') return next.split('=')[0] ?? '';
  return word.startsWith('--config-env=') ? word.split('=')[1] ?? '' : '';
};

/** The first option before the verb that is not known to be harmless, with the setting it gives, or null. `plain`: the
 *  settings known to name no program. */
export const unknownOption = (lead: readonly string[], plain: RegExp): string | null => {
  const [word, next = '', ...more] = lead;
  if (word === undefined) return null;
  const key = keyOf(word, next);
  if (!LOOKS.has(word) && (!plain.test(key) || ASKED_HERE.has(key.toLowerCase()))) return `${optionOf(word)} ${key}`.trim();
  return unknownOption(GIT_VALUES.has(word) ? more : lead.slice(1), plain);
};

/** The reason for an option before the verb, or a `config` line. */
export const settingSaid = (words: string): string => `Briefy does not know “${words}” to be harmless, and some git options and settings have git run another program, outside the sandbox`;

/** For a verb, and the word after it that does it ('' where the verb alone does). */
export const programSaid = (verb: string, word: string): string => {
  const words = `git ${verb} ${optionOf(word)}`.trim();
  return verb === 'config' ? settingSaid(words) : `“${words}” can have git run another program, outside the sandbox`;
};
