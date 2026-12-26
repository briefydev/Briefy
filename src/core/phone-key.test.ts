// What a phone and the daemon both compute: inputs, packed bytes and results written out, as every phone must arrive at
// the same.
import { describe, expect, it } from 'vitest';
import { answerBytes, codeOf, commitOf, keyIdOf, packed, signedWith } from './phone-key.js';

/** The P-256 key of RFC 6979 A.2.5, and its SHA-256 signature of the word `sample`. */
const POINT = Buffer.from('0460fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb67903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299', 'hex');
const SIG = Buffer.from('efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8', 'hex');
const KEY = POINT.toString('base64url');
/** 32 bytes of 0, and 32 of 1. */
const A = 'A'.repeat(43), B = `${'AQEB'.repeat(10)}AQE`;
const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe('the bytes a phone and the daemon share', () => {
  it('are each field’s length in bytes, a colon and the field', () => {
    expect(textOf(packed('é', '', '1:a'))).toBe('2:é0:3:1:a');
    expect(textOf(packed('ab', 'c'))).not.toBe(textOf(packed('a', 'bc')));
  });

  it('give the key id, the commitment and the six digits', async () => {
    expect(KEY).toBe('BGD-1LolWp0xyWHrdMY1bWjASbiSO2H6bOZpYi5g8p-2eQP-EAi4vJmkGunpVii8ZPLxsgwtfp9Rd6PClNRGIpk');
    expect(await keyIdOf(KEY)).toBe('sYuGzhOJ5G3oeqSlExzoPBFg-jPAh6sVuGNXTTHY_zw');
    expect(await commitOf(A)).toBe('7-fSF69PfWnn77JDaxVA0-YLNneGWSltJKrw4KGHcIk');
    expect(await codeOf({ daemonId: 'mac-1', key: KEY, a: A, b: B })).toBe('651252');
  });

  it('name the card, its number, a hash of its words, and the answer', async () => {
    const signed = textOf(await answerBytes({ daemonId: 'mac-1', keyId: 'k', repo: '/work/é', questionId: 'q1', kind: 'permission', n: A, text: 'Allow é?', said: ['one', 'allow'] }));
    expect(signed).toBe(`20:briefy/card-answer/15:mac-11:k8:/work/é2:q110:permission43:${A}43:QjH6n2p7j978okgxfDuGVUWY4HQtFChS0ZFbOkXJs-s3:one5:allow`);
    const several = textOf(await answerBytes({ daemonId: 'mac-1', keyId: 'k', repo: '', questionId: 'q1', kind: '', n: 'n', text: 'Allow é?', said: ['several', '2', 'lint', 'types: all'] }));
    expect(several).toBe('20:briefy/card-answer/15:mac-11:k0:2:q10:1:n43:QjH6n2p7j978okgxfDuGVUWY4HQtFChS0ZFbOkXJs-s7:several1:24:lint10:types: all');
  });
});

describe('a signature', () => {
  const sample = new TextEncoder().encode('sample');
  it('holds for its key and its bytes alone', async () => {
    const sig = SIG.toString('base64url');
    expect(await signedWith(KEY, sig, sample)).toBe(true);
    expect(await signedWith(KEY, sig, new TextEncoder().encode('simple'))).toBe(false);
    expect(await signedWith(KEY, SIG.subarray(1).toString('base64url'), sample)).toBe(false);
    expect(await signedWith(KEY, 'not base64url!', sample)).toBe(false);
  });

  it.each([['nothing', ''], ['a short key', KEY.slice(4)], ['a point off the curve', Buffer.concat([POINT.subarray(0, 64), Buffer.from([0])]).toString('base64url')], ['another spelling', `${KEY}=`]])('takes %s for no key', async (_what, key) => {
    expect(await keyIdOf(key)).toBeNull();
    expect(await signedWith(key, SIG.toString('base64url'), sample)).toBe(false);
  });
});
