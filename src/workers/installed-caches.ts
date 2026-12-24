// What you installed under a cache or your package managers downloaded, opened to a jailed command read-only
// (`jail-home.ts`), and named to it by its tool's own variable where the jail moves the cache its tool would look in
// (`scratch.ts inScratch`). A leaf: a worker's environment list reads its names (`env.ts`).
import { delimiter, isAbsolute, join } from 'node:path';
import { existing } from './jail-paths.js';

/** Where a variable names a folder: its absolute value, `fallback` where it is not set, and null where it is set to
 *  anything else, which its tool reads itself (`0` puts Playwright's browsers in its own package). */
const namedOr = (env: NodeJS.ProcessEnv, name: string, fallback: () => string | null): string | null => {
  const value = env[name];
  return value === undefined || value === '' ? fallback() : isAbsolute(value) ? value : null;
};
const xdgCache = (env: NodeJS.ProcessEnv, home: string): string => namedOr(env, 'XDG_CACHE_HOME', () => null) ?? join(home, '.cache');

/** The platform's user cache: `~/Library/Caches` on macOS, the XDG one elsewhere — where `cachedir` and Rust's `dirs`
 *  put a tool's cache. */
const userCache = (env: NodeJS.ProcessEnv, home: string): string => (process.platform === 'darwin' ? join(home, 'Library', 'Caches') : xdgCache(env, home));

const folderIn = (parent: string | null, ...names: readonly string[]): string | null => (parent === null ? null : join(parent, ...names));
/** Go's own order: `GOMODCACHE`, else `pkg/mod` in the first folder of `GOPATH`, which is `~/go` where none is named. */
const goModules = (env: NodeJS.ProcessEnv, home: string): string | null => {
  const path = (env['GOPATH'] ?? '').split(delimiter)[0] ?? '';
  return namedOr(env, 'GOMODCACHE', () => folderIn(namedOr({ GOPATH: path }, 'GOPATH', () => join(home, 'go')), 'pkg', 'mod'));
};
const cargoHome = (env: NodeJS.ProcessEnv, home: string): string | null => namedOr(env, 'CARGO_HOME', () => join(home, '.cargo'));
const bunInstall = (env: NodeJS.ProcessEnv, home: string): string | null => folderIn(namedOr(env, 'BUN_INSTALL', () => join(home, '.bun')), 'install');

type At = (env: NodeJS.ProcessEnv, home: string) => string | null;
/** **The packages your package managers downloaded**, where each keeps them: read as you read them, a dependency's source
 *  among them. Opened with no variable set, since a jailed command's own downloads go to Briefy's tool home
 *  (`scratch.ts toolHomeEnv`). Each is the packages' folder alone, never the tool's home around it: Cargo's holds
 *  `credentials.toml` and a `config.toml` that may name a token. `stores`: where a tool keeps bare git clones by names of its
 *  own (`cache-logins.ts`). Not Yarn 1's cache: it writes the address of a git package, a password in it too, beside each
 *  package, in a file it reads itself. */
const DOWNLOADED: readonly (At | { readonly at: At; readonly stores: string })[] = [
  (env, home) => folderIn(cargoHome(env, home), 'registry'),
  { at: (env, home) => folderIn(cargoHome(env, home), 'git'), stores: 'db' },
  { at: goModules, stores: 'cache/vcs' },
  (env, home) => namedOr(env, 'BUN_INSTALL_CACHE_DIR', () => folderIn(bunInstall(env, home), 'cache')),
  (env, home) => folderIn(bunInstall(env, home), 'global'),
  (env, home) => namedOr(env, 'PIP_CACHE_DIR', () => join(userCache(env, home), 'pip')),
  (env, home) => namedOr(env, 'UV_CACHE_DIR', () => join(xdgCache(env, home), 'uv')),
  (env, home) => namedOr(env, 'POETRY_CACHE_DIR', () => join(userCache(env, home), 'pypoetry')),
  (env, home) => folderIn(namedOr(env, 'YARN_GLOBAL_FOLDER', () => join(home, '.yarn', 'berry')), 'cache'),
  (env, home) => join(userCache(env, home), 'pnpm'),
];

/** **What you installed under a cache**, where its tool looks for it. A jailed command's XDG cache is its jail's own
 *  (`scratch.ts cacheHome`), so a browser, a binary or a model you downloaded is named to it by the variable its tool
 *  reads, and opened read-only. Each default is the tool's own: Playwright's registry, Cypress's binary (`cachedir`),
 *  Deno's modules (`deno info`), Puppeteer's configuration, Corepack's package managers (`COREPACK_HOME`, read in its
 *  source), huggingface_hub's hub — never `HF_HOME` whole, which holds the token — and torch.hub's home. node-gyp's
 *  headers on macOS (env-paths) are opened alone: npm warns on every command that names its `devdir`, and on Linux they
 *  follow the jail's own XDG cache. */
const INSTALLED: readonly { readonly name?: string; readonly at: At; readonly stores?: string }[] = [
  { name: 'PLAYWRIGHT_BROWSERS_PATH', at: (env, home) => namedOr(env, 'PLAYWRIGHT_BROWSERS_PATH', () => join(userCache(env, home), 'ms-playwright')) },
  { name: 'CYPRESS_CACHE_FOLDER', at: (env, home) => namedOr(env, 'CYPRESS_CACHE_FOLDER', () => join(userCache(env, home), 'Cypress')) },
  { name: 'DENO_DIR', at: (env, home) => namedOr(env, 'DENO_DIR', () => join(userCache(env, home), 'deno')) },
  { name: 'COREPACK_HOME', at: (env, home) => namedOr(env, 'COREPACK_HOME', () => join(xdgCache(env, home), 'node', 'corepack')) },
  { name: 'PUPPETEER_CACHE_DIR', at: (env, home) => namedOr(env, 'PUPPETEER_CACHE_DIR', () => join(home, '.cache', 'puppeteer')) },
  { name: 'HF_HUB_CACHE', at: (env, home) => namedOr(env, 'HF_HUB_CACHE', () => namedOr(env, 'HUGGINGFACE_HUB_CACHE', () => {
    const hfHome = namedOr(env, 'HF_HOME', () => join(xdgCache(env, home), 'huggingface'));
    return hfHome === null ? null : join(hfHome, 'hub');
  })) },
  { name: 'TORCH_HOME', at: (env, home) => namedOr(env, 'TORCH_HOME', () => join(xdgCache(env, home), 'torch')) },
  { at: (_, home) => (process.platform === 'darwin' ? join(home, 'Library', 'Caches', 'node-gyp') : null) },
  ...DOWNLOADED.map((d) => (typeof d === 'function' ? { at: d } : d)),
];

/** The variables `INSTALLED` names: a worker's environment keeps them as you set them (`env.ts`), a relative one too. */
export const INSTALLED_NAMES: readonly string[] = INSTALLED.flatMap((i) => i.name ?? []);

/** The folders of `INSTALLED` that are there, each with the variable that names it, read off the daemon's environment. */
export const installedCaches = (home: string, env: NodeJS.ProcessEnv = process.env): readonly { readonly name?: string; readonly dir: string; readonly stores?: string }[] =>
  INSTALLED.flatMap(({ name, at, stores }) => { const dir = at(env, home); return dir !== null && existing([dir]).length > 0 ? [{ ...(name === undefined ? {} : { name }), ...(stores === undefined ? {} : { stores }), dir }] : []; });
