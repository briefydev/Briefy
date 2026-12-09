import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseKey, signFile } from '../harness/release-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { BACKUP_KEY, RELEASE_KEY, RELEASE_KEYS, signedBy } from './release-sig.js';

/** A file signed by a fresh key, read back as the binary reads a release: its bytes and its `.sig`. */
const signed = async (text: string): Promise<{ readonly body: Buffer; readonly sig: string; readonly pub: string }> => {
  const key = await releaseKey();
  const file = join(await tempDir(), 'latest.json');
  writeFileSync(file, text);
  signFile(key, file);
  return { body: readFileSync(file), sig: readFileSync(`${file}.sig`, 'utf8'), pub: key.pub };
};

describe('a release is believed only when its key signed it (2026-10-13)', () => {
  it('reads what ssh-keygen -Y sign wrote, and nothing else', async () => {
    const s = await signed('{"version":"0.2.0"}\n');
    const other = await releaseKey();
    expect(signedBy(s.body, s.sig, s.pub)).toBe(true);
    expect(signedBy(Buffer.from('{"version":"9.9.9"}\n'), s.sig, s.pub)).toBe(false);
    expect(signedBy(s.body, s.sig, s.pub, 'another-use')).toBe(false);
    expect(signedBy(s.body, s.sig, other.pub)).toBe(false);
    expect(signedBy(s.body, s.sig, '')).toBe(false);
    expect(signedBy(s.body, s.sig.slice(0, 120), s.pub)).toBe(false);
    expect(signedBy(s.body, 'not a signature', s.pub)).toBe(false);
  });

  it('believes any one of several keys, the backup as the release key, and no key outside them', async () => {
    const s = await signed('{"version":"0.2.0"}\n');
    const [other, third] = [await releaseKey(), await releaseKey()];
    expect([signedBy(s.body, s.sig, [s.pub, other.pub]), signedBy(s.body, s.sig, [other.pub, s.pub])]).toEqual([true, true]);
    expect(signedBy(s.body, s.sig, [other.pub, third.pub])).toBe(false);
    expect(signedBy(Buffer.from('{"version":"9.9.9"}\n'), s.sig, [s.pub, other.pub])).toBe(false);
    expect(signedBy(s.body, s.sig, [s.pub, other.pub], 'another-use')).toBe(false);
    // A list of one is the one key of before, and a list of none is no key.
    expect([signedBy(s.body, s.sig, [s.pub]), signedBy(s.body, s.sig, [other.pub]), signedBy(s.body, s.sig, [])]).toEqual([true, false, false]);
  });

  it('the install script carries the binary\'s keys, so both trust one release', () => {
    const script = readFileSync(join(import.meta.dirname, '..', '..', 'scripts', 'install.sh'), 'utf8');
    expect(/^KEY='(.*)'$/mu.exec(script)?.[1]).toBe(RELEASE_KEY);
    expect(/^BACKUP_KEY='(.*)'$/mu.exec(script)?.[1]).toBe(BACKUP_KEY);
    // What the binary believes is those lines and no more: the release key, then the backup once there is one.
    expect(RELEASE_KEYS).toEqual([...script.matchAll(/^(?:BACKUP_)?KEY='(.+)'$/gmu)].map((m) => m[1]));
    expect(RELEASE_KEYS[0]).toBe(RELEASE_KEY);
  });
});
