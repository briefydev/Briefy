// The undo snapshot a line takes instead of a card (the review of #568): `^Z` never writes through a link, never takes
// the person's later work, keeps git-ignored files but not folders git ignores whole, never half restores, and its
// copies are swept a day on.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { paths } from '../core/paths.js';
import { fixtureRepo, tempDir } from '../workers/fixture.js';
import { putProjectBack, settleSnap, takeSnap, uncopiedWhy, type Snap } from './snapshot.js';
import { EDITS } from '../core/snap-kept.js';
import { recording } from './fixture.js';
import { insideJail } from '../workers/jail-fixture.js';

/** The disk as a test sets it: where `clones` is set, a forced clone is that, but of the sources `fails` names, which
 *  it refuses after writing part of the file; `cuts` names those any other copy stops halfway on; `grows` the one
 *  written to once more just before its first copy; `refuses` those a forced clone refuses with EPERM. `removed`: every
 *  path removed. */
const disk = vi.hoisted(() => {
  const fails: (src: string) => boolean = () => false, removed: string[] = [];
  return { clones: false, fails, cuts: fails, grows: fails, refuses: fails, removed };
});
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  /** A clone costs no bytes: a large file's stands as an empty one, as only its size is read here. */
  const clone = async (src: string, dest: string): Promise<void> => ((await fs.lstat(src)).size > 1_048_576 ? fs.writeFile(dest, '') : fs.copyFile(src, dest));
  const copyFile = async (src: string, dest: string, mode?: number): Promise<void> => {
    const forced = mode !== undefined && (mode & constants.COPYFILE_FICLONE_FORCE) === constants.COPYFILE_FICLONE_FORCE;
    if (disk.grows(src)) {
      disk.grows = () => false;
      await fs.appendFile(src, 'and a line more\n');
    }
    if (!forced && !disk.cuts(src)) return fs.copyFile(src, dest, mode);
    if (disk.refuses(src)) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    if (disk.clones && !disk.fails(src)) return clone(src, dest);
    await fs.writeFile(dest, 'half');
    throw new Error('the disk does not clone this file');
  };
  const rm: typeof fs.rm = async (path, options) => {
    disk.removed.push(String(path));
    return fs.rm(path, options);
  };
  return { ...fs, copyFile, rm };
});
afterEach(() => { Object.assign(disk, { clones: false, fails: () => false, cuts: () => false, grows: () => false, refuses: () => false, removed: [] }); });

const folder = async (): Promise<string> => realpathSync(await tempDir());
const MIB = 1_048_576;
/** A file of `mib` MiB that holds no blocks: its size is all a snapshot reads of it. */
const sparse = (path: string, mib: number): void => { writeFileSync(path, ''); truncateSync(path, mib * MIB); };
const kept = async (dir: string): Promise<Snap> => {
  const snap = await takeSnap(dir);
  if (!snap.ok) throw new Error(snap.error);
  return snap.value;
};
/** `dir` kept, changed as the line `ran`, and settled: the snapshot, the id its `^Z` is asked by, and the bus. */
const ranOver = async (dir: string, ran: () => void): Promise<{ readonly snap: Snap; readonly id: string; readonly bus: ReturnType<typeof recording>['bus'] }> => {
  const { bus, seen } = recording(), snap = await kept(dir);
  ran();
  await settleSnap(snap, 'the line', { bus, turnId: 't1' });
  const said = seen.find((e) => e.type === 'chat.ran');
  return { snap, id: said?.type === 'chat.ran' ? said.id : '', bus };
};

/** `dir` kept, changed as the line `ran`, settled, changed as the person did `later`, and taken back by `^Z`. */
const backAfter = async (dir: string, ran: () => void, later: () => void = () => undefined): Promise<{ readonly said: string; readonly events: readonly Stamped[] }> => {
  const { bus, seen: events } = recording();
  const snap = await takeSnap(dir);
  if (!snap.ok) throw new Error(snap.error);
  ran();
  await settleSnap(snap.value, 'the line', { bus, turnId: 't1' });
  later();
  const kept = events.find((e) => e.type === 'chat.ran');
  const back = await putProjectBack({ id: kept?.type === 'chat.ran' ? kept.id : '' }, bus);
  if (!back.ok) throw new Error(back.error);
  return { said: back.value, events };
};

