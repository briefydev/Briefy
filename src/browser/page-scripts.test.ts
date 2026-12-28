import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { EXTENSION_DIR, extensionId, FIREFOX_DIR } from '../clients/browser-host.js';
import { paths } from '../core/paths.js';
import { ok } from '../core/result.js';
import { DIST, lookScript, unpackExtension } from './page-scripts.js';

// The compiled binary (T13): its modules on Bun's embedded filesystem, and the extension's two builds inside it the
// way `scripts/binary.mjs` writes them — here the manifest with the extension's real key, and a stand-in look script.
vi.mock('../core/runtime.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../core/runtime.js')>()), compiled: true }));
vi.mock('../core/build-info.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/build-info.js')>();
  const { readFileSync } = await import('node:fs');
  const carried = {
    'dist/manifest.json': readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'base64'),
    'dist/icon-16.png': readFileSync(new URL('../../extension/icon-16.png', import.meta.url), 'base64'),
    'dist/content-look.js': Buffer.from('export const installLook = () => "looked";\n').toString('base64'),
    'dist-firefox/manifest.json': Buffer.from('{}\n').toString('base64'),
  };
  return { ...actual, built: { ...actual.built, extension: JSON.stringify(carried) } };
});

describe('the extension a compiled binary carries', () => {
  // Security pass, 2026-09-25: from a module on `$bunfs`, `../../extension/dist/` named `/extension/dist` — a folder
  // no machine has — so a binary install never registered the native host, the extension could never pair, the
  // load step named a folder that was not there, and the own Chrome's page scripts were "not built".
  it('is written under the home and found there — by the host, the load step, and the page scripts', async () => {
    const root = join(paths.home, 'extension');
    rmSync(root, { recursive: true, force: true });
    expect(DIST.href).toBe(pathToFileURL(join(root, 'dist/')).href);
    expect([EXTENSION_DIR, FIREFOX_DIR]).toEqual([join(root, 'dist/'), join(root, 'dist-firefox')]);
    expect(unpackExtension()).toEqual(ok(4));
    expect(readFileSync(join(root, 'dist', 'icon-16.png')).equals(readFileSync(join(import.meta.dirname, '..', '..', 'extension', 'icon-16.png')))).toBe(true);
    const id = await extensionId();
    expect(id).not.toBeNull();
    expect(id).toBe(await extensionId(join(import.meta.dirname, '..', '..', 'extension')));
    expect(await lookScript()).toEqual(ok('(() => "looked")();'));
    // Written once: a browser that loaded the folder sees a change only when a new binary brought one.
    expect(unpackExtension()).toEqual(ok(0));
    rmSync(root, { recursive: true, force: true });
  });
});
