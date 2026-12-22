// The daemon's reach into a folder a jail writes: what it takes for a file there, and what it leaves alone.
import { describe, expect, it } from 'vitest';
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './fixture.js';
import { jailWritten, LOOK_NAMES, WRITTEN_BYTES } from './jail-written.js';
import { saidInLog } from './jail-written-fixture.js';

const any = (): boolean => true;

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
    writeFileSync(join(dir, 'request'), 'asked');
    expect((await into.write('answer', 'said', 'request')).ok).toBe(true);
    expect([readFileSync(yours, 'utf8'), readFileSync(join(dir, 'answer'), 'utf8'), readdirSync(dir)]).toEqual(['kept', 'said', ['answer']]);
    await into.remove('answer');
    expect(readdirSync(dir)).toEqual([]);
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
