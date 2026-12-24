// **A git line with its alias written out**, as git itself reads one (`git help config`, alias.*), so that what a line is
// asked about and held to is what git runs.
import { GIT_VALUES } from '../harness/shell-line.js';
import { SHUT } from '../harness/git-shut.js';
import { gitIn } from '../workers/worktree.js';

type Args = readonly string[];
type Alias = { readonly key: string; readonly value: string };
type Aliases = (verb: string) => Alias | undefined;

/** Where the verb stands, past git's own leading options and the values the closed set says they take. */
export const verbAt = (args: Args): number => {
  let at = 0;
  while (at < args.length && (args[at] ?? '').startsWith('-')) at += 1 + Number(GIT_VALUES.has(args[at] ?? ''));
  return at;
};

const PREFIX = 'alias.', COMMAND = '.command';
/** Whether `key` names `verb`: `alias.<name>` in any case, `alias.<name>.command` as spelled. */
const names = (key: string, verb: string): boolean => key === `${PREFIX}${verb.toLowerCase()}` || key === `${PREFIX}${verb}${COMMAND}`;
/** The aliases git reads at `cwd`, the last one set winning. Settings git cannot list name none here: the tool runs no
 *  git over them (`git-shut.ts plantedConfig`). */
const aliasesAt = async (cwd: string): Promise<Aliases> => {
  const listed = await gitIn(cwd, ['config', '--list', '-z'], { closed: SHUT });
  const all = (listed.ok ? listed.value.split('\0') : []).flatMap((entry): readonly Alias[] => {
    const end = entry.indexOf('\n');
    return end > 0 && entry.startsWith(PREFIX) ? [{ key: entry.slice(0, end), value: entry.slice(end + 1) }] : [];
  });
  return (verb) => all.findLast(({ key }) => names(key, verb));
};

/** Whether git runs a command of its own by this name, and so no alias: all but those it calls deprecated. */
const gitsOwn = async (cwd: string, verb: string): Promise<boolean> => {
  const [commands, deprecated] = await Promise.all(['main,others', 'deprecated'].map((group) => gitIn(cwd, [`--list-cmds=${group}`], { closed: SHUT })));
  const among = (listed: typeof commands): boolean => listed?.ok === true && listed.value.split('\n').includes(verb);
  return among(commands) && !among(deprecated);
};

/** A word as git cuts an alias: quotes hold a blank, and a backslash the character after it. */
const WORD = /(?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^\s'"\\])+/gu;
const QUOTING = /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])/gu;
const ESCAPED = /\\([\s\S])/gu;
const unquoted = (word: string): string =>
  word.replace(QUOTING, (_, single?: string, double?: string, one?: string) => single ?? double?.replace(ESCAPED, '$1') ?? one ?? '');
/** An alias's words, or null where a quote or a backslash is left open, which git refuses. */
const wordsOf = (value: string): Args | null => (value.replace(WORD, '').trim() === '' ? (value.match(WORD) ?? []).map(unquoted) : null);

/** The line with its alias written out, one alias after another: a `!` one as the program it hands git, by git's own
 *  option for it. A line git would refuse, and one with no alias, is left as it is. */
const writtenOut = async (cwd: string, args: Args, aliases: Aliases): Promise<Args> => {
  const seen = new Set<string>();
  let line = args;
  for (;;) {
    const at = verbAt(line), verb = line[at] ?? '', alias = aliases(verb);
    if (alias === undefined || (await gitsOwn(cwd, verb))) return line;
    const program = `${alias.key}=${alias.value}`;
    if (alias.value.startsWith('!')) return line.slice(0, at).includes(program) ? line : [...line.slice(0, at), '-c', program, ...line.slice(at)];
    const words = wordsOf(alias.value);
    if (words === null || words.length === 0 || seen.has(verb)) return args;
    seen.add(verb);
    line = [...line.slice(0, at), ...words, ...line.slice(at + 1)];
  }
};

/** One line as git reads it now: one written out already is left as it is. */
export const asGitRuns = async (cwd: string, args: Args): Promise<Args> => writtenOut(cwd, args, await aliasesAt(cwd));

type Lines = { readonly args: Args; readonly then?: readonly Args[] | undefined };
/** What `use` says of a call's lines, their aliases written out as they stand at `cwd`; with no folder, as they came. */
export const asGitReads = <L extends Lines, T>(cwd: string | undefined, input: L, use: (read: L) => T | Promise<T>): T | Promise<T> => {
  if (cwd === undefined || cwd === '') return use(input);
  return aliasesAt(cwd).then(async (aliases) => {
    const [args, then] = await Promise.all([writtenOut(cwd, input.args, aliases), Promise.all((input.then ?? []).map((line) => writtenOut(cwd, line, aliases)))]);
    return use({ ...input, args, ...(input.then === undefined ? {} : { then }) });
  });
};
