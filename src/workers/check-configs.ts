// **The config a test or lint runner finds by itself where a check runs it**, by the lookup each documents. Such a file
// is the project's word on what the check covers and the work's to change alike, so a changed one never holds the work:
// the check runs once more with it as the base has it (`check-files.ts loadedChangedAt`).
import { parse as parseToml } from 'smol-toml';
import { posix } from 'node:path';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';

/** A config by its file's name; and one in a file other tools share, with the keys down to it. */
type Config = string | readonly [file: string, ...keys: readonly string[]];
/** How a runner finds its config: `names` where none of `flags` names one, `always` beside either, each in the folder it
 *  runs in or the one a `root` flag gives; `up`, in the folders above too; `below`, in those under it, for one that reads
 *  the config of each project or folder it covers. After a `builds` flag every operand is a config or its folder. */
type Lookup = {
  readonly names: readonly Config[];
  readonly always?: readonly Config[];
  readonly flags: readonly string[];
  readonly root?: readonly string[];
  readonly builds?: readonly string[];
  readonly up?: true;
  readonly below?: true;
};
const ending = (name: string, endings: readonly string[]): readonly string[] => endings.map((end) => `${name}.${end}`);
const SCRIPTS: readonly string[] = ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'];

/** Read from each runner's own source: vitest 3 and 4 (`configFiles`, `workspacesFiles`), its projects' configs in folders
 *  below; jest 30 (`resolveConfigPath`), its projects' the same; mocha 10 and 12 (`CONFIG_FILES`, `loadPkgRc`); eslint 10
 *  (`FLAT_CONFIG_FILENAMES`), from each file it lints up, and before it `.eslintrc` (`configFilenames`); tsc
 *  (`--project`, `--build`); pytest 9 (`locate_config`), from the folders its operands name up, and each `conftest.py`. */
const LOOKUPS: ReadonlyMap<string, Lookup> = new Map<string, Lookup>([
  ['vitest', { names: [...ending('vitest.config', SCRIPTS), ...ending('vite.config', SCRIPTS)], always: [...ending('vitest.workspace', [...SCRIPTS, 'json']), ...ending('vitest.projects', [...SCRIPTS, 'json'])], flags: ['--config', '-c'], root: ['--root', '-r'], below: true }],
  ['jest', { names: [...ending('jest.config', [...SCRIPTS, 'json']), ['package.json', 'jest']], flags: ['--config', '-c'], root: ['--rootDir'], up: true, below: true }],
  ['mocha', { names: ending('.mocharc', ['cjs', 'js', 'mjs', 'yaml', 'yml', 'jsonc', 'json']), always: [['package.json', 'mocha']], flags: ['--config'], up: true }],
  ['eslint', { names: ending('eslint.config', SCRIPTS), always: ['.eslintrc', ...ending('.eslintrc', ['js', 'cjs', 'yaml', 'yml', 'json']), ['package.json', 'eslintConfig']], flags: ['--config', '-c'], up: true, below: true }],
  ['tsc', { names: ['tsconfig.json'], flags: ['--project', '-p'], builds: ['--build', '-b'], up: true }],
  ['pytest', { names: ['pytest.toml', '.pytest.toml', 'pytest.ini', '.pytest.ini', ['pyproject.toml', 'tool', 'pytest'], ['tox.ini', 'pytest'], ['setup.cfg', 'tool:pytest']], always: ['conftest.py'], flags: ['--config-file', '-c'], up: true, below: true }],
]);

/** The files of a repo a runner reads: globs, and for a file other tools share the keys of what it reads there. */
export type ConfigRead = { readonly glob: string; readonly keys: readonly string[] };

