// The relay's tokens moved out of the file an older build kept them in (PR 4): into the sealed store, once, and out of
// `config.json` only after the store gives each back. The values here are stand-ins.
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { seedStore } from '../memory/fixture.js';
import { err, ok } from './result.js';
import { relayTokens, sealedConfig, sealOldTokens, type Doors } from './sealed-tokens.js';

const OLD = { daemonToken: 'old-daemon', phoneToken: 'old-phone', sealKey: 'old-seal' } as const;
const RELAY = { url: 'https://relay.example.com', id: 'mac', pushTickets: ['t'], activityTickets: [], activityEndedAt: 0, summaryAt: '', summarySent: 0 };
const BROWSER = { port: 5, token: '', always: '' };

/** A config of the test's own as an older build wrote it, the relay's keys in clear. */
const olderConfig = async (): Promise<string> => {
  const path = join(await mkdtemp(join(tmpdir(), 'sealed-')), 'config.json');
  await writeFile(path, JSON.stringify({ relay: { ...RELAY, ...OLD }, browser: BROWSER }));
  return path;
};

/** A store of the test's own, sealing as the daemon's does. */
const sealed = (): Doors => seedStore([]);

describe('a relay an older build kept in clear', () => {
  it('is moved into the store and taken out of the file, the rest of the config as it was', async () => {
    const path = await olderConfig();
    const doors = sealed();
    const config = await sealedConfig(path, doors);
    expect(relayTokens(doors)).toEqual(ok(OLD));
    const text = await readFile(path, 'utf8');
    expect(JSON.parse(text)).toMatchObject({ relay: RELAY, browser: BROWSER });
    expect(text).not.toMatch(/old-|daemonToken|phoneToken|sealKey/u);
    expect([config.relay, config.browser]).toEqual([RELAY, BROWSER]);
  });

  it('leaves what the store already holds: the file\'s copy is taken out, not moved over it', async () => {
    const path = await olderConfig();
    const doors = sealed();
    const held = relayTokens(doors);
    expect(await sealOldTokens(path, doors)).toEqual(ok(undefined));
    expect([relayTokens(doors), await readFile(path, 'utf8')]).toEqual([held, expect.not.stringContaining('old-')]);
  });

  it('stays where it was when the store cannot keep it, and the error names the door, never the token', async () => {
    const path = await olderConfig();
    const before = await readFile(path, 'utf8');
    const full: Doors = { doorOf: () => null, keepDoor: () => err(new Error('disk full')) };
    const moved = await sealOldTokens(path, full);
    expect(moved.ok ? '' : moved.error).toBe('relay.daemon could not be kept sealed — disk full · relay.phone could not be kept sealed — disk full · relay.seal could not be kept sealed — disk full');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('is not looked for again once moved: a config with nothing in clear is read, and never written', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'sealed-')), 'config.json');
    const text = JSON.stringify({ relay: RELAY, browser: BROWSER });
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
