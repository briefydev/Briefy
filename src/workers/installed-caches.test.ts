import { describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { installedCaches, sdkFolders } from './installed-caches.js';
import { tempDir } from './fixture.js';

/** A home holding each folder, under its tool's default. */
const homeWith = async (dirs: readonly string[]): Promise<string> => {
  const home = await tempDir();
  for (const dir of dirs) mkdirSync(join(home, dir), { recursive: true });
  return home;
};
const CACHES = process.platform === 'darwin' ? 'Library/Caches' : '.cache';
const BROWSERS = `${CACHES}/ms-playwright`;

describe('what you installed under a cache', () => {
  it('is each tool’s default folder that is there, named by the variable its tool reads', async () => {
    const home = await homeWith([BROWSERS, `${CACHES}/Cypress`, `${CACHES}/deno`, '.cache/node/corepack', '.cache/puppeteer', '.cache/huggingface/hub', '.cache/torch']);
    expect(installedCaches(home, {})).toEqual([
      { name: 'PLAYWRIGHT_BROWSERS_PATH', dir: join(home, BROWSERS) },
      { name: 'CYPRESS_CACHE_FOLDER', dir: join(home, CACHES, 'Cypress') },
      { name: 'DENO_DIR', dir: join(home, CACHES, 'deno') },
      { name: 'COREPACK_HOME', dir: join(home, '.cache/node/corepack') },
      { name: 'PUPPETEER_CACHE_DIR', dir: join(home, '.cache/puppeteer') },
      { name: 'HF_HUB_CACHE', dir: join(home, '.cache/huggingface/hub') },
      { name: 'TORCH_HOME', dir: join(home, '.cache/torch') },
    ]);
    expect(installedCaches(await homeWith([]), {})).toEqual([]);
  });

  it('follows the folders you named, and never opens Hugging Face’s home, which holds its token', async () => {
    const home = await homeWith(['hf/hub', 'xdg/torch', 'models']);
    expect(installedCaches(home, { HF_HOME: join(home, 'hf'), XDG_CACHE_HOME: join(home, 'xdg') }).map((c) => c.dir)).toEqual([join(home, 'hf/hub'), join(home, 'xdg/torch')]);
    expect(installedCaches(home, { HUGGINGFACE_HUB_CACHE: join(home, 'models') }).map((c) => c.dir)).toEqual([join(home, 'models')]);
  });

  it('finds the SDKs your variables name, apart from the downloads looked through for logins, and names Android’s own default where you name none', async () => {
    const sdk = process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk', home = await homeWith([sdk, 'mine/sdk', 'jdk']);
    expect(sdkFolders(home, {})).toEqual([{ name: 'ANDROID_HOME', dir: join(home, sdk) }]);
    // Yours stands: Android's tools stop where two variables name two SDKs.
    const yours = { ANDROID_SDK_ROOT: join(home, 'mine/sdk'), JAVA_HOME: join(home, 'jdk'), GOROOT: join(home, 'gone') };
    expect(sdkFolders(home, yours)).toEqual([{ dir: join(home, 'mine/sdk') }, { dir: join(home, 'jdk') }]);
    expect(installedCaches(home, yours)).toEqual([]);
  });

  it('opens nothing for a value its tool reads itself: a relative one, or `0`', async () => {
    const home = await homeWith([BROWSERS, '.cache/torch']);
    expect(installedCaches(home, { PLAYWRIGHT_BROWSERS_PATH: '0', TORCH_HOME: 'torch' })).toEqual([]);
  });

  it('opens the packages your package managers downloaded, with no variable set, and never a tool’s home around them', async () => {
    const shared = ['.cargo/registry', '.cargo/git', 'go/pkg/mod', '.bun/install/cache', '.bun/install/global', `${CACHES}/pip`, '.cache/uv', `${CACHES}/pypoetry`, '.yarn/berry/cache', `${CACHES}/pnpm`];
    const home = await homeWith([...shared, '.cargo/bin', 'go/bin', '.bun/bin', '.cache/other', `${CACHES}/Yarn`, `${CACHES}/yarn`]);
    expect(installedCaches(home, {}).map(({ dir, name }) => (name === undefined ? { dir } : { dir, name }))).toEqual(shared.map((dir) => ({ dir: join(home, dir) })));
  });

  it('follows the folders you moved your package managers to', async () => {
    const home = await homeWith(['rust/registry', 'gopath/pkg/mod', 'mods', 'b/install/cache', 'wheels', '.cargo/registry', 'go/pkg/mod']);
    const dirs = (env: NodeJS.ProcessEnv): readonly string[] => installedCaches(home, env).map((c) => c.dir);
    expect(dirs({ CARGO_HOME: join(home, 'rust'), GOPATH: `${join(home, 'gopath')}:/elsewhere`, BUN_INSTALL: join(home, 'b'), PIP_CACHE_DIR: join(home, 'wheels') })).toEqual(['rust/registry', 'gopath/pkg/mod', 'b/install/cache', 'wheels'].map((d) => join(home, d)));
    expect(dirs({ GOMODCACHE: join(home, 'mods') })).toEqual(['.cargo/registry', 'mods'].map((d) => join(home, d)));
  });
});