/** A word as a path from the checkout's top, read in the folder `dir`: none for a quote or an absolute path. */
const pathIn = (dir: string, word: string): readonly string[] => (/^[\w.-][\w./-]*$/u.test(word) ? [posix.join(dir, word)] : []);
/** What `flags` give in `words`, a word each. */
const givenBy = (words: readonly string[], flags: readonly string[] = []): readonly string[] => words.filter((word, at) => at > 0 && !word.startsWith('-') && flags.includes(words[at - 1] ?? ''));
const above = (dir: string): readonly string[] => (dir === '.' ? [] : [posix.dirname(dir), ...above(posix.dirname(dir))]);

const partsOf = (config: Config): { readonly file: string; readonly keys: readonly string[] } => {
  const [file, ...keys] = typeof config === 'string' ? [config] as const : config;
  return { file, keys };
};
const readBy = (lookup: Lookup, words: readonly string[], cwd: string): readonly ConfigRead[] => {
  const dir = givenBy(words, lookup.root).flatMap((word) => pathIn(cwd, word))[0] ?? posix.join(cwd, '.');
  const builds = words.findIndex((word) => lookup.builds?.includes(word) === true);
  const given = [...givenBy(words, lookup.flags), ...(builds < 0 ? [] : words.slice(builds).filter((word) => !word.startsWith('-')))].flatMap((word) => pathIn(dir, word));
  const folders = [dir, ...(lookup.below === true ? [posix.join(dir, '**')] : []), ...(lookup.up === true ? above(dir) : [])];
  const names = lookup.names.map(partsOf), always = (lookup.always ?? []).map(partsOf);
  // A flag names a file, or for some runners a folder that holds one.
  const named = given.flatMap((path) => [{ glob: path, keys: names.find(({ file }) => file === posix.basename(path))?.keys ?? [] }, ...names.map(({ file, keys }) => ({ glob: posix.join(path, file), keys }))]);
  return [...named, ...[...(given.length > 0 ? [] : names), ...always].flatMap(({ file, keys }) => folders.map((folder) => ({ glob: posix.join(folder, file), keys })))];
};

/** What a program's own file may end in; `jest.json` is a config, not jest. */
const PROGRAM_END = /\.(?:[cm]?js|cmd|exe)$/u;

/** **The config the runners of a simple command find by themselves**, run in the folder `dir`. A runner is any word that
 *  names one, bare, as a path or at a version, so it is found behind `npx`, `python -m`, `uv run` or a package manager;
 *  a word that only looks like one adds files the check does not read, and holds nothing. */
export const configsRead = (words: readonly string[], dir: string): readonly ConfigRead[] => words.flatMap((word, at) => {
  const [name = ''] = posix.basename(word).split('@'), lookup = LOOKUPS.get(name.replace(PROGRAM_END, ''));
  return lookup === undefined ? [] : readBy(lookup, words.slice(at + 1), dir);
});

/** An INI file's sections, each as its lines: a header stands at a line's start, and a comment says nothing. */
const iniOf = (text: string): Readonly<Record<string, unknown>> => {
  const sections = new Map<string, string[]>();
  let lines: string[] = [];
  for (const line of text.split('\n').map((one) => one.trimEnd()).filter((one) => one !== '' && !one.startsWith('#') && !one.startsWith(';'))) {
    if (!line.startsWith('[')) { lines.push(line); continue; }
    lines = [];
    sections.set(line.slice(1, line.indexOf(']')), lines);
  }
  return Object.fromEntries(sections);
};
const PARSERS: ReadonlyMap<string, (text: string) => unknown> = new Map<string, (text: string) => unknown>([['.json', (text): unknown => JSON.parse(text)], ['.toml', (text) => parseToml(text)], ['.ini', iniOf], ['.cfg', iniOf]]);

/** What a shared file holds under `keys`, as text to compare: '' where it holds nothing there or is not there, and all
 *  of it where it does not parse. */
export const sectionOf = (path: string, text: string | undefined, keys: readonly string[]): string => {
  const read = text === undefined ? undefined : attempt(() => PARSERS.get(posix.extname(path))?.(text));
  if (read === undefined) return '';
  if (!read.ok) return text ?? '';
  const held = keys.reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), read.value);
  return held === undefined ? '' : JSON.stringify(held);
};
