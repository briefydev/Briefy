import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureRepo } from './fixture.js';
import { repoNotes } from './repo-notes.js';

const repo = (files: Readonly<Record<string, string>>): Promise<string> => fixtureRepo(files, 'notes');

// Task row 95: the chat was told none of the repo's notes, and read a 67 KB file 6,000 characters at a time.
describe('the repo’s own notes, as the chat is told them', () => {
  it('reads every rules file of the developer’s own, Briefy’s managed section taken out', async () => {
    const dir = await repo({
      'AGENTS.md': '# agents\nrun bun test\n\n<!-- briefy:managed start -->\nBriefy’s compiled rules\n<!-- briefy:managed end -->\n',
      'CLAUDE.md': '# growth\nreplies 18:00-20:30 IST\n',
    });
    expect(repoNotes(dir)).toEqual([
      { name: 'AGENTS.md', text: '# agents\nrun bun test', lines: 2 },
      { name: 'CLAUDE.md', text: '# growth\nreplies 18:00-20:30 IST', lines: 2 },
    ]);
  });

  it('tells one text once, follows no link, and reads none where the repo keeps none', async () => {
    const dir = await repo({ 'AGENTS.md': 'same words\n', 'GEMINI.md': 'same words\n' });
    symlinkSync(join(dir, 'AGENTS.md'), join(dir, 'CLAUDE.md'));
    expect(repoNotes(dir).map((n) => n.name)).toEqual(['AGENTS.md']);
    expect(repoNotes(await repo({ 'README.md': '# not notes\n' }))).toEqual([]);
  });

  it('cuts at a whole line to fit, says where to read on, and tells nothing after the cut', async () => {
    const dir = await repo({ 'AGENTS.md': 'one\ntwo\nthree\nfour\n', 'CLAUDE.md': 'never reached\n' });
    expect(repoNotes(dir, dir, 9)).toEqual([{ name: 'AGENTS.md', text: 'one\ntwo', lines: 4, cutAt: 3 }]);
  });

  it('reads the root’s, then the opened folder’s where it is below the root, named from the root', async () => {
    const dir = await repo({ 'AGENTS.md': 'root notes\n', 'packages/app/AGENTS.md': 'app notes\n' });
    expect(repoNotes(dir, join(dir, 'packages', 'app')).map((n) => [n.name, n.text])).toEqual([
      ['AGENTS.md', 'root notes'],
      [join('packages', 'app', 'AGENTS.md'), 'app notes'],
    ]);
  });
});
