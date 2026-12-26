// An entry lent to a file of the user's own: there while a session needs it, and every byte as it was afterwards.
import { describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { value } from '../harness/restart-proof-fixture.js';
import { paths } from '../core/paths.js';
import { CURSOR_HOOK } from './cursor-own.js';
import { tempDir } from './fixture.js';
import { lend, lentBack, type LentEntry } from './lent-entry.js';

const THEIRS = '{\n  "version": 1,\n  "hooks": { "preToolUse": [ { "command": "./mine.sh" } ] }\n}\n';
/** A settings file of the user's in a folder of its own, null for none. */
const lending = async (text: string | null) => {
  const dir = await tempDir(), e: LentEntry = { ...CURSOR_HOOK, cli: basename(dir), file: join(dir, 'hooks.json') };
  if (text !== null) writeFileSync(e.file, text);
  const now = (): string | null => (existsSync(e.file) ? readFileSync(e.file, 'utf8') : null), marks = join(paths.home, 'lent', e.cli);
  return { dir, e, now, has: () => now()?.includes('BRIEFY_CURSOR_HOOK') === true, marks, held: () => readdirSync(marks).filter((name) => name.endsWith('.held')) };
};

describe('an entry lent to a file of the user’s', () => {
  it.each([['no file', null], ['an empty file', ''], ['a file with no hooks', '{"version":1}'], ['the user’s own hooks', THEIRS]])('is there for the session, and leaves %s as it was', async (_what, text) => {
    const f = await lending(text), lent = value(await lend(f.e));
    expect(f.has()).toBe(true);
    if (text === THEIRS) expect(f.now()).toContain('./mine.sh');
    expect([await lent.close(), f.now(), f.held()]).toEqual([{ ok: true, value: undefined }, text, []]);
  });

  it.each(['not JSON', '{"hooks":{}}', '{"version":1,"hooks":[]}'])('is not put in a file of another shape, which stays as it was: %s', async (text) => {
    const f = await lending(text);
    expect([(await lend(f.e)).ok, f.now(), f.held()]).toEqual([false, text, []]);
  });

  it('is not put where the file cannot be read, or is a link that leads nowhere', async () => {
    const folder = await lending(null), link = await lending(null);
    mkdirSync(folder.e.file);
    symlinkSync(join(link.dir, 'gone.json'), link.e.file);
    expect([(await lend(folder.e)).ok, (await lend(link.e)).ok]).toEqual([false, false]);
    expect([lstatSync(folder.e.file).isDirectory(), lstatSync(link.e.file).isSymbolicLink(), readdirSync(link.dir)]).toEqual([true, true, ['hooks.json']]);
  });

  it('goes through a link to the file it names, and leaves the link', async () => {
    const f = await lending(null), real = join(f.dir, 'dotfiles.json');
    writeFileSync(real, THEIRS);
    symlinkSync(real, f.e.file);
    const lent = value(await lend(f.e));
    expect(readFileSync(real, 'utf8')).toContain('BRIEFY_CURSOR_HOOK');
    await lent.close();
    expect([lstatSync(f.e.file).isSymbolicLink(), readFileSync(real, 'utf8')]).toEqual([true, THEIRS]);
  });

  it('is put back on what another program wrote without it, and no more once its session ended', async () => {
    const f = await lending(THEIRS), lent = value(await lend(f.e)), theirs = THEIRS.replace('./mine.sh', './newer.sh');
    writeFileSync(f.e.file, theirs);
    expect([await lent.back(), f.has(), f.now()?.includes('./newer.sh')]).toEqual([{ ok: true, value: undefined }, true, true]);
    const put = f.now();
    expect([await lent.back(), f.now()]).toEqual([{ ok: true, value: undefined }, put]);
    await lent.close();
    expect([await lent.back(), f.now()]).toEqual([{ ok: true, value: undefined }, theirs]);
  });

  it('goes alone where the user changed the file meanwhile, and leaves one it is no longer in', async () => {
    const f = await lending(THEIRS), lent = value(await lend(f.e));
    writeFileSync(f.e.file, (f.now() ?? '').replace('./mine.sh', './newer.sh'));
    await lent.close();
    expect(f.now()).toBe(THEIRS.replace('./mine.sh', './newer.sh'));
    const dropped = THEIRS.replace('./mine.sh', './newest.sh'), next = value(await lend(f.e));
    writeFileSync(f.e.file, dropped);
    await next.close();
    expect(f.now()).toBe(dropped);
  });

  it('stays until the last of two sessions ends, and is there once', async () => {
    const f = await lending(THEIRS), [one, two] = await Promise.all([lend(f.e), lend(f.e)]);
    expect((f.now() ?? '').split('"timeout"')).toHaveLength(2);
    await value(one).close();
    expect(f.has()).toBe(true);
    await Promise.all([value(two).close(), value(two).close()]);
    expect([f.now(), f.held()]).toEqual([THEIRS, []]);
  });

  it('that a Briefy left as it crashed is taken out at the next start, and never while a session holds it', async () => {
    const f = await lending(THEIRS);
    mkdirSync(f.marks, { recursive: true });
    // What a process that is gone leaves: the entry, and a mark that nobody holds.
    const crashed = (): void => { writeFileSync(f.e.file, f.e.put(THEIRS) ?? ''); writeFileSync(join(f.marks, 'gone.held'), ''); };
    crashed();
    const lent = value(await lend(f.e));
    expect([await lentBack(f.e), f.has()]).toEqual([{ ok: true, value: undefined }, true]);
    await lent.close();
    expect([f.now(), f.held()]).toEqual([THEIRS, []]);
    crashed();
    expect([await lentBack(f.e), f.now(), f.held()]).toEqual([{ ok: true, value: undefined }, THEIRS, []]);
  });

  it('keeps its mark where it could not be taken out, so the next start tries again', async () => {
    const f = await lending(THEIRS), lent = value(await lend(f.e));
    writeFileSync(f.e.file, '{ half');
    expect([(await lent.close()).ok, f.now(), f.held().length]).toEqual([false, '{ half', 1]);
    writeFileSync(f.e.file, f.e.put(THEIRS) ?? '');
    expect([(await lentBack(f.e)).ok, f.now(), f.held()]).toEqual([true, THEIRS, []]);
  });
});
