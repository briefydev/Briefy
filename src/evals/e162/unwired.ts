// "Done" that is wired in nowhere, read off a task's final diff with git alone (`what-happened.ts`). On 2026-11-16 a
// change added a new exported function and its test, called it from nowhere, was reported done, and passed the hidden
// tests, because they test only the new function. A signal for the reader, never a gate: an entry point a person runs,
// or a name reached by a string, is listed too; a name its module is named after reads as used wherever another name
// is imported from that module (`from './revive.js'`), so the list errs toward saying too little.
// The rule: an exported value the change added — in a new file or an existing one, absent at the base — that no other
// non-test file names, read between the base and the branch's tip, over this repo's TypeScript and the toy bank's
// plain modules alike.
import { git } from '../../core/git-output.js';

/** Git's answer, or nothing where it has none: `git grep` exits 1 on no match, and a revision git does not know is no
 *  answer either. */
const said = async (repo: string, args: readonly string[]): Promise<string> => {
  const out = await git(repo, args);
  return out.ok ? out.value : '';
};
const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

/** A top-level exported value, by its name; types and interfaces are not values, and nothing calls them. */
const EXPORTED = /^export (?:default )?(?:declare )?(?:abstract )?(?:async )?(?:const|let|var|function\*?|class|enum) +([A-Za-z_$][\w$]*)/gmu;
/** The files a name is declared and looked for in: this repo's snapshots are TypeScript, the toy fixtures plain modules. */
const SOURCES: readonly string[] = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.mjs'];
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

const commitOf = async (repo: string, rev: string): Promise<string> => (await said(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).trim();

/** The names `path` exports at `rev`; none where the file is not there. */
const exportsAt = async (repo: string, rev: string, path: string): Promise<readonly string[]> =>
  unique([...(await said(repo, ['show', `${rev}:${path}`])).matchAll(EXPORTED)].map(([, name = '']) => name));

/** Whether a source file at `tip` other than `path` names `name`, tests aside. `-l`: one line a file at most, so a
 *  common name cannot outgrow git's buffer and read as "used nowhere". */
const usedElsewhere = async (repo: string, tip: string, path: string, name: string): Promise<boolean> =>
  (await said(repo, ['grep', '-l', '-w', '-F', '-e', name, tip, '--', ...SOURCES])).split('\n')
    .map((line) => line.slice(tip.length + 1)).some((file) => file !== '' && file !== path && !TEST_FILE.test(file));

/** The values `path` exports at `tip` that it did not at `from`, each said as `name (path)`, that nothing else uses. */
const looseIn = async (repo: string, from: string, tip: string, path: string): Promise<readonly string[]> => {
  const before = new Set(await exportsAt(repo, from, path));
  const added = (await exportsAt(repo, tip, path)).filter((name) => !before.has(name));
  const used = await Promise.all(added.map((name) => usedElsewhere(repo, tip, path, name)));
  return added.filter((_, i) => used[i] !== true).map((name) => `${name} (${path})`);
};

/** **Exported values the change added to its source files that no other non-test file refers to**, sorted; [] where
 *  there are none. null where there is nothing to read: no branch, or a revision git does not know. */
export const unwiredExports = async (repo: string, base: string, branch: string | null): Promise<readonly string[] | null> => {
  if (branch === null) return null;
  const [from, tip] = await Promise.all([commitOf(repo, base), commitOf(repo, branch)]);
  if (from === '' || tip === '') return null;
  const changed = await said(repo, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '--diff-filter=AM', from, tip, '--', ...SOURCES]);
  const sources = changed.split('\n').filter((path) => path !== '' && !TEST_FILE.test(path));
  return unique((await Promise.all(sources.map((path) => looseIn(repo, from, tip, path)))).flat()).sort();
};
