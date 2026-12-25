// **What a `git config` line does**: reads, or sets what git may later run. Its options stand before the key, and the words
// after the key are values whatever they look like (`git help config`).
import { isOption, optionsFirst } from './git-options.js';

/** Keys git never runs and that point nowhere: who you are, how its output looks, how history is joined. Left out of their
 *  sections: the lines git writes into a rebase's list of commands, and the names of merge programs and options. */
export const PLAIN_KEY = /^(?:(?:user|color|advice|status|log|column|blame|grep|fetch)\..+|rebase\.(?!instructionformat$).+|pull\.(?!(?:twohead|octopus)$).+|branch\.(?!(?:.+\.)?mergeoptions$).+|init\.defaultbranch|push\.(?:default|autosetupremote)|merge\.(?:ff|conflictstyle)|core\.(?:autocrlf|eol|safecrlf|ignorecase|filemode|quotepath|whitespace))$/iu;

const SUBS: ReadonlySet<string> = new Set(['list', 'get', 'set', 'unset', 'rename-section', 'remove-section', 'edit']);
const READING: ReadonlySet<string> = new Set(['list', 'get']);
const REMOVING: ReadonlySet<string> = new Set(['unset', 'remove-section']);
/** The options whose value is the next word, so the key is read past them (`--comment x core.fsmonitor`). */
const VALUED: readonly string[] = ['--file', '--blob', '--type', '--default', '--comment', '--value', '--url'];
const LISTS = /^(?:-z*l[lz]*|--list|--get(?:-all|-regexp|-urlmatch|-color|-colorbool)?)(?:=.*)?$/u;
const REMOVES: readonly string[] = ['--unset', '--unset-all', '--remove-section'];
const WRITES: readonly string[] = [...REMOVES, '--add', '--replace-all', '--rename-section', '--edit'];
/** Another file (`--file ~/.bashrc` runs at the next shell), or a section renamed into force (`user` → `alias`). */
const ELSEWHERE: readonly string[] = ['--file', '--rename-section'];
/** `-f` and `-e`, alone or behind the other one-letter options. */
const FILE = /^-[ezl]*f/u, EDITS = /^-[zl]*e/u;
const takesNext = (word: string): boolean => /^-[ezl]*f$/u.test(word) || (!word.includes('=') && isOption(word, VALUED));

type ConfigLine = { readonly sub: string; readonly options: readonly string[]; readonly names: readonly string[] };
const read = (rest: readonly string[]): ConfigLine => {
  const { options, names } = optionsFirst(rest, takesNext), [sub = '', ...words] = names;
  if (!SUBS.has(sub)) return { sub: '', options, names };
  const after = optionsFirst(words, takesNext);
  return { sub, options: [...options, ...after.options], names: after.names };
};

/** Whether the line only reads. */
export const configReads = (rest: readonly string[]): boolean => {
  const { sub, options, names } = read(rest);
  if (rest.some((a) => EDITS.test(a) || isOption(a, WRITES))) return false;
  return sub === '' ? options.some((a) => LISTS.test(a)) || names.length <= 1 : READING.has(sub);
};

/** The option or the key by which the line sets what could name a program, '' where it names neither (`config -e`);
 *  undefined where it sets none. */
export const configSetsAProgram = (rest: readonly string[]): string | undefined => {
  if (configReads(rest)) return undefined;
  const { sub, options, names } = read(rest), key = names[0] ?? sub;
  const elsewhere = rest.find((a) => FILE.test(a) || isOption(a, ELSEWHERE)) ?? (sub === 'rename-section' ? sub : undefined);
  return elsewhere ?? (REMOVING.has(sub) || options.some((a) => isOption(a, REMOVES)) || PLAIN_KEY.test(key) ? undefined : key);
};
