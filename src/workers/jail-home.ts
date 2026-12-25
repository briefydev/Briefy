// **Your home is closed to a worker, but what its tools need.** Lines that closed what the jail knew left the rest
// readable: first the logins (`.zshenv`, `.pgpass`, `.vault-token` stayed open), then the dot entries (`~/Documents`,
// `~/Downloads`, a token saved as a file in the home stayed open). So the line is drawn the other way, through every
// entry of the home: all of it closed, and only these open — the jail's own paths (its checkout, the git store it shares
// and the installed folders linked into it), what a package manager caches, what a version manager installs and reads,
// git's settings, what you installed or your package managers downloaded under a cache (`installed-caches.ts`), and the
// folders your PATH runs programs from. Not the rest of `.cache`, where tools keep logins too: what runs in the jail
// caches in a folder of its jail's own. It is a line, not a list: an entry made after a worker started is closed to it
// too. Seatbelt denies every entry but the opened ones (`homeRule`); bubblewrap shows the home as a fresh tmpfs with the
// opened ones bound back read-only (`homeLayout`).
import { spawnSync } from 'node:child_process';
import { readdirSync, readlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { NATIVE_PROFILES } from '../providers/login-homes.js';
import { agentHomes } from './agent-homes.js';
import type { JailSpec } from './jail.js';
import { CONTAINER_HOMES } from './jail-containers.js';
import { forwards, sbString } from './jail-net.js';
import { foldersAbove, notLink, real, realBeside, under } from './jail-paths.js';
import { seeCacheLogins } from './cache-logins.js';
import { installedCaches, sdkFolders } from './installed-caches.js';
import { installedPrograms, lookForInstalled } from './installed-programs.js';
import { jailTemps, NPM_CONTENT, trustBundles } from './scratch.js';

/** What .NET runs from in `~/.dotnet`, where its install script puts it, by the names in its docs (`distribution-packaging.md`),
 *  with the tools installed for the user. A link in a system folder may be all that leads there. */
const DOTNET: readonly string[] = ['dotnet', 'dnx', 'host', 'sdk', 'shared', 'packs', 'templates', 'template-packs', 'sdk-manifests', 'library-packs', 'metadata', 'tools'];
/** Open under the home, each as a path from it. One with a folder in it opens that much of its first folder alone:
 *  `.m2/repository` is Maven's downloads, and `.m2/settings.xml` beside it holds its logins; `.npm/_cacache` is npm's,
 *  and the logs of your own commands lie beside it. Not `.cache`: tools keep
 *  logins there too (a Hugging Face token), and pre-commit's hooks there run at your next commit; what runs in the jail
 *  is pointed at a cache of its own (`scratch.ts cacheHome`). Of `.local`, what tools install and run: Python's
 *  user packages, pnpm's store, mise's and uv's installs; its `bin` opens where it is on your PATH. On macOS the same
 *  two live in `Library`: a framework Python's user packages (`site.getuserbase()`) and pnpm's store (`@pnpm/config`
 *  `getDataDir`). A version manager's installs, which its shims run, and Composer's packages, which its `vendor/bin`
 *  scripts include. The SDKs found where their tools look and run from no PATH folder: JDKs where macOS's `java_home`
 *  looks (`.jdks` is IntelliJ's on Linux), Android Studio's SDK on each platform, and Go's `golang.org/dl` toolchains. And
 *  Electron's headers, which `@electron/rebuild` reads here whatever is set. */
const OPEN: readonly string[] = [
  NPM_CONTENT, '.gitconfig', '.config/git', '.config/mise', '.tool-versions', '.rustup', '.jdks', '.m2/repository', '.gradle/caches', '.gradle/wrapper', '.nuget/packages', '.electron-gyp', '.terminfo', '.CFUserTextEncoding',
  '.local/lib', '.local/share/pnpm', '.local/share/mise', '.local/share/uv/python', '.local/share/uv/tools', 'Library/Python', 'Library/pnpm',
  'Library/Java/JavaVirtualMachines', 'Library/Android/sdk', 'Android/Sdk', 'sdk',
  '.nvm/versions', '.pyenv', '.rbenv', '.nodenv', '.goenv', '.asdf', '.volta', '.sdkman/candidates', '.config/composer/vendor', '.composer/vendor',
  ...DOTNET.map((name) => join('.dotnet', name)),
];

/** `a/b/c` → `a`, `a/b`. */
const parentsOf = (rel: string): readonly string[] => rel.split(sep).slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join(sep));
const within = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}${sep}`);
const unique = (list: readonly string[]): readonly string[] => [...new Set(list)];

/** Which entries of the home a line closes: every one, for a jail; the dot entries alone, for what is a secret to read
 *  (`jail.ts secretPlace`) — the rest of your home is closed to workers, and is no secret to you or your chat. */
export type Entries = 'every' | 'dots';

/** A path's place under `home`, or null for the home itself, one outside it, or one the line leaves out. */
const inHome = (home: string, path: string, entries: Entries): string | null => {
  const rel = relative(home, resolve(path));
  const below = rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  return below && (entries === 'every' || rel.startsWith('.')) ? rel : null;
};

/** The entry of `rel` closed whole: its first folder, or deeper where that one is opened in part (`.m2/settings.xml`). */
const entryOf = (rel: string, partial: ReadonlySet<string>): string => {
  const parts = rel.split(sep);
  let depth = 1;
  while (depth < parts.length && partial.has(parts.slice(0, depth).join(sep))) depth += 1;
  return parts.slice(0, depth).join(sep);
};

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
export const isDir = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Where `XDG_CONFIG_HOME` moves `.config` to, closed the same way: absolute, and neither the default, the home nor the root. */
const movedConfig = (home: string): string | null => {
  const moved = configHome(home);
  return [join(home, '.config'), home, sep].includes(resolve(moved)) ? null : moved;
};

/** **What a line opens as the jail's own**, by who can move it. `vouched`: what no jail writes the place of — Briefy's
 *  home, your temp folder, Briefy's own program, the checkout a look reads — followed through every link. `written`: the
 *  roots a worker writes, and may replace with a link, resolved beside themselves (`realBeside`) as their write rules
 *  are, so the next jail opens the link and never what it names. `exact`: spelled as the disk has them already, below a
 *  root resolved once (`deps.ts linkedOf`) or resolved as the daemon starts (`named-folders.ts`, `RUNTIME`), and never resolved
 *  again: a folder of the repo's tree may be a link a landed commit made. A folder a room shares is none of these: it is opened after the secrets. */
export type Owned = { readonly vouched: readonly string[]; readonly written?: readonly string[]; readonly exact?: readonly string[] };
/** **Briefy's own program**, which starts the forwarder in a jail (`jail.ts HOLD`): the file itself, however Briefy was
 *  started; what is closed over it stays closed. Resolved once, as Briefy starts: a link put in its place since opens nothing. */
export const RUNTIME = real(process.execPath);
const ownedBy = (s: JailSpec): Owned => ({
  vouched: [paths.home, ...(s.readOnly === undefined ? [] : [s.readOnly.root]), ...(s.closed ?? []), ...(s.cache === undefined ? [] : [s.cache]), ...jailTemps(s, () => []).own.filter((t) => s.temps?.includes(t) !== true)],
  written: [s.worktree, ...s.writable, ...s.guarded, ...s.vendor, ...(s.temps ?? []), ...[s.scratch, s.goalFiles].filter((p) => p !== undefined), ...Object.values(trustBundles())],
  exact: [...(s.linked ?? []), ...(s.named ?? []), ...(forwards(s) ? [RUNTIME] : [])],
});

/** **The line drawn through the home**: the `entries` of `homes`, and every entry of a moved `.config`, closed but `open`
 *  (each opened whole) and `through` (the folders above an opened one, passed through to it and never listed, but those
 *  `shown`). Each path the kernel's spelling of it, and what no jail moves as written too; the `exact` ones among them
 *  as their owner spelled them (`Owned`). */
export type HomeLine = { readonly entries: Entries; readonly homes: readonly string[]; readonly configs: readonly string[]; readonly open: readonly string[]; readonly through: readonly string[]; readonly shown: readonly string[]; readonly exact: readonly string[] };

/** **What the line opens of `home`**: the `OPEN` names, the files your git config reads, what you installed under a
 *  cache, the programs in your data folder (its tools list the folders on the way to find them), the folders on your PATH
 *  and what a link in one runs, and each `owned` path itself (`Owned`): a checkout in
 *  `~/Documents/code` opens that folder, never the rest of `~/Documents`. */
export const homeLine = (home: string, owned: Owned, entries: Entries, shown: readonly string[] = []): HomeLine => {
  const moved = movedConfig(home);
  const homes = unique([home, real(home)]), configs = moved === null ? [] : unique([moved, real(moved)]);
  const placeOf = (path: string): string | null => {
    const at = resolve(path), config = configs.find((c) => at !== c && within(at, c));
    return config === undefined ? homes.map((h) => inHome(h, at, entries)).find((rel) => rel !== null) ?? null : join('.config', relative(config, at));
  };
  const absolute = (rel: string): readonly string[] => [...homes.map((h) => join(h, rel)), ...(rel.startsWith(`.config${sep}`) ? configs.map((c) => join(c, rel.slice(`.config${sep}`.length))) : [])];
  const named = [...OPEN, ...[...gitReads(home), ...[...installedCaches(home), ...sdkFolders(home)].map((c) => c.dir)].flatMap((f) => placeOf(f) ?? [])];
  const partial = new Set(named.flatMap(parentsOf));
  const vouched = owned.vouched.flatMap((p) => placeOf(p) ?? []);
  const deeper = (path: string): boolean => { const rel = placeOf(path); return rel !== null && rel !== entryOf(rel, partial); };
  const prefix = (path: string): boolean => { const rel = placeOf(path); return rel !== null && !rel.startsWith('.'); };
  // Beside `named`, not in it: a program there opens itself, and what a PATH link into its folder opens stays the package.
  // Spelled as it was found, never resolved again: a link put in its place since opens nothing.
  const installed = installedPrograms(home);
  const followed = [...[...named, ...vouched].flatMap(absolute), ...ranFrom(deeper, prefix)].flatMap((p) => [p, real(p)]);
  const exact = [...(owned.exact ?? []), ...installed.programs], own = [...(owned.written ?? []).map(realBeside), ...exact];
  const open = unique([...followed, ...own].filter((p) => placeOf(p) !== null));
  const through = unique(open.flatMap(foldersAbove).filter((p) => placeOf(p) !== null && !open.some((o) => within(p, o))));
  return { entries, homes, configs, open, through, shown: unique([...shown, ...installed.folders]).filter((p) => !homes.includes(p)), exact };
};

/** Looks again for the programs in your data folder (`installed-programs.ts`), and for the logins among your downloads where
 *  the sandbox needs their paths (`cache-logins.ts`): as the daemon starts, and before a worker. */
export const seeInstalled = async (home: string = homedir()): Promise<void> => { await Promise.all([lookForInstalled(home, secretsOf(home)), ...(process.platform === 'darwin' ? [] : [seeCacheLogins(home)])]); };

/** **A folder on your PATH is opened itself**, never the folder it lies in: `~/.fly/bin` opens, `~/.fly`'s settings stay
 *  closed, and `~/Documents/bin` opens none of `~/Documents`. A link in one runs what it names, and that lies with its
 *  package: the folder above the one it is in (`lib/node_modules/npm` for nvm's `npm`, a pipx venv), or its own folder
 *  where that one is a whole closed entry. The `bin` of a prefix outside the dot entries runs programs that load the
 *  `lib` beside it (Miniconda's Python its standard library), and that `lib` opens with it (`prefix`). */
const ranFrom = (deeper: (path: string) => boolean, prefix: (path: string) => boolean): readonly string[] =>
  unique((process.env['PATH'] ?? '').split(delimiter).filter((d) => isAbsolute(d)).map((d) => resolve(d))).flatMap((dir) =>
    [dir, ...(basename(dir) === 'bin' && prefix(dirname(dir)) ? [join(dirname(dir), 'lib')] : []), ...(deeper(join(dir, '_')) ? entriesOf(dir).map((name) => join(dir, name)).filter((p) => !notLink(p)).flatMap((p) => {
      const to = real(p);
      return [[dirname(dirname(to)), dirname(to)].find(deeper) ?? to];
    }) : [])]);

/** The folders of the line read for their metadata alone: the home, and those passed through but the ones shown. */
export const listedBy = (line: HomeLine): readonly string[] => [...(line.entries === 'every' ? line.homes : []), ...line.through.filter((t) => !line.shown.includes(t))];
/** Whether the line closes `path`, as the disk has it. */
export const closedBy = (line: HomeLine) => (path: string): boolean => {
  const at = resolve(path);
  const inLine = line.homes.some((h) => inHome(h, at, line.entries) !== null) || line.configs.some((c) => at !== c && within(at, c));
  return inLine && !line.open.some((o) => within(at, o)) && !line.through.includes(at);
};
/** A closed entry itself, not a folder inside one: a room may share a folder inside, never the entry whole. */
export const entryClosed = (line: HomeLine, path: string): boolean => closedBy(line)(path) && !closedBy(line)(dirname(resolve(path)));
/** A folder a search from would meet a closed entry under: the home or one above it, a moved `.config`, a folder listed. */
export const holdsClosed = (line: HomeLine, path: string): boolean => {
  const at = resolve(path);
  return [...line.homes, ...line.configs].some((r) => within(r, at)) || line.through.includes(at);
};

const sbRegex = (path: string): string => `#"^${path.replace(/[.^$*+?()[\]{}|\\"]/gu, '\\$&')}/`;
/** **The line on seatbelt**: one rule, so an entry made after the spawn is closed as one there before; and the home and
 *  the folders passed through never listed, as bubblewrap's tmpfs lists only what it opens. Their metadata stays, which
 *  resolving a path below them reads. */
