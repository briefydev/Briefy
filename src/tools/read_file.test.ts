import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { underHome } from '../core/repo.js';
import { ok } from '../core/result.js';
import { PDF_BYTES } from '../providers/pdf.js';
import { picturesFull, picturesOpened, showing } from '../providers/picture.js';
import { readFileTool } from './read_file.js';
import { toolCtx as ctx } from './fixture.js';

/** What a read said, as text: the tool's answer is typed `unknown` at this door. */
const textOf = (r: Awaited<ReturnType<typeof readFileTool.invoke>>): string => (r.ok && typeof r.value === 'object' && r.value !== null && 'text' in r.value && typeof r.value.text === 'string' ? r.value.text : '');

describe('read_file', () => {
  // Track 1 step 6: a dropped file is mentioned from home (`ui/drop.ts`) — home's own, never a folder named `~` here.
  it('reads a file named from home', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'briefy-dropped-'));
    await writeFile(join(outside, 'notes.txt'), 'kept\n');
    const r = await readFileTool.invoke({ path: underHome(join(outside, 'notes.txt'), homedir()) }, ctx(await mkdtemp(join(tmpdir(), 'briefy-repo-'))));
    expect(textOf(r)).toBe('1: kept');
  });

  it('reads a file inside the repo, unchanged', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'briefy-repo-'));
    await writeFile(join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    const r = await readFileTool.invoke({ path: 'a.txt' }, ctx(repo));
    expect(r.ok && typeof r.value === 'object' && r.value !== null && 'text' in r.value ? r.value.text : null).toBe('1: one\n2: two\n3: three');
    expect(r.ok ? r.value : null).toMatchObject({ lines: 3, from: 1, to: 3 });
    expect(r.ok ? r.value : null).not.toHaveProperty('next');
  });

  // Task row 95: a read was cut at 6,000 characters with its middle dropped, and the facts the chat was asked about
  // sat in the drop. Now whole lines, as many as the vendor's own read tool gives, and where to go on.
  it('reads up to 2,000 whole lines, its middle never dropped, and says where to read on', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'briefy-repo-'));
    await writeFile(join(repo, 'notes.md'), Array.from({ length: 2500 }, (_, i) => `line ${String(i + 1)}`).join('\n'));
    const first = await readFileTool.invoke({ path: 'notes.md' }, ctx(repo));
    expect(first.ok ? first.value : null).toMatchObject({ lines: 2500, from: 1, to: 2000, next: 2001 });
    expect(textOf(first)).toContain('\n1000: line 1000\n');
    const rest = await readFileTool.invoke({ path: 'notes.md', from_line: 2001 }, ctx(repo));
    expect(rest.ok ? rest.value : null).toMatchObject({ from: 2001, to: 2500 });
    expect(textOf(rest).split('\n').at(-1)).toBe('2500: line 2500');
  });

  it('stops on a whole line past its characters, and reads a line too long to fit alone in parts, none out of reach', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'briefy-repo-'));
    await writeFile(join(repo, 'wide.txt'), Array.from({ length: 30 }, () => 'x'.repeat(2000)).join('\n'));
    const wide = await readFileTool.invoke({ path: 'wide.txt' }, ctx(repo));
    expect(wide.ok ? wide.value : null).toMatchObject({ lines: 30, to: 19, next: 20 });
    await writeFile(join(repo, 'min.js'), `${'y'.repeat(50_000)}\nend`);
    const min = await readFileTool.invoke({ path: 'min.js' }, ctx(repo));
    expect(min.ok ? min.value : null).toMatchObject({ to: 1, next: 1, nextChar: 39_997 });
    const rest = await readFileTool.invoke({ path: 'min.js', from_line: 1, from_char: 39_997 }, ctx(repo));
    expect(rest.ok ? rest.value : null).toMatchObject({ from: 1, to: 2 });
    expect(textOf(min).length + textOf(rest).length).toBe(50_000 + 2 * '1: '.length + '\n2: end'.length);
    expect(textOf(rest).endsWith('y\n2: end')).toBe(true);
    // The cut never halves an emoji: one that straddles the 40,000th character starts the next part whole.
    await writeFile(join(repo, 'emoji.txt'), `${'y'.repeat(39_996)}😀${'z'.repeat(10)}`);
    const head = await readFileTool.invoke({ path: 'emoji.txt' }, ctx(repo));
    expect(head.ok ? head.value : null).toMatchObject({ nextChar: 39_996 });
    const tail = await readFileTool.invoke({ path: 'emoji.txt', from_char: 39_996 }, ctx(repo));
    expect([textOf(head).isWellFormed(), textOf(tail)]).toEqual([true, `1: 😀${'z'.repeat(10)}`]);
  });

  it('reads a file outside the repo — a person dropping in a screenshot is not the model exploring on its own', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'briefy-repo-'));
    const elsewhere = await mkdtemp(join(tmpdir(), 'briefy-downloads-'));
    const dropped = join(elsewhere, 'notes.txt');
    await writeFile(dropped, 'hello from outside\n');
    const r = await readFileTool.invoke({ path: dropped }, ctx(repo));
    expect(r.ok).toBe(true);
    expect(r.ok && typeof r.value === 'object' && r.value !== null && 'text' in r.value ? r.value.text : null).toContain('hello from outside');
  });

  it('answers a PDF with where it is, by how it begins and never by its name, and refuses one too big with a way on', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'briefy-repo-'));
    await Promise.all([writeFile(join(repo, 'report'), '%PDF-1.7 words'), writeFile(join(repo, 'notes.pdf'), 'only words'), writeFile(join(repo, 'big.pdf'), Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(PDF_BYTES)]))]);
    expect(await readFileTool.invoke({ path: 'report' }, ctx(repo))).toEqual({ ok: true, value: { path: 'report', pdf: join(repo, 'report') } });
    expect(JSON.stringify(await readFileTool.invoke({ path: 'notes.pdf' }, ctx(repo)))).toContain('only words');
    const big = await readFileTool.invoke({ path: 'big.pdf' }, ctx(repo));
    expect(!big.ok && big.error).toContain('Read its text, or take out the pages you need, with the shell');
  });

  it('answers a picture with where it is, for its pixels to follow, and refuses any other binary file with a plain reason', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'briefy-repo-'));
    const [png, pdf] = [join(repo, 'shot.png'), join(repo, 'a.pdf')];
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00]);
    await Promise.all([png, pdf].map((at) => writeFile(at, bytes)));
    expect(await readFileTool.invoke({ path: 'shot.png' }, ctx(repo))).toEqual({ ok: true, value: { path: 'shot.png', picture: png } });
    const r = await readFileTool.invoke({ path: pdf }, ctx(repo));
    expect(!r.ok && r.error).toContain('binary file');
    expect(await picturesOpened([{ path: 'shot.png', picture: png }, 'words', { picture: join(repo, 'gone.png') }])).toEqual([
      { role: 'user', content: '[image: shot.png]', images: [{ mediaType: 'image/png', data: bytes.toString('base64') }] },
      { role: 'user', content: `[${join(repo, 'gone.png')} could not be read as a picture]` },
    ]);
    // Twenty in one conversation, and what only bears the name is not sent.
    const twenty = [{ role: 'user' as const, content: '', images: Array.from({ length: 20 }, () => ({ mediaType: 'image/png' as const, data: '' })) }];
    expect(await picturesOpened([{ picture: png }], twenty)).toEqual([{ role: 'user', content: `[${png} is not shown: 20 pictures at most in one conversation]` }]);
    // A line may bring four more: past sixteen there is no room for them.
    const holding = (n: number) => picturesFull([{ role: 'user', content: '', images: twenty.flatMap((m) => m.images.slice(0, n)) }]);
    expect([holding(17), holding(16)]).toEqual([true, false]);
    // A JPEG that bears a PNG's name is sent as what it is.
    await writeFile(png, Buffer.from('ffd8ffe0', 'hex'));
    expect(await picturesOpened([{ picture: png }])).toMatchObject([{ images: [{ mediaType: 'image/jpeg' }] }]);
    await writeFile(png, 'version https://git-lfs.github.com/spec/v1');
    expect(await picturesOpened([{ picture: png }])).toEqual([{ role: 'user', content: `[${png} could not be read as a picture]` }]);
    await writeFile(png, bytes);
    // Through a path that runs the tools itself: shown, or said to be unseen, never left to be guessed.
    const seen: unknown[] = [], value = { path: 'shot.png', picture: png };
    const call = (show?: () => Promise<boolean>) => showing(() => Promise.resolve(ok(value)), () => (show === undefined ? {} : { show }))('read_file', {});
    expect(await call(() => { seen.push('shown'); return Promise.resolve(true); })).toEqual(ok(value));
    expect([seen, (await call()).ok, (await call(() => Promise.resolve(false))).ok]).toEqual([['shown'], false, false]);
  });
});
