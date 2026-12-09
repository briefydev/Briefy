import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildExtension } from '../scripts/extension.mjs';
import testExtension from './test-extension.js';

// No compiler or filesystem writes: model the read-only checkout and assert every attempted write's destination.
const io = vi.hoisted(() => ({
  cpSync: vi.fn(), existsSync: vi.fn(), mkdirSync: vi.fn(), mkdtempSync: vi.fn(),
  readdirSync: vi.fn(), readFileSync: vi.fn(), rmSync: vi.fn(), statSync: vi.fn(),
  utimesSync: vi.fn(), writeFileSync: vi.fn(),
}));
const execute = vi.hoisted(() => vi.fn<(...args: unknown[]) => string>());
vi.mock('node:fs', () => io);
vi.mock('node:child_process', () => ({ execFileSync: execute }));

const ext = resolve(import.meta.dirname, '..', 'extension');
const scratch = resolve(import.meta.dirname, '..', '.test-scratch', 'extension');
const stamp = join(ext, 'dist', 'manifest.json');
const denied = (code: string): Error => Object.assign(new Error(`checkout write denied: ${code}`), { code });

beforeEach(() => {
  vi.resetAllMocks();
  io.existsSync.mockReturnValue(false);
  io.readdirSync.mockImplementation((_path: string, options?: unknown) => options === undefined
    ? ['content-runner.js']
    : [{ isFile: () => true, parentPath: ext, name: 'content-runner.ts' }]);
  io.mkdtempSync.mockImplementation((prefix: string) => `${prefix}unit`);
  io.statSync.mockImplementation((path: string) => ({ mtimeMs: path === stamp ? 2 : 1 }));
  io.readFileSync.mockReturnValue('{"version":"1"}');
});

/** The checkout is stale and seatbelt refuses the probe, while scratch remains writable. */
const readOnly = (error: Error): void => {
  io.existsSync.mockReturnValue(true);
  io.statSync.mockImplementation((path: string) => ({ mtimeMs: path === stamp ? 1 : 2 }));
  io.mkdtempSync.mockImplementation((prefix: string) => {
    if (prefix.startsWith(ext)) throw error;
    return `${prefix}unit`;
  });
};

describe('the extension build a review can read', () => {
  it('reuses a fresh build without attempting any write or running the compiler', () => {
    io.existsSync.mockReturnValue(true);
    expect(buildExtension({ fallbackDir: scratch })).toMatchObject({ out: join(ext, 'dist'), fresh: true });
    for (const write of [io.mkdtempSync, io.mkdirSync, io.rmSync, io.cpSync, io.writeFileSync, io.utimesSync, execute]) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('builds a missing extension in the checkout where it can write', () => {
    expect(buildExtension({ fallbackDir: scratch })).toMatchObject({ out: join(ext, 'dist'), fresh: false });
    expect(execute).toHaveBeenCalledOnce();
    expect(io.mkdirSync).toHaveBeenCalledWith(join(ext, 'dist'), { recursive: true });
    expect(io.cpSync).toHaveBeenCalledWith(join(ext, 'manifest.json'), stamp);
    expect(io.rmSync).toHaveBeenCalledWith(join(ext, '.briefy-extension-unit'), { recursive: true, force: true });
  });

  it.each(['EPERM', 'EACCES', 'EROFS'])('builds a stale extension only in scratch when checkout writes fail with %s', (code) => {
    readOnly(denied(code));
    const result = buildExtension({ fallbackDir: scratch });
    expect(result).toMatchObject({ out: join(scratch, 'dist'), firefox: join(scratch, 'dist-firefox'), safari: join(scratch, 'dist-safari'), fresh: false });
    expect(execute).toHaveBeenCalledOnce();
    expect(io.mkdirSync).toHaveBeenCalledWith(result.out, { recursive: true });
    expect(io.cpSync).toHaveBeenCalledWith(join(ext, 'manifest.json'), join(scratch, 'dist', 'manifest.json'));
    for (const [, target] of io.cpSync.mock.calls) expect(target).toMatch(`${scratch}/`);
    for (const [target] of [...io.rmSync.mock.calls, ...io.writeFileSync.mock.calls, ...io.utimesSync.mock.calls]) {
      expect(target).not.toMatch(`${ext}/`);
    }
  });

  it('propagates a probe error that is not a permission failure', () => {
    const error = denied('EIO');
    io.mkdtempSync.mockImplementation(() => { throw error; });
    expect(() => buildExtension({ fallbackDir: scratch })).toThrow(error);
    expect(execute).not.toHaveBeenCalled();
  });

  it('propagates compiler failure with visible diagnostics and removes its intermediate build', () => {
    readOnly(denied('EPERM'));
    const error = new Error('compiler failed: content-runner.ts: type error');
    execute.mockImplementation(() => { throw error; });
    expect(() => buildExtension({ fallbackDir: scratch })).toThrow(error);
    expect(execute).toHaveBeenCalledWith(process.execPath, expect.arrayContaining(['-p', ext, '--outDir']), { stdio: ['ignore', 2, 2] });
    expect(io.rmSync).toHaveBeenCalledWith(expect.stringContaining('briefy-extension-'), { recursive: true, force: true });
    expect(io.mkdirSync).not.toHaveBeenCalled();
  });

  it('propagates a failed copy into scratch', () => {
    readOnly(denied('EPERM'));
    const error = new Error('scratch is full');
    io.cpSync.mockImplementation(() => { throw error; });
    expect(() => buildExtension({ fallbackDir: scratch })).toThrow(error);
    expect(io.utimesSync).not.toHaveBeenCalled();
  });
});

describe('the test run’s extension setup', () => {
  it('passes the run’s TMPDIR and gives page-world tests the returned build directory', () => {
    execute.mockReturnValue(`${scratch}/dist\n`);
    const env: Record<string, string> = { TMPDIR: scratch };
    testExtension({ config: { env } });
    expect(execute).toHaveBeenCalledWith(process.execPath, ['scripts/extension.mjs', '--fallback-dir', join(scratch, 'extension')], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: scratch },
    });
    expect(env['BRIEFY_TEST_EXTENSION_DIST']).toBe(`${scratch}/dist`);
  });

  it('keeps a build failure visible to Vitest instead of continuing with an old build', () => {
    const error = new Error('extension compiler exited 2');
    execute.mockImplementation(() => { throw error; });
    const env: Record<string, string> = { TMPDIR: scratch };
    expect(() => { testExtension({ config: { env } }); }).toThrow(error);
    expect(env).not.toHaveProperty('BRIEFY_TEST_EXTENSION_DIST');
  });

  it('refuses an absent TMPDIR or an empty build answer', () => {
    expect(() => { testExtension({ config: { env: {} } }); }).toThrow('sets TMPDIR');
    expect(execute).not.toHaveBeenCalled();
    execute.mockReturnValue('\n');
    expect(() => { testExtension({ config: { env: { TMPDIR: scratch } } }); }).toThrow('returned no directory');
  });
});
