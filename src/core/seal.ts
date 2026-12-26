// The phone's words, sealed end to end (hosted relay, 2026-10-01). A relay — the one Briefy hosts, or one anyone
// runs — carries what a daemon and its phone say to each other, and reads none of it: every event, call and answer
// crosses as an AES-256-GCM box under a key only the two ends hold. The key rides in the pairing link's fragment,
// which no browser and no app ever sends to a server. WebCrypto alone, so bun, a Worker and a browser seal alike.
import { err, ok, type Result } from './result.js';

const KEY_BYTES = 32;
const IV_BYTES = 12;

// btoa and atob, not Buffer: a Worker without node's compatibility has no Buffer.
export const toBase64Url = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/(?<!=)=+$/u, '');
export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

/** A new key, as the pairing link carries it. */
export const newSealKey = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(KEY_BYTES)));

const keyOf = (key: string): Promise<CryptoKey> => crypto.subtle.importKey('raw', fromBase64Url(key), 'AES-GCM', false, ['encrypt', 'decrypt']);

/** `value` as one box: the IV, then the ciphertext and its tag. `context` is bound in, so a box made for one daemon
 *  and one direction opens nowhere else. */
export const seal = async (key: string, context: string, value: unknown): Promise<string> => {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) }, await keyOf(key), plain));
  const box = new Uint8Array(IV_BYTES + sealed.length);
  box.set(iv);
  box.set(sealed, IV_BYTES);
  return toBase64Url(box);
};

/** What a box holds, or why it does not open: a wrong key, another context, or a box someone changed. */
export const unseal = async (key: string, context: string, box: string): Promise<Result<unknown, string>> => {
  try {
    const bytes = fromBase64Url(box);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, IV_BYTES), additionalData: new TextEncoder().encode(context) }, await keyOf(key), bytes.slice(IV_BYTES));
    return ok(JSON.parse(new TextDecoder().decode(plain)));
  } catch {
    return err('a sealed box did not open: another key, another daemon, or changed on the way');
  }
};

/** The three directions a box travels, each its own context: an event up, a call down, an answer back. */
export const sealContext = {
  event: (id: string) => `briefy/1/event/${id}`,
  call: (id: string) => `briefy/1/call/${id}`,
  answer: (id: string) => `briefy/1/answer/${id}`,
} as const;
