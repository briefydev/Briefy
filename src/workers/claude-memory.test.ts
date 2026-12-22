// Task row 52: a room reads the memory your own CLI keeps for the repo — the folder the CLI's own key names,
// worked out the way the CLI works it out: from the repo's main checkout, never from the room's checkout.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { err } from '../core/result.js';
import type { RoomDoor } from './adapter.js';
import { projectKey, sharedMemoryOf } from './claude-memory.js';
import { pinFromRepo } from './daemon-git.js';
import { gitIn, tempDir, tempRepo } from './fixture.js';
import { memoryOf } from './pool-room.js';

describe('the folder name your own CLI gives a path', () => {
  it('is the path with every character but a letter or a digit a dash', () => {
    expect(projectKey('/Users/dev/my.repo_x')).toBe('-Users-dev-my-repo-x');
  });

  it('past 200 characters, is the first 200 and the hash of the path — the key 2.1.287 gave a long repo', () => {
    // Measured 2026-10-03 against a stand-in for the API on loopback, no model: the CLI run in a linked worktree of this
    // repo said its memory was at `projects/<this key>/memory`, the main checkout's key and not the worktree's.
    const repo = `/private/tmp/b52.HgEv/${'a'.repeat(100)}/${'b'.repeat(100)}/main-repo`;
    expect(projectKey(repo)).toBe(`-private-tmp-b52-HgEv-${'a'.repeat(100)}-${'b'.repeat(77)}-sfufd5`);
    // Out of the CLI's own functions (`k`, `Jx`, `tee` in the 2.1.287 binary), run on these paths: a letter past ASCII
    // is a dash too, and the hash runs over UTF-16 units.
    expect(projectKey('/Users/you/Documents/project')).toBe('-Users-you-Documents-project');
    const long = `/Users/someone/${'a-very-long-folder-name/'.repeat(9)}the repo é`;
    expect(projectKey(long)).toBe(`-Users-someone-${'a-very-long-folder-name-'.repeat(7)}a-very-long-folde-69oqkg`);
  });
});

/** A repo, a linked checkout of it the way Briefy cuts one (pinned), and a home of your own. */
const cut = async (): Promise<{ readonly repo: string; readonly checkout: string; readonly home: string }> => {
  const repo = await tempRepo();
  const checkout = join(await tempDir(), 'room-1');
  gitIn(repo, ['worktree', 'add', '-q', '--detach', checkout]);
  expect((await pinFromRepo(checkout, repo)).ok).toBe(true);
  return { repo, checkout, home: await tempDir() };
};

describe('the memory a room shares with your own CLI', () => {
  it("is your CLI's folder for the repo's main checkout, never the room's own — read only, so none until you keep one", async () => {
    const { repo, checkout, home } = await cut();
    const memory = join(home, '.claude', 'projects', realpathSync(repo).replaceAll(/[^A-Za-z0-9]/gu, '-'), 'memory');
    // A room only reads it (your word, 2026-10-03): with nothing of yours there, nothing is made in your home and the
    // room keeps a memory of its own.
    expect(sharedMemoryOf(checkout, home)).toBeNull();
    expect(existsSync(memory)).toBe(false);
    mkdirSync(memory, { recursive: true });
    expect(sharedMemoryOf(checkout, home)).toBe(memory);
  });

  it('is none for a checkout Briefy holds no pin for', async () => {
    expect(sharedMemoryOf(join(await tempDir(), 'unpinned'), await tempDir())).toBeNull();
  });

  it('is none where your own settings keep your memory in a folder of their own', async () => {
    const { checkout, home } = await cut();
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: '~/notes/memory' }));
    expect(sharedMemoryOf(checkout, home)).toBeNull();
  });

  it("is the door's for a room on any jail, Linux's too (task row 53), and none for a worker or a door that shares none", () => {
    const none: RoomDoor = { ready: () => Promise.resolve(err('unused')), open: () => { throw new Error('unused'); } };
    const door: RoomDoor = { ...none, memory: () => '/m' };
    const spawn = { session: 's', resume: false, cli: { file: '', version: '2.1.287', note: '' }, told: () => undefined, token: null };
    expect(memoryOf({ door, spawn }, '/w')).toBe('/m');
    expect(memoryOf(undefined, '/w')).toBeNull();
    expect(memoryOf({ door: none, spawn }, '/w')).toBeNull();
  });
});
