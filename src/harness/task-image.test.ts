// A task's picture for a phone (2026-11-24). `repo.read` stays off the phone because it reads any file; these hold
// `task.image` to pictures only, and only from the task's own checkout or from what a phone sent.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { TASK_IMAGE_CHARS, taskImageResult } from '../core/rpc.js';
import type { Result } from '../core/result.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';
import { filedTask, freshStore } from './fixture.js';
import { pictureBytes } from './picture-file.js';
import { taskImage, type ImageDeps } from './task-image.js';

/** A real picture, one pixel square. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};

/** How a PNG of this size begins. */
const pngHeader = (width: number, height: number): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([PNG.subarray(0, 8), chunk('IHDR', header)]);
};

/** A real grey PNG of this size, stored unpacked: megabytes on disk, and almost nothing once it is a JPEG. */
const bigPng = (width: number, height: number): Buffer => {
  const rows = Buffer.alloc(height * (width * 3 + 1), 0x80);
  for (let row = 0; row < height; row += 1) rows[row * (width * 3 + 1)] = 0;
  return Buffer.concat([pngHeader(width, height), chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
};

const errorOf = (r: Result<unknown, string>): string => (r.ok ? '' : r.error);

type Stand = { readonly deps: ImageDeps; readonly store: ReturnType<typeof freshStore>; readonly checkout: string; readonly outside: string; readonly drops: string; readonly task: string; readonly bare: string };

/** A task with a checkout, a folder beside it that is nobody's, the daemon's drops, and a task with no checkout. */
const stand = (): Stand => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'task-image-')));
  const [checkout, outside, drops] = [join(top, 'checkout'), join(top, 'outside'), join(top, 'home', 'drops')];
  for (const dir of [join(checkout, 'shots'), outside, drops]) mkdirSync(dir, { recursive: true });
  const store = freshStore();
  return { deps: { store, drops }, store, checkout, outside, drops, task: filedTask({ store }, 'draw the header', { worktree: checkout }), bare: filedTask({ store }, 'no checkout') };
};

