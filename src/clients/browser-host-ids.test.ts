// Which copies of the extension a real browser lets call the native messaging host: the browser itself holds the list.
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { launchChrome, evaluate } from '../evals/browser-fixture.js';
import { attachWorker } from '../evals/browser-stand.js';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { extensionId, registerHost, STORE_ID } from './browser-host.js';

const dist = process.env['BRIEFY_TEST_EXTENSION_DIST'];
if (dist === undefined) throw new Error('test-extension.ts must provide the extension build directory');
const DIST = dist;
/** The store's public key for the extension: a copy with it in its manifest has the id of the copy people install there. */
const STORE_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0apVhfVsN/REWh8Ma2/xCZlZ5pAjx9c8bVr/Vz9xPND78F5fXB48hbUNUJnPUUiVkJ2cTu2AUGymaoCDKNcC3RB9z7IE/KZkTi7j1aaVKGN/WAmFtUe12G64kFjZob6IkJUGl0IsVCFiuC2LVHkxoljGFBzeQ2W5Tv0n3LRqvf8kVEw/nj4u4K0vT29s3CHYONxb5eLjfbLL+PvfZSAAJXwgbn1SnxM87blZEME30IDcLfJswUISvUt+qSip6LtZT0RqYJOvjrBWS3qBhOzCdIkagtfjWpWLtx7U9TDWTx8ixoO3MiV5+LLtOTkLzgITQjtujfKvSrPMnxgH6XxUqwIDAQAB';
const HOST = 'com.briefy.daemon';

/** The built extension under another key, and so under another id. */
const copyWith = async (key: string): Promise<{ readonly dir: string; readonly id: string }> => {
  const dir = join(await tempDir(), 'extension'), file = join(dir, 'manifest.json');
  cpSync(DIST, dir, { recursive: true });
  const manifest: unknown = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify(Object.assign({}, manifest, { key })));
  return { dir, id: (await extensionId(dir)) ?? '' };
};

onHost('a browser lets the folder\'s copy and the store\'s call the host, and no other extension', async () => {
  const folder = { dir: DIST, id: (await extensionId(DIST)) ?? '' };
  const store = await copyWith(STORE_KEY);
  const other = await copyWith(generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
  expect(store.id).toBe(STORE_ID);
  const home = await tempDir();
  const asked = async (copy: { readonly dir: string; readonly id: string }): Promise<unknown> => {
    const prepare = async (profile: string): Promise<void> => {
      const wrote = await registerHost({ home, dirs: [join(profile, 'NativeMessagingHosts')], ids: [folder.id, STORE_ID] });
      if (!wrote.ok) throw new Error(wrote.error);
    };
    const chrome = await launchChrome(copy.dir, () => undefined, { isolatedHost: true, prepare });
    if (!chrome.ok) throw new Error(chrome.error);
    try {
      expect(chrome.value.extensionId).toBe(copy.id);
      const up = chrome.value;
      const read = async (expression: string): Promise<unknown> => {
        const worker = await attachWorker(up);
        return worker === null ? null : evaluate(up, worker, expression);
      };
      // The worker is listed before the browser gives it its interfaces.
      await expect.poll(() => read(`typeof chrome?.runtime?.sendNativeMessage`), { timeout: 20_000 }).toBe('function');
      return await read(`chrome.runtime.sendNativeMessage('${HOST}', { type: 'key' }).then((a) => a.error, (e) => e.message)`);
    } finally {
      await chrome.value.close();
    }
  };
  // The host's own word: it was started, and no daemon runs in this home.
  const answered = `the daemon is not up on ${join(home, 'briefy.sock')} — run briefy`;
  expect([await asked(folder), await asked(store), await asked(other)]).toEqual([answered, answered, 'Access to the specified native messaging host is forbidden.']);
}, 120_000);
