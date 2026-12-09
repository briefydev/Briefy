import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSlowCheck } from './slow-checks.js';

vi.mock('node:os', () => ({ homedir: vi.fn() }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

const TREE = 'a'.repeat(40);
let root = '';

beforeEach(async () => {
  root = await mkdtemp(join(process.cwd(), '.slow-checks-'));
  vi.mocked(homedir).mockReturnValue(root);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe('durable slow verdicts', () => {
  it('resolves home, repo-relative and absolute paths and every tree placeholder, with a missing verdict pending', async () => {
    for (const [verdict, path] of [
      ['~/verdicts/{tree}/{tree}.json', join(root, 'verdicts', TREE, `${TREE}.json`)],
      ['verdicts/{tree}.json', join(root, 'verdicts', `${TREE}.json`)],
      [join(root, '{tree}.json'), join(root, `${TREE}.json`)],
    ] as const) {
      expect(await readSlowCheck(root, { name: 'full', verdict }, TREE)).toEqual({
        ok: true,
        value: { name: 'full', tree: TREE, path, status: 'pending', evidence: 'No verdict published for this tree' },
      });
    }
  });

  it('reads JSON through asynchronous file reads, accepting 64 KiB and consuming at most one extra byte', async () => {
    const path = join(root, 'full.json');
    const body = { name: 'full', tree: TREE, status: 'green', evidence: 'CI eval and host-only cases passed' };
    for (const size of [65_536, 200_000]) {
      await writeFile(path, JSON.stringify(body).padEnd(size, ' '));
      const handle = await open(path, 'r');
      const read = vi.spyOn(handle, 'read');
      const close = vi.spyOn(handle, 'close');
      vi.mocked(open).mockResolvedValueOnce(handle);
      try {
        expect(await readSlowCheck(root, { name: 'full', verdict: path }, TREE)).toEqual(size === 65_536
          ? { ok: true, value: { ...body, path } }
          : { ok: false, error: `full verdict at ${path}: exceeds 65536 bytes` });
        const chunks = await Promise.all(read.mock.results.flatMap((r) => r.type === 'return' ? [r.value] : []));
        expect(chunks.reduce((n, chunk) => n + chunk.bytesRead, 0)).toBe(Math.min(size, 65_537));
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        await handle.close();
      }
    }
  });

  it('accepts only the declared name and requested full Git tree, refusing unusable requests before opening a file', async () => {
    const path = join(root, 'identity.json');
    const declared = { name: 'full', verdict: path };
    const body = { name: 'full', tree: TREE, status: 'green', evidence: 'passed' };
    for (const change of [{ name: 'another' }, { tree: 'b'.repeat(40) }, { tree: TREE.slice(0, 8) }, { name: 1 }, { tree: null }]) {
      await writeFile(path, JSON.stringify({ ...body, ...change }));
      const read = await readSlowCheck(root, declared, TREE);
      expect(read.ok, JSON.stringify(change)).toBe(false);
      expect(!read.ok && read.error).toMatch(/full verdict at .+: (identity mismatch|invalid verdict)/u);
    }
    const sha256 = 'c'.repeat(64);
    await writeFile(path, JSON.stringify({ ...body, tree: sha256 }));
    expect(await readSlowCheck(root, declared, sha256)).toEqual({ ok: true, value: { ...body, tree: sha256, path } });

    vi.mocked(open).mockClear();
    for (const tree of ['', 'HEAD', TREE.slice(0, 8), '../verdict', 'g'.repeat(40), `${TREE}\n`]) {
      expect(await readSlowCheck(root, declared, tree)).toEqual({ ok: false, error: 'full verdict: expected a full Git tree hash' });
    }
    for (const check of [{ ...declared, name: ' ' }, { ...declared, verdict: ' ' }, { ...declared, verdict: '~someone/verdict.json' }, { ...declared, verdict: 'bad\0path' }]) {
      const read = await readSlowCheck(root, check, TREE);
      expect(read.ok).toBe(false);
      expect(!read.ok && read.error).toContain('invalid slow verdict declaration');
    }
    expect(open).not.toHaveBeenCalled();
  });

  it('accepts only pending, green or red with nonblank evidence, preserving the published verdict without rerunning it', async () => {
    await mkdir(join(root, 'published'));
    const path = join(root, 'published', `${TREE}.json`);
    const declared = { name: 'full', verdict: '~/published/{tree}.json' };
    const body = { name: 'full', tree: TREE, status: 'green', evidence: 'passed' };
    for (const status of ['skipped', 'Green', 'unknown', '', true, 1, null]) {
      await writeFile(path, JSON.stringify({ ...body, status }));
      const read = await readSlowCheck(root, declared, TREE);
      expect(read.ok, JSON.stringify(status)).toBe(false);
      expect(!read.ok && read.error).toContain('status');
    }
    for (const evidence of ['', ' \n\t', null, [], {}, false, 1]) {
      await writeFile(path, JSON.stringify({ ...body, evidence }));
      const read = await readSlowCheck(root, declared, TREE);
      expect(read.ok, JSON.stringify(evidence)).toBe(false);
      expect(!read.ok && read.error).toContain('evidence');
    }
    for (const invalid of [null, [], 1, {}, { ...body, status: undefined }, { ...body, evidence: undefined }]) {
      await writeFile(path, JSON.stringify(invalid));
      const read = await readSlowCheck(root, declared, TREE);
      expect(read.ok, JSON.stringify(invalid)).toBe(false);
      expect(!read.ok && read.error).toContain('invalid verdict');
    }
    for (const [status, evidence] of [
      ['pending', 'Full run queued'],
      ['green', 'CI eval and host-only cases passed\nDetails: café\n'],
      ['red', 'Host-only failures confirmed in isolation'],
    ]) {
      await writeFile(path, JSON.stringify({ ...body, status, evidence }));
      expect(await readSlowCheck(root, declared, TREE)).toEqual({ ok: true, value: { ...body, path, status, evidence } });
    }
  });

  it('reports read problems explicitly and refuses non-files without reading or blocking on them', async () => {
    const declared = { name: 'full', verdict: root };
    const directory = await open(root, 'r');
    const readDirectory = vi.spyOn(directory, 'read');
    const closeDirectory = vi.spyOn(directory, 'close');
    vi.mocked(open).mockResolvedValueOnce(directory);
    try {
      expect(await readSlowCheck(root, declared, TREE)).toEqual({ ok: false, error: `full verdict at ${root}: not a regular file` });
      expect(readDirectory).not.toHaveBeenCalled();
      expect(closeDirectory).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenLastCalledWith(root, constants.O_RDONLY | constants.O_NONBLOCK);
    } finally {
      await directory.close();
    }

    const path = join(root, 'unreadable.json');
    const check = { ...declared, verdict: path };
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    expect(await readSlowCheck(root, check, TREE)).toEqual({ ok: false, error: `full verdict at ${path}: permission denied` });
    for (const text of ['', '{', '{"status":"green"']) {
      await writeFile(path, text);
      expect(await readSlowCheck(root, check, TREE)).toEqual({ ok: false, error: `full verdict at ${path}: invalid JSON` });
    }
    const corrupt = Buffer.from(JSON.stringify({ name: 'full', tree: TREE, status: 'green', evidence: 'passed' }));
    corrupt[corrupt.indexOf('passed')] = 0xff;
    await writeFile(path, corrupt);
    expect(await readSlowCheck(root, check, TREE)).toEqual({ ok: false, error: `full verdict at ${path}: invalid UTF-8` });

    const broken = await open(path, 'r');
    vi.spyOn(broken, 'read').mockRejectedValueOnce(Object.assign(new Error('read failed after opening'), { code: 'ENOENT' }));
    const closeBroken = vi.spyOn(broken, 'close');
    vi.mocked(open).mockResolvedValueOnce(broken);
    try {
      expect(await readSlowCheck(root, check, TREE)).toEqual({ ok: false, error: `full verdict at ${path}: read failed after opening` });
      expect(closeBroken).toHaveBeenCalledTimes(1);
    } finally {
      await broken.close();
    }
  });
});
