// Security pass 2026-09-25: the extension put the token in the socket's URL and in its hello, to whatever listened on
// the port it kept — so while the daemon was down, another account's program on that port took the token, heard every
// tab, and drove the logged-in browser. Now no token crosses the socket: the daemon proves it knows it on the port the
// page dialed, and only then does the page say or obey anything, and prove itself in turn.
import { describe, expect, it } from 'vitest';
import { openDoor } from '../../extension/handshake.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { createBrowserLink, type BrowserLink } from '../clients/browser.js';
import { listenChannel, type Peer } from './channel.js';
import { DOORS, type Key } from './protocol.js';

const HELLO = { type: 'hello', version: '0.1.0', tabs: [] };

/** A daemon's link, paired as the host pairs it: the door bound and the token minted. */
const daemon = async (): Promise<{ readonly link: BrowserLink; readonly key: Key }> => {
  let cfg: Config = DEFAULT_CONFIG;
  const link = await createBrowserLink({ config: () => cfg, save: (patch: Partial<Config>) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); }, bus: createBus(), log: () => undefined, register: () => Promise.resolve(ok({ browsers: ['Google Chrome'], opens: true })) });
  const key = await link.key();
  if (!key.ok) throw new Error(key.error);
  return { link, key: key.value };
};

/** Another account's program on the port the extension kept: it lets anyone in, keeps the path and every word it hears,
 *  and answers as `answer` says. */
const squatter = async (answer: (peer: Peer, text: string) => void): Promise<{ readonly port: number; readonly heard: string[]; readonly close: () => Promise<void> }> => {
  const heard: string[] = [];
  const bound = await listenChannel({
    port: 0,
    admit: (url) => (heard.push(`${url.pathname}${url.search}`), true),
    onRequest: (_req, res) => res.end(),
    onPeer: (peer) => {
      peer.onText((text) => {
        heard.push(text);
        answer(peer, text);
      });
    },
  });
  if (!bound.ok) throw new Error(bound.error);
  return { port: bound.value.port, heard, close: bound.value.close };
};

/** The code a socket closed with, once it has. */
const codeOf = (ws: WebSocket): Promise<number> => new Promise((done) => { ws.addEventListener('close', (e) => { done(e.code); }); });

describe('the handshake on the browser\'s doors', () => {
  it('a door that cannot prove it knows the token hears one nonce, and nothing it says is obeyed', async () => {
    const s = await squatter((peer) => {
      peer.send(JSON.stringify({ type: 'proof', nonce: 'b'.repeat(32), proof: 'c'.repeat(64) }));
      peer.send(JSON.stringify({ type: 'navigate', id: 1, url: 'https://example.com' }));
    });
    const token = 'd'.repeat(64);
    const door = openDoor(DOORS.socket, { port: s.port, token });
    const closed = codeOf(door.ws);
    expect(await door.proof).toBeNull();
    await closed;
    expect(s.heard).toEqual(['/browser', expect.stringMatching(/^\{"type":"knock","nonce":"[0-9a-f]{32}"\}$/u)]);
    expect(s.heard.join('\n')).not.toContain(token);
    await s.close();
  });

  it('a door that says nothing is left, so the extension tries again', async () => {
    const s = await squatter(() => undefined);
    const door = openDoor(DOORS.front, { port: s.port, token: 'd'.repeat(64) }, { waitMs: 50 });
    const closed = codeOf(door.ws);
    expect(await door.proof).toBeNull();
    await closed;
    await s.close();
  });

  it('a squatter relaying the knock to the daemon on another port brings back a proof for a port the page did not dial', async () => {
    const d = await daemon();
    const s = await squatter((peer, text) => {
      const onward = new WebSocket(`ws://127.0.0.1:${String(d.key.port)}${DOORS.socket}`);
      onward.addEventListener('open', () => { onward.send(text); });
      onward.addEventListener('message', (m) => { peer.send(String(m.data)); });
    });
    const door = openDoor(DOORS.socket, { port: s.port, token: d.key.token });
    expect(await door.proof).toBeNull();
    expect(d.link.status().state).toBe('disconnected');
    await s.close();
    await d.link.stop();
  });

  it('the daemon proves itself, then takes a hello that proves the page; a hello with the token in it is the old wire, refused', async () => {
    const d = await daemon();
    const door = openDoor(DOORS.socket, d.key);
    const proof = await door.proof;
    expect(proof).toMatch(/^[0-9a-f]{64}$/u);
    door.ws.send(JSON.stringify({ ...HELLO, proof }));
    await new Promise((r) => setTimeout(r, 30));
    expect(d.link.status().state).toBe('connected');
    // What the extension and its panel sent before this pass: the token in the URL and in the first word.
    for (const at of [DOORS.socket, DOORS.front]) {
      const old = new WebSocket(`ws://127.0.0.1:${String(d.key.port)}${at}?token=${d.key.token}`);
      old.addEventListener('open', () => { old.send(JSON.stringify({ ...HELLO, token: d.key.token })); });
      expect(await codeOf(old)).toBe(1002);
    }
    // A page that knocked and cannot prove it knows the token is refused the same way.
    const guess = new WebSocket(`ws://127.0.0.1:${String(d.key.port)}${DOORS.socket}`);
    guess.addEventListener('open', () => { guess.send(JSON.stringify({ type: 'knock', nonce: 'a'.repeat(32) })); });
    guess.addEventListener('message', () => { guess.send(JSON.stringify({ ...HELLO, proof: 'f'.repeat(64) })); });
    expect(await codeOf(guess)).toBe(1002);
    expect(d.link.status().tabs).toBe(0);
    door.ws.close();
    await d.link.stop();
  });
});
