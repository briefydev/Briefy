// E99's emulator is the one this machine has, never a name written into the repo: `BRIEFY_E99_AVD` when it is
// set, else the first AVD `emulator -list-avds` prints.
import { describe, expect, it } from 'vitest';
import { avdOf } from './build.js';

describe('avdOf', () => {
  it('takes the named AVD, else the first one listed, past the INFO lines newer emulators print first', () => {
    expect(avdOf('Pixel_9_API_36', 'Other_AVD\n')).toBe('Pixel_9_API_36');
    expect(avdOf(undefined, 'INFO    | Storing crashdata in: /tmp/x, detection is enabled\nPixel_9_API_36\nsecond.avd\n')).toBe('Pixel_9_API_36');
    expect(avdOf('', 'Pixel_9_API_36\n')).toBe('Pixel_9_API_36');
    expect(avdOf(undefined, '')).toBeNull();
  });
});
