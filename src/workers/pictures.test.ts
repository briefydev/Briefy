import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshStore } from '../harness/fixture.js';
import { lineOn, type Origin } from '../memory/work-origin.js';
import { unnamedPictures } from '../memory/task-pictures.js';
import { paths } from '../core/paths.js';
import { gitIn, headSha, tempDir, tempRepo } from './fixture.js';
import { stillPng as png } from './picture-fixture.js';
import { picturesFor } from './pictures.js';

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

  it('reads a mention the way the drop wrote it: a space in its name, the same path twice once, and a comma behind it no mention', async () => {
    const bytes = png(10, 10, 7), at = dropped(bytes, `Screen Shot ${randomUUID()}.png`);
    expect((await read(`see @${at} and again @${at}`, 'typed')).pictures.map((p) => p.shown)).toEqual([at]);
    expect(await read(`see @${at}, please`, 'typed')).toEqual({ pictures: [], asFiles: [] });
  });

  it('counts only pictures against the four, and says nothing of the files that are no picture', async () => {
    const folder = await tempRepo(), names = ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.txt', 'shot.png'], picture = png(32, 32, 3);
    for (const name of names) writeFileSync(join(folder, name), name === 'shot.png' ? picture : `%PDF-1.7 ${name}`);
    gitIn(folder, ['add', '-A']);
    gitIn(folder, ['commit', '-q', '-m', 'copied']);
    const { store, id } = filed('the brief and its papers', 'typed');
    store.appendEvent({ type: 'files.copied', folder, commit: headSha(folder), files: names.map((at) => ({ source: `/Users/someone/${at}`, at, bytes: 1 })), line: { id: 'turn-1', text: 'the brief and its papers', by: 'typed' }, seq: 2, at: Date.now() });
    expect(await picturesFor(store, id)()).toEqual({ pictures: [{ shown: 'shot.png', kind: 'image/png', data: picture.toString('base64') }], asFiles: [] });
  });

  it('shows a goal’s part only the goal’s pictures its brief names, and says the one no part names', async () => {
    const store = freshStore(), a = dropped(png(20, 20, 1)), b = dropped(png(20, 20, 2));
    const goal = store.addGoalFrom(lineOn(TYPED, { id: 'turn-1', text: `build it like @${a} and @${b}`, by: 'typed' }), 'build it');
    if (!goal.ok) throw goal.error;
    const briefs = [`make the header as in ${a}`, 'write the tests'];
    const parts = briefs.map((brief) => { const id = store.addTaskFrom({ kind: 'goal', ref: goal.value }, brief, 'implement'); if (!id.ok) throw id.error; store.updateTask(id.value, { goalId: goal.value }); return id.value; });
    const shown = await Promise.all(parts.map(async (id) => (await picturesFor(store, id)()).pictures.map((p) => p.shown)));
    expect([shown, await unnamedPictures(store, goal.value, briefs)]).toEqual([[[a], []], [b]]);
  });

  it('shows a review the pictures of the task it reviews', async () => {
    const at = dropped(png(20, 20)), { store, id } = filed(`the header, see @${at}`, 'typed');
    const review = store.addTaskFrom(TYPED, 'review the header', 'review');
    if (!review.ok) throw review.error;
    store.updateTask(review.value, { reviewOf: id });
    expect((await picturesFor(store, review.value)()).pictures.map((p) => p.shown)).toEqual([at]);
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
