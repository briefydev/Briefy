// **Your home's dot-files and dot-folders are closed to a worker, but what its tools need.** A list of the logins the
// jail knew left the rest readable: `.zshenv`, `.pgpass`, `.vault-token`, `.s3cfg`, Maven's and Gradle's settings. So
// the line is drawn the other way: every dot entry of the home is closed, and only these stay open — what a package
// manager caches, the settings git and a version manager read, and the folders your PATH runs programs from. The
// home's other folders stay as they were. Read as the home stands when a jail is built.
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { JailSpec } from './jail.js';
import { real } from './jail-paths.js';

/** Open under the home, each as a path from it. One with a folder in it opens that much of its first folder alone:
 *  `.m2/repository` is Maven's downloads, and `.m2/settings.xml` beside it holds its logins. `.local` is where tools
 *  install themselves (`bin`, `lib`, `share`); the logins kept in it are closed by name (`jail.ts SECRET_DIRS`). */
const OPEN: readonly string[] = ['.npm', '.cache', '.local', '.gitconfig', '.config/git', '.config/mise', '.tool-versions', '.rustup', '.jdks', '.m2/repository', '.gradle/caches', '.gradle/wrapper', '.nuget/packages', '.terminfo', '.CFUserTextEncoding'];

/** `a/b/c` → `a`, `a/b`. */
const parentsOf = (rel: string): readonly string[] => rel.split(sep).slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join(sep));

/** A path's place under `home`, or null for one outside it or not in a dot entry. */
const inHome = (home: string, path: string): string | null => {
  const rel = relative(home, resolve(path));
  return rel.startsWith('.') && !rel.startsWith(`..${sep}`) && rel !== '..' ? rel : null;
};

/** A folder on your PATH holds programs, and what they run lies beside them: its first folder under the home is opened,
 *  or deeper where that one is opened in part (`.config/composer`, never `.config`). */
const onPath = (home: string, partial: ReadonlySet<string>): readonly string[] =>
  (process.env['PATH'] ?? '').split(delimiter).filter((d) => isAbsolute(d)).flatMap((d) => {
    const rel = inHome(home, d);
    if (rel === null) return [];
    const parts = rel.split(sep);
    let depth = 1;
    while (depth < parts.length && partial.has(parts.slice(0, depth).join(sep))) depth += 1;
    return [parts.slice(0, depth).join(sep)];
  });

/** The keys whose value is a file git reads. One it cannot open as an include stops every git command (git's
 *  `access_or_die`); an excludes or attributes file it cannot open is a warning on each. */
const GIT_KEYS = '^include(if\\..*)?\\.path$|^core\\.(excludesfile|attributesfile)$|^commit\\.template$';

/** The files your git config names, and theirs, by asking git of each file: an include path is the including file's. */
const gitNamed = (home: string, file: string, seen: Set<string>): readonly string[] => {
  if (seen.has(file)) return [];
  seen.add(file);
  const asked = spawnSync('git', ['config', '--file', file, '--null', '--get-regexp', GIT_KEYS], { encoding: 'utf8' });
  const entries = (asked.error === undefined ? asked.stdout : '').split('\0').filter((e) => e.includes('\n')).map((e) => ({ key: e.slice(0, e.indexOf('\n')), value: e.slice(e.indexOf('\n') + 1) }));
  return entries.flatMap(({ key, value }) => {
    const at = value.startsWith('~/') ? join(home, value.slice('~/'.length)) : resolve(dirname(file), value);
    return [at, ...(key.startsWith('include') ? gitNamed(home, at, seen) : [])];
  });
};

const configHome = (home: string): string => { const moved = process.env['XDG_CONFIG_HOME'] ?? ''; return isAbsolute(moved) ? moved : join(home, '.config'); };
/** Asked again only when one of git's own config files changes. */
const gitAsked = new Map<string, { readonly key: string; readonly files: readonly string[] }>();
const gitReads = (home: string): readonly string[] => {
  const roots = [join(home, '.gitconfig'), join(configHome(home), 'git', 'config')].filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile() === true);
  const key = roots.map((f) => `${f}:${String(statSync(f, { throwIfNoEntry: false })?.mtimeMs)}`).join('|');
  const was = gitAsked.get(home);
  if (was?.key === key) return was.files;
  const seen = new Set<string>(), files = roots.flatMap((f) => gitNamed(home, f, seen));
  gitAsked.set(home, { key, files });
  return files;
};

const entriesOf = (dir: string): readonly string[] => { try { return readdirSync(dir); } catch { return []; } };
const isDir = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Where `XDG_CONFIG_HOME` moves `.config` to, closed the same way: absolute, and neither the default, the home nor the root. */
const movedConfig = (home: string): string | null => {
  const moved = configHome(home);
  return [join(home, '.config'), home, sep].includes(resolve(moved)) ? null : moved;
};

/** The paths a jail reads or writes as its own. A folder a room shares is not one: it is opened after the secrets. */
export const ownedBy = (s: JailSpec): readonly string[] => [s.worktree, ...s.writable, ...s.guarded, ...s.vendor, ...(s.readOnly === undefined ? [] : [s.readOnly.root]), ...(s.closed ?? []), ...(s.temps ?? []), ...[s.scratch, s.goalFiles, s.cache].filter((p) => p !== undefined)];

/** **What a jail closes under `home`**: each dot entry there, and in a moved `.config`, but those `OPEN` names, those on
 *  your PATH, the files your git config reads, and one that is or holds an `owned` path, as written or resolved: a
 *  checkout in `~/.dotfiles` keeps that folder open. */
export const closedInHome = (home: string, owned: readonly string[]): readonly string[] => {
  const keep = [...new Set(owned.flatMap((p) => [p, real(p)]))];
  const kept = (entry: string): boolean => [entry, real(entry)].some((at) => keep.some((p) => p === at || p.startsWith(`${at}${sep}`)));
  const moved = movedConfig(home);
  const placeOf = (file: string): string | null => {
    const rel = moved === null ? '' : relative(moved, resolve(file));
    return moved !== null && rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? join('.config', rel) : inHome(home, file);
  };
  const named = [...OPEN, ...gitReads(home).flatMap((f) => placeOf(f) ?? [])];
  const open = [...named, ...onPath(home, new Set(named.flatMap(parentsOf)))];
  const partial = new Set(open.flatMap(parentsOf));
  const walk = (dir: string, rel: string): readonly string[] =>
    entriesOf(dir).filter((name) => rel !== '' || name.startsWith('.')).flatMap((name) => {
      const at = join(rel, name), path = join(dir, name);
      if (open.includes(at) || kept(path)) return [];
      return partial.has(at) && isDir(path) ? walk(path, at) : [path];
    });
  return [...walk(home, ''), ...(moved === null ? [] : walk(moved, '.config'))];
};
