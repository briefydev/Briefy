// The first CLI's sessions on this machine, read on demand for the installed worker (`claude-sessions.ts`).
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { claudeSessions } from './claude-sessions.js';
import { tempDir } from './fixture.js';

const shuffled = vi.hoisted(() => ({ active: false }));
vi.mock('node:fs/promises', async (real) => {
  const { readdir, ...rest } = await real<typeof import('node:fs/promises')>();
  return {
    ...rest,
    readdir: async (dir: string) => {
      const names = await readdir(dir);
      return shuffled.active ? names.sort().reverse() : names;
    },
  };
});

const lines = (rows: readonly unknown[]): string => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

const SESSION = '123e4567-e89b-42d3-a456-426614174000';
const OTHER_SESSION = '123e4567-e89b-42d3-a456-426614174001';
const transcript = (home: string, folder: string, id: string, rows: readonly unknown[]): string => {
  const project = join(home, 'projects', folder);
  mkdirSync(project, { recursive: true });
  const file = join(project, `${id}.jsonl`);
  writeFileSync(file, lines(rows));
  utimesSync(file, new Date(1000), new Date(1000));
  return file;
};

describe('sessions read on demand for the installed worker', () => {
  it('enumerates rooms and nested sessions by name despite shuffled directory listings, keeping newest sessions first', async () => {
    const briefy = await tempDir();
    const first = join(briefy, 'vendor', 'room-1');
    const entries = [
      ['-Z', SESSION, 'Z first'],
      ['-Z', OTHER_SESSION, 'Z second'],
      ['-a', '123e4567-e89b-42d3-a456-426614174002', 'a first'],
      ['-a', '123e4567-e89b-42d3-a456-426614174003', 'a second'],
    ] as const;
    for (const [folder, id, word] of entries) {
      const file = transcript(first, folder, id, [{ type: 'user', message: { content: word } }]);
      if (word === 'a second') utimesSync(file, new Date(2000), new Date(2000));
    }
    transcript(join(briefy, 'vendor', 'claude-code-2'), '-Z', SESSION, [{ type: 'user', message: { content: 'worker 2' } }]);
    transcript(join(briefy, 'vendor', 'claude-code-1'), '-Z', SESSION, [{ type: 'user', message: { content: 'worker 1' } }]);
    const home = await tempDir();
    shuffled.active = true;
    try {
      expect(await claudeSessions(home, ['/Z'], { workers: join(briefy, 'vendor') })).toEqual([{ id: SESSION, summary: 'worker 1', at: 1000 }]);
      expect((await claudeSessions(first, ['/Z', '/a'])).map((session) => session.summary)).toEqual(['a second', 'Z first', 'Z second', 'a first']);
    } finally {
      shuffled.active = false;
    }
  });

  it('includes headless project and worktree sessions without interactive history, with current titles and newest first', async () => {
    const home = await tempDir();
    const workers = await tempDir();
    transcript(home, '-repo', SESSION, [
      { type: 'user', cwd: '/repo', message: { content: [{ type: 'text', text: 'fix the limiter' }] } },
      { type: 'summary', summary: 'Limiter fixed' },
      { type: 'custom-title', customTitle: 'Old title' },
      { type: 'custom-title', customTitle: 'My limiter task' },
    ]);
    const file = transcript(home, '-repo-wt', OTHER_SESSION, [{ type: 'user', cwd: '/repo-wt', message: { content: 'check the limiter' } }]);
    utimesSync(file, new Date(2000), new Date(2000));
    const privateFile = transcript(join(workers, 'claude-code-1'), '-repo-wt', OTHER_SESSION, [{ type: 'user', cwd: '/repo-wt', message: { content: 'older copy' } }]);
    utimesSync(privateFile, new Date(500), new Date(500));
    expect(await claudeSessions(home, ['/repo', '/repo-wt'], { workers })).toEqual([
      { id: OTHER_SESSION, summary: 'check the limiter', at: 2000 },
      { id: SESSION, summary: 'My limiter task', at: 1000 },
    ]);
    // A later request reads a rename that happened since the earlier one, without a watcher or warm CLI.
    writeFileSync(file, lines([{ type: 'user', cwd: '/repo-wt', message: { content: 'check the limiter' } }, { type: 'custom-title', customTitle: 'Renamed check' }]));
    utimesSync(file, new Date(3000), new Date(3000));
    expect(await claudeSessions(home, ['/repo-wt'])).toEqual([{ id: OTHER_SESSION, summary: 'Renamed check', at: 3000 }]);
  });

  it('keeps API-key worker sessions out of plan discovery for the same project', async () => {
    const home = await tempDir();
    const workers = await tempDir();
    transcript(join(workers, 'claude-code-1'), '-repo', SESSION, [{ type: 'user', cwd: '/repo', message: { content: 'plan task' } }]);
    transcript(join(workers, 'claude-code-key-2'), '-repo', OTHER_SESSION, [{ type: 'user', cwd: '/repo', message: { content: 'key task' } }]);
    expect(await claudeSessions(home, ['/repo'], { workers })).toEqual([{ id: SESSION, summary: 'plan task', at: 1000 }]);
  });

  it('checks transcript cwd when encoded folders collide, and reads hashed long project keys', async () => {
    const home = await tempDir();
    transcript(home, '-repo-a-b', SESSION, [{ type: 'user', cwd: '/repo/a_b', message: { content: 'another folder' } }]);
    transcript(home, '-repo-a-b', OTHER_SESSION, [{ type: 'user', cwd: '/repo/a-b', message: { content: 'the requested folder' } }]);
    expect(await claudeSessions(home, ['/repo/a-b'])).toEqual([{ id: OTHER_SESSION, summary: 'the requested folder', at: 1000 }]);
    const folder = `/${'a'.repeat(210)}`;
    transcript(home, `${folder.replace(/[^a-zA-Z0-9]/gu, '-').slice(0, 200)}-hash`, SESSION, [{ type: 'user', cwd: folder, message: { content: 'a long project path' } }]);
    expect(await claudeSessions(home, [folder])).toEqual([{ id: SESSION, summary: 'a long project path', at: 1000 }]);
  });

  it('returns no sessions for missing or empty transcripts and skips subagents and invalid session names', async () => {
    const home = await tempDir();
    expect(await claudeSessions(home, ['/repo'])).toEqual([]);
    transcript(home, '-repo', SESSION, []);
    transcript(home, '-repo', OTHER_SESSION, [{ type: 'user', isSidechain: true, cwd: '/repo', message: { content: 'a subagent' } }]);
    transcript(home, '-repo', 'not-a-session', [{ type: 'user', cwd: '/repo', message: { content: 'invalid id' } }]);
    expect(await claudeSessions(home, ['/repo'])).toEqual([]);
    expect(await claudeSessions(home, [])).toEqual([]);
  });

  it('rejects unusable paths and surfaces filesystem errors to the caller', async () => {
    const home = await tempDir();
    await expect(claudeSessions('relative-home', ['/repo'])).rejects.toThrow('absolute home and project folders');
    await expect(claudeSessions(home, ['relative-project'])).rejects.toThrow('absolute home and project folders');
    await expect(claudeSessions(home, ['/repo'], { workers: 'relative-workers' })).rejects.toThrow('absolute home and project folders');
    writeFileSync(join(home, 'projects'), 'not a directory');
    await expect(claudeSessions(home, ['/repo'])).rejects.toMatchObject({ code: 'ENOTDIR' });
  });
});