describe('an undo snapshot put back', () => {
  it('never writes through a folder the line made a link: the folder comes back, and nothing outside changes', async () => {
    const [dir, away] = await Promise.all([folder(), folder()]);
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'notes.txt'), 'project');
    writeFileSync(join(away, 'notes.txt'), 'mine');
    await backAfter(dir, () => { rmSync(join(dir, 'assets'), { recursive: true }); symlinkSync(away, join(dir, 'assets')); });
    expect([lstatSync(join(dir, 'assets')).isDirectory(), readFileSync(join(dir, 'assets', 'notes.txt'), 'utf8')]).toEqual([true, 'project']);
    expect([readdirSync(away), readFileSync(join(away, 'notes.txt'), 'utf8')]).toEqual([['notes.txt'], 'mine']);
  });

  it('keeps what the person changed since the line ran, and names it', async () => {
    const dir = await folder();
    writeFileSync(join(dir, 'data.csv'), 'a\na\n');
    const { said } = await backAfter(dir, () => {
      writeFileSync(join(dir, 'data.csv'), 'a\n');
      mkdirSync(join(dir, 'out'));
      writeFileSync(join(dir, 'out', 'result.csv'), 'a\n');
    }, () => { writeFileSync(join(dir, 'out', 'notes.md'), 'mine'); });
    expect([said, readFileSync(join(dir, 'data.csv'), 'utf8'), readFileSync(join(dir, 'out', 'notes.md'), 'utf8')]).toEqual(['kept as you changed them: out', 'a\na\n', 'mine']);
  });

  it('keeps a file git ignores and a tracked folder named build, and leaves out a folder git ignores whole', async () => {
    const dir = await fixtureRepo({ '.gitignore': '.env\nnode_modules/\n', 'a.txt': 'a', 'build/main.c': 'int x;' }, 'base');
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules', 'p.js'), 'x');
    await backAfter(dir, () => { for (const gone of ['.env', 'build', 'node_modules']) rmSync(join(dir, gone), { recursive: true }); });
    expect([readFileSync(join(dir, '.env'), 'utf8'), readFileSync(join(dir, 'build', 'main.c'), 'utf8'), existsSync(join(dir, 'node_modules'))]).toEqual(['KEY=1\n', 'int x;', false]);
  });

  it('puts a folder back where the line left a file, whole', async () => {
    const dir = await folder();
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs', 'a.md'), 'doc');
    const { said } = await backAfter(dir, () => { rmSync(join(dir, 'docs'), { recursive: true }); writeFileSync(join(dir, 'docs'), 'x'); });
    expect([said, lstatSync(join(dir, 'docs')).isDirectory(), readFileSync(join(dir, 'docs', 'a.md'), 'utf8')]).toEqual(['', true, 'doc']);
  });

  it('puts a file back where the line left a folder, and keeps that folder once the person has added to it', async () => {
    const turned = (dir: string) => (): void => { rmSync(join(dir, 'docs')); mkdirSync(join(dir, 'docs')); writeFileSync(join(dir, 'docs', 'a.md'), 'a'); };
    const [undone, worked] = await Promise.all([folder(), folder()]);
    for (const dir of [undone, worked]) writeFileSync(join(dir, 'docs'), 'one file');
    expect([(await backAfter(undone, turned(undone))).said, readFileSync(join(undone, 'docs'), 'utf8')]).toEqual(['', 'one file']);
    const { said } = await backAfter(worked, turned(worked), () => { writeFileSync(join(worked, 'docs', 'mine.md'), 'mine'); });
    expect([said, readdirSync(join(worked, 'docs')).sort()]).toEqual(['kept as you changed them: docs', ['a.md', 'mine.md']]);
  });

  it('sweeps a snapshot a day old at the next one, and spends one at its ^Z', async () => {
    const dir = await folder();
    writeFileSync(join(dir, 'a.txt'), 'a');
    const old = join(paths.home, EDITS, '00000000-0000-4000-8000-000000000000');
    mkdirSync(old, { recursive: true });
    const twoDays = (Date.now() - 2 * 86_400_000) / 1000;
    utimesSync(old, twoDays, twoDays);
    const { events } = await backAfter(dir, () => { writeFileSync(join(dir, 'a.txt'), 'b'); });
    const id = events.find((e) => e.type === 'chat.ran');
    expect([existsSync(old), existsSync(join(paths.home, EDITS, id?.type === 'chat.ran' ? id.id : 'x'))]).toEqual([false, false]);
  });
});

