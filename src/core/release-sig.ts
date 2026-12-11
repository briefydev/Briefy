// **Every update is signed** (the owner, 2026-10-13: "checksum + signature: latest.json is signed, and the binary
// carries the public key"). The release's `latest.json` is signed with `ssh-keygen -Y sign`
// (`scripts/publish-latest.sh`, run by the release workflow once the owner approves, or by hand); `scripts/install.sh`
// checks it with `ssh-keygen -Y verify` and this binary checks the same `.sig` here, with `node:crypto` alone.
// Ed25519, not openssl: macOS ships LibreSSL 3.3.6, which has no Ed25519 ("Algorithm ed25519 not found", measured
// 2026-10-13); OpenSSH has had `-Y` since 8.1.
// The format is OpenSSH's PROTOCOL.sshsig: an armored blob of `SSHSIG`, version, public key, namespace, reserved,
// hash and signature, over `SSHSIG` + namespace + reserved + hash + H(message).
import { createHash, createPublicKey, verify } from 'node:crypto';
import { attempt } from './result.js';

/** The release key's public half, as `ssh-keygen` writes a `.pub` line; '' until the owner makes the key
 *  (`scripts/release-key.sh` writes it here and into `scripts/install.sh`). With none, no update is trusted. */
export const RELEASE_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL7iVINoyELNjQi1QDo0Tb7LiyNqa/OJbtDyXSOwIGiq';
/** The backup key's public half, '' until the owner adds one (`scripts/release-key.sh --backup <file.pub>` writes it
 *  here and into `scripts/install.sh`): a second key, made and kept on another machine. A binary built with the
 *  release key alone could never take an update again once that one key was lost. */
export const BACKUP_KEY = '';
/** Every key a release is believed from: the release key, and the backup once there is one. */
export const RELEASE_KEYS: readonly string[] = [RELEASE_KEY, BACKUP_KEY].filter((key) => key !== '');
/** What the signature is for, so a signature made with the same key for anything else is not one for this. */
export const RELEASE_NAMESPACE = 'briefy-release';

const MAGIC = 'SSHSIG';
/** The blob's version word after the magic: 4 bytes. */
const VERSION_BYTES = 4;
const LENGTH_BYTES = 4;
const ED25519 = 'ssh-ed25519';
const HASHES: ReadonlySet<string> = new Set(['sha256', 'sha512']);

/** SSH strings one after another — a 4-byte length, then the bytes — read from `at` on; one past the end throws,
 *  and a blob cut short is a bad signature (`signedBy`). */
const reader = (b: Buffer, at: number): (() => Buffer) => {
  let next = at;
  return () => {
    const end = next + LENGTH_BYTES + b.readUInt32BE(next);
    if (end > b.length) throw new Error('cut short');
    const s = b.subarray(next + LENGTH_BYTES, end);
    next = end;
    return s;
  };
};
const packed = (...parts: readonly Buffer[]): Buffer =>
  Buffer.concat(parts.flatMap((p) => {
    const n = Buffer.alloc(LENGTH_BYTES);
    n.writeUInt32BE(p.length);
    return [n, p];
  }));

/** The check itself, throwing on a blob it cannot read. */
const checked = (message: Buffer, armored: string, key: string, namespace: string): boolean => {
  const keyBlob = Buffer.from(key.trim().split(/\s+/u)[1] ?? '', 'base64');
  const ofKey = reader(keyBlob, 0);
  if (ofKey().toString() !== ED25519) return false;
  const raw = ofKey();
  const blob = Buffer.from(armored.replace(/-----[^-]+-----/gu, '').replace(/\s/gu, ''), 'base64');
  if (blob.subarray(0, MAGIC.length).toString() !== MAGIC) return false;
  const next = reader(blob, MAGIC.length + VERSION_BYTES);
  const [signer, space, reserved, hash, signature] = [next(), next(), next(), next(), next()];
  const ofSignature = reader(signature, 0);
  const [kind, bytes] = [ofSignature(), ofSignature()];
  if (!signer.equals(keyBlob) || space.toString() !== namespace || !HASHES.has(hash.toString()) || kind.toString() !== ED25519) return false;
  const signed = Buffer.concat([Buffer.from(MAGIC), packed(space, reserved, hash, createHash(hash.toString()).update(message).digest())]);
  return verify(null, signed, createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' }), bytes);
};

/** Whether `armored` (a `.sig` file's text) is `key`'s signature of `message` for `namespace` — or, given several
 *  keys, the signature of any one of them: the release key or its backup. Anything that is not exactly that — no key,
 *  another key, another namespace, a changed byte, a blob cut short — is false. */
export const signedBy = (message: Buffer, armored: string, key: string | readonly string[] = RELEASE_KEYS, namespace: string = RELEASE_NAMESPACE): boolean =>
  (typeof key === 'string' ? [key] : key).some((one) => {
    const held = attempt(() => checked(message, armored, one, namespace));
    return held.ok && held.value;
  });