export const homeRule = (line: HomeLine): readonly string[] => {
  const roots = [...line.homes.map((h) => `(regex ${sbRegex(h)}${line.entries === 'dots' ? '\\.' : ''}")`), ...line.configs.map((c) => `(regex ${sbRegex(c)}")`)];
  const opened = [...line.open.map((o) => `(require-not (subpath ${sbString(o)}))`), ...line.through.map((t) => `(require-not (literal ${sbString(t)}))`)];
  const listed = listedBy(line);
  return [`(deny file-read* file-write* (require-all (require-any ${roots.join(' ')}) ${opened.join(' ')}))`, ...(listed.length === 0 ? [] : [`(deny file-read-data ${listed.map((p) => `(literal ${sbString(p)})`).join(' ')})`])];
};

/** The home's seal, given the folders hidden after its mounts: each a tmpfs that took what lay in it away. */
type Seal = (hidden: readonly string[]) => readonly string[];
const UNSEALED: Seal = () => [];

/** **The line on bubblewrap**: the home a fresh tmpfs, the opened entries bound back read-only, a link made again as the
 *  link it is, parents before what is in them. Read as the home stands at the spawn: what is opened later is not there.
 *  An opened entry gone by the time bubblewrap starts has nothing to read, so it is passed over (`-try`).
 *  `sealed` goes after the last mount into the home: its tmpfs takes no new entry, so a write to the home is refused as
 *  the root's read-only bind refused it, and the binds in it keep their own modes.
 *  Not a read-only remount: bubblewrap refused that one on the runner ("Unable to remount destination"). */
