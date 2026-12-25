// The logins that can lie in what your package managers downloaded (`installed-caches.ts`), closed wherever they lie there:
// a git clone's own config, which keeps the address it was cloned from as you gave it, a password in it too, and the files
// a tool keeps a login in, by the names the tools give them. Seatbelt closes them by pattern, one made later too;
// bubblewrap binds paths alone, so they are looked for, off the daemon's loop, before a jail is drawn.
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { boundedLook } from './bounded-look.js';
import { installedCaches } from './installed-caches.js';
import { real } from './jail-paths.js';

/** Named by the tool that keeps a login in each: npm, curl, PyPI's uploader, git, Yarn, Bun, Cargo and RubyGems, Poetry; and
 *  the record a Python installer leaves of the address a package came from. */
const NAMES: readonly string[] = ['.npmrc', '.netrc', '.pypirc', '.git-credentials', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.bunfig.toml', 'credentials', 'credentials.toml', 'credentials.json', 'credentials.yml', 'credentials.yaml', 'credentials.ini', 'auth.toml', 'direct_url.json'];
const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** A clone's config: in a folder named `.git` or `<name>.git`, a submodule's and a worktree's in it too. */
const CLONED = '[^/]*\\.git/((modules|worktrees)/.+/)?config(\\.worktree)?';

type Cache = ReturnType<typeof installedCaches>[number];
type Closed = { readonly logins: readonly string[]; readonly configs: readonly string[] };
/** The patterns of one cache, below its folder as written and as the disk has it: the files a login lies in, and its clones'
 *  configs. A tool's own `stores` hold clones named otherwise, and Go's keep each one's address in a file beside it. */
const patternsOf = ({ dir, stores }: Cache): Closed => {
  const roots = [...new Set([dir, real(dir)])].map((root) => `^${literally(root)}/`);
  const stored = stores === undefined ? [] : roots.map((root) => `${root}${literally(stores)}/[^/]+`);
  return {
    logins: [...roots.map((root) => `${root}(.+/)?(${NAMES.map(literally).join('|')})$`), ...stored.map((clone) => `${clone}\\.info$`)],
    configs: [...roots.map((root) => `${root}(.+/)?${CLONED}$`), ...stored.map((clone) => `${clone}/config$`)],
  };
};
const patterns = (home: string): Closed => {
  const each = installedCaches(home).map(patternsOf);
  return { logins: each.flatMap((c) => c.logins), configs: each.flatMap((c) => c.configs) };
};

/** Whether `path`, as the disk has it, is one of them: asked with the caches read once. */
export const cacheLogin = (home: string): ((path: string) => boolean) => {
  const { logins, configs } = patterns(home), closed = [...logins, ...configs].map((p) => new RegExp(p, 'u'));
  return (path) => closed.some((p) => p.test(path));
};

/** **On seatbelt**: files alone, since a package's source has folders by those names; and no folder of a clone moved, which
 *  would take its config from under the pattern. A config can be seen to be there, as bubblewrap shows it, and not what it
 *  holds: Cargo opens a clone it has without its config, and takes one it may not even look at for no clone at all. */
export const cacheLoginRules = (home: string): readonly string[] => {
  const { logins, configs } = patterns(home);
  if (logins.length === 0) return [];
  const roots = [...new Set(installedCaches(home).flatMap(({ dir }) => [dir, real(dir)]))];
  const files = (list: readonly string[]): string => `(require-all (require-not (vnode-type DIRECTORY)) (require-any ${list.map((p) => `(regex #"${p}")`).join(' ')}))`;
  return [
    `(deny file-read* file-write* ${files(logins)})`, `(deny file-read-data file-read-xattr file-write* ${files(configs)})`,
    `(deny file-write* ${roots.map((r) => `(regex #"^${literally(r)}/(.+/)?[^/]*\\.git$")`).join(' ')})`,
  ];
};

/** The folders of downloads, as the disk has them: a search in one reads every file there, so it is closed to one whole. */
export const downloadFolders = (home: string): readonly string[] => installedCaches(home).filter((c) => c.name === undefined).map((c) => real(c.dir));

const FIND_BYTES = 16_000_000;
/** What `find` names under `dir`, or null where it did not run to its end: 1 is a folder it may not read, nor may a jail. */
const named = (dir: string): Promise<readonly string[] | null> =>
  new Promise((resolve) => {
    const tests = [...NAMES, 'config', 'config.worktree', '*.info'].flatMap((name, i) => [...(i === 0 ? [] : ['-o']), '-name', name]);
    execFile('find', [dir, '!', '-type', 'd', '(', ...tests, ')', '-print0'], { encoding: 'utf8', maxBuffer: FIND_BYTES }, (error, stdout) => {
      resolve(error === null || error.code === 1 ? stdout.split('\0').filter((p) => p !== '') : null);
    });
  });

/** **What bubblewrap puts over a file it hides**: an empty file nobody may read, in Briefy's own home. Over `/dev/null` a
 *  sandbox's mount says it may be read and then refuses to open it, and Cargo takes a clone with such a config for none;
 *  one it may not read it goes on without. */
export const shutFile = (): string => join(paths.home, 'shut');
const readyShut = (): Promise<unknown> => tryCatch(async () => {
  await mkdir(paths.home, { recursive: true });
  await writeFile(shutFile(), '', { flag: 'wx', mode: 0 });
});

const looks = boundedLook<ReadonlyMap<string, readonly string[]>>('a folder of packages you downloaded', () => 'without those folders',
  'A folder of packages you downloaded did not answer when Briefy last looked there for logins, so your download folders are closed: a build that needs them offline may fail.');
/** **Looks for them**, for bubblewrap: the files found in each cache's folder, by the folder. */
export const seeCacheLogins = (home: string = homedir()): Promise<void> => looks.look(home, async () => {
  await readyShut();
  const closed = cacheLogin(home);
  const found = await Promise.all(installedCaches(home).map(async ({ dir }) => [dir, await named(real(dir))] as const));
  return new Map(found.flatMap(([dir, files]) => (files === null ? [] : [[dir, files.filter(closed)] as const])));
}, () => ['-H', ...installedCaches(home).map(({ dir }) => dir), '-maxdepth', '1']);
/** What a worker, its task and the chat's line are told where the last look was late. '' where it was not. */
export const cachesLate = looks.said;
/** Looked for as a jail is about to be drawn, where its backend needs their paths. */
export const readyCacheLogins = async (backend: string): Promise<void> => { if (backend === 'bwrap') await seeCacheLogins(); };
/** **What bubblewrap hides of the caches**: the files last found in each, and a folder of downloads whole where it was not
 *  looked at, or the look is late: a login may have come since. */
export const cacheLoginsHidden = (home: string): readonly string[] => {
  const found = looks.last(home), late = looks.late(home);
  return installedCaches(home).flatMap(({ dir, name }) => (name === undefined && (late || found?.has(dir) !== true) ? [dir] : found?.get(dir) ?? []));
};
