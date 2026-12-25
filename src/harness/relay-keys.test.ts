// A relay's address as it is typed (2026-11-24): one with no https:// was written down as it came, the dial's throw was
// nobody's, and the daemon ended — at every start, until a good one was written.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHONE_OFF, readConfig, writeConfig } from '../core/config.js';
import { createBus } from '../core/events.js';
import { oneAtATime } from '../core/serialize.js';
import { ok } from '../core/result.js';
import { relayTokens } from '../core/sealed-tokens.js';
import { doorsMap } from '../providers/openai-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { commandMemory, TEST_TOKENS } from './relay-fixture.js';
import { startRelayDial, type Dial } from './relay-dial.js';
import { HOSTED_RELAY, relayKeys, watchRelay, type RelayConfig } from './relay-keys.js';
import { PUSH_GATEWAY } from './relay-push.js';

const GOOD = 'http://127.0.0.1:4712';
const configPath = async (): Promise<string> => join(await tempDir(), 'config.json');
/** The relay's keys made in a store of the test's own. */
const keysAt = (path: string, given?: string): ReturnType<typeof relayKeys> => relayKeys(path, doorsMap(), given);

describe('the address a relay is named by', () => {
  it.each(['briefy-relay.example.dev', 'localhost:4712', 'relay.example.com:443', 'http://127.0.0.1:NaN', 'http://127.0.0.1:0', 'http://127.0.0.1:99999', 'ftp://relay.example.com', 'https://', 'https://relay.example.com/?a=1', 'https://relay.example.com/#a', 'https://me:word@relay.example.com'])('is refused in plain words, with nothing written, as %s', async (typed) => {
    const path = await configPath();
    const made = await keysAt(path, typed);
    expect(made.ok ? made.value.url : made.error).toContain('is not a relay address');
    expect(existsSync(path)).toBe(false);
  });

  it('refused leaves the pairing this Mac has as it was', async () => {
    const path = await configPath();
    await keysAt(path, GOOD);
    const kept = await readFile(path, 'utf8');
    expect((await keysAt(path, 'relay.example.com')).ok).toBe(false);
    expect(await readFile(path, 'utf8')).toBe(kept);
  });

  it.each([['https://relay.example.com/', 'https://relay.example.com'], ['https://relay.example.com/mine//', 'https://relay.example.com/mine'], [' HTTPS://Relay.Example.com:8443/ ', 'https://relay.example.com:8443'], [HOSTED_RELAY, HOSTED_RELAY], [GOOD, GOOD]])('is kept without the slash at its end, which no relay path opens with: %s', async (typed, kept) => {
    const path = await configPath();
    const made = await keysAt(path, typed);
    expect(made.ok && made.value.url).toBe(kept);
    expect((await readConfig(path)).relay.url).toBe(kept);
  });

  // 2026-11-26: both were one person's own account at the host, a name every copy of the binary carried.
  it.each([['plain `briefy pair`', HOSTED_RELAY], ['a pushed card', PUSH_GATEWAY]])('%s goes to an https address under briefy.sh', (_what, at) => {
    const url = new URL(at);
    expect(url.protocol).toBe('https:');
    expect(url.hostname.endsWith('.briefy.sh')).toBe(true);
  });
});

