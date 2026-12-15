import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { underHome } from '../core/repo.js';
import { tempDir as aDir } from '../workers/fixture.js';
import { pictured } from './front-images.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('pictured (2026-09-24)', () => {
  it('takes a dropped screenshot whose name has spaces — every macOS one does — and names it where it stood', async () => {
    // The owner's "Screenshot 2026-09-23 at 11.26.01 PM.png" never reached the model: the vendor's `@` stops at a space.
    const dir = await aDir();
    const shot = join(dir, 'Screenshot 2026-09-24 at 1.20.00 AM.png');
    await writeFile(shot, PNG);
    const p = await pictured(`@${shot}  what is in this picture`, '/elsewhere');
    expect(p.text).toBe('[image: Screenshot 2026-09-24 at 1.20.00 AM.png]  what is in this picture');
    expect(p.images).toEqual([{ mediaType: 'image/png', data: PNG.toString('base64') }]);
  });

  it('reads a mention inside the repo by its short path, and two in one line', async () => {
    const dir = await aDir();
    await writeFile(join(dir, 'a.png'), PNG);
    await writeFile(join(dir, 'b.jpg'), Buffer.from('ffd8ffe0', 'hex'));
    const p = await pictured('compare @a.png with @b.jpg please', dir);
    expect(p.text).toBe('compare [image: a.png] with [image: b.jpg] please');
    expect(p.images.map((i) => i.mediaType)).toEqual(['image/png', 'image/jpeg']);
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
