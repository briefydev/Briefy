// The owner, 2026-11-30: a safety net is set up with no card only on a disk inside this machine, read from `mount`.
import { describe, expect, it } from 'vitest';
import { kindOf, mountsOf } from './local-disk.js';

const MAC = [
  '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
  '//me@nas/Studio on /Volumes/Studio (smbfs, nodev, nosuid, mounted by me)',
  '/dev/disk4s1 on /Volumes/STICK (msdos, local, nodev, nosuid, noowners)',
].join('\n');

describe('the disk a folder lives on', () => {
  it('reads macOS and Linux mounts, and says local, network or ask', () => {
    const mounts = [...mountsOf(MAC), ...mountsOf('/dev/sda1 on /home type ext4 (rw,relatime)')];
    expect(mounts.map((m) => [m.point, kindOf(m)])).toEqual([['/', 'local'], ['/Volumes/Studio', 'network'], ['/Volumes/STICK', 'ask'], ['/home', 'local']]);
    // A mount nobody could read is not local: the card stays.
    expect([kindOf(undefined), mountsOf('nonsense')]).toEqual(['ask', []]);
  });
});
