// Files that share a private key's name and hold none: cleared by their bytes, and everything else kept as named.
import { describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { provenPublic } from './public-file.js';
import { secretFiles } from './secrets.js';
import { tempDir } from '../workers/fixture.js';

const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBYzCCAQqgAwIBAgIUfWfDKvhT56Y3bnUOUoOTwd8nd6QwCgYIKoZIzj0EAwIw
FzEVMBMGA1UEAwwMZXhhbXBsZS50ZXN0MCAXDTI2MTIyMzAzMzQ0OFoYDzIxMjYx
MTI5MDMzNDQ4WjAXMRUwEwYDVQQDDAxleGFtcGxlLnRlc3QwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAARFmHY/KhMq/sgeacogasxJuP1uNLVh+OVnVPT2dvBWNfB0
/VdUMoB5YEEJyOLPBLd6AEF4/D9d8gh397h+xPZOozIwMDAdBgNVHQ4EFgQU0EZd
84NC+k4YloVnaDahICYqonwwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNH
ADBEAiA4u2WgABI0WOr0s5iBnPvgHPvlMFJ4HEtn8izNkK43pwIgYUCkGnwIvNqJ
Gm9TwD0NfJNl7mc6kmaBHkSDwVJJzaI=
-----END CERTIFICATE-----
`;
const pair = generateKeyPairSync('ed25519');
const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
/** An OpenSSH public key line as `ssh-keygen` writes one: each field in the blob behind its length. */
const sshLine = (type: string, inBlob = type): string => {
  const field = (b: Buffer): Buffer => { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]); };
  const raw = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x ?? '', 'base64url');
  return `${type} ${Buffer.concat([field(Buffer.from(inBlob)), field(raw)]).toString('base64')} me@host\n`;
};
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(300_000, 7)]);

const PUBLIC: Readonly<Record<string, string | Buffer>> = {
  'id_ed25519.pub': sshLine('ssh-ed25519'), 'public.pem': publicPem, 'server.pem': CERTIFICATE, 'chain.pem': `${CERTIFICATE}\n${CERTIFICATE}${publicPem}`, 'deck.key': ZIP,
};
const KEPT: Readonly<Record<string, string | Buffer>> = {
  'private.pem': privatePem, 'both.pem': `${CERTIFICATE}${privatePem}`,
  // A private key under a public label, and one with words beside it.
  'relabelled.pem': privatePem.replaceAll('PRIVATE', 'PUBLIC').replace(/\n[^-]/u, '\nA'), 'noted.pem': `the password is hunter2\n${publicPem}`,
  'cut.pem': publicPem.slice(0, -10), 'request.pem': CERTIFICATE.replaceAll('CERTIFICATE', 'CERTIFICATE REQUEST'),
  'id_rsa.pub': sshLine('ssh-rsa', 'ssh-ed25519'), 'id_dsa.pub': `${sshLine('ssh-ed25519')}not a key\n`,
  // A key in DER, which no text tells, and an archive under a name that is no document's.
  'der.key': pair.privateKey.export({ type: 'pkcs8', format: 'der' }), 'store.p12': ZIP, '.env': ZIP, 'empty.key': '', 'long.pem': publicPem.repeat(3000),
};

const SETTINGS = '# exact versions only\nsave-exact=true\nengine-strict = true\nregistry=https://registry.npmjs.org/\n@acme:registry=https://npm.acme.test\npublic-hoist-pattern[]=*eslint*\n';
const LOGINS: readonly string[] = [
  '//registry.npmjs.org/:_authToken=abc', '_auth=abc', '_password=abc', 'username=me', '//host.test/:certfile=/k.pem', 'key=abc', '//registry.npmjs.org/:_newAuth=abc',
  '//registry.npmjs.org/:_authToken=${NPM_TOKEN}', 'save-prefix=${PREFIX}', 'registry=https://me:pass@host.test/', 'registry=https://host.test/token/', 'registry=https://host.test/?t=abc',
  '# //registry.npmjs.org/:_authToken=abc', '; password: abc', 'save-exact=true ; _auth=abc', 'https-proxy=http://me:pass@proxy.test', '[section]', 'something-new=1',
];

describe('an .npmrc', () => {
  const cleared = async (body: string): Promise<boolean> => {
    const path = join(await tempDir(), '.npmrc');
    await writeFile(path, body);
    return provenPublic(path);
  };
  it('is public where every line is a known setting, and a secret with any other line in it', async () => {
    expect(await cleared(SETTINGS)).toBe(true);
    expect(await cleared(SETTINGS.replaceAll('\n', '\r\n'))).toBe(true);
    for (const line of LOGINS) expect(await cleared(`${SETTINGS}${line}\n`), line).toBe(false);
  });
  it('stays a secret where it is empty, too large to read whole, or reached through a link', async () => {
    expect([await cleared(''), await cleared('save-exact=true\n'.repeat(20_000))]).toEqual([false, false]);
    const dir = await tempDir();
    await writeFile(join(dir, 'settings'), SETTINGS);
    await symlink(join(dir, 'settings'), join(dir, '.npmrc'));
    expect(await provenPublic(join(dir, '.npmrc'))).toBe(false);
  });
});

describe('a file named as a key is', () => {
  it('is cleared only where its whole content is public', async () => {
    const dir = await tempDir(), all = { ...PUBLIC, ...KEPT };
    await Promise.all(Object.entries(all).map(([name, body]) => writeFile(join(dir, name), body)));
    await symlink(join(dir, 'public.pem'), join(dir, 'link.pem'));
    const cleared = await Promise.all([...Object.keys(all), 'link.pem', 'gone.pem'].map(async (name) => ((await provenPublic(join(dir, name))) ? [name] : [])));
    expect(cleared.flat()).toEqual(Object.keys(PUBLIC));
  });

  it('commits unasked once cleared, unless it holds a value Briefy follows', async () => {
    const dir = await tempDir(), known = 'kept-out-value-0123456789';
    const files = { ...PUBLIC, 'private.pem': privatePem, 'id_rsa.pub': sshLine('ssh-ed25519').replace('me@host', known) };
    await Promise.all(Object.entries(files).map(([name, body]) => writeFile(join(dir, name), body)));
    const { secret } = await secretFiles(dir, Object.keys(files), { known: [known], held: [] });
    expect(secret.map((f) => `${f.path}: ${f.why}`)).toEqual(['private.pem: named as secrets are', 'id_rsa.pub: holds a value of your environment no worker is given']);
  });
});
