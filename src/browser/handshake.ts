// The daemon's half of the handshake on the browser's doors (security pass 2026-09-25). The extension put the token in
// the socket's URL and in its hello, to whatever listened on the port it kept: while the daemon was down, another
// account's program there took the token, heard every tab and drove the logged-in browser. Now no token crosses the
// socket. The page knocks with a nonce; the daemon answers with a nonce of its own and an HMAC-SHA256, keyed by the
// token, over its name, both nonces and the port; the page checks that before it says or obeys anything, and its
// hello carries the same HMAC under the page's name. The port is in the words so a squatter on the kept port cannot
// relay the knock to the daemon on another: the proof it brings back is for a port the page did not dial. The page's
// half is `extension/handshake.ts` — Web Crypto, since the extension imports nothing from here — and
// `handshake.test.ts` holds the two to one spelling.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { CLOSE, type Peer } from './channel.js';
import { knock, readWire, type Proof, type ToPanel } from './protocol.js';

/** What the proofs are made with: the token, and the port the door is bound on. */
type DoorKey = { readonly token: string; readonly port: number };
type Words = DoorKey & { readonly knock: string; readonly answer: string };

const NONCE_BYTES = 16;
/** The part of either door's hello the handshake reads; the door reads the rest. */
const provedHello = z.object({ type: z.literal('hello'), proof: z.string() });

const hmac = (who: 'daemon' | 'extension', w: Words): Buffer => createHmac('sha256', w.token).update(`briefy ${who}\n${w.knock}\n${w.answer}\n${String(w.port)}`).digest();

/** In constant time: bytes of the same length compared whole, anything else not at all. */
const same = (want: Buffer, got: string): boolean => {
  const bytes = Buffer.from(got, 'hex');
  return bytes.length === want.length && timingSafeEqual(bytes, want);
};

const refuse = (peer: Peer): void => {
  const m: Extract<ToPanel, { type: 'error' }> = { type: 'error', code: 'hello', text: 'a session opens with a knock, then a hello that proves this daemon\'s token' };
  peer.send(JSON.stringify(m));
  peer.close(CLOSE.protocol);
};

/** A session just opened: its first word must be a knock, answered with the daemon's proof; its next a hello with the
 *  page's, handed to `hello` — the door's to read, which says whether it was one. Anything else: told why and closed. */
export const handshake = (peer: Peer, key: DoorKey, hello: (text: string) => boolean): void => {
  peer.onText((first) => {
    const k = readWire(knock, first);
    if (k === null || key.token === '') {
      refuse(peer);
      return;
    }
    const words: Words = { ...key, knock: k.nonce, answer: randomBytes(NONCE_BYTES).toString('hex') };
    const proof: Proof = { type: 'proof', nonce: words.answer, proof: hmac('daemon', words).toString('hex') };
    peer.send(JSON.stringify(proof));
    peer.onText((next) => {
      const m = readWire(provedHello, next);
      if (m === null || !same(hmac('extension', words), m.proof) || !hello(next)) refuse(peer);
    });
  });
};
