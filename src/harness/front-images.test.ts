import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { underHome } from '../core/repo.js';
import { tempDir as aDir } from '../workers/fixture.js';
import { drawnOf, type Drawn } from '../providers/picture.js';
import { pngOf } from '../evals/png-fixture.js';
import { decodePng } from '../ui/paint/png.js';
import { pictured } from './front-images.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('pictured (2026-09-24)', () => {
  it('takes a dropped screenshot whose name has spaces — every macOS one does — and names it where it stood', async () => {
    // A picture whose name holds spaces must reach the model: the vendor's `@` stops at a space.
    const dir = await aDir();
    const shot = join(dir, 'Screenshot 2026-09-24 at 1.20.00 AM.png');
    await writeFile(shot, PNG);
    const p = await pictured(`@${shot}  what is in this picture`, '/elsewhere');
    expect(p.text).toBe('[image: Screenshot 2026-09-24 at 1.20.00 AM.png]  what is in this picture');
    expect(p.images).toEqual([{ mediaType: 'image/png', data: PNG.toString('base64') }]);
  });

  it('takes the same screenshot quoted, as a drop now spells a path with spaces, and leaves a quoted file that is no picture', async () => {
    const dir = await aDir(), shot = join(dir, 'Screenshot 2026-09-24 at 1.20.00 AM.png'), notes = join(dir, 'my notes.txt');
    await writeFile(shot, PNG);
    await writeFile(notes, 'words');
    const p = await pictured(`@"${shot}" and @"${notes}"`, '/elsewhere');
    expect([p.text, p.images.length]).toEqual([`[image: Screenshot 2026-09-24 at 1.20.00 AM.png] and @"${notes}"`, 1]);
    const comma = await pictured(`look at @"${shot}", then fix it`, '/elsewhere');
    expect([comma.text, comma.images.length]).toEqual(['look at [image: Screenshot 2026-09-24 at 1.20.00 AM.png], then fix it', 1]);
  });

  it('reads a mention inside the repo by its short path, and two in one line', async () => {
    const dir = await aDir();
    await writeFile(join(dir, 'a.png'), PNG);
    await writeFile(join(dir, 'b.jpg'), Buffer.from('ffd8ffe0', 'hex'));
    const p = await pictured('compare @a.png with @b.jpg please', dir);
    expect(p.text).toBe('compare [image: a.png] with [image: b.jpg] please');
    expect(p.images.map((i) => i.mediaType)).toEqual(['image/png', 'image/jpeg']);
  });

  it('sends a WebP as it is, and a GIF or an iPhone photo as a PNG where macOS can make one', async () => {
    const dir = await aDir(), mac = process.platform === 'darwin', webp = Buffer.from('RIFF\u0004\0\0\0WEBPVP8 ', 'latin1');
    await writeFile(join(dir, 'a.webp'), webp);
    await writeFile(join(dir, 'b.gif'), Buffer.from('R0lGODlhAQABAIAAAP8AAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64'));
    if (mac) {
      await writeFile(join(dir, 'c.png'), pngOf(6, 4, () => [0, 128, 255]));
      await promisify(execFile)('sips', ['-s', 'format', 'heic', join(dir, 'c.png'), '--out', join(dir, 'c.heic')]);
    }
    const p = await pictured('@a.webp @b.gif @c.heic', dir);
    expect(p.images[0]).toEqual({ mediaType: 'image/webp', data: webp.toString('base64') });
    expect(p.images.slice(1).map((i) => [i.mediaType, decodePng(Buffer.from(i.data, 'base64')).ok])).toEqual(mac ? [['image/png', true], ['image/png', true]] : []);
    expect(p.text).toBe(mac ? '[image: a.webp] [image: b.gif] [image: c.heic]' : '[image: a.webp] @b.gif @c.heic');
  });

  // Track 1 step 6: a drop under home is mentioned from home (`ui/drop.ts`), and read back from there.
  it('reads a mention spelled from home', async () => {
    const dir = await aDir();
    const shot = join(dir, 'Screenshot at home.png');
    await writeFile(shot, PNG);
    expect((await pictured(`look @${underHome(shot, homedir())} now`, '/elsewhere')).text).toBe('look [image: Screenshot at home.png] now');
  });

  it('leaves everything else as typed: a task mention, a missing file, a file that is no picture, an address', async () => {
    const dir = await aDir();
    await writeFile(join(dir, 'notes.md'), '# hi');
    const line = 'see @5 and @notes.md and @gone.png, mail a@b.png';
    expect(await pictured(line, dir)).toEqual({ text: line, images: [] });
  });
});

describe('drawnOf', () => {
  const png = pngOf(6, 4, () => [0, 128, 255]);
  const drawn = async (images: Parameters<typeof drawnOf>[0]): Promise<(Drawn & { readonly i: number })[]> => {
    const out: (Drawn & { readonly i: number })[] = [];
    await drawnOf(images, (picture, i) => { out.push({ ...picture, i }); });
    return out;
  };

  it('hands a PNG over as it is with its size, says why one is not drawn, and outlives a reader that throws', async () => {
    const data = png.toString('base64');
    const bad = { mediaType: 'image/png', data: 'bm90IGEgcG5n' } as const;
    const why = process.platform === 'darwin' ? 'it could not be read as a picture' : 'this kind of PNG is not drawn';
    expect(await drawn([bad, { mediaType: 'image/png', data }])).toEqual([{ undrawn: why, i: 0 }, { png: data, width: 6, height: 4, i: 1 }]);
    await expect(drawnOf([bad], () => { throw new Error('the bus is closed'); })).resolves.toBeUndefined();
  });

  it.runIf(process.platform !== 'darwin')('says a JPEG is not drawn off macOS', async () => {
    expect(await drawn([{ mediaType: 'image/jpeg', data: '/9j/4AAQ' }])).toEqual([{ undrawn: 'a JPEG is drawn on macOS only', i: 0 }]);
  });

  it.runIf(process.platform === 'darwin')('makes a JPEG a PNG at its own size, and a heavy or huge picture small enough to send and decode', async () => {
    const dir = await aDir();
    const jpeg = async (name: string, bytes: Buffer): Promise<string> => {
      await writeFile(join(dir, `${name}.png`), bytes);
      await promisify(execFile)('sips', ['-s', 'format', 'jpeg', join(dir, `${name}.png`), '--out', join(dir, `${name}.jpg`)]);
      return (await readFile(join(dir, `${name}.jpg`))).toString('base64');
    };
    // Noise does not compress: the heaviest a picture of its size can be.
    let seed = 1;
    const noise = (): number => { seed = (seed * 48_271) % 2_147_483_647; return seed % 256; };
    const noisy = pngOf(1600, 1200, () => [noise(), noise(), noise()]);
    const wide = pngOf(2560, 1600, () => [0, 128, 255]);
    const made = await drawn([{ mediaType: 'image/jpeg', data: await jpeg('small', png) }, { mediaType: 'image/png', data: noisy.toString('base64') }, { mediaType: 'image/png', data: wide.toString('base64') }]);
    expect(made.map(({ width, height }) => [width, height])).toEqual([[6, 4], [850, 637], [2000, 1250]]);
    for (const one of made) {
      if (!('png' in one)) throw new Error(one.undrawn);
      const bytes = Buffer.from(one.png, 'base64');
      expect([bytes.length <= 3_000_000, decodePng(bytes).ok]).toEqual([true, true]);
    }
  });
});
