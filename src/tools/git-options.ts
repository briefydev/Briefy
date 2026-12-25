// **git's long options as git takes them** (`git help cli`): whole, or any shorter form that names one of them alone. A form
// that could name two is refused by git, so matching it here costs nothing.
import { spells } from '../harness/shell-line.js';

/** `--` and one letter. */
const SHORTEST = 3;
/** Whether a word is one of these options, its `=value` aside. */
export const isOption = (word: string, options: readonly string[]): boolean => options.some((option) => spells(word, option, option.slice(0, SHORTEST)));

/** The options at the front of `words` that `takesNext` reads past the value of, and the words after them; `--` ends them. */
export const optionsFirst = (words: readonly string[], takesNext: (word: string) => boolean): { readonly options: readonly string[]; readonly names: readonly string[] } => {
  const options: string[] = [];
  let at = 0;
  while (at < words.length) {
    const word = words[at] ?? '';
    if (word === '--') return { options, names: words.slice(at + 1) };
    if (!word.startsWith('-')) break;
    options.push(word);
    at += 1 + Number(takesNext(word));
  }
  return { options, names: words.slice(at) };
};

const valueOf = (word: string): string | null => (word.includes('=') ? word.slice(word.indexOf('=') + 1).toLowerCase() : null);
/** An option that would send git into a nested repo anyway: `--recurse-submodules`, a weaker `--ignore-submodules`, or a
 *  submodule's change shown inline (`--submodule=diff`, `=log`, bare `--submodule`): git diffs inside it, with the config a
 *  line put there. A `diff.submodule` handed in by `-c` too: it beats the one the tool sets (`git-shut.ts SHUT`). */
export const nested = (word: string): boolean => {
  const value = valueOf(word);
  if (spells(word, '--recurse-submodules', '--r')) return value !== 'no' && value !== 'false';
  if (spells(word, '--ignore-submodules', '--ignore-')) return value !== null && value !== 'dirty' && value !== 'all';
  return (spells(word, '--submodule', '--sub') && value !== 'short') || /^diff\.submodule\b/iu.test(word);
};
