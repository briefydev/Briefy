// The user's other folders in the chat's state (task row 99): the growth notes sat in one of them while the chat ran in
// an empty one, and nothing told it they were there.
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { foldersText } from './front-folders.js';
import type { KnownRepo } from './repo-rows.js';

const row = (repo: string, name: string, gone = false): KnownRepo => ({ repo, name, parent: '', tasks: 0, aside: null, gone, live: 0 });

describe('foldersText', () => {
  it('names the other folders on disk, those keeping notes first with the files named, and never this one', () => {
    const notes = mkdtempSync(join(tmpdir(), 'folders-cv-'));
    writeFileSync(join(notes, 'AGENTS.md'), '# AGENTS.md\n\n## 1. Who\n\nVicky.\n\n## 8. Networking and growth\n\nReply early.\n');
    const here = mkdtempSync(join(tmpdir(), 'folders-here-'));
    const plain = mkdtempSync(join(tmpdir(), 'folders-plain-'));
    const known = [row(plain, 'admin'), row(here, 'p_new'), row(notes, 'cv'), row('/nowhere', 'old', true)];
    const [line] = foldersText({ elsewhere: { known: () => ok(known), chatted: () => [] }, cwd: here, repo: here });
    expect(line).toBe(`the user's other folders (read there when the line is about something this one does not hold): ${basename(notes)} (${notes}; its AGENTS.md covers: Who · Networking and growth); ${basename(plain)} (${plain})`);
  });

  it('names a folder with no git the user chatted in, first, though no config remembers it', () => {
    const cv = mkdtempSync(join(tmpdir(), 'folders-nogit-'));
    writeFileSync(join(cv, 'AGENTS.md'), '# Kestrel launch notes\n\nGrowth strategy, kept for any agent working here.\n');
    const here = mkdtempSync(join(tmpdir(), 'folders-here-'));
    const [line] = foldersText({ elsewhere: { known: () => ok([row(here, 'p_new')]), chatted: () => [cv, here] }, cwd: here });
    expect(line).toBe(`the user's other folders (read there when the line is about something this one does not hold): ${basename(cv)} (${cv}; its AGENTS.md covers: Kestrel launch notes · Growth strategy, kept for any agent working here.)`);
  });

  it('says nothing where the daemon knows no other folder, or cannot say', () => {
    const here = mkdtempSync(join(tmpdir(), 'folders-alone-'));
    expect(foldersText({ elsewhere: { known: () => ok([row(here, 'alone')]), chatted: () => [here] }, cwd: here })).toEqual([]);
    expect(foldersText({})).toEqual([]);
  });
});
