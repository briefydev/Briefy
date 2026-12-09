// Where Briefy starts a project for a person who dropped files where no project lives, and what it calls it (the owner,
// 2026-11-29): films and Reels in Movies › Briefy, everything else in Briefy; each file in the folder for what it is.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { finderWords, folderName, FOLDER_OF, kindOf, projectFor } from './project-place.js';

const home = '/Users/someone';
const day = new Date(2026, 10, 29, 12).getTime();
const nameOf = (line: string): string => projectFor([line], [], { home, at: day }).name;

describe('a new project, before it is made', () => {
  it('is named in plain words: what it is for, else what it is, else its kind and the day', () => {
    expect(nameOf('make a 10 second title film for our spring sale')).toBe('Spring Sale');
    expect(nameOf('make a reel from these clips @~/Downloads/a.mov @~/Downloads/b.mov')).toBe('Reel 2026-11-29');
    expect(nameOf('update the budget spreadsheet @~/Downloads/q3.xlsx')).toBe('Budget');
    expect(nameOf('@~/Downloads/notes.pdf')).toBe('Project 2026-11-29');
  });

  // The walk, 2026-11-30: "…for Walk Test Bakery's opening" made "Walk Test Bakery's"; a possessive is the plain name.
  it('names a possessive by its plain name', () => {
    const names = ["Make a 15-second Instagram Reel for Walk Test Bakery's opening", 'a poster for the bakers’ market'].map(nameOf);
    expect(names).toEqual(['Walk Test Bakery', 'Bakers Market']);
    expect(names.filter((n) => /['’]/u.test(n)).length).toBe(0);
  });

  it('goes in Movies › Briefy for a film — a clip dropped, or a film asked for — and in Briefy for everything else', () => {
    const film = projectFor(['cut these together @~/Downloads/a.mov'], ['/Users/someone/Downloads/a.mov'], { home, at: day });
    const reel = projectFor(['make a reel for the launch'], [], { home, at: day });
    const sheet = projectFor(['tidy my budget @~/Downloads/q3.xlsx'], ['/Users/someone/Downloads/q3.xlsx'], { home, at: day });
    expect([film.root, reel.root, sheet.root]).toEqual([join(home, 'Movies', 'Briefy'), join(home, 'Movies', 'Briefy'), join(home, 'Briefy')]);
    expect([reel.name, sheet.name]).toEqual(['Launch', 'Budget']);
    expect(finderWords(join(film.root, 'Spring Sale'), home)).toBe('Movies › Briefy › Spring Sale');
  });

  it('puts each file in the folder for what it is', () => {
    expect(['a.MOV', 'song.m4a', 'IMG_0001.HEIC', 'q3.xlsx', 'README'].map((f) => FOLDER_OF[kindOf(f)])).toEqual(['Footage', 'Music', 'Sources', 'Sources', 'Sources']);
  });

  it('takes a typed name as a folder can hold it', () => {
    expect(folderName('  Spring/Sale: 2026 ')).toBe('Spring Sale 2026');
    expect(folderName('.hidden')).toBe('hidden');
    expect(folderName('A launch film for the whole spring collection of shoes')).toBe('A launch film for the whole spring');
  });
});
