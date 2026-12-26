import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { homeUnusable, makeHome, socketTooLong, writeOwnerOnly, writeWhole, writeWholeWhile } from './paths.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';

describe('socket path', () => {
  it('says so when the path cannot be bound, and stays quiet when it can', () => {
    expect(socketTooLong('/tmp/b/briefy.sock')).toBe('');
    const long = `/private/tmp/${'d'.repeat(120)}/briefy.sock`;
    expect(socketTooLong(long)).toContain('set BRIEFY_HOME to a shorter directory, such as BRIEFY_HOME=/tmp/briefy');
    expect(socketTooLong(long)).toContain('bytes');
  });
});

// bugs #9 (2026-09-05): each of these ended in a raw V8 stack out of `mkdir` or `open`, with node's internal
// paths on the screen and nothing said about BRIEFY_HOME — the one thing the reader had to change.
let root = '';
const at = (name: string): string => join(root, name);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'home-'));
  await writeFile(at('file'), 'not a home\n');
  await mkdir(at('readonly'));
  await chmod(at('readonly'), 0o500);
  if (insideJail()) return;
  execFileSync('mkfifo', [at('pipe')]);
});
afterAll(async () => {
  // Writable again or the run's own home cannot be taken away with it (`src/test-home.ts`).
  await chmod(at('readonly'), 0o700);
  await rm(root, { recursive: true, force: true });
});

describe('the home BRIEFY_HOME names', () => {
  it('is quiet about a directory it can write in, and about one the first run will create', () => {
    expect(homeUnusable(root)).toBe('');
    expect(homeUnusable(at('not-yet/deeper'))).toBe('');
  });

  it('names an empty BRIEFY_HOME, which `??` never catches', () => {
    expect(homeUnusable('')).toContain('BRIEFY_HOME is set to an empty string');
    expect(homeUnusable('   ')).toContain('unset it to use ~/.briefy');
  });

  it('names a relative one, which answers a different daemon in every directory', () => {
    expect(homeUnusable('.briefy')).toContain('a relative path');
    expect(homeUnusable('.briefy')).toContain('set it to an absolute path');
  });

  onHost('names what is in the way when the home is not a directory', () => {
    expect(homeUnusable(at('file'))).toContain('is a file, not a directory');
    expect(homeUnusable(at('file'))).toContain('set BRIEFY_HOME to a directory');
    expect(homeUnusable(at('pipe'))).toContain('is a named pipe, not a directory');
  });

  it('names a read-only home, and the read-only directory a new one would go in', () => {
    expect(homeUnusable(at('readonly'))).toContain('is not writable');
    const under = homeUnusable(at('readonly/home'));
    expect(under).toContain('cannot be created');
    expect(under).toContain(at('readonly'));
    expect(under).toContain('set BRIEFY_HOME to a directory you can write to');
  });

  it('never answers with a stack, an internal path, or a bare errno', () => {
    for (const home of ['', '.briefy', at('file'), at('readonly')]) {
      const said = homeUnusable(home);
      expect(said).not.toContain('node:');
      expect(said).not.toMatch(/EACCES|ENOENT|EEXIST|\bat /u);
      expect(said).toContain('BRIEFY_HOME');
    }
  });
});

/** The permission bits alone, as `ls -l` would say them. */
const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

// Security pass 2026-09-25: the home was 0755 and its token files 0644, so another account on the machine read
// `browser-key.json` and took a seat at the daemon's /front door.
describe('the home and its token files are the owner’s alone', () => {
  it('makes a new home 0700, and closes one an older build made under the umask', async () => {
    await makeHome(at('fresh/home'));
    expect(await modeOf(at('fresh/home'))).toBe(0o700);
    await mkdir(at('older'), { mode: 0o755 });
    await chmod(at('older'), 0o755);
    await makeHome(at('older'));
    expect(await modeOf(at('older'))).toBe(0o700);
  });

  it('writes a token file 0600, and closes one an older build left 0644', async () => {
    await writeOwnerOnly(at('new.json'), '{}');
    expect(await modeOf(at('new.json'))).toBe(0o600);
    await writeFile(at('old.json'), '{}', { mode: 0o644 });
    await writeOwnerOnly(at('old.json'), '{"token":"t"}');
    expect(await modeOf(at('old.json'))).toBe(0o600);
  });

  it('replaces a token file whole through a link to it, leaving nothing beside it', async () => {
    await mkdir(at('linked'));
    await writeFile(at('linked/real.json'), '{}');
    await symlink(at('linked/real.json'), at('linked/link.json'));
    await writeOwnerOnly(at('linked/link.json'), '{"a":1}');
    expect(await readFile(at('linked/real.json'), 'utf8')).toBe('{"a":1}');
    expect((await lstat(at('linked/link.json'))).isSymbolicLink()).toBe(true);
    expect((await readdir(at('linked'))).toSorted()).toEqual(['link.json', 'real.json']);
  });

  it('replaces a file other programs read whole, keeping the mode it had and leaving nothing beside it', async () => {
    await mkdir(at('shared'));
    await writeFile(at('shared/run.sh'), 'old\n', { mode: 0o750 });
    await writeWhole(at('shared/run.sh'), 'new\n');
    await writeWhole(at('shared/made.txt'), new Uint8Array([104, 105]));
    expect([await readFile(at('shared/run.sh'), 'utf8'), await modeOf(at('shared/run.sh')), await readFile(at('shared/made.txt'), 'utf8')]).toEqual(['new\n', 0o750, 'hi']);
    expect((await readdir(at('shared'))).toSorted()).toEqual(['made.txt', 'run.sh']);
  });

  it('makes the folder a file is the first in, for the owner alone where the file is', async () => {
    await writeOwnerOnly(at('fresh/deeper/state.json'), '{}');
    await writeWhole(at('open/made.txt'), 'hi');
    // One that another program wrote meanwhile stays as it left it.
    expect([await writeWholeWhile(at('open/made.txt'), 'ours', () => false), await readFile(at('open/made.txt'), 'utf8'), (await readdir(at('open'))).filter((name) => name.endsWith('.tmp'))]).toEqual([false, 'hi', []]);
    expect([await writeWholeWhile(at('open/made.txt'), 'hi', () => true), await readFile(at('open/made.txt'), 'utf8')]).toEqual([true, 'hi']);
    expect([await modeOf(at('fresh/deeper')), await readFile(at('fresh/deeper/state.json'), 'utf8'), await readFile(at('open/made.txt'), 'utf8')]).toEqual([0o700, '{}', 'hi']);
  });

  it('leaves the file as it was, and nothing beside it, when the new one cannot be written', async () => {
    await mkdir(at('full'));
    await writeFile(at('full/state.json'), '{"kept":true}');
    await chmod(at('full'), 0o500);
    await expect(writeOwnerOnly(at('full/state.json'), '{"kept":false}')).rejects.toThrow();
    await chmod(at('full'), 0o700);
    expect(await readFile(at('full/state.json'), 'utf8')).toBe('{"kept":true}');
    expect(await readdir(at('full'))).toEqual(['state.json']);
  });
});