describe('task.image', () => {
  it('sends a small picture of the checkout as it is, by a relative or an absolute path', async () => {
    const s = stand();
    writeFileSync(join(s.checkout, 'shots', 'one.png'), PNG);
    for (const path of ['shots/one.png', join(s.checkout, 'shots', 'one.png')]) {
      const sent = await taskImage(s.deps, { taskId: s.task, path });
      if (!sent.ok) throw new Error(sent.error);
      expect(taskImageResult.parse(sent.value)).toEqual({ path, mediaType: 'image/png', width: 1, height: 1, bytes: PNG.length, base64: PNG.toString('base64') });
    }
  });

  it('refuses a path outside the checkout, however it is spelled', async () => {
    const s = stand();
    writeFileSync(join(s.outside, 'secret.png'), PNG);
    for (const path of ['../outside/secret.png', join(s.outside, 'secret.png'), 'shots/../../outside/secret.png']) expect(errorOf(await taskImage(s.deps, { taskId: s.task, path })), path).toContain("the task's checkout");
  });

  it('refuses a link in the checkout that points out of it', async () => {
    const s = stand();
    writeFileSync(join(s.outside, 'secret.png'), PNG);
    symlinkSync(join(s.outside, 'secret.png'), join(s.checkout, 'shots', 'link.png'));
    symlinkSync(s.outside, join(s.checkout, 'out'));
    for (const path of ['shots/link.png', 'out/secret.png']) expect(errorOf(await taskImage(s.deps, { taskId: s.task, path })), path).toContain("points outside the task's checkout");
  });

  it('refuses a file that is not a picture, whatever it is named', async () => {
    const s = stand();
    writeFileSync(join(s.checkout, 'key.png'), 'not a picture, a secret');
    writeFileSync(join(s.checkout, 'notes.txt'), PNG);
    mkdirSync(join(s.checkout, 'dir.png'));
    symlinkSync(join(s.checkout, 'notes.txt'), join(s.checkout, 'alias.png'));
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: 'key.png' }))).toBe('key.png is named like a picture, but it is not one');
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: 'notes.txt' }))).toContain('is not a picture');
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: 'alias.png' }))).toContain('is not a picture');
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: 'dir.png' }))).toBe('dir.png is not a file to read');
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: 'gone.png' }))).toContain('no such file');
  });

  it('sends a picture a phone sent, and nothing else from the drops folder', async () => {
    const s = stand();
    for (const name of ['1732400000000-sent-1.png', 'Screenshot.png', '12-sent-1.png.png', 'x-sent-1.png']) writeFileSync(join(s.drops, name), PNG);
    mkdirSync(join(s.drops, 'deep'));
    writeFileSync(join(s.drops, 'deep', '5-sent-1.png'), PNG);
    writeFileSync(join(s.outside, 'secret.png'), PNG);
    symlinkSync(join(s.outside, 'secret.png'), join(s.drops, '7-sent-1.png'));
    const sent = await taskImage(s.deps, { taskId: s.task, path: join(s.drops, '1732400000000-sent-1.png') });
    expect(sent.ok && sent.value.mediaType).toBe('image/png');
    // The picture you sent is still shown once the task's checkout has been given back.
    expect((await taskImage(s.deps, { taskId: s.bare, path: join(s.drops, '1732400000000-sent-1.png') })).ok).toBe(true);
    for (const name of ['Screenshot.png', '12-sent-1.png.png', 'x-sent-1.png', 'deep/5-sent-1.png', '7-sent-1.png']) expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: join(s.drops, name) })), name).toContain("the task's checkout");
  });

  // The owner, 2026-12-02: an agent's screenshots in its stream on the phone. Briefy's browser saves them in the agent's
  // own home, beside its checkout, and its conversation reads them there by path.
  it('sends an agent its own screenshots, and nothing else of its home or of another task', async () => {
    const s = stand();
    const vendor = join(s.outside, 'vendor');
    const own = join(vendor, `room-${s.task}`, 'briefy');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'screenshot-1.jpg'), PNG);
    writeFileSync(join(vendor, `room-${s.task}`, 'secret.png'), PNG);
    writeFileSync(join(s.outside, 'secret.png'), PNG);
    symlinkSync(join(s.outside, 'secret.png'), join(own, 'link.png'));
    const deps = { ...s.deps, vendor };
    const asked = (taskId: string, path: string): Promise<Result<unknown, string>> => taskImage(deps, { taskId, path });
    // Not an agent: its home is nobody's to read.
    expect(errorOf(await asked(s.task, join(own, 'screenshot-1.jpg')))).toContain("the task's checkout");
    s.store.updateTask(s.task, { room: 'session-1' });
    expect((await asked(s.task, join(own, 'screenshot-1.jpg'))).ok).toBe(true);
    expect(errorOf(await asked(s.task, join(own, 'link.png')))).toContain('points outside');
    expect(errorOf(await asked(s.task, join(own, '..', 'secret.png')))).toContain("the task's checkout");
    expect(errorOf(await asked(s.bare, join(own, 'screenshot-1.jpg')))).toContain('has no checkout any more');
  });

  it('refuses a task that is not there, and one with no checkout', async () => {
    const s = stand();
    writeFileSync(join(s.checkout, 'one.png'), PNG);
    expect(errorOf(await taskImage(s.deps, { taskId: '999', path: join(s.checkout, 'one.png') }))).toBe('no task #999');
    expect(errorOf(await taskImage(s.deps, { taskId: s.bare, path: join(s.checkout, 'one.png') }))).toContain('has no checkout any more');
  });

  it('makes a large picture small enough on a Mac, and refuses it elsewhere', async () => {
    const s = stand();
    const big = bigPng(1600, 1200);
    writeFileSync(join(s.checkout, 'big.png'), big);
    const sent = await taskImage(s.deps, { taskId: s.task, path: 'big.png' });
    if (process.platform !== 'darwin') {
      expect(errorOf(sent)).toBe('that picture is too large to send to a phone');
      return;
    }
    if (!sent.ok) throw new Error(sent.error);
    expect(sent.value).toMatchObject({ mediaType: 'image/jpeg', width: 1024, height: 768, bytes: big.length });
    expect(sent.value.base64.length).toBeLessThanOrEqual(TASK_IMAGE_CHARS);
    expect(Buffer.from(sent.value.base64, 'base64').subarray(0, 3).toString('hex')).toBe('ffd8ff');
  });
});

