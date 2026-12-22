import { describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { installedCaches } from './installed-caches.js';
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

  it('opens nothing for a value its tool reads itself: a relative one, or `0`', async () => {
    const home = await homeWith([BROWSERS, '.cache/torch']);
    expect(installedCaches(home, { PLAYWRIGHT_BROWSERS_PATH: '0', TORCH_HOME: 'torch' })).toEqual([]);
  });
});
