// The place guard reads the folder and home and nothing else (proof run 12, 2026-09-26): under Bun, resolving
// `/home` opens an autofs mount macOS guards with a "network volume" privacy prompt, and the daemon's one thread
// waited on it until someone answered — the chat said "the daemon is gone" and no goal was filed.
import type { PathLike } from 'node:fs';
import type * as Fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { refusedPlace } from './refuse-init.js';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const resolved: string[] = [];
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>();
  const native = (p: PathLike): string => {
    resolved.push(String(p));
    return fs.realpathSync.native(p);
  };
  const plain = Object.assign((p: PathLike): string => {
    resolved.push(String(p));
    return fs.realpathSync(p);
  }, { native });
  return { ...fs, realpathSync: plain };
});

describe('the place guard', () => {
  it('resolves the folder and home, never a name of the machine’s or of home’s', () => {
    const home = mkdtempSync(join(tmpdir(), 'briefy-reads-'));
    const project = join(home, 'code', 'site');
    mkdirSync(project, { recursive: true });
    resolved.length = 0;
    expect(refusedPlace(project, home)).toBeNull();
    expect([...resolved].sort()).toEqual([home, project].sort());
  });

  it('still refuses the machine’s own places, by their names', () => {
    resolved.length = 0;
    expect(refusedPlace('/Users', '/Users/nobody')).toContain('belongs to the machine');
    expect(refusedPlace('/Volumes/Backup', '/Users/nobody')).toContain('a whole disk');
    expect(resolved.some((p) => p === '/home' || p.startsWith('/home/'))).toBe(false);
  });
});
