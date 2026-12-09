// The page's half of the handshake on the daemon's doors (security pass 2026-09-25): the worker's socket and the side
// panel's. Why, and the daemon's half, are in `src/browser/handshake.ts`; `src/browser/handshake.test.ts` holds the two
// to one spelling. No token on the wire: the page knocks with a nonce, and says nothing more and obeys nothing on the
// socket until the daemon has proved it knows the token on the port dialed. Web Crypto, since the extension imports
// nothing but the wire's types; `verify` compares in constant time.
import type { Key, Knock, Proof } from '../src/browser/protocol.js';

export type Door = {
  readonly ws: WebSocket;
  /** The page's proof for its hello once the daemon proved itself, or null — and then the socket is closed. */
  readonly proof: Promise<string | null>;
};

const NONCE_BYTES = 16;
const HEX = 16;
const BYTE_DIGITS = 2;
/** How long a door may take to prove itself: one that says nothing must not hold the page, which then tries again. */
const PROOF_MS = 5000;
const encoder = new TextEncoder();

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(HEX).padStart(BYTE_DIGITS, '0')).join('');
const bytesOf = (text: string): Uint8Array<ArrayBuffer> | null => (/^(?:[0-9a-f]{2})+$/u.test(text) ? Uint8Array.from(text.match(/../gu) ?? [], (b) => parseInt(b, HEX)) : null);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** What each side signs, as the daemon spells it: its name, both nonces, the port dialed. */
const words = (who: 'daemon' | 'extension', key: Key, knock: string, answer: string): Uint8Array<ArrayBuffer> => encoder.encode(`briefy ${who}\n${knock}\n${answer}\n${String(key.port)}`);

const proofOf = (raw: unknown): Proof | null => {
  let m: unknown = null;
  try {
    m = typeof raw === 'string' ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
  if (!isRecord(m) || m['type'] !== 'proof') return null;
  const nonce = m['nonce'];
  const proof = m['proof'];
  return typeof nonce === 'string' && typeof proof === 'string' ? { type: 'proof', nonce, proof } : null;
};

/** The daemon's proof checked, and the page's made for its hello; null where the daemon's is not the token's. */
const answered = async (key: Key, knock: string, raw: unknown): Promise<string | null> => {
  const m = proofOf(raw);
  const signature = m === null ? null : bytesOf(m.proof);
  if (m === null || signature === null) return null;
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(key.token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  if (!(await crypto.subtle.verify('HMAC', hmac, signature, words('daemon', key, knock, m.nonce)))) return null;
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, words('extension', key, knock, m.nonce))));
};

/** A door of the daemon's (`/browser`, `/front`) opened on the key's port, with the knock said as it opens. Only the
 *  first word is heard here, and only as a proof: anything else, a close, or nothing in time ends the session. */
export const openDoor = (door: string, key: Key, o: { readonly waitMs?: number } = {}): Door => {
  const ws = new WebSocket(`ws://127.0.0.1:${String(key.port)}${door}`);
  const knock: Knock = { type: 'knock', nonce: hex(crypto.getRandomValues(new Uint8Array(NONCE_BYTES))) };
  const proof = new Promise<string | null>((resolve) => {
    let settled = false;
    const done = (mine: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.removeEventListener('message', first);
      if (mine === null) ws.close();
      resolve(mine);
    };
    const first = (e: MessageEvent): void => {
      ws.removeEventListener('message', first);
      // A proof Web Crypto cannot read is no proof.
      void answered(key, knock.nonce, e.data).catch(() => null).then(done);
    };
    const timer = setTimeout(() => { done(null); }, o.waitMs ?? PROOF_MS);
    ws.addEventListener('message', first);
    ws.addEventListener('open', () => { ws.send(JSON.stringify(knock)); }, { once: true });
    ws.addEventListener('close', () => { done(null); }, { once: true });
  });
  return { ws, proof };
};
