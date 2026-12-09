import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { comparePixels, odiffOn } from './pixels.js';

/** An `odiff` by script: answers as the real one does — the code and the share — by what the pictures hold. */
const fakeOdiff = async (): Promise<string> => {
  const dir = join(await tempDir(), 'bin');
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'odiff');
  writeFileSync(bin, '#!/bin/sh\na=$(cat "$1"); b=$(cat "$2")\nif [ "$a" = "$b" ]; then exit 0; fi\nif [ "$a" = "layout" ]; then exit 21; fi\ncp "$1" "$3"; echo "Different pixels: 1234 (3.5%)"; exit 22\n');
  chmodSync(bin, 0o755);
  return dir;
};
const picture = (text: string): string => `data:image/jpeg;base64,${Buffer.from(text).toString('base64')}`;

describe('pixels compared (T7)', () => {
  it('finds odiff on the PATH, or nowhere', async () => {
    const dir = await fakeOdiff();
    expect(odiffOn({ PATH: `/nowhere:${dir}` })).toBe(join(dir, 'odiff'));
    expect(odiffOn({ PATH: '/nowhere' })).toBeNull();
    expect(odiffOn({})).toBeNull();
  });

  it('reads the share off odiff\'s answer, zero for the same picture, and says when the pictures cannot be compared', async () => {
    const bin = join(await fakeOdiff(), 'odiff');
    const same = await comparePixels({ bin, name: 't', step: 0, before: picture('one'), after: picture('one') });
    expect(same.percent).toBe(0);
    expect('file' in same && same.file).toMatch(/shots\/replay\/t\/0\/diff\.png$/u);
    const differ = await comparePixels({ bin, name: 't', step: 1, before: picture('one'), after: picture('two') });
    expect(differ.percent).toBe(3.5);
    expect('file' in differ && differ.file).toMatch(/shots\/replay\/t\/1\/diff\.png$/u);
    expect('file' in differ && existsSync(differ.file)).toBe(true);
    expect('file' in differ && readFileSync(join(differ.file, '..', 'before.jpg'), 'utf8')).toBe('one');
    expect(await comparePixels({ bin, name: 't', step: 2, before: picture('layout'), after: picture('two') })).toEqual({ percent: null, why: 'the pictures are not the same size' });
    expect(await comparePixels({ bin: '/nowhere/odiff', name: 't', step: 3, before: picture('a'), after: picture('b') })).toEqual({ percent: null, why: 'odiff exited -1' });
  });
});