const homeLayout = (line: HomeLine, own: readonly string[]): { readonly roots: readonly string[]; readonly mounts: readonly string[]; readonly sealed: Seal } => {
  const home = real(line.homes[0] ?? sep);
  if (home === sep || !isDir(home)) return { roots: [], mounts: [], sealed: UNSEALED };
  const configs = unique(line.configs.map(real)).filter((c) => isDir(c) && !within(home, c));
  const inLine = (p: string): boolean => inHome(home, p, line.entries) !== null || configs.some((c) => p !== c && within(p, c));
  const show = (p: string): readonly string[] => {
    if (!notLink(p)) return ['--symlink', readlinkSync(p), p];
    const found = statSync(p, { throwIfNoEntry: false });
    return found?.isDirectory() === true || found?.isFile() === true ? ['--ro-bind-try', p, p] : [];
  };
  // An `exact` path is bound only where it is still the disk's own spelling, or a link made again: a bind follows every
  // link in its source, and one a landed commit made in a folder of the repo's tree would bind what it names.
  const onDisk = (p: string): boolean => !line.exact.includes(p) || !notLink(p) || real(p) === p;
  const opened = [...line.open].filter((p) => inLine(p) && onDisk(p)).sort((a, b) => a.length - b.length).filter((p, i, all) => !all.slice(0, i).some((o) => within(p, o) && notLink(o)));
  // A line of the dot entries alone shows the rest of the home again.
  const others = line.entries === 'dots' ? entriesOf(home).filter((name) => !name.startsWith('.')).map((name) => join(home, name)) : [];
  const shown = [...others, ...opened].filter((p) => show(p).length > 0);
  const made = madeIn(line, home, [...shown, ...own.filter((o) => o !== home && within(o, home))]);
  return { roots: [home, ...configs], mounts: ['--tmpfs', home, ...made.flatMap((d) => ['--dir', d]), ...others.flatMap(show), ...configs.flatMap((c) => ['--tmpfs', c]), ...opened.flatMap(show)], sealed: sealedOf(line, [home, ...made, ...configs]) };
};