/** A picture's first bytes, declaring this canvas and holding nothing of it. */
const declared: Readonly<Record<string, (side: number) => Buffer>> = {
  png: (side) => Buffer.concat([pngHeader(side, side), Buffer.alloc(64)]),
  jpeg: (side) => {
    const frame = Buffer.from('ffc0001108000000000301220002110103110100', 'hex');
    frame.writeUInt16BE(side, 5);
    frame.writeUInt16BE(side, 7);
    return Buffer.concat([Buffer.from('ffd8ffe000040000ff', 'hex'), frame]);
  },
  gif: (side) => {
    const header = Buffer.from('47494638396100000000000000', 'hex');
    header.writeUInt16LE(side, 6);
    header.writeUInt16LE(side, 8);
    return header;
  },
  webp: (side) => {
    const header = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X\n\0\0\0', 'latin1'), Buffer.alloc(10)]);
    header.writeUIntLE(side - 1, 24, 3);
    header.writeUIntLE(side - 1, 27, 3);
    return header;
  },
  heic: (side) => {
    const meta = Buffer.concat([Buffer.alloc(4), Buffer.from('meta\0\0\0\0\0\0\0\x14ispe', 'latin1'), Buffer.alloc(12)]);
    meta.writeUInt32BE(meta.length, 0);
    meta.writeUInt32BE(side, meta.length - 8);
    meta.writeUInt32BE(side, meta.length - 4);
    return Buffer.concat([Buffer.from('\0\0\0\x10ftypheic\0\0\0\0', 'latin1'), meta]);
  },
};

/** A stand with a program in place of sips that logs each run, and the pictures it would be asked to make smaller. */
const withProgram = (body: string, ms = 5000): Stand & { readonly runs: () => readonly string[] } => {
  const s = stand();
  const program = join(s.outside, 'shrink');
  const log = join(s.outside, 'log');
  writeFileSync(program, `#!/bin/sh\necho start >> '${log}'\n${body}\necho end >> '${log}'\n`, { mode: 0o755 });
  return { ...s, deps: { ...s.deps, shrinker: { program, ms } }, runs: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) };
};

/** Leaves a small real JPEG where sips would: the last of its arguments. */
const MAKES = "sleep 0.1\nfor to; do :; done\nprintf '\\377\\330\\377\\300\\000\\021\\010\\000\\002\\000\\003\\003' > \"$to\"";

describe('task.image, before a picture is decoded', () => {
  it.each(Object.entries(declared))('refuses a %s that says it is a huge canvas, and one that does not say', async (kind, of) => {
    const s = withProgram(MAKES);
    writeFileSync(join(s.checkout, `huge.${kind}`), of(16_000));
    writeFileSync(join(s.checkout, `none.${kind}`), of(16_000).subarray(0, kind === 'gif' ? 7 : 14));
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: `huge.${kind}` }))).toBe('that picture is too large to send to a phone');
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: `none.${kind}` }))).toContain('does not say how large');
    expect(s.runs()).toEqual([]);
    if (kind === 'png' || kind === 'jpeg') return;
    writeFileSync(join(s.checkout, `fine.${kind}`), of(900));
    expect(await taskImage(s.deps, { taskId: s.task, path: `fine.${kind}` })).toMatchObject({ ok: true, value: { mediaType: 'image/jpeg', width: 3, height: 2 } });
    expect(s.runs()).toEqual(['start', 'end']);
  });

  it('does not take a made-up frame that a lone mark hides the true one behind', async () => {
    const s = withProgram(MAKES);
    writeFileSync(join(s.checkout, 'hidden.jpg'), Buffer.concat([Buffer.from('ffd8ff010004', 'hex'), declared['jpeg']?.(9).subarray(8) ?? Buffer.alloc(0)]));
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: 'hidden.jpg' }))).toContain('does not say how large');
  });

  it.skipIf(insideJail() || process.platform !== 'darwin')('reads the size of a HEIC and a GIF this Mac made, and sends each as a JPEG', async () => {
    const s = stand();
    writeFileSync(join(s.outside, 'from.png'), bigPng(1600, 1200));
    for (const kind of ['heic', 'gif']) {
      execFileSync('/usr/bin/sips', ['-s', 'format', kind, join(s.outside, 'from.png'), '--out', join(s.checkout, `real.${kind}`)], { stdio: 'ignore' });
      expect(await taskImage(s.deps, { taskId: s.task, path: `real.${kind}` }), kind).toMatchObject({ ok: true, value: { width: 1024, height: 768 } });
    }
  });
});

