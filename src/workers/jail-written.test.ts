// The daemon's reach into a folder a jail writes: what it takes for a file there, and what it leaves alone.
import { describe, expect, it, vi } from 'vitest';
import { appendFileSync, chmodSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir, until } from './fixture.js';
import { paths } from '../core/paths.js';
import { jailWritten, lastWritten, lineWritten, LOOK_NAMES, wholeWritten, WRITTEN_BYTES, writtenText, writtenUnder, writtenUnderSync } from './jail-written.js';
import { saidInLog, workerFolders } from './jail-written-fixture.js';

const any = (): boolean => true;
const isHandle = (of: object | null): of is FileHandle => of !== null && 'stat' in of;

/** A folder a jail writes, and a file of yours outside it holding `text`. */
const withYours = async (text: string): Promise<{ readonly dir: string; readonly yours: string }> => {
  const dir = await tempDir(), yours = join(await tempDir(), 'yours');
  writeFileSync(yours, text);
  return { dir, yours };
};

describe('a folder a jail writes', () => {
  it('names its plain files alone, oldest first, and no more than one look takes', async () => {
    const { dir, yours } = await withYours('yours');
    for (const [name, at] of [['new.req', 3000], ['old.req', 1000], ['other.txt', 2000]] as const) {
      writeFileSync(join(dir, name), name);
      utimesSync(join(dir, name), at, at);
    }
    symlinkSync(yours, join(dir, 'link.req'));
    mkdirSync(join(dir, 'folder.req'));
    expect(await jailWritten(dir).names((name) => name.endsWith('.req'))).toEqual(['old.req', 'new.req']);
    for (let n = 0; n < LOOK_NAMES; n++) writeFileSync(join(dir, `n${String(n)}.req`), '');
    expect([readdirSync(dir).length > LOOK_NAMES, (await jailWritten(dir).names(any)).length]).toEqual([true, LOOK_NAMES]);
  });

  it('reads a plain file with one name, within its bound, and says which it left', async () => {
    const { dir, yours } = await withYours('yours');
    writeFileSync(join(dir, 'own'), 'own');
    symlinkSync(yours, join(dir, 'link'));
    linkSync(yours, join(dir, 'second'));
    writeFileSync(join(dir, 'large'), '');
    truncateSync(join(dir, 'large'), WRITTEN_BYTES + 1);
    const from = jailWritten(dir);
    const own = await from.read('own');
    expect(own.ok && own.value.bytes.toString('utf8')).toBe('own');
    for (const [name, said] of [['second', 'second is not a plain file with one name'], ['large', 'large is']] as const) {
      const reads: ReturnType<typeof from.read>[] = [];
      const told = await saidInLog(said, () => { reads.push(from.read(name)); });
      expect([name, told, (await Promise.all(reads)).map((r) => r.ok)]).toEqual([name, true, [false]]);
    }
    expect([(await from.read('link')).ok, (await from.read('none')).ok, await from.has('link'), await from.has('own')]).toEqual([false, false, false, true]);
  });

  it('writes a file whole over the name itself, never through a link left there', async () => {
    const { dir, yours } = await withYours('kept');
    symlinkSync(yours, join(dir, 'answer'));
    const into = jailWritten(dir);
    expect((await into.write('answer', 'said')).ok).toBe(true);
    expect([readFileSync(yours, 'utf8'), readFileSync(join(dir, 'answer'), 'utf8'), readdirSync(dir)]).toEqual(['kept', 'said', ['answer']]);
    await into.remove('answer');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps the permissions of the plain file it goes over where asked, no special bit among them, and never a link’s', async () => {
    const { dir, yours } = await withYours('kept'), into = jailWritten(dir);
    for (const [name, mode] of [['run', 0o4755], ['shut', 0o600]] as const) {
      writeFileSync(join(dir, name), 'was');
      chmodSync(join(dir, name), mode);
    }
    chmodSync(yours, 0o700);
    symlinkSync(yours, join(dir, 'link'));
    for (const name of ['run', 'shut', 'link', 'new']) expect((await into.write(name, 'said', { keepMode: true })).ok).toBe(true);
    const modes = await Promise.all(['run', 'shut', 'link', 'new'].map(async (name) => (await lstat(join(dir, name))).mode & 0o7777));
    expect(modes.slice(0, 2)).toEqual([0o755, 0o600]);
    // A link gives nothing: the file in its place is as a new one is.
    expect([modes[2], (await lstat(yours)).mode & 0o7777]).toEqual([modes[3], 0o700]);
  });

  it('does nothing at all in a folder that is a link, and says so once', async () => {
    const dir = join(await tempDir(), 'facts'), other = await tempDir();
    writeFileSync(join(other, 'theirs'), 'theirs');
    mkdirSync(dir);
    const reach = jailWritten(dir);
    const reached = async (): Promise<readonly unknown[]> => {
      const done = [await reach.names(any), (await reach.read('theirs')).ok, (await reach.write('new', 'x')).ok, await reach.has('theirs')];
      await reach.remove('theirs');
      await reach.touch('theirs');
      return done;
    };
    const all: Promise<readonly unknown[]>[] = [];
    const left = await saidInLog(`${dir} (a folder a jail writes) is left alone`, () => {
      renameSync(dir, `${dir}.aside`);
      symlinkSync(other, dir);
      all.push(reached());
    });
    expect([left, await Promise.all(all), readdirSync(other)]).toEqual([true, [[[], false, false, false]], ['theirs']]);
  });
});

