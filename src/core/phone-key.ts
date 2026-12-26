// The key a phone answers cards with, and what it signs. The phone computes the same bytes, so what is hashed or signed
// here changes only with a new name in its first field. WebCrypto alone, as in `core/seal.ts`.
import { attempt, tryCatch, valueOr } from './result.js';
import { fromBase64Url, toBase64Url } from './seal.js';

const EC = { name: 'ECDSA', namedCurve: 'P-256' } as const;
/** An uncompressed point: a mark, then both coordinates. */
const POINT_BYTES = 65;
const CODE_DIGITS = 6;
const CODES = 1_000_000;

const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
/** Each field as its length in bytes, a colon and its bytes: no two lists of fields give the same bytes. */
export const packed = (...fields: readonly string[]): Uint8Array<ArrayBuffer> => utf8(fields.map((f) => `${String(utf8(f).length)}:${f}`).join(''));
const hashOf = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

const bytesOf = (text: string): Uint8Array<ArrayBuffer> | null => valueOr(attempt(() => fromBase64Url(text)), null);
const imported = async (key: string): Promise<CryptoKey | null> => {
  const point = bytesOf(key);
  // One key has one spelling, so it has one id.
  if (point?.length !== POINT_BYTES || toBase64Url(point) !== key) return null;
  return valueOr(await tryCatch(() => crypto.subtle.importKey('raw', point, EC, false, ['verify'])), null);
};

/** The id of a public key, or null where it is no P-256 point. */
export const keyIdOf = async (key: string): Promise<string | null> => {
  const point = bytesOf(key);
  return point === null || (await imported(key)) === null ? null : toBase64Url(await hashOf(point));
};
/** What a phone sends of its number before it sees the daemon's. */
export const commitOf = async (a: string): Promise<string> => toBase64Url(await hashOf(packed('briefy/phone-key/1', a)));
/** The six digits both ends compute: `a` is the phone's number, `b` the daemon's. */
export const codeOf = async (o: { readonly daemonId: string; readonly key: string; readonly a: string; readonly b: string }): Promise<string> => {
  const hash = await hashOf(packed('briefy/phone-code/1', o.daemonId, o.key, o.a, o.b));
  return String(new DataView(hash.buffer).getUint32(0) % CODES).padStart(CODE_DIGITS, '0');
};

/** A card and an answer to it, as they are signed. `said`: the answer's own fields. */
export type SignedCard = { readonly daemonId: string; readonly keyId: string; readonly repo: string; readonly questionId: string; readonly kind: string; readonly n: string; readonly text: string; readonly said: readonly string[] };
export const answerBytes = async (c: SignedCard): Promise<Uint8Array<ArrayBuffer>> =>
  packed('briefy/card-answer/1', c.daemonId, c.keyId, c.repo, c.questionId, c.kind, c.n, toBase64Url(await hashOf(utf8(c.text))), ...c.said);

/** Whether `sig` (r and s, 64 bytes) is that key's over `bytes`. */
export const signedWith = async (key: string, sig: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> => {
  const [by, signature] = [await imported(key), bytesOf(sig)];
  if (by === null || signature === null) return false;
  return valueOr(await tryCatch(() => crypto.subtle.verify({ name: EC.name, hash: 'SHA-256' }, by, signature, bytes)), false);
};
