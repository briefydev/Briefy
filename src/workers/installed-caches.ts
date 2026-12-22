// What you installed under a cache, named to a jailed command by its tool's own variable and opened to it read-only
// (`jail-home.ts`, `scratch.ts inScratch`). A leaf: a worker's environment list reads its names (`env.ts`).
import { isAbsolute, join } from 'node:path';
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

/** **What you installed under a cache**, where its tool looks for it. A jailed command's XDG cache is its jail's own
 *  (`scratch.ts cacheHome`), so a browser, a binary or a model you downloaded is named to it by the variable its tool
 *  reads, and opened read-only. Each default is the tool's own: Playwright's registry, Cypress's binary (`cachedir`),
 *  Deno's modules (`deno info`), Puppeteer's configuration, Corepack's package managers (`COREPACK_HOME`, read in its
 *  source), huggingface_hub's hub — never `HF_HOME` whole, which holds the token — and torch.hub's home. node-gyp's
 *  headers on macOS (env-paths) are opened alone: npm warns on every command that names its `devdir`, and on Linux they
 *  follow the jail's own XDG cache. */
const INSTALLED: readonly { readonly name?: string; readonly at: (env: NodeJS.ProcessEnv, home: string) => string | null }[] = [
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
];

/** The variables `INSTALLED` names: a worker's environment keeps them as you set them (`env.ts`), a relative one too. */
export const INSTALLED_NAMES: readonly string[] = INSTALLED.flatMap((i) => i.name ?? []);

/** The folders of `INSTALLED` that are there, each with the variable that names it, read off the daemon's environment. */
export const installedCaches = (home: string, env: NodeJS.ProcessEnv = process.env): readonly { readonly name?: string; readonly dir: string }[] =>
  INSTALLED.flatMap(({ name, at }) => { const dir = at(env, home); return dir !== null && existing([dir]).length > 0 ? [{ ...(name === undefined ? {} : { name }), dir }] : []; });
