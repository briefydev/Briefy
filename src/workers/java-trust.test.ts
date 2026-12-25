import { spawnSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { expect, it } from 'vitest';
import { javaProxy, javaTrust, mavenSettings } from './java-trust.js';
import { onHost } from './jail-fixture.js';

it('writes every certificate into a key store as Java reads one: the header, each entry, and the digest', () => {
  const pems = rootCertificates.slice(0, 3), store = javaTrust(pems);
  let at = 0;
  const take = (n: number): Buffer => { at += n; return store.subarray(at - n, at); };
  const text = (): string => take(take(2).readUInt16BE()).toString();
  expect([take(4).toString('hex'), take(4).readUInt32BE(), take(4).readUInt32BE()]).toEqual(['feedfeed', 2, 3]);
  const read = pems.map(() => {
    const kind = take(4).readUInt32BE(), alias = text();
    take(8);
    return { kind, alias, type: text(), cert: new X509Certificate(take(take(4).readUInt32BE())).fingerprint256 };
  });
  expect(read).toEqual(pems.map((pem, i) => ({ kind: 2, alias: `briefy-${String(i)}`, type: 'X.509', cert: new X509Certificate(pem).fingerprint256 })));
  const password = Buffer.from('\0c\0h\0a\0n\0g\0e\0i\0t');
  expect(store.subarray(at).toString('hex')).toBe(createHash('sha1').update(password).update('Mighty Aphrodite').update(store.subarray(0, at)).digest('hex'));
});

it('tells Maven to follow the proxy by the name each version of its resolver reads', () => {
  const told = javaProxy({ host: '127.0.0.1', port: 47124, user: 'w-1', password: 'p' }).split(' ');
  expect(told).toEqual(expect.arrayContaining(['-Daether.connector.http.useSystemProperties=true', '-Daether.transport.apache.useSystemProperties=true']));
});

onHost('writes Maven’s settings with the login of the proxy’s address, as XML reads it back, for the user alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-maven-')), password = 'a&b<c>d';
  const written = (name: string, env: Readonly<Record<string, string>>): string => {
    const file = join(dir, name);
    expect(spawnSync(process.execPath, ['-e', mavenSettings(47124, file)], { env: { PATH: process.env['PATH'] ?? '', ...env } }).status).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    return readFileSync(file, 'utf8');
  };
  const each = (text: string, tag: string): readonly string[] => [...text.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'gu'))].map(([, said = '']) => said.replace(/&#(\d+);/gu, (_, code: string) => String.fromCharCode(Number(code))));
  try {
    const told = written('told.xml', { HTTPS_PROXY: `http://w-1:${encodeURIComponent(password)}@127.0.0.1:47124` });
    expect(['protocol', 'port', 'username', 'password'].map((tag) => each(told, tag))).toEqual([['https', 'http'], ['47124', '47124'], ['w-1', 'w-1'], [password, password]]);
    // No login of another proxy's: only the one at this port is the sandbox's own.
    for (const env of [{}, { HTTPS_PROXY: 'http://someone:theirs@127.0.0.1:8080' }]) {
      const bare = written('bare.xml', env);
      expect([each(bare, 'port'), each(bare, 'username'), each(bare, 'password')]).toEqual([['47124', '47124'], [], []]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