describe('a relay kept by hand, or by an older Briefy', () => {
  /** A config naming `url` with its keys in clear, as an older Briefy kept them, watched as the daemon watches it: what
   *  its dials logged, and each address dialed. */
  const watchedAt = async (url: string): Promise<{ readonly path: string; readonly doors: ReturnType<typeof doorsMap>; readonly logged: string[]; readonly dialed: string[]; readonly dials: Dial[]; readonly stop: () => void }> => {
    const path = await configPath();
    const { relay } = await readConfig(path);
    await writeConfig(path, { relay: { ...relay, ...TEST_TOKENS, url, id: 'mac' } });
    const [logged, dialed, dials]: [string[], string[], Dial[]] = [[], [], []];
    const start = (r: RelayConfig): Dial => {
      dialed.push(r.url);
      const dial = startRelayDial({ url: r.url, id: r.id, token: r.daemonToken, phoneToken: r.phoneToken, sealKey: r.sealKey, bus: createBus(), route: () => null, log: (line) => logged.push(line), once: commandMemory() });
      dials.push(dial);
      return dial;
    };
    const doors = doorsMap();
    return { path, doors, logged, dialed, dials, stop: watchRelay({ path, log: () => undefined, doors, everyMs: 20, start }).stop };
  };

  it.each(['relay.example.com', 'localhost:4712', 'http://127.0.0.1:NaN'])('that no socket can be opened on is said once and left down, and the next one written is dialed: %s', async (url) => {
    const w = await watchedAt(url);
    await expect.poll(() => w.logged).toEqual([`relay: no socket can be opened on ${url}; it stays down until \`briefy pair\` writes another`]);
    expect(w.dials.map((d) => [d.connects(), d.phone()])).toEqual([[1, false]]);
    await relayKeys(w.path, w.doors, GOOD);
    await expect.poll(() => w.dialed).toEqual([url, GOOD]);
    w.stop();
    expect(w.logged.filter((line) => line.includes('no socket'))).toHaveLength(1);
  });

  it('that ends in a slash is dialed without it, with the keys it had — now sealed, and out of the file', async () => {
    const w = await watchedAt(`${GOOD}/`);
    await expect.poll(() => w.dialed).toEqual([GOOD]);
    w.stop();
    const { relay } = await readConfig(w.path);
    expect([relay.url, relay.id, relay.daemonToken, relay.phoneToken, relay.sealKey]).toEqual([GOOD, 'mac', undefined, undefined, undefined]);
    expect(await readFile(w.path, 'utf8')).not.toContain(TEST_TOKENS.sealKey);
    expect(relayTokens(w.doors)).toEqual(ok(TEST_TOKENS));
  });

  it('is told as the file has it: a phone paired while the daemon runs, and one whose ticket is spent', async () => {
    const path = await configPath();
    const watch = watchRelay({ path, log: () => undefined, doors: doorsMap(), everyMs: 20, start: () => ({ stop: () => undefined, connects: () => 0, phone: () => false, cut: () => Promise.resolve() }) });
    const { relay } = await readConfig(path);
    await writeConfig(path, { relay: { ...relay, url: GOOD, pushTickets: ['ticket'] } });
    await expect.poll(() => watch.relay()).toMatchObject({ url: GOOD, pushTickets: ['ticket'] });
    await writeConfig(path, (now) => ({ relay: { ...now.relay, pushTickets: [] } }));
    await expect.poll(() => watch.relay()?.pushTickets).toEqual([]);
    watch.stop();
  });
});

// 2026-11-27: the relay was read first and written whole after, so what another write changed in between was undone.
describe('keys made while a phone registers', () => {
  it('are kept, and so is the phone’s ticket', async () => {
    const path = await configPath();
    const doors = doorsMap();
    const [made] = await Promise.all([relayKeys(path, doors, GOOD), writeConfig(path, ({ relay }) => ({ relay: { ...relay, pushTickets: [...relay.pushTickets, 'phone'] } }))]);
    if (!made.ok) throw new Error(made.error);
    const { relay } = await readConfig(path);
    expect(relay).toEqual({ url: GOOD, id: made.value.id, pushTickets: ['phone'], activityTickets: [], activityEndedAt: 0, summaryAt: '', summarySent: 0 });
    expect([relay.id !== '', made.value.sealKey !== '', relayTokens(doors)]).toEqual([true, true, ok({ daemonToken: made.value.daemonToken, phoneToken: made.value.phoneToken, sealKey: made.value.sealKey })]);
  });
});

/** A dial that opens no socket, and says how it was ended. */
const dialSaying = (say: (word: 'stop' | 'cut') => void): Dial => ({ stop: () => { say('stop'); }, cut: () => { say('cut'); return Promise.resolve(); }, connects: () => 0, phone: () => false });

