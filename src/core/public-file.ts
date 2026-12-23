// **A file named as a key is, that its own bytes prove is none.** `id_rsa.pub`, `public.pem` and a Keynote `deck.key`
// share their names with private keys, and a project's `.npmrc` with one that holds a login. Each is cleared only where the whole file reads as something public; one that
// cannot be read, is too large to read whole or holds anything else stays what its name says.
import { createPublicKey, X509Certificate } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { attempt, tryCatch } from './result.js';

/** The most a file is read to prove it: certificates and public keys are a few kilobytes each. */
const READ_MOST = 262_144;
/** A zip archive's first bytes, as a Keynote document has them (APPNOTE.TXT 4.3.7); no private key format starts so. */
const ZIP = Buffer.from('PK\u0003\u0004', 'latin1');

/** One whole PEM block (RFC 7468): its label at both ends, and its body. */
const BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----[^-]*-----END \1-----/gu;
/** The labels read as public, each with what must parse it. A public key parser takes a private key too, so the label is
 *  asked first. */
const PARSED: ReadonlyMap<string, (pem: string) => unknown> = new Map<string, (pem: string) => unknown>([
  ['PUBLIC KEY', createPublicKey],
  ['RSA PUBLIC KEY', createPublicKey],
  ['CERTIFICATE', (pem) => new X509Certificate(pem)],
]);
const publicPem = (text: string): boolean => {
  const blocks = [...text.matchAll(BLOCK)];
  return blocks.length > 0 && text.replace(BLOCK, '').trim() === '' && blocks.every(([pem, label]) => {
    const parse = PARSED.get(label ?? '');
    return parse !== undefined && attempt(() => parse(pem)).ok;
  });
};

const LENGTH_BYTES = 4;
/** An OpenSSH public key line: its type, then the key in base64, which opens with that same type (RFC 4253 6.6). */
const publicSshLine = (line: string): boolean => {
  const [type, body] = line.split(' ');
  if (type === undefined || type === '' || body === undefined) return false;
  const key = Buffer.from(body, 'base64');
  return key.length > LENGTH_BYTES + type.length && key.readUInt32BE(0) === type.length && key.toString('latin1', LENGTH_BYTES, LENGTH_BYTES + type.length) === type;
};
const publicSsh = (text: string): boolean => {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  return lines.length > 0 && lines.every(publicSshLine);
};

/** npm's and pnpm's settings that hold no credential, as their docs name them. A list of what is public, so a key it does
 *  not know, a scoped `//host/:_authToken` or a new kind of login, leaves the file a secret. */
const NPM_SETTINGS: ReadonlySet<string> = new Set([
  'access', 'audit', 'audit-level', 'bin-links', 'color', 'engine-strict', 'fetch-retries', 'fetch-timeout', 'foreground-scripts', 'fund', 'git-tag-version',
  'ignore-scripts', 'include', 'install-links', 'install-strategy', 'legacy-peer-deps', 'link', 'lockfile-version', 'loglevel', 'maxsockets', 'min-release-age', 'offline', 'omit',
  'package-lock', 'prefer-dedupe', 'prefer-offline', 'prefer-online', 'progress', 'provenance', 'save', 'save-exact', 'save-prefix', 'strict-peer-deps', 'strict-ssl', 'tag-version-prefix', 'update-notifier',
  'auto-install-peers', 'dedupe-peer-dependents', 'hoist', 'hoist-pattern', 'link-workspace-packages', 'node-linker', 'prefer-workspace-packages', 'public-hoist-pattern', 'resolution-mode',
  'save-workspace-protocol', 'shamefully-hoist', 'shared-workspace-lockfile', 'strict-peer-dependencies',
]);
/** A setting's plain value: no `$` for a variable, no `;` or `#` that starts a comment, no `:` of an address. */
const PLAIN = /^[\w.*!~^@/ -]*$/u;
/** A registry's bare address: a login, a query or a path can each carry a token. */
const bareRegistry = (value: string): boolean => {
  const url = attempt(() => new URL(value));
  return url.ok && ['https:', 'http:'].includes(url.value.protocol) && [url.value.origin, `${url.value.origin}/`].includes(value);
};
const publicSetting = (line: string): boolean => {
  const at = line.indexOf('=');
  if (at === -1) return false;
  const key = line.slice(0, at).trim().replace(/\[\]$/u, ''), value = line.slice(at + 1).trim();
  return /^(?:@[\w.-]+:)?registry$/u.test(key) ? bareRegistry(value) : NPM_SETTINGS.has(key) && PLAIN.test(value);
};
/** A comment may keep a login that was turned off, so one that assigns or names anything is read as a setting. */
const publicComment = (line: string): boolean => /^[#;]/u.test(line) && (!/[=:]/u.test(line) || publicSetting(line.replace(/^[#;\s]+/u, '')));
const publicNpmrc = (text: string): boolean => {
  const lines = text.split(/[\r\n]+/u).map((l) => l.trim()).filter((l) => l !== '');
  return lines.some(publicSetting) && lines.every((l) => publicSetting(l) || publicComment(l));
};

/** Whether the plain file at `path`, never through a link, is wholly public keys or certificates, is an `.npmrc` of
 *  settings alone, or is a document whose format shares its ending with a key's. */
export const provenPublic = async (path: string): Promise<boolean> => {
  const opened = await tryCatch(() => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  if (!opened.ok) return false;
  const file = opened.value;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return false;
    const bytes = Buffer.alloc(READ_MOST + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (path.endsWith('.key') && bytes.subarray(0, Math.min(bytesRead, ZIP.length)).equals(ZIP)) return true;
    if (bytesRead > READ_MOST) return false;
    const text = bytes.toString('latin1', 0, bytesRead);
    if (basename(path) === '.npmrc') return bytesRead === stat.size && publicNpmrc(text);
    return publicPem(text) || publicSsh(text);
  } finally {
    await file.close();
  }
};
