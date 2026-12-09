// A relay's address as it is typed (2026-11-24): one with no https:// was written down as it came, the dial's throw was
// nobody's, and the daemon ended — at every start, until a good one was written.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHONE_OFF, readConfig, writeConfig } from '../core/config.js';
import { createBus } from '../core/events.js';
import { tempDir } from '../workers/fixture.js';
import { commandMemory, TEST_TOKENS } from './relay-fixture.js';
import { startRelayDial, type Dial } from './relay-dial.js';
import { HOSTED_RELAY, relayKeys, watchRelay, type RelayConfig } from './relay-keys.js';
import { PUSH_GATEWAY } from './relay-push.js';

const GOOD = 'http://127.0.0.1:4712';
const configPath = async (): Promise<string> => join(await tempDir(), 'config.json');

describe('the address a relay is named by', () => {
  it.each(['briefy-relay.example.dev', 'localhost:4712', 'relay.example.com:443', 'http://127.0.0.1:NaN', 'http://127.0.0.1:0', 'http://127.0.0.1:99999', 'ftp://relay.example.com', 'https://', 'https://relay.example.com/?a=1', 'https://relay.example.com/#a', 'https://me:word@relay.example.com'])('is refused in plain words, with nothing written, as %s', async (typed) => {
    const path = await configPath();
    const made = await relayKeys(path, typed);
    expect(made.ok ? made.value.url : made.error).toContain('is not a relay address');
    expect(existsSync(path)).toBe(false);
  });

  it('refused leaves the pairing this Mac has as it was', async () => {
    const path = await configPath();
    await relayKeys(path, GOOD);
    const kept = await readFile(path, 'utf8');
    expect((await relayKeys(path, 'relay.example.com')).ok).toBe(false);
    expect(await readFile(path, 'utf8')).toBe(kept);
  });

  it.each([['https://relay.example.com/', 'https://relay.example.com'], ['https://relay.example.com/mine//', 'https://relay.example.com/mine'], [' HTTPS://Relay.Example.com:8443/ ', 'https://relay.example.com:8443'], [HOSTED_RELAY, HOSTED_RELAY], [GOOD, GOOD]])('is kept without the slash at its end, which no relay path opens with: %s', async (typed, kept) => {
    const path = await configPath();
    const made = await relayKeys(path, typed);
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
  /** A config naming `url` with its keys made, watched as the daemon watches it: what its dials logged, and each address dialed. */
  const watchedAt = async (url: string): Promise<{ readonly path: string; readonly logged: string[]; readonly dialed: string[]; readonly dials: Dial[]; readonly stop: () => void }> => {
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
    return { path, logged, dialed, dials, stop: watchRelay({ path, everyMs: 20, start }).stop };
  };

  it.each(['relay.example.com', 'localhost:4712', 'http://127.0.0.1:NaN'])('that no socket can be opened on is said once and left down, and the next one written is dialed: %s', async (url) => {
    const w = await watchedAt(url);
    await expect.poll(() => w.logged).toEqual([`relay: no socket can be opened on ${url}; it stays down until \`briefy pair\` writes another`]);
    expect(w.dials.map((d) => [d.connects(), d.phone()])).toEqual([[1, false]]);
    await relayKeys(w.path, GOOD);
    await expect.poll(() => w.dialed).toEqual([url, GOOD]);
    w.stop();
    expect(w.logged.filter((line) => line.includes('no socket'))).toHaveLength(1);
  });

  it('that ends in a slash is dialed without it', async () => {
    const w = await watchedAt(`${GOOD}/`);
    await expect.poll(() => w.dialed).toEqual([GOOD]);
    w.stop();
    expect((await readConfig(w.path)).relay).toMatchObject({ url: GOOD, id: 'mac', ...TEST_TOKENS });
  });

  it('is told as the file has it: a phone paired while the daemon runs, and one whose ticket is spent', async () => {
    const path = await configPath();
    const watch = watchRelay({ path, everyMs: 20, start: () => ({ stop: () => undefined, connects: () => 0, phone: () => false }) });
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
    const [made] = await Promise.all([relayKeys(path, GOOD), writeConfig(path, ({ relay }) => ({ relay: { ...relay, pushTickets: [...relay.pushTickets, 'phone'] } }))]);
    if (!made.ok) throw new Error(made.error);
    const { relay } = await readConfig(path);
    expect(relay).toEqual({ ...made.value, pushTickets: ['phone'] });
    expect([relay.url, relay.id !== '', relay.sealKey !== '']).toEqual([GOOD, true, true]);
  });
});

// The person's switch (`/settings phone off`, `core/config.ts relayOf`), read at every look like the relay itself.
describe('the phone link turned off', () => {
  it('hangs up, dials nothing and pairs no phone while off, and dials the kept relay again once on', async () => {
    const path = await configPath();
    const dialed: string[] = [];
    let stops = 0;
    const watch = watchRelay({ path, everyMs: 20, start: (r) => { dialed.push(r.url); return { stop: () => { stops += 1; }, connects: () => 0, phone: () => false }; } });
    const made = await relayKeys(path, GOOD);
    await expect.poll(() => dialed).toEqual([GOOD]);
    await writeConfig(path, { off: ['phone'] });
    await expect.poll(() => stops).toBe(1);
    await expect.poll(() => watch.relay()?.url).toBe('');
    // `briefy pair` says it is off and writes nothing: the keys already kept stay in the file for when it is on again.
    expect(await relayKeys(path, 'https://other.example.com')).toEqual({ ok: false, error: PHONE_OFF });
    expect((await readConfig(path)).relay).toEqual(made.ok ? made.value : null);
    expect(dialed).toEqual([GOOD]);
    await writeConfig(path, { off: [] });
    await expect.poll(() => dialed).toEqual([GOOD, GOOD]);
    watch.stop();
  });
});