describe('a file a worker can write, by its path', () => {
  /** What each way of reading `path` gives: whole, its text, and its last four bytes. */
  const readings = async (path: string): Promise<readonly (string | null)[]> => {
    const whole = await wholeWritten(path).then(String, () => null);
    return [whole, writtenText(path), lastWritten(path, 4)?.toString('utf8') ?? null];
  };
  const NONE = [null, null, null];

  it.each(['home', 'checkout'] as const)('is read where it is a plain file in a %s whose every folder is its own', async (where) => {
    const { yours } = await withYours('yours');
    const at = workerFolders('reads').dir, dir = where === 'home' ? at : at.replace(join(paths.home, 'vendor'), paths.worktrees);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'own.jsonl');
    writeFileSync(file, 'own text');
    symlinkSync(yours, join(dir, 'link.jsonl'));
    linkSync(yours, join(dir, 'second.jsonl'));
    try {
      expect([await readings(file), await readings(join(dir, 'link.jsonl')), await readings(join(dir, 'second.jsonl')), await readings(join(dir, 'none'))]).toEqual([['own text', 'own text', 'text'], NONE, NONE, NONE]);
      expect([(await writtenUnder(dirname(dir))).includes(file), writtenUnderSync(dirname(dir)).includes(file)]).toEqual([true, true]);
      renameSync(dir, `${dir}.aside`);
      symlinkSync(`${dir}.aside`, dir);
      expect([await readings(file), await writtenUnder(dir), writtenUnderSync(dir)]).toEqual([NONE, [], []]);
    } finally { rmSync(dirname(dir), { recursive: true }); }
  });

  it('is read as long as it was when it was measured, though it grows meanwhile', async () => {
    const file = join(await tempDir(), 'grows');
    writeFileSync(file, 'abc');
    const opened = await open(file), handle = Reflect.getPrototypeOf(opened);
    await opened.close();
    if (!isHandle(handle)) throw new Error('an open file has no stat of its class');
    const grown = vi.spyOn(handle, 'stat').mockImplementation(async () => {
      const seen = await lstat(file);
      appendFileSync(file, 'more');
      return seen;
    });
    try { expect(String(await wholeWritten(file, 7))).toBe('abcmore'); } finally { grown.mockRestore(); }
    expect(readFileSync(file, 'utf8')).toBe('abcmoremore');
  });

  it('is read under a second name where it is yours, in neither', async () => {
    const { dir, yours } = await withYours('yours');
    linkSync(yours, join(dir, 'second'));
    expect(await readings(join(dir, 'second'))).toEqual(['yours', 'yours', 'ours']);
  });

  it('is left holding the last line written to it, however close together they came', async () => {
    const { dir, yours } = await withYours('kept');
    symlinkSync(yours, join(dir, 'dial'));
    const says = lineWritten(join(dir, 'dial'));
    for (const word of ['one', 'two', 'three']) says(word);
    expect(await until(() => readFileSync(join(dir, 'dial'), 'utf8') === 'three', 5000)).toBe(true);
    expect([readFileSync(yours, 'utf8'), readdirSync(dir)]).toEqual(['kept', ['dial']]);
  });
});
