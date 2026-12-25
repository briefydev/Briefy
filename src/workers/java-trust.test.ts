import { createHash, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { expect, it } from 'vitest';
import { javaProxy, javaTrust } from './java-trust.js';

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
