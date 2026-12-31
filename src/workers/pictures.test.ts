import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshStore } from '../harness/fixture.js';
import type { Origin } from '../memory/work-origin.js';
import { paths } from '../core/paths.js';
import { gitIn, headSha, tempDir, tempRepo } from './fixture.js';
import { picturesFor } from './pictures.js';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR_BYTES = 13;
/** A still PNG of this size: its signature, its header chunk and the start of its image data, which is all that is read. */
const png = (width: number, height: number, mark = 0): Buffer => {
  const header = Buffer.alloc(IHDR_BYTES);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const length = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  return Buffer.concat([Buffer.from(PNG_SIGNATURE), length(IHDR_BYTES), Buffer.from('IHDR'), header, Buffer.alloc(4), length(1), Buffer.from('IDAT'), Buffer.from([mark]), Buffer.alloc(4)]);
};

const drops = (): string => { const at = join(paths.home, 'drops'); mkdirSync(at, { recursive: true }); return at; };
const dropped = (bytes: Buffer, name = `${randomUUID()}.png`): string => { const at = join(drops(), name); writeFileSync(at, bytes); return at; };

const TYPED: Origin = { kind: 'typed', ref: 'turn-1' };
/** A task filed from a line, as `task.created` keeps it: `by` where the line's own door said who sent it. */
const filed = (text: string, by?: 'typed' | 'phone') => {
  const store = freshStore();
  const id = store.addTaskFrom(TYPED, text, 'implement');
  if (!id.ok) throw id.error;
  const line = { id: 'turn-1', text, ...(by === undefined ? {} : { by }) };
  const kept = store.appendEvent({ type: 'task.created', taskId: id.value, brief: text, origin: TYPED, line, compiled: null, seq: 1, at: Date.now() });
  if (!kept.ok) throw kept.error;
  return { store, id: id.value };
};
const read = async (text: string, by?: 'typed' | 'phone') => { const { store, id } = filed(text, by); return picturesFor(store, id)(); };

describe('the pictures a worker is shown', () => {
  it.each(['typed', 'phone'] as const)('reads a drop a %s line mentions as the picture it is', async (by) => {
    const bytes = png(640, 480), at = dropped(bytes);
    const got = await read(`the header is wrong, see @${at}`, by);
    expect(got).toEqual({ pictures: [{ shown: at, kind: 'image/png', data: bytes.toString('base64') }], asFiles: [] });
  });

  it('shows nothing for a line no door said was the person’s own, whatever it names', async () => {
    const at = dropped(png(640, 480));
    expect(await read(`see @${at}`)).toEqual({ pictures: [], asFiles: [] });
  });

  it('leaves a picture outside Briefy’s drops a path in the text', async () => {
    const at = join(await tempDir(), 'shot.png');
    writeFileSync(at, png(640, 480));
    expect(await read(`see @${at}`, 'typed')).toEqual({ pictures: [], asFiles: [] });
  });

  it.each([
    ['a broken header', (): Buffer => Buffer.from('not a picture'), 'not a still PNG, JPEG or WebP'],
    ['a side past 8000 pixels', (): Buffer => png(8001, 10), 'over 8000 pixels on a side'],
    ['more than 4.5 MB', (): Buffer => Buffer.concat([png(10, 10), Buffer.alloc(4_500_001)]), 'over 4.5 MB'],
  ])('says why a picture with %s goes as a file only', async (_, bytes, why) => {
    const at = dropped(bytes());
    expect(await read(`see @${at}`, 'typed')).toEqual({ pictures: [], asFiles: [{ shown: at, why }] });
  });

  it('follows no link in the drops', async () => {
    const real = join(await tempDir(), 'real.png');
    writeFileSync(real, png(10, 10));
    const at = join(drops(), `${randomUUID()}.png`);
    symlinkSync(real, at);
    expect(await read(`see @${at}`, 'typed')).toEqual({ pictures: [], asFiles: [{ shown: at, why: 'its file could not be read' }] });
  });

  it('shows four pictures of a line and says the fifth goes as a file', async () => {
    const at = [1, 2, 3, 4, 5].map((n) => dropped(png(10, 10, n)));
    const got = await read(at.map((path) => `@${path}`).join(' '), 'typed');
    expect([got.pictures.map((p) => p.shown), got.asFiles]).toEqual([at.slice(0, 4), [{ shown: at[4], why: 'more than 4 pictures in one message' }]]);
  });

  it('reads a made project’s copy as its commit holds it, not as the checkout holds it since', async () => {
    const folder = await tempRepo(), kept = png(320, 200, 1);
    writeFileSync(join(folder, 'shot.png'), kept);
    gitIn(folder, ['add', 'shot.png']);
    gitIn(folder, ['commit', '-q', '-m', 'copied']);
    const commit = headSha(folder);
    writeFileSync(join(folder, 'shot.png'), png(320, 200, 2));
    const { store, id } = filed('make the page look like shot.png', 'typed');
    store.appendEvent({ type: 'files.copied', folder, commit, files: [{ source: '/Users/someone/shot.png', at: 'shot.png', bytes: kept.length }], line: { id: 'turn-1', text: 'make the page look like shot.png', by: 'typed' }, seq: 2, at: Date.now() });
    expect(await picturesFor(store, id)()).toEqual({ pictures: [{ shown: 'shot.png', kind: 'image/png', data: kept.toString('base64') }], asFiles: [] });
  });
});
