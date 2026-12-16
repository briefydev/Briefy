// The pairing tokens moved out of the files an older build kept them in (PR 4): into the sealed store, once, and out of
// `config.json` and `browser-key.json` only after the store gives each back. The values here are stand-ins.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openStore } from '../memory/store.js';
import { err, ok } from './result.js';
import { BROWSER_DOOR, relayTokens, sealedConfig, sealOldTokens, type Doors } from './sealed-tokens.js';

const OLD = { daemonToken: 'old-daemon', phoneToken: 'old-phone', sealKey: 'old-seal' } as const;
const RELAY = { url: 'https://relay.example.com', id: 'mac', pushTickets: ['t'], activityTickets: [], activityEndedAt: 0, summaryAt: '', summarySent: 0 };

/** A home of the test's own with what an older build wrote: the config, and the key file beside it. */
const olderHome = async (browserToken: string, keyFile: string | null): Promise<{ readonly path: string; readonly keyFile: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'sealed-'));
  const path = join(dir, 'config.json');
  await writeFile(path, JSON.stringify({ relay: { ...RELAY, ...OLD }, browser: { port: 5, token: browserToken, always: '' } }));
  if (keyFile !== null) await writeFile(join(dir, 'browser-key.json'), JSON.stringify({ port: 5, token: keyFile }));
  return { path, keyFile: join(dir, 'browser-key.json') };
};

const sealed = (): Doors => {
  const store = openStore(':memory:');
  if (!store.ok) throw store.error;
  return store.value;
};

describe('a pairing an older build kept in clear', () => {
  it.each([['the config', 'old-browser', 'old-browser'], ['the key file, the config holding none', '', 'old-browser']])('is moved into the store from %s, and taken out of both files', async (_from, inConfig, inFile) => {
    const home = await olderHome(inConfig, inFile);
    const doors = sealed();
    const config = await sealedConfig(home.path, doors);
    expect([relayTokens(doors), doors.doorOf(BROWSER_DOOR)]).toEqual([ok(OLD), 'old-browser']);
    expect(JSON.parse(await readFile(home.path, 'utf8'))).toMatchObject({ relay: RELAY, browser: { port: 5, always: '' } });
    expect(await readFile(home.path, 'utf8')).not.toContain('old-');
    expect([config.relay, config.browser, existsSync(home.keyFile)]).toEqual([RELAY, { port: 5, always: '' }, false]);
  });

  it('leaves what the store already holds: the file\'s copy is taken out, not moved over it', async () => {
    const home = await olderHome('old-browser', null);
    const doors = sealed();
    doors.keepDoor(BROWSER_DOOR, 'kept-browser', 1);
    expect(await sealOldTokens(home.path, doors)).toEqual(ok(undefined));
    expect([doors.doorOf(BROWSER_DOOR), await readFile(home.path, 'utf8')]).toEqual(['kept-browser', expect.not.stringContaining('old-browser')]);
  });

  it('stays where it was when the store cannot keep it, and the error names the door, never the token', async () => {
    const home = await olderHome('old-browser', 'old-browser');
    const before = await readFile(home.path, 'utf8');
    const full: Doors = { doorOf: () => null, keepDoor: () => err(new Error('disk full')) };
    const moved = await sealOldTokens(home.path, full);
    expect(moved.ok ? '' : moved.error).toBe('relay.daemon could not be kept sealed — disk full · relay.phone could not be kept sealed — disk full · relay.seal could not be kept sealed — disk full · browser.token could not be kept sealed — disk full');
    expect([await readFile(home.path, 'utf8'), existsSync(home.keyFile)]).toEqual([before, true]);
  });

  it('is not looked for again once moved: a config with nothing in clear is read, and never written', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sealed-'));
    const path = join(dir, 'config.json');
    const text = JSON.stringify({ relay: RELAY, browser: { port: 5, always: '' } });
    await writeFile(path, text);
    const config = await sealedConfig(path, { doorOf: () => null, keepDoor: () => err(new Error('nothing is to be kept')) });
    expect([config.relay.url, await readFile(path, 'utf8')]).toEqual([RELAY.url, text]);
  });
});

describe('the relay\'s keys', () => {
  it('are made once, each its own, and the same three come back after', () => {
    const doors = sealed();
    const first = relayTokens(doors);
    if (!first.ok) throw new Error(first.error);
    expect(new Set(Object.values(first.value)).size).toBe(3);
    expect(relayTokens(doors)).toEqual(first);
  });
});
