// What the chat's own line or edit made comes back measured on its answer (`made-here.ts`): facts, one line a file.
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toolCtx } from '../tools/fixture.js';
import { shell } from '../tools/shell.js';
import { defineTool, toolOk } from '../tools/types.js';
import { tempDir } from '../workers/fixture.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';
import type { Probe } from './kept-facts.js';
import { changedSince, editMeasured, listing, madeLines, madeThisTurn, measuring } from './made-here.js';
import { failedMade } from '../ui/fact.js';

const folder = async (): Promise<string> => realpathSync(await tempDir());
const has = (program: string): boolean => { try { execFileSync('/usr/bin/which', [program], { stdio: 'ignore' }); return true; } catch { return false; } };
const answer = (r: { readonly ok: boolean; readonly value?: unknown; readonly error?: unknown }): string => String(r.ok ? r.value : r.error);
const madeOf = (text: string): readonly string[] => text.split('\n').filter((l) => /^(?:made|changed) /u.test(l));

/** A tool whose run writes `files` into its folder and answers `done`. */
const writing = (files: Readonly<Record<string, string>>, config?: string) => measuring(defineTool({
  name: 'writes', description: 'writes files', schema: z.object({}), permission: 'read', cost: 'io',
  handler: (_input, ctx) => { for (const [name, text] of Object.entries(files)) writeFileSync(join(ctx.cwd, name), text); return Promise.resolve(toolOk('done')); },
}), config);

