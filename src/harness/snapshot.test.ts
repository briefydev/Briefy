// The undo snapshot a line takes instead of a card (the review of #568): `^Z` never writes through a link, never takes
// the person's later work, keeps git-ignored files but not folders git ignores whole, never half restores, and its
// copies are swept a day on.
import { describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { paths } from '../core/paths.js';
import { fixtureRepo, tempDir } from '../workers/fixture.js';
import { EDITS, putProjectBack, settleSnap, takeSnap } from './snapshot.js';
import { recording } from './fixture.js';

const folder = async (): Promise<string> => realpathSync(await tempDir());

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