describe('task.image, asked many times', () => {
  it('shares one answer among identical calls, and runs one program at a time', async () => {
    const s = withProgram(MAKES);
    for (const n of [1, 2, 3]) writeFileSync(join(s.checkout, `${String(n)}.gif`), declared['gif']?.(900) ?? '');
    const sent = await Promise.all([1, 1, 1, 2, 3].map((n) => taskImage(s.deps, { taskId: s.task, path: `${String(n)}.gif` })));
    expect(sent.every((r) => r.ok)).toBe(true);
    expect(sent[1]).toBe(sent[0]);
    expect(sent[2]).toBe(sent[0]);
    expect(s.runs()).toEqual(['start', 'end', 'start', 'end', 'start', 'end']);
  });

  it('kills a program that takes too long, and answers the next call', async () => {
    const slow = withProgram('exec sleep 60', 300);
    writeFileSync(join(slow.checkout, 'one.gif'), declared['gif']?.(900) ?? '');
    expect(errorOf(await taskImage(slow.deps, { taskId: slow.task, path: 'one.gif' }))).toContain('took too long');
    const s = stand();
    writeFileSync(join(s.checkout, 'one.png'), PNG);
    expect((await taskImage(s.deps, { taskId: s.task, path: 'one.png' })).ok).toBe(true);
  });

  it('gives the program a private copy and takes it away after', async () => {
    const s = withProgram(`for a; do case "$a" in */from.gif) echo "$a" > "$0.from"; ls -l "$a" | cut -c1-10 > "$0.mode";; esac; done\n${MAKES}`);
    writeFileSync(join(s.checkout, 'one.gif'), declared['gif']?.(900) ?? '');
    expect((await taskImage(s.deps, { taskId: s.task, path: 'one.gif' })).ok).toBe(true);
    const from = readFileSync(join(s.outside, 'shrink.from'), 'utf8').trim();
    expect(from.startsWith(s.checkout)).toBe(false);
    expect(readFileSync(join(s.outside, 'shrink.mode'), 'utf8').trim()).toBe('-rw-------');
    expect(existsSync(join(from, '..'))).toBe(false);
  });
});

describe('a picture swapped after its path was checked', () => {
  onHost('refuses a pipe without waiting on it', async () => {
    const s = stand();
    const pipe = join(s.checkout, 'pipe.png');
    execFileSync('mkfifo', [pipe]);
    expect(await pictureBytes(pipe, 1000)).toEqual({ ok: false, error: 'not a file' });
    expect(errorOf(await taskImage(s.deps, { taskId: s.task, path: 'pipe.png' }))).toBe('pipe.png is not a file to read');
  });

  it('refuses a link in place of the file, and of the folder it is in', async () => {
    const s = stand();
    writeFileSync(join(s.outside, 'one.png'), PNG);
    const file = join(s.checkout, 'shots', 'one.png');
    symlinkSync(join(s.outside, 'one.png'), file);
    expect(await pictureBytes(file, 1000)).toEqual({ ok: false, error: 'not a file' });
    renameSync(join(s.checkout, 'shots'), join(s.checkout, 'was'));
    symlinkSync(s.outside, join(s.checkout, 'shots'));
    expect(await pictureBytes(file, 1000)).toEqual({ ok: false, error: 'moved' });
  });

  it('says no path of this Mac in a refusal', async () => {
    const s = stand();
    mkdirSync(join(s.checkout, 'dir.png'));
    for (const at of [join(s.outside, 'x.png'), join(s.checkout, 'gone.png'), join(s.checkout, 'dir.png'), join(s.checkout, 'x'.repeat(300), 'one.png')]) {
      const said = errorOf(await taskImage(s.deps, { taskId: s.task, path: at }));
      expect(said).not.toBe('');
      expect(said).not.toContain('/');
    }
  });
});