/** Where every entry of the home is closed, the folders in it on the way to what is bound there: made whether or not that is
 *  still there, since each is sealed. */
const madeIn = (line: HomeLine, home: string, bound: readonly string[]): readonly string[] =>
  line.entries === 'dots' ? [] : unique(bound.flatMap(foldersAbove).filter((d) => d !== home && within(d, home) && !bound.some((b) => within(d, b))));

/** **The home's tmpfs sealed**, after every mount into it: it and the folders made in it (`madeIn`) take no new entry, and those the line lists for their metadata alone (`listedBy`)
 *  cannot be listed either, as seatbelt reads them: each still passed through to what it holds. None inside a folder
 *  hidden after them — a secret folder a PATH folder lies in, the TMPDIR a task's jail hides — whose tmpfs took it away:
 *  bubblewrap stops the spawn on a chmod of what is not there. */
const sealedOf = (line: HomeLine, folders: readonly string[]): Seal => {
  const listed = new Set(listedBy(line));
  return (hidden) => folders.filter((d) => !hidden.some((h) => d !== h && within(d, h))).flatMap((d) => ['--chmod', listed.has(d) ? '0111' : '0555', d]);
};

/** Never readable by a worker, whatever the home's line opens — a folder on your PATH, a file your git config includes,
 *  a checkout — and whether there yet or not: a login, a key, a token, a shell rc that exports one — the vendor CLIs' shared
 *  state too (a worker got its own private copy of the login; the other vendor's it must never see) — and
 *  Briefy's own home, where the store and the socket live (a worker that can open the daemon's socket can drive
 *  the daemon). The R20 review read `~/.codex/auth.json` and a planted key in `~/.zshrc` from inside.
 *  On macOS the login keychain too: `security` and git's keychain helper hand its items to any process of the
 *  developer's without a prompt — a jailed shell read the vendor login out of it (2026-09-25). The client reads
 *  the file itself, so the file is what is denied; the services TLS verification asks stay open, and a vendor CLI
 *  that finds no keychain keeps its login in its private home instead. Linux's keyring files likewise. */
