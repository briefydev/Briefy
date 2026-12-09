// A preview is bounded in bytes and in seconds (13.8, R27). `open()` on a named pipe waits for a writer that
// may never come, and it waits on a libuv worker thread: four of them and every filesystem-backed method in the
// daemon is gone for the life of the process — `repo.read`, `repo.files`, `sessions.list`, `/export` — with no
// error and no answer at all. Five arrow presses on the files screen did it (measured 2026-09-04).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readPreview } from './preview.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';

let root = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'preview-'));
  await writeFile(join(root, 'a.txt'), 'one\ntwo\nthree\n');
  if (insideJail()) return;
  execFileSync('mkfifo', [join(root, 'pipe')]);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('one file of the repo', () => {
  it('reads a regular file', async () => {
    const p = await readPreview(root, 'a.txt');
    expect(p.ok && p.value.text).toBe('one\ntwo\nthree\n');
  });

  onHost('refuses a named pipe at once instead of waiting on it for ever', async () => {
    // Six at a time: more than the four libuv worker threads a blocking open would take out.
    const many = await Promise.all(Array.from({ length: 6 }, () => readPreview(root, 'pipe')));
    for (const p of many) {
      expect(p.ok).toBe(false);
      expect(p.ok ? '' : p.error).toContain('named pipe');
    }
    // The proof it never blocked: the thread pool is still there to read an ordinary file with.
    expect((await readPreview(root, 'a.txt')).ok).toBe(true);
  }, 5000);

  it('says which kind of thing it will not read, and still refuses a directory', async () => {
    const dir = await readPreview(root, '.');
    expect(dir.ok ? '' : dir.error).toContain('is a directory');
  });

  it('reads a big file once and bounded, never twice and never whole', async () => {
    const big = 'x'.repeat(3_000_000);
    await writeFile(join(root, 'big.txt'), big);
    const p = await readPreview(root, 'big.txt');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    // The size is the file's, the text is a screenful, and it says it was cut.
    expect(p.value.bytes).toBe(big.length);
    expect(p.value.text.length).toBeLessThanOrEqual(64_000);
    expect(p.value.truncated).toBe(true);
  });
});

// A file the daemon may not open answered with node's own Error — the errno and an absolute internal path — and
// the files screen drew it verbatim. Every other refusal in this file says what happened in the path that was
// asked for (R17, bugs.md 2026-09-05).
describe('a file that cannot be opened', () => {
  it('says why in the path that was asked for, with no errno and no internal path', async () => {
    const denied = join(root, 'denied.txt');
    await writeFile(denied, 'secret\n');
    await chmod(denied, 0o000);
    const p = await readPreview(root, 'denied.txt');
    expect(p.ok).toBe(false);
    expect(!p.ok && p.error).toBe('denied.txt could not be read: permission denied');
    await chmod(denied, 0o600);
  });
});
