// `^A o` (plan step 2b): where a worker's checkout opens — the editor you are in, the one you named, one on the PATH,
// an installed app, your terminal editor, the file manager — read from the environment and the disk alone.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCheckout, openPicture, openerFor } from './open-in.js';
import { ok } from '../core/result.js';
import type { Client, There } from '../ui/client.js';
import { FAILED, type Tell } from '../ui/live.js';
import { pngOf } from '../evals/png-fixture.js';

const DIR = '/w/7';
const MAC = { platform: 'darwin' as const, exists: (): boolean => false };
const LINUX = { platform: 'linux' as const, exists: (): boolean => false };

describe('where a checkout opens', () => {
  it('opens in the editor app this terminal runs inside, by its bundle id', () => {
    expect(openerFor(DIR, { ...MAC, env: { __CFBundleIdentifier: 'com.todesktop.230313mzl4w4u92', VISUAL: 'vim' } })).toEqual({ how: 'window', program: { command: 'open', args: ['-b', 'com.todesktop.230313mzl4w4u92', DIR] }, name: 'Cursor' });
  });

  it('takes the windowed editor $VISUAL names, less its wait', () => {
    expect(openerFor(DIR, { ...LINUX, env: { VISUAL: 'code --wait --new-window' } })).toEqual({ how: 'window', program: { command: 'code', args: ['--new-window', DIR] }, name: 'VS Code' });
  });

  it('prefers an editor with a window on the PATH over a terminal editor that is only git\'s', () => {
    const exists = (p: string): boolean => p === '/usr/local/bin/zed';
    expect(openerFor(DIR, { platform: 'linux', exists, env: { EDITOR: 'vim', PATH: '/usr/bin:/usr/local/bin' } })).toEqual({ how: 'window', program: { command: 'zed', args: [DIR] }, name: 'Zed' });
  });

  it('finds an installed app on macOS when none of its commands is on the PATH', () => {
    const exists = (p: string): boolean => p === '/Applications/Visual Studio Code.app';
    expect(openerFor(DIR, { platform: 'darwin', exists, env: { HOME: '/Users/a', PATH: '/usr/bin' } })).toEqual({ how: 'window', program: { command: 'open', args: ['-a', '/Applications/Visual Studio Code.app', DIR] }, name: 'VS Code' });
  });

  it('hands the terminal to your terminal editor when there is no other; else the file manager', () => {
    expect(openerFor(DIR, { ...LINUX, env: { EDITOR: 'nvim -p' } })).toEqual({ how: 'terminal', program: { command: 'nvim', args: ['-p', DIR] }, name: 'nvim' });
    expect(openerFor(DIR, { ...MAC, env: {} })).toEqual({ how: 'window', program: { command: 'open', args: [DIR] }, name: 'Finder' });
    expect(openerFor(DIR, { ...LINUX, env: {} })).toEqual({ how: 'window', program: { command: 'xdg-open', args: [DIR] }, name: 'the file manager' });
  });
});

// `briefy --host`: the checkout is on the daemon's other machine. Nothing here is asked about the path and nothing here
// is opened on it — an editor handed it would open nothing, or a different folder that happens to share it.
describe('a checkout on the daemon\'s other machine', () => {
  it('is said with where it is, and nothing is handed the terminal', async () => {
    const said: string[] = [];
    const handed: string[] = [];
    const row = { id: '7', at: 1, updatedAt: 1, brief: 'b', mode: 'auto-edits', state: 'running', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: '/home/far/.briefy/worktrees/demo/task-7' };
    const client: Client = { call: () => Promise.resolve(ok([row])), attach: () => undefined, onEvent: () => () => undefined, close: () => undefined };
    const there: There = { target: 'box', home: '/home/far', run: (p) => p, edit: (args) => ({ command: 'vi', args }) };
    const io = { handOver: (p: { readonly command: string }) => { handed.push(p.command); return Promise.resolve(ok(0)); } };
    await openCheckout({ client, io, say: (t) => { said.push(t); }, env: { EDITOR: 'nvim' }, platform: 'linux', there }, '7');
    expect(said).toEqual(["#7's checkout is on box at /home/far/.briefy/worktrees/demo/task-7 — ^A o opens editors on this machine only; open it there (ssh box)"]);
    expect(handed).toEqual([]);
  });
});

// An inline picture pressed open (T18 row 9): only a PNG is written, and a refusal or a failed write is said as a
// failure. A throwaway drive's `BRIEFY_OPEN_PAGES=never` keeps the viewer shut, so a missing guard reads as `not opened here`.
describe('a picture pressed open', () => {
  const NEVER = { platform: 'linux' as const, env: { BRIEFY_OPEN_PAGES: 'never' } };
  const told = (): { readonly said: (readonly [string, string | undefined, unknown])[]; readonly say: Tell } => {
    const said: (readonly [string, string | undefined, unknown])[] = [];
    return { said, say: (t, undo, o) => { said.push([t, undo, o]); } };
  };

  it('refuses bytes that are not a PNG and writes nothing', () => {
    const home = mkdtempSync(join(tmpdir(), 'briefy-picture-'));
    try {
      const { said, say } = told();
      openPicture(Buffer.from('GIF89a\u0001\u0000\u0001\u0000').toString('base64'), { ...NEVER, home, say });
      expect(said).toEqual([['that picture is not a PNG — nothing was opened', '', FAILED]]);
      expect(existsSync(join(home, 'pictures'))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('says a write that failed, and opens nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-picture-'));
    try {
      // A home that is a file: the pictures folder cannot be made under it.
      const home = join(dir, 'home');
      writeFileSync(home, '');
      const { said, say } = told();
      openPicture(pngOf(2, 2, () => [0, 0, 255]).toString('base64'), { ...NEVER, home, say });
      expect(said).toEqual([[expect.stringMatching(/^could not write the picture to open it: ENOTDIR/u), '', FAILED]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
