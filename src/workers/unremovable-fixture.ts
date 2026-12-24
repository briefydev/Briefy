// Test-only: a folder whose own entries cannot be removed, as Go's module cache is, and what is said of it.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import * as logged from '../core/log.js';

/** A folder nothing in can be removed from, and one that can. */
const READ_ONLY = 0o555;
const WRITABLE = 0o755;
const SAID_WITHIN_MS = 5000;
const A_BEAT_MS = 50;

/** Puts a read-only folder in `dir`, runs `work`, which sets `dir` aside, and answers how many removals the log says
 *  failed and how many rejections nothing handled: one of those ends the daemon (`core/crash.ts`). */
export const readOnlyInside = async (dir: string, work: () => unknown): Promise<{ readonly said: number; readonly unhandled: number }> => {
  const lock = join(dir, 'read-only'), unhandled = vi.fn(), log = vi.spyOn(logged, 'log').mockReturnValue();
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'kept.js'), '');
  chmodSync(lock, READ_ONLY);
  process.on('unhandledRejection', unhandled);
  const told = (): readonly string[] => log.mock.calls.flatMap(([line]) => /^could not remove (.*?), which Briefy had set aside: ./u.exec(line)?.[1] ?? []);
  try {
    await work();
    await vi.waitFor(() => { expect(told().length + unhandled.mock.calls.length).toBeGreaterThan(0); }, SAID_WITHIN_MS);
    // A second word for the same folder would come with the next turn of the loop.
    await new Promise((resolve) => { setTimeout(resolve, A_BEAT_MS); });
    const left = told();
    expect(left.map((at) => existsSync(join(at, 'read-only', 'kept.js')))).toEqual(left.map(() => true));
    for (const at of left) {
      chmodSync(join(at, 'read-only'), WRITABLE);
      rmSync(at, { recursive: true });
    }
    return { said: left.length, unhandled: unhandled.mock.calls.length };
  } finally {
    process.off('unhandledRejection', unhandled);
    log.mockRestore();
  }
};
