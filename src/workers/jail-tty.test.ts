// The jail and a worker's own terminal (M17 17.2, R20 review): the profile admits ioctls on the one tty the
// wrapper learns and on /dev/tty, and on nothing else under /dev; the wrapper is a shell that asks its tty.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { WORKER } from '../core/budgets.js';
import { jailFor, seatbeltProfile, unjailed } from './jail.js';

const spec = { backend: 'seatbelt' as const, worktree: '/tmp/wt', writable: [], net: 'none' as const, home: homedir(), denied: [], guarded: [], vendor: [] };

describe('the jail and the tty', () => {
  it('admits ioctls on the marked tty and /dev/tty only, never on all of /dev, and never a pseudo-terminal', () => {
    const profile = seatbeltProfile(spec);
    expect(profile).toContain('(allow file-ioctl (literal "/dev/__briefy_tty__") (literal "/dev/tty"))');
    expect(profile).not.toContain('file-ioctl (subpath');
    expect(profile).not.toContain('pseudo-tty');
  });

  it('wraps a command on its own tty through a shell that learns the tty and writes it into the profile', () => {
    const jail = jailFor(spec);
    const on = jail.wrapOnTty('/bin/echo', ['hi']);
    // The scheduler step comes first (`nice -n N`), then the shell that learns the tty: zsh is told it ($TTY) where it
    // is, sh asks tty(1) — one process more on every open (task row 128).
    const zsh = existsSync('/bin/zsh');
    expect(on.file).toBe('nice');
    expect(on.args.slice(0, 3)).toEqual(['-n', String(WORKER.niceness), zsh ? '/bin/zsh' : '/bin/sh']);
    expect(on.args[4]).toContain(zsh ? '$TTY' : '$(tty)');
    expect(zsh ? on.args[6] : on.args[4]).toContain('/dev/__briefy_tty__');
    expect(on.args.slice(-2)).toEqual(['/bin/echo', 'hi']);
    expect(unjailed().wrapOnTty('/bin/echo', ['hi'])).toEqual({ file: '/bin/echo', args: ['hi'] });
  });
});
