// Where Briefy starts a project for a person who dropped files where no project lives, and what it calls it (the owner,
// 2026-11-29): every project in Briefy, named as the chat said it, else by the day — never a guess at the kind of work.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FILES_FOLDER, finderWords, folderName, newProjectName, projectFor } from './project-place.js';

const home = '/Users/someone';
const day = new Date(2026, 10, 29, 12).getTime();

describe('a new project, before it is made', () => {
  it('is named as the chat said it, else by the day', () => {
    expect(projectFor('Spring Sale', { home, at: day }).name).toBe('Spring Sale');
    expect(['', '  ', '/:'].map((said) => projectFor(said, { home, at: day }).name)).toEqual(['Project 2026-11-29', 'Project 2026-11-29', 'Project 2026-11-29']);
  });

  // A clip, or a film asked for in words, went to Movies › Briefy and its clips to Footage; nothing reads the kind now.
  it('goes in Briefy whatever the work is, and keeps every dropped file in one Files folder', () => {
    const film = projectFor('Wedding film', { home, at: day });
    expect([film.root, film.name, FILES_FOLDER]).toEqual([join(home, 'Briefy'), 'Wedding film', 'Files']);
    expect(finderWords(join(film.root, 'Wedding film'), home)).toBe('Briefy › Wedding film');
  });

  // The delegate's `project`: `new: <name>` names the new project, bare `new` leaves it to the day, anything else is a
  // project made before, by its name.
  it('reads a new project and its name off the delegate\'s project', () => {
    expect(['new: Wedding film', 'New:  Spring Sale ', 'new', 'new:', 'Spring Sale', 'newsletter'].map(newProjectName)).toEqual(['Wedding film', 'Spring Sale', '', '', null, null]);
  });

  it('takes a typed name as a folder can hold it', () => {
    expect(folderName('  Spring/Sale: 2026 ')).toBe('Spring Sale 2026');
    expect(folderName('.hidden')).toBe('hidden');
    expect(folderName('A launch film for the whole spring collection of shoes')).toBe('A launch film for the whole spring');
  });
});