const SECRET_DIRS: readonly string[] = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config/gh', '.config/gcloud', '.gem', '.terraform.d', '.cache/pre-commit', 'Library/Keychains', '.local/share/keyrings', NATIVE_PROFILES, ...CONTAINER_HOMES];
/** The profiles and files browsers, Thunderbird, password apps and Kilo keep sign-ins and saved passwords in, and nothing
 *  beside them: you may name a folder that holds one, and all but these opens (`named-folders.ts`). */
const SIGN_INS: readonly string[] = [
  ...['Google/Chrome', 'Google/Chrome Beta', 'Google/Chrome Dev', 'Google/Chrome Canary', 'Chromium', 'Microsoft Edge', 'Microsoft Edge Beta', 'Microsoft Edge Dev', 'Microsoft Edge Canary', 'BraveSoftware/Brave-Browser', 'Arc/User Data', 'Dia/User Data', 'Comet', 'Vivaldi', 'com.operasoftware.Opera', 'com.operasoftware.OperaGX', 'Firefox/Profiles', 'Bitwarden/data.json', 'kilo-uts'].map((d) => `Library/Application Support/${d}`),
  'Library/Cookies', 'Library/Thunderbird/Profiles', 'Library/Containers/com.apple.Safari/Data/Library/Cookies', 'Library/Containers/com.bitwarden.desktop/Data/Library/Application Support/Bitwarden/data.json', 'Library/Group Containers/2BUA8C4S2C.com.1password',
  '.mozilla/firefox', '.thunderbird', ...['google-chrome', 'google-chrome-beta', 'google-chrome-unstable', 'chromium', 'microsoft-edge', 'microsoft-edge-beta', 'microsoft-edge-dev', 'BraveSoftware/Brave-Browser', 'vivaldi', 'opera', '1Password', 'Bitwarden/data.json'].map((d) => `.config/${d}`),
];
/** Those of `home`: closed in every jail with the rest (`secretsOf`). */
export const signInsOf = (home: string): readonly string[] => under(home, SIGN_INS);
/** `.config/git/credentials` is git's second credential store (`git help credential-store`), beside `.git-credentials`;
 *  the rest of `.config/git` — its config and ignore file — stays readable to the worker's own git. */