describe('an undo snapshot of a folder with a large file', () => {
  it('copies a file the disk will not clone, names one past the cap of whole copies, and ^Z puts back the rest', async () => {
    Object.assign(disk, { clones: true, fails: (src: string) => src.endsWith('notes.txt') || src.endsWith('film.mov') });
    const dir = await folder();
    for (const [name, text] of [['a.txt', 'a'], ['b.txt', 'b'], ['notes.txt', 'notes']] as const) writeFileSync(join(dir, name), text);
    sparse(join(dir, 'film.mov'), 100);
    const snap = await kept(dir);
    expect([snap.unkept, uncopiedWhy(snap), existsSync(join(snap.dir, 'film.mov')), readFileSync(join(snap.dir, 'notes.txt'), 'utf8')]).toEqual([['film.mov'], 'no copy was kept for ^Z of film.mov', false, 'notes']);
    const { bus, seen } = recording();
    for (const name of ['a.txt', 'b.txt', 'notes.txt', 'film.mov']) writeFileSync(join(dir, name), 'changed');
    await settleSnap(snap, 'the line', { bus, turnId: 't1' });
    const ran = seen.find((e) => e.type === 'chat.ran');
    const back = await putProjectBack({ id: ran?.type === 'chat.ran' ? ran.id : '' }, bus);
    expect(back).toEqual({ ok: true, value: 'not put back, as no copy was kept: film.mov' });
    expect(['a.txt', 'b.txt', 'notes.txt', 'film.mov'].map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual(['a', 'b', 'notes', 'changed']);
  });

  it('keeps a disk that clones nothing to the cap of whole copies, as before', async () => {
    const [small, large] = await Promise.all([folder(), folder()]);
    writeFileSync(join(small, 'a.txt'), 'a');
    sparse(join(large, 'film.mov'), 100);
    expect((await kept(small)).unkept).toEqual([]);
    expect(await takeSnap(large)).toEqual({ ok: false, error: 'the project holds more than 1,024 files or 64 MB, or a folder that cannot be read' });
  });

  it('lets the oldest snapshot’s copies go past 2 GiB, keeps the newest, and its ^Z says why', async () => {
    disk.clones = true;
    const dir = await folder(), { bus, seen } = recording();
    for (const name of ['one.db', 'two.db', 'three.db']) {
      sparse(join(dir, name), 900);
      const snap = await kept(dir);
      writeFileSync(join(dir, name), 'rewritten');
      await settleSnap(snap, `make ${name}`, { bus, turnId: name });
      const ran = seen.at(-1);
      const at = (Date.now() - 1000 * (3 - seen.length)) / 1000;
      if (ran?.type === 'chat.ran') utimesSync(join(paths.home, EDITS, `${ran.id}.json`), at, at);
    }
    const ids = seen.flatMap((e) => (e.type === 'chat.ran' ? [e.id] : []));
    expect(ids.map((id) => existsSync(join(paths.home, EDITS, id)))).toEqual([false, true, true]);
    expect(await putProjectBack({ id: ids[0] }, bus)).toEqual({ ok: false, error: 'its copy was let go to free disk space, so it cannot be put back' });
  });

  it('changes nothing where a copy ^Z needs is cut short or gone, or its manifest says the copies were let go', async () => {
    const dir = await folder();
    for (const name of ['a.txt', 'b.txt']) writeFileSync(join(dir, name), 'was');
    const { snap, id, bus } = await ranOver(dir, () => { for (const name of ['a.txt', 'b.txt']) writeFileSync(join(dir, name), 'now'); });
    writeFileSync(join(snap.dir, 'b.txt'), 'w');
    expect(await putProjectBack({ id }, bus)).toEqual({ ok: false, error: 'the copy of b.txt is gone, so nothing was put back' });
    rmSync(join(snap.dir, 'b.txt'));
    expect(await putProjectBack({ id }, bus)).toEqual({ ok: false, error: 'the copy of b.txt is gone, so nothing was put back' });
    const kept1 = join(paths.home, EDITS, `${id}.json`);
    writeFileSync(join(snap.dir, 'b.txt'), 'was');
    writeFileSync(kept1, JSON.stringify({ ...JSON.parse(readFileSync(kept1, 'utf8')), gone: true }));
    expect(await putProjectBack({ id }, bus)).toEqual({ ok: false, error: 'its copy was let go to free disk space, so it cannot be put back' });
    expect([readFileSync(join(dir, 'a.txt'), 'utf8'), readFileSync(join(dir, 'b.txt'), 'utf8'), readdirSync(dir).length]).toEqual(['now', 'now', 2]);
  });

  // Its copy made a moment after its listing, a file still being written is larger in the copy than listed: held.
  it('puts back a file that grew between its listing and its copy, and the file the line changed', async () => {
    const dir = await folder(), log = join(dir, 'server.log');
    writeFileSync(join(dir, 'a.txt'), 'was');
    writeFileSync(log, 'a line\n');
    disk.grows = (src: string) => src === log;
    const { id, bus } = await ranOver(dir, () => { writeFileSync(join(dir, 'a.txt'), 'now'); });
    expect(await putProjectBack({ id }, bus)).toEqual({ ok: true, value: '' });
    expect([readFileSync(join(dir, 'a.txt'), 'utf8'), readFileSync(log, 'utf8')]).toEqual(['was', 'a line\nand a line more\n']);
  });

  it('puts a file back over the file there by a rename, never removing it first', async () => {
    const dir = await folder();
    writeFileSync(join(dir, 'a.txt'), 'was');
    await backAfter(dir, () => { writeFileSync(join(dir, 'a.txt'), 'now'); });
    expect([readFileSync(join(dir, 'a.txt'), 'utf8'), readdirSync(dir), disk.removed.includes(join(dir, 'a.txt'))]).toEqual(['was', ['a.txt'], false]);
  });

  it('leaves the file there as it is, with no half copy beside it, where the copy back stops halfway', async () => {
    const dir = await folder();
    writeFileSync(join(dir, 'a.txt'), 'was');
    const { id, bus } = await ranOver(dir, () => { writeFileSync(join(dir, 'a.txt'), 'now'); });
    disk.cuts = (src: string) => src.endsWith('a.txt');
    const back = await putProjectBack({ id }, bus);
    expect([back.ok, readdirSync(dir), readFileSync(join(dir, 'a.txt'), 'utf8')]).toEqual([false, ['a.txt'], 'now']);
  });
});

// A person's lock (`chflags uchg`) rides along on an APFS clone, and every later removal of that copy is refused; a file
// they cannot read refused the whole copy. Neither may cost the rest its `^Z`, nor fail a card or a command.
describe('an undo snapshot beside a locked or unreadable file', () => {
  const shut: string[] = [];
  const flags = (path: string, to: 'uchg' | 'nouchg'): void => { execFileSync('/usr/bin/chflags', [to, path]); };
  /** The person's lock, and the clone of it, which keeps the flag as APFS does; lifted when the case ends. */
  const lock = (path: string): void => {
    flags(path, 'uchg');
    onTestFinished(() => { if (existsSync(path)) flags(path, 'nouchg'); });
  };
  const shutOff = (path: string): void => { chmodSync(path, 0); shut.push(path); };
  afterEach(() => { for (const path of shut.splice(0)) chmodSync(path, 0o700); });
  /** chmod 000 keeps nobody out who runs as root, as a CI runner may. */
  const asRoot = process.getuid?.() === 0;
  /** `chflags` is macOS's, and a flag is set on the host's own disk. */
  const onMac = it.runIf(process.platform === 'darwin' && !insideJail());
  const onMacUnlessRoot = it.runIf(process.platform === 'darwin' && !insideJail() && !asRoot);
  /** A folder holding `names`, the person's `INV.pdf` locked and `unreadable` shut, kept on a disk that clones. */
  const lockedKept = async (names: readonly string[], unreadable: readonly string[] = []) => {
    disk.clones = true;
    const dir = await folder();
    for (const name of names) writeFileSync(join(dir, name), name);
    lock(join(dir, 'INV.pdf'));
    for (const name of unreadable) shutOff(join(dir, name));
    const { bus, seen } = recording(), snap = await kept(dir);
    lock(join(snap.dir, 'INV.pdf'));
    /** Its `^Z`, once the line is settled. */
    const undo = async () => { const ran = seen.find((e) => e.type === 'chat.ran'); return putProjectBack({ id: ran?.type === 'chat.ran' ? ran.id : '' }, bus); };
    return { dir, bus, snap, undo };
  };

  it('copies whole a file the disk refuses to clone with EPERM, which reads fine', async () => {
    Object.assign(disk, { clones: true, refuses: (src: string) => src.endsWith('b.txt') });
    const dir = await folder();
    for (const name of ['a.txt', 'b.txt']) writeFileSync(join(dir, name), name);
    const snap = await kept(dir);
    expect([snap.unkept, readFileSync(join(snap.dir, 'b.txt'), 'utf8')]).toEqual([[], 'b.txt']);
  });

  it.skipIf(asRoot)('leaves out a file and a folder that cannot be read, names them, and keeps the rest', async () => {
    const dir = await folder();
    for (const name of ['a.txt', 'secret.xlsx']) writeFileSync(join(dir, name), name);
    mkdirSync(join(dir, 'Private'));
    writeFileSync(join(dir, 'Private', 'inside.txt'), 'inside');
    shutOff(join(dir, 'secret.xlsx'));
    shutOff(join(dir, 'Private'));
    const snap = await kept(dir);
    expect([snap.unkept, uncopiedWhy(snap), readFileSync(join(snap.dir, 'a.txt'), 'utf8')]).toEqual([['Private', 'secret.xlsx'], 'no copy was kept for ^Z of Private, secret.xlsx', 'a.txt']);
  });

  onMac('removes a locked copy at settling and at its ^Z, and leaves the person’s lock as it was', async () => {
    const { dir, bus, snap, undo } = await lockedKept(['a.txt', 'INV.pdf']);
    writeFileSync(join(dir, 'a.txt'), 'changed');
    expect(await settleSnap(snap, 'the line', { bus, turnId: 't1' })).toBe(1);
    expect(existsSync(join(snap.dir, 'INV.pdf'))).toBe(false);
    expect(await undo()).toEqual({ ok: true, value: '' });
    expect([readFileSync(join(dir, 'a.txt'), 'utf8'), existsSync(snap.dir), execFileSync('ls', ['-lO', join(dir, 'INV.pdf')], { encoding: 'utf8' })]).toEqual(['a.txt', false, expect.stringContaining('uchg')]);
  });

  onMacUnlessRoot('keeps the rest beside a locked and an unreadable file together, and its ^Z puts back a locked file unlocked and deleted since', async () => {
    const { dir, bus, snap, undo } = await lockedKept(['a.txt', 'INV.pdf', 'Kopie.xlsx'], ['Kopie.xlsx']);
    expect(snap.unkept).toEqual(['Kopie.xlsx']);
    flags(join(dir, 'INV.pdf'), 'nouchg');
    rmSync(join(dir, 'INV.pdf'));
    expect(await settleSnap(snap, 'the line', { bus, turnId: 't1' })).toBe(1);
    expect(await undo()).toEqual({ ok: true, value: '' });
    expect([readFileSync(join(dir, 'INV.pdf'), 'utf8'), existsSync(snap.dir)]).toEqual(['INV.pdf', false]);
  });

  onMac('sweeps a day-old snapshot that holds a locked copy', async () => {
    const { dir, snap } = await lockedKept(['INV.pdf']);
    const old = new Date(Date.now() - 2 * 86_400_000);
    utimesSync(snap.dir, old, old);
    await takeSnap(dir);
    expect(existsSync(snap.dir)).toBe(false);
  });
});
