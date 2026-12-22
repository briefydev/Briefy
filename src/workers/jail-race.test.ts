// 1.43 — the instant a lock file vanishes between two syscalls.
//
// `jail.ts`'s `real()` asked `existsSync` and then `realpathSync`: two calls with a gap. One of the paths every
// spawn resolves is `packed-refs.lock`, which exists only while a git command holds it — granted then, guarded now
// (`gitWritableOf`), resolved either way. A worker spawning as any git process dropped that lock saw the file, then failed to
// resolve it, and the ENOENT left `realpathSync` uncaught:
//
//   Error: ENOENT: no such file or directory, lstat '…/.git/packed-refs.lock'
//       at real (src/workers/jail.ts:87)  at paths  at seatbeltProfile  at jailFor  at spawn (pool.ts:143)
//
// **The race cannot be staged with real files**, and that is worth writing down rather than leaving the next
// reader to rediscover: there is no filesystem state in which `existsSync` succeeds and `realpathSync` then
// throws — a dangling symlink, a symlink loop and an unreadable parent all fail *both* calls. So the state is
// synthesised, which is exactly what it is: `existsSync` true and `realpathSync` throwing ENOENT for one path
// **is** the instant the lock disappeared. On the old line this file is red; on the new one it is green, with no
// race to wait for. `vendor-home.test.ts` mocks `node:child_process` and `node:os` for the same reason — a state
// you cannot reach for real — so this is the house's practice rather than a new one.
//
// It lives in its own file because the mock is module-wide: `jail.test.ts` drives real temp directories and a
// real git repo, and a mocked `node:fs` underneath it would break every one of those.
import { existsSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { seatbeltProfile, type JailSpec } from './jail.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, existsSync: vi.fn(actual.existsSync), realpathSync: vi.fn(actual.realpathSync) };
});

/** The real implementations, so every path but the raced one behaves exactly as it does in the product: this
 *  case is about one lock file, not about a filesystem that has stopped working. */
const fs = await vi.importActual<typeof import('node:fs')>('node:fs');

const LOCK = '/repo/.git/packed-refs.lock';
const RESOLVED = '/private/repo/.git/packed-refs.lock';

const spec = (over: Partial<JailSpec> = {}): JailSpec => ({ backend: 'seatbelt', worktree: '/wt/task-1', writable: [LOCK], net: 'none', home: '/home/dev', denied: [], guarded: [], vendor: [], ...over });

const enoent = (path: string): Error => Object.assign(new Error(`ENOENT: no such file or directory, lstat '${path}'`), { code: 'ENOENT', errno: -2, syscall: 'lstat', path });

/** What `realpathSync` answers for the raced path; every other path is resolved for real. Written as one
 *  implementation the two cases share, so each says only which answer it wants (R7). */
const resolvesLockWith = (answer: () => string): void => {
  vi.mocked(existsSync).mockImplementation((p) => p === LOCK || fs.existsSync(p));
  // The lock's name, and the directory it is born in: a write root is resolved beside itself, never through its own
  // last step (§1.51), so the parent is where the kernel's spelling comes from.
  vi.mocked(realpathSync).mockImplementation((p) => (p === LOCK ? answer() : p === dirname(LOCK) ? dirname(answer()) : fs.realpathSync(p)));
};

describe('a writable path that vanishes while the jail profile is built', () => {
  it('is used as written rather than killing the spawn (1.43)', () => {
    // The race, exactly: the lock is there when it is checked and gone when it is resolved.
    resolvesLockWith(() => {
      throw enoent(LOCK);
    });

    expect(() => seatbeltProfile(spec())).not.toThrow();
    expect(seatbeltProfile(spec())).toContain(LOCK);
  });

  it('and is still resolved to the path the kernel matches when it is there (E55)', () => {
    // The other half, and the reason `real()` exists at all: `/var/folders` is `/private/var/folders` to
    // seatbelt, and a rule written for the symlink matches nothing — E55 found ten escapes through exactly that.
    // A "fix" that always returned the path it was given would pass the case above and reopen that hole.
    resolvesLockWith(() => RESOLVED);
    expect(seatbeltProfile(spec())).toContain(RESOLVED);
  });
});