describe('a phone cut off while the daemon dials', () => {
  it('is dialed on its old keys no more, though a look that began before is still under way', async () => {
    const path = await configPath(), doors = doorsMap(), did: string[] = [];
    const old = await relayKeys(path, doors, GOOD);
    if (!old.ok) throw new Error(old.error);
    // The first look waits for its turn on the config, which is held until the renewal has been asked for.
    const held = Promise.withResolvers<undefined>(), turn = oneAtATime(`config:${resolve(path)}`, () => held.promise);
    const start = (r: RelayConfig): Dial => {
      const by = r.phoneToken === old.value.phoneToken ? 'old' : 'new';
      did.push(`dial ${by}`);
      return dialSaying((word) => { did.push(`${word} ${by}`); });
    };
    const watch = watchRelay({ start, everyMs: 60_000, doors, path, log: () => undefined });
    await new Promise((done) => setTimeout(done, 50));
    const renewing = watch.renew();
    held.resolve(undefined);
    await Promise.all([turn, renewing]);
    expect(did.at(-1)).toBe('dial new');
    expect(did.filter((d) => d === 'cut old')).toHaveLength(did.filter((d) => d === 'dial old').length);
    watch.stop();
  });

  it('leaves no ticket of a registration that was under way at the cut', async () => {
    const path = await configPath(), doors = doorsMap();
    await relayKeys(path, doors, GOOD);
    let dials = 0;
    // Its write comes after the keys were replaced, as a call still running at the cut keeps its own.
    const registers = async (): Promise<void> => {
      const kept = await writeConfig(path, ({ relay }) => ({ relay: { ...relay, pushTickets: ['late'], activityTickets: ['late'] } }));
      expect(kept.ok).toBe(true);
    };
    const watch = watchRelay({ path, log: () => undefined, doors, everyMs: 60_000, start: () => { dials += 1; return { ...dialSaying(() => undefined), cut: registers }; } });
    await expect.poll(() => dials).toBe(1);
    expect(await watch.renew()).toEqual(ok(''));
    expect((await readConfig(path)).relay).toMatchObject({ pushTickets: [], activityTickets: [] });
    watch.stop();
  });

  it('has its dial cut and one begun with the new keys, before the answer; an address changed only hangs up', async () => {
    const path = await configPath(), doors = doorsMap(), did: string[] = [], keys: string[] = [];
    await relayKeys(path, doors, GOOD);
    const start = (r: RelayConfig): Dial => {
      did.push(`dial ${r.url}`);
      keys.push(r.phoneToken + r.sealKey);
      return dialSaying((word) => { did.push(word); });
    };
    // One look at its start; every later one is the renewal's own.
    const watch = watchRelay({ path, log: () => undefined, doors, everyMs: 60_000, start });
    await expect.poll(() => did).toEqual([`dial ${GOOD}`]);
    expect(await watch.renew()).toEqual(ok(''));
    expect(did).toEqual([`dial ${GOOD}`, 'cut', `dial ${GOOD}`]);
    expect(new Set(keys).size).toBe(2);
    watch.stop();
    const moved = watchRelay({ path, log: () => undefined, doors, everyMs: 20, start });
    await expect.poll(() => did).toHaveLength(5);
    await relayKeys(path, doors, 'https://other.example.com');
    await expect.poll(() => did.slice(5)).toEqual(['stop', 'dial https://other.example.com']);
    moved.stop();
  });
});

// The person's switch (`/settings phone off`, `core/config.ts relayOf`), read at every look like the relay itself.
describe('the phone link turned off', () => {
  it('hangs up, dials nothing and pairs no phone while off, and dials the kept relay again once on', async () => {
    const path = await configPath();
    const dialed: string[] = [];
    let stops = 0;
    const doors = doorsMap();
    const watch = watchRelay({ path, log: () => undefined, doors, everyMs: 20, start: (r) => { dialed.push(r.url); return { stop: () => { stops += 1; }, connects: () => 0, phone: () => false, cut: () => Promise.resolve() }; } });
    const made = await relayKeys(path, doors, GOOD);
    if (!made.ok) throw new Error(made.error);
    await expect.poll(() => dialed).toEqual([GOOD]);
    await writeConfig(path, { off: ['phone'] });
    await expect.poll(() => stops).toBe(1);
    await expect.poll(() => watch.relay()?.url).toBe('');
    // `briefy pair` says it is off and writes nothing: the keys already kept stay sealed for when it is on again.
    const kept = await readFile(path, 'utf8');
    expect(await relayKeys(path, doors, 'https://other.example.com')).toEqual({ ok: false, error: PHONE_OFF });
    expect(await readFile(path, 'utf8')).toBe(kept);
    expect(relayTokens(doors)).toEqual(ok({ daemonToken: made.value.daemonToken, phoneToken: made.value.phoneToken, sealKey: made.value.sealKey }));
    expect(dialed).toEqual([GOOD]);
    await writeConfig(path, { off: [] });
    await expect.poll(() => dialed).toEqual([GOOD, GOOD]);
    watch.stop();
  });
});