const SECRET_FILES: readonly string[] = ['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/git/credentials', '.cargo/credentials.toml', '.cargo/credentials', '.zshrc', '.bashrc', '.bash_profile', '.profile', '.zprofile', '.claude.json'];
/** Where the secrets above are: under the home, and — where `XDG_CONFIG_HOME` names another folder — the `.config`
 *  ones under it too. git reads `$XDG_CONFIG_HOME/git/credentials` (`git help credential-store`) and gh its
 *  `$XDG_CONFIG_HOME/gh` (`gh help environment`), so a login moved there was readable to every worker. Read off the
 *  daemon's own environment, which is the developer's; unset, relative or the default adds nothing. `GH_CONFIG_DIR`
 *  names gh's folder outright, ahead of both (`gh help environment`), so where it is absolute — and not the home or the root — that folder is hidden too.
 *  The agent CLIs' folders follow their own variables (`agentHomes`). */
export const secretsOf = (home: string): readonly string[] => {
  const named = [...SECRET_DIRS, ...SIGN_INS, ...SECRET_FILES], moved = process.env['XDG_CONFIG_HOME'] ?? '', gh = process.env['GH_CONFIG_DIR'] ?? '';
  return [...new Set([...under(home, named), ...agentHomes(home), ...(isAbsolute(moved) && resolve(moved) !== join(home, '.config') ? named.filter((n) => n.startsWith('.config/')).map((n) => join(moved, n.slice('.config/'.length))) : []), ...(isAbsolute(gh) && ![home, '/'].includes(resolve(gh)) ? [resolve(gh)] : [])])];
};
/** Whether the folder a jail was opened on is the home itself — the chat's look started there: its own folder is what
 *  it reads, so only the dot entries are closed to it, as they are to a secret's reading. The worktree is a root a
 *  worker writes, spelled beside itself (`Owned`): one it replaced with a link to the home opens nothing more. */
const onHome = (s: JailSpec): boolean => {
  const homes = [resolve(s.home), real(s.home)];
  return [resolve(s.worktree), realBeside(s.worktree), ...(s.readOnly === undefined ? [] : [resolve(s.readOnly.root), real(s.readOnly.root)])].some((p) => homes.includes(p));
};

/** A jail's line: every entry of the home closed but what it opens, Briefy's own home, which has lines of its own, each
 *  path the jail names as its own (`ownedBy`), and the temp folders it writes, wherever your TMPDIR puts them. The folder
 *  that holds what a checkout reads of its repo is listed, not read: a resolver (Bun's) finds `node_modules` from a linked
 *  package's real path by listing the folders above it, as bubblewrap's tmpfs lists what it opens. */
export const lineOf = (s: JailSpec): HomeLine => homeLine(s.home, ownedBy(s), onHome(s) ? 'dots' : 'every', (s.linked ?? []).map((p) => dirname(p)));

/** The home's line as bubblewrap draws it, where the home is not closed whole: its mounts `before` the jail's writable
 *  roots, or `after` them where one of those holds the home (a test's home in the runner's TMPDIR), with what of them lies
 *  in the home bound again; its seal, told the folders hidden before those roots are bound and after; and whether a path
 *  is there to be hidden at all. */
export const homeOnBwrap = (s: JailSpec, own: readonly string[]): { readonly line: HomeLine; readonly before: readonly string[]; readonly after: readonly string[]; readonly sealed: (hidden: { readonly before: readonly string[]; readonly after: readonly string[] }) => readonly string[]; readonly there: (path: string) => boolean } => {
  const line = lineOf(s), { roots, mounts, sealed } = s.closed === undefined ? homeLayout(line, own) : { roots: [], mounts: [], sealed: UNSEALED }, shut = closedBy(line);
  const held = roots.some((r) => own.some((o) => within(r, o)));
  const rebound = own.filter((o) => roots.some((r) => o !== r && within(o, r))).flatMap((o) => ['--bind', o, o]);
  return { line, before: held ? [] : mounts, after: held ? [...mounts, ...rebound] : [], sealed: (hidden) => sealed(held ? hidden.after : [...hidden.before, ...hidden.after]), there: (path) => mounts.length === 0 || !shut(path) };
};