describe('what the chat’s own line made, measured on its answer', () => {
  it.skipIf(insideJail() || !has('ffmpeg') || !has('ffprobe'))('a shell line that writes a film answers one line with its length, picture, rate and sound', async () => {
    const dir = await folder();
    const loud = 'ffmpeg -v error -f lavfi -i testsrc=size=320x240:rate=30 -f lavfi -i sine -t 1 -shortest loud.mp4';
    const quiet = 'ffmpeg -v error -f lavfi -i testsrc=size=320x240:rate=30 -t 1 quiet.mp4';
    const withSound = answer(await shell.invoke({ command: loud }, { ...toolCtx(dir), turnLine: loud }));
    expect(madeOf(withSound)).toHaveLength(1);
    expect(madeOf(withSound)[0]).toMatch(/^made loud\.mp4 · 1\.0\d? s · 320×240 · 30 fps · sound: yes$/u);
    const silent = answer(await shell.invoke({ command: quiet }, { ...toolCtx(dir), turnLine: quiet }));
    expect(madeOf(silent)).toEqual(['made quiet.mp4 · 1.0 s · 320×240 · 30 fps · sound: none']);
  }, 30_000);

  onHost('a shell line that changes nothing answers as it always did', async () => {
    expect(await shell.invoke({ command: 'true' }, { ...toolCtx(await folder()), turnLine: 'true' })).toEqual({ ok: true, value: 'exit 0, no output' });
  });

  it('a table answers its rows and columns, a text its words, a file of no measured kind nothing', async () => {
    const dir = await folder();
    const ran = await writing({ 'sales.csv': 'month,"total, net",units\njan,1,2\nfeb,3,4\n', 'notes.md': 'three short words\n', 'app.ts': 'x' }).invoke({}, toolCtx(dir));
    expect(answer(ran).split('\n')).toEqual(['done', 'made notes.md · 3 words', 'made sales.csv · 3 rows · 3 columns']);
  });

  it('a file changed is said changed, and a turn nobody typed is not measured', async () => {
    const dir = await folder();
    writeFileSync(join(dir, 'notes.md'), 'one');
    expect(answer(await writing({ 'notes.md': 'one two' }).invoke({}, toolCtx(dir))).split('\n')).toEqual(['done', 'changed notes.md · 2 words']);
    expect(answer(await writing({ 'later.md': 'one two' }).invoke({}, { ...toolCtx(dir), turnKind: 'event' }))).toBe('done');
  });

  it('a PDF answers its pages, read by pdfinfo', async () => {
    const dir = await folder();
    const probe: Probe = (program) => Promise.resolve(program === 'pdfinfo' ? { ok: true, out: 'Title: x\nPages:          3\n', said: '' } : { ok: false, out: '', said: '' });
    expect(await madeLines(dir, [{ path: join(dir, 'Exports', 'deck.pdf'), made: true }], { probe })).toEqual(['made Exports/deck.pdf · 3 pages']);
    // Kept for the turn's receipt (`turn-checked.ts`), taken once.
    await madeLines(dir, [{ path: join(dir, 'deck.pdf'), made: true }], { probe, turnId: 'r1' });
    expect(madeThisTurn(dir, 'r1')).toEqual([{ verb: 'made', path: 'deck.pdf', facts: '3 pages' }]);
    expect(madeThisTurn(dir, 'r1')).toEqual([]);
  });

  it('a measure past the bound says "not measured", and the answer does not wait on it', async () => {
    const dir = await folder();
    const never: Probe = () => new Promise(() => undefined);
    expect(await madeLines(dir, [{ path: join(dir, 'reel.mp4'), made: true }], { probe: never, ms: 50 })).toEqual(['made reel.mp4 · not measured']);
  });

  it('lists only the kinds it measures, and the chat’s own edit is measured only on a typed turn', async () => {
    const dir = await folder();
    writeFileSync(join(dir, 'a.txt'), 'four words are here');
    writeFileSync(join(dir, 'b.ts'), 'x');
    expect([...(await listing(dir))?.keys() ?? []]).toEqual([join(dir, 'a.txt')]);
    expect(await editMeasured({ cwd: dir, turnKind: 'chat' }, { path: join(dir, 'a.txt'), made: true })).toBe('made a.txt · 4 words');
    expect(await editMeasured({ cwd: dir, turnKind: 'event' }, { path: join(dir, 'a.txt'), made: true })).toBeNull();
    expect(await editMeasured({ cwd: dir, turnKind: 'chat' }, { path: join(dir, 'b.ts'), made: true })).toBeNull();
  });

  // The person's switch (`/settings files off`, `core/config.ts featureOff`), read off the config at each line and edit.
  it('measures nothing while made files are off — the line answers as it ran — and measures again once on', async () => {
    const dir = await folder();
    const config = join(await tempDir(), 'config.json');
    writeFileSync(config, JSON.stringify({ off: ['files'] }));
    expect(answer(await writing({ 'notes.md': 'three short words\n' }, config).invoke({}, { ...toolCtx(dir), turnId: 'off-turn' }))).toBe('done');
    expect(await editMeasured({ cwd: dir, turnKind: 'chat', turnId: 'off-turn' }, { path: join(dir, 'notes.md'), made: true }, config)).toBeNull();
    expect(madeThisTurn(dir, 'off-turn')).toEqual([]);
    writeFileSync(config, JSON.stringify({ off: [] }));
    expect(answer(await writing({ 'later.md': 'two words' }, config).invoke({}, toolCtx(dir))).split('\n')).toEqual(['done', 'made later.md · 2 words']);
    expect(await editMeasured({ cwd: dir, turnKind: 'chat' }, { path: join(dir, 'notes.md'), made: true }, config)).toBe('made notes.md · 3 words');
  });

  // The third 17-job matrix (2026-11-30): a moved JPEG read "made … · 0×0", ten resized pictures came back as eight lines
  // and "2 more", and a deck made by a line whose check then failed showed only the failure on its row.
  it('says a moved file moved, and a picture of no pixels is none', async () => {
    const dir = await folder();
    writeFileSync(join(dir, 'IMG_4471.jpg'), 'no jpeg data');
    const before = await listing(dir);
    mkdirSync(join(dir, 'Images'));
    renameSync(join(dir, 'IMG_4471.jpg'), join(dir, 'Images', 'IMG_4471.jpg'));
    const after = await listing(dir);
    if (before === null || after === null) throw new Error('not listed');
    const empty: Probe = () => Promise.resolve({ ok: true, out: JSON.stringify({ streams: [{ codec_type: 'video', width: 0, height: 0 }], format: {} }), said: '' });
    expect(await madeLines(dir, changedSince(before, after), { probe: empty })).toEqual(['moved Images/IMG_4471.jpg · from the folder']);
    expect(await madeLines(dir, [{ path: join(dir, 'IMG_4471.jpg'), made: true }], { probe: empty })).toEqual(['made IMG_4471.jpg · does not read as a picture']);
  });

  it('names every one of ten resized pictures, on one line for their folder', async () => {
    const dir = await folder();
    const sized: Probe = () => Promise.resolve({ ok: true, out: JSON.stringify({ streams: [{ codec_type: 'video', width: 1080, height: 720 }], format: {} }), said: '' });
    const names = Array.from({ length: 10 }, (_, i) => `photo_${String(i + 1).padStart(2, '0')}.jpg`);
    const lines = await madeLines(dir, names.map((n) => ({ path: join(dir, 'images', n), made: false })), { probe: sized });
    expect(lines).toEqual([`changed 10 files in images · ${names.map((n) => `${n} 1080×720`).join(', ')}`]);
  });

  it('counts a deck’s slides, and a failed line’s row still says what it made', async () => {
    const dir = await folder();
    const slides: Probe = (program) => Promise.resolve(program === 'unzip' ? { ok: true, out: [1, 2, 3, 4, 5].map((n) => `ppt/slides/slide${String(n)}.xml`).join('\n'), said: '' } : { ok: false, out: '', said: '' });
    const lines = await madeLines(dir, [{ path: join(dir, 'lumen-launch.pptx'), made: true }], { probe: slides });
    expect(lines).toEqual(['made lumen-launch.pptx · 5 slides']);
    expect(failedMade({ error: `ModuleNotFoundError: No module named 'defusedxml'\n\nexit 1\n${lines.join('\n')}` })).toEqual(lines);
  });
});

