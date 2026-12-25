// Which `gh` commands post on the code host what others read, told by a command's own words as gh's manual names them: a
// comment, a merge or a changed description is seen by others as a push is.

/** What each command group posts with. A verb that only looks, or changes this machine alone, is not here. */
const WRITES: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries({
  pr: new Set(['create', 'new', 'comment', 'edit', 'review', 'merge', 'close', 'reopen', 'ready', 'lock', 'unlock', 'revert', 'update-branch']),
  issue: new Set(['create', 'new', 'comment', 'edit', 'close', 'reopen', 'delete', 'lock', 'unlock', 'pin', 'unpin', 'transfer']),
  discussion: new Set(['create', 'comment', 'edit']),
  gist: new Set(['create', 'new', 'edit', 'delete', 'rename']),
  repo: new Set(['create', 'new', 'edit', 'delete', 'rename', 'archive', 'unarchive', 'fork', 'deploy-key add', 'deploy-key delete', 'autolink create', 'autolink new', 'autolink delete']),
}));
/** A look at a release already out publishes nothing. */
const RELEASE_LOOKS: ReadonlySet<string> = new Set(['view', 'list', 'download', 'verify']);

/** The flags that take the next word as their value: before a group's verb and for the verbs told apart by what
 *  follows them, and for `gh api`. */
const GROUP_VALUES: ReadonlySet<string> = new Set(['-R', '--repo', '-b', '--base', '--branch', '--branch-repo', '-n', '--name', '-s', '--source', '--tag']);
const METHOD: ReadonlySet<string> = new Set(['-X', '--method']);
const FIELD: ReadonlySet<string> = new Set(['-f', '--raw-field', '-F', '--field']);
const API_VALUES: ReadonlySet<string> = new Set([...METHOD, ...FIELD, '--input', '-H', '--header', '--hostname', '--cache', '-q', '--jq', '-p', '--preview', '-t', '--template']);

type Flag = { readonly name: string; readonly value: string | undefined };
/** The flags one word opens, and whether the last of them takes the next word: `--name=value`, `-Xvalue`, `-iX value`. */
const flagsIn = (w: string, valued: ReadonlySet<string>): { readonly flags: readonly Flag[]; readonly open: boolean } => {
  if (w.startsWith('--')) {
    const eq = w.indexOf('='), name = eq < 0 ? w : w.slice(0, eq);
    return { flags: [{ name, value: eq < 0 ? undefined : w.slice(eq + 1) }], open: eq < 0 && valued.has(name) };
  }
  const letters = Array.from(w.slice(1)), at = letters.findIndex((c) => valued.has(`-${c}`));
  const flags = (at < 0 ? letters : letters.slice(0, at + 1)).map((c): Flag => ({ name: `-${c}`, value: undefined }));
  if (at < 0) return { flags, open: false };
  const value = letters.slice(at + 1).join('').replace(/^=/u, '');
  return { flags: [...flags.slice(0, -1), { name: `-${letters[at] ?? ''}`, value: value === '' ? undefined : value }], open: value === '' };
};
/** A command's words, told apart: its flags with their values, and the words that are neither. */
const readWords = (words: readonly string[], valued: ReadonlySet<string>): { readonly flags: readonly Flag[]; readonly named: readonly string[] } => {
  const flags: Flag[] = [], named: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i] ?? '';
    if (!w.startsWith('-') || w === '-') { named.push(w); continue; }
    const read = flagsIn(w, valued), last = read.flags.at(-1);
    flags.push(...read.flags.slice(0, -1));
    if (read.open) i += 1;
    if (last !== undefined) flags.push(read.open ? { name: last.name, value: words[i] } : last);
  }
  return { flags, named };
};

/** A GraphQL document written out in the line that holds no `mutation`, the one operation of the language that writes. */
const onlyQueries = (document: string): boolean => /^\s*(?:query\b|fragment\b|\{)/u.test(document) && !/\bmutation\b/u.test(document);
/** The values given to a flag, by any of its names. */
const valuesOf = (flags: readonly Flag[], names: ReadonlySet<string>): readonly string[] => flags.filter((f) => names.has(f.name)).map((f) => f.value ?? '');
/** Every GraphQL call is a POST, a look too: its document says which it is. */
const graphqlWrites = (fields: readonly string[]): boolean => fields.some((f) => f.startsWith('query=') && !onlyQueries(f.slice('query='.length)));
/** `gh api` sends a GET, or a POST where it is given a field or a body, unless it is told the method. */
const apiWrites = (words: readonly string[]): boolean => {
  const { flags, named } = readWords(words, API_VALUES);
  const method = valuesOf(flags, METHOD).at(-1)?.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return false;
  const fields = valuesOf(flags, FIELD);
  if (flags.some((f) => f.name === '--input')) return true;
  return named[0] === 'graphql' ? graphqlWrites(fields) : method !== undefined || fields.length > 0;
};

type Words = ReturnType<typeof readWords>;
/** The groups and verbs whose own words decide more than the table does: `--list` only shows an issue's branches, and a
 *  sync that names no repository changes the one on this disk; a skill's dry run, and its repair, publish nothing. */
const TOLD: ReadonlyMap<string, (words: Words) => boolean> = new Map(Object.entries<(words: Words) => boolean>({
  release: ({ named }) => !RELEASE_LOOKS.has(named[0] ?? ''),
  'issue develop': ({ flags }) => !flags.some((f) => f.name === '--list' || f.name === '-l'),
  'repo sync': ({ named }) => named.length > 1,
  'skill publish': ({ flags }) => !flags.some((f) => (f.name === '--dry-run' || f.name === '--fix') && f.value === undefined),
}));
/** Whether a `gh` command, its name first, posts on the code host. */
export const ghWrites = (run: readonly string[]): boolean => {
  const [, group = '', ...rest] = run;
  if (group === 'api') return apiWrites(rest);
  const words = readWords(rest, GROUP_VALUES), [verb = '', then = ''] = words.named;
  const told = TOLD.get(group) ?? TOLD.get(`${group} ${verb}`);
  if (told !== undefined) return told(words);
  const writes = WRITES.get(group);
  return writes !== undefined && (writes.has(verb) || writes.has(`${verb} ${then}`));
};
