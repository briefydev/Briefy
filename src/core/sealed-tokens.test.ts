// The relay's tokens and the paired browser's moved out of the file an older build kept them in (PR 4): into the sealed
// store, once, and out of `config.json` only after the store gives each back. The values here are stand-ins.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { seedStore } from '../memory/fixture.js';
import { tempDir } from '../workers/fixture.js';
import { DEFAULT_CONFIG } from './config.js';
import { keepPhone, phonesKept } from './phones-kept.js';
import { err, ok } from './result.js';
import { BROWSER_TOKEN, relayTokens, renewPhone, sealedConfig, sealOldTokens, type Doors, type PhoneDoors } from './sealed-tokens.js';

const OLD = { daemonToken: 'old-daemon', phoneToken: 'old-phone', sealKey: 'old-seal' } as const;
const RELAY = { url: 'https://relay.example.com', id: 'mac', pushTickets: ['t'], activityTickets: [], activityEndedAt: 0, summaryAt: '', summarySent: 0 };
const BROWSER = { port: 5, token: '', always: '' };
/** The settings version this build writes: a file that carries it is not rewritten by a read (`config.ts stepped`). */
const VERSION = DEFAULT_CONFIG.version;

/** A config of the test's own holding `text`. */
const configWith = async (text: string): Promise<string> => {
  const path = join(await tempDir(), 'config.json');
  await writeFile(path, text);
  return path;
};
/** One as an older build wrote it, the relay's keys and the browser's token in clear. */
const olderConfig = (): Promise<string> => configWith(JSON.stringify({ version: VERSION, relay: { ...RELAY, ...OLD }, browser: { ...BROWSER, token: 'old-browser' } }));

/** A store of the test's own, sealing as the daemon's does. */
const sealed = (): PhoneDoors => seedStore([]);
/** A store that holds nothing and keeps nothing, for `why`. */
const refusing = (why: string): PhoneDoors => ({ doorOf: () => null, hasDoor: () => false, keepDoor: () => err(new Error(why)), forgetDoor: () => err(new Error(why)), cutLater: () => ok(undefined) });

describe('a phone cut off', () => {
  it('may answer no card any more, and is said where it could not be removed', async () => {
    const path = await configWith(JSON.stringify({ version: VERSION, relay: RELAY })), doors = sealed(), phone = { keyId: 'k', key: 'p', name: 'Pocket', at: 1 };
    expect([keepPhone(doors, phone), phonesKept(doors)]).toEqual([ok(undefined), [phone]]);
    const stuck = await renewPhone(path, { ...doors, forgetDoor: () => err(new Error('disk full')) });
    expect(stuck.ok && stuck.value).toContain('the phones that may answer cards could not be removed: disk full');
    expect([await renewPhone(path, doors), phonesKept(doors)]).toEqual([ok(''), []]);
  });

  it('has its two keys replaced and its push tickets gone; the daemon’s own key and the relay stay', async () => {
    const path = await configWith(JSON.stringify({ version: VERSION, relay: { ...RELAY, activityTickets: ['a'] } })), doors = sealed(), before = relayTokens(doors);
    expect(await renewPhone(path, doors)).toEqual(ok(''));
    const after = relayTokens(doors);
    if (!before.ok || !after.ok) throw new Error('no keys');
    expect([after.value.daemonToken === before.value.daemonToken, after.value.phoneToken === before.value.phoneToken, after.value.sealKey === before.value.sealKey]).toEqual([true, false, false]);
    expect((await sealedConfig(path, doors)).relay).toEqual({ ...RELAY, pushTickets: [] });
  });

  it('keeps its tickets where the store keeps no new key, and the failure is said', async () => {
    const path = await configWith(JSON.stringify({ version: VERSION, relay: RELAY })), said = await renewPhone(path, refusing('disk full'));
    expect(said.ok ? '' : said.error).toContain('disk full');
    expect((await sealedConfig(path, sealed())).relay.pushTickets).toEqual(['t']);
  });

  it('is cut off by one new key, its tickets gone and its waiting commands ended, and what was not replaced is said', async () => {
    const path = await configWith(JSON.stringify({ version: VERSION, relay: RELAY })), doors = sealed(), cutLater = vi.fn(() => ok(undefined));
    const once: PhoneDoors['keepDoor'] = (name, token, at) => (name.includes('seal') ? err(new Error('disk full')) : doors.keepDoor(name, token, at));
    const said = await renewPhone(path, { ...doors, keepDoor: once, cutLater });
    expect(said.ok && said.value).toContain('disk full');
    expect([(await sealedConfig(path, doors)).relay.pushTickets, cutLater.mock.calls.length]).toEqual([[], 1]);
  });
});

describe('a relay and a browser an older build kept in clear', () => {
  it('is moved into the store and taken out of the file, the rest of the config as it was', async () => {
    const path = await olderConfig();
    const doors = sealed();
    const config = await sealedConfig(path, doors);
    expect([relayTokens(doors), doors.doorOf(BROWSER_TOKEN)]).toEqual([ok(OLD), 'old-browser']);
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
    const moved = await sealOldTokens(path, refusing('disk full'));
    expect(moved.ok ? '' : moved.error).toBe('relay.daemon could not be kept sealed — disk full · relay.phone could not be kept sealed — disk full · relay.seal could not be kept sealed — disk full · browser.token could not be kept sealed — disk full');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('keeps the keys in a file from before settings had a version, when the store cannot keep them', async () => {
    const path = await configWith(JSON.stringify({ relay: { ...RELAY, ...OLD }, browser: { ...BROWSER, token: 'old-browser' } }));
    await sealOldTokens(path, refusing('disk full'));
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ relay: { ...RELAY, ...OLD }, browser: { ...BROWSER, token: 'old-browser' } });
  });

  it('is not looked for again once moved: a config with nothing in clear is read, and never written', async () => {
    const text = JSON.stringify({ version: VERSION, relay: RELAY, browser: BROWSER });
    const path = await configWith(text);
    const config = await sealedConfig(path, refusing('nothing is to be kept'));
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

  it('kept but not opened are said, with none made over them: the phone paired with them is not cut off', () => {
    const written: string[] = [];
    const unopened: Doors = { doorOf: () => null, hasDoor: () => true, keepDoor: (name) => (written.push(name), ok(undefined)) };
    expect(relayTokens(unopened)).toEqual(err('relay.daemon was kept sealed but does not read back'));
    expect(written).toEqual([]);
  });
});
