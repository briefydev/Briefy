import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { act } from '../tools/act.js';
import { BORN, OWNER, ownChildren } from '../workers/owner-mark.js';
import { SEEN, showFile, type Shown } from './show-file.js';

afterEach(() => { vi.unstubAllEnvs(); });

/** A machine that records what it was asked to run, and answers as told: no program is started by these tests. */
const machine = (platform: NodeJS.Platform, o: { readonly env?: NodeJS.ProcessEnv; readonly fails?: string } = {}): { readonly there: Shown; readonly ran: string[][] } => {
  const ran: string[][] = [];
  const run: Shown['run'] = (file, args) => { ran.push([file, ...args]); return Promise.resolve(o.fails === undefined ? ok(null) : err(o.fails)); };
  return { there: { platform, env: o.env ?? {}, run }, ran };
};

/** A project folder with a made film in it, and a file beside the project that is none of its own. */
const project = async (): Promise<{ readonly root: string; readonly film: string; readonly outside: string }> => {
  const base = await realpath(await tempDir());
  const root = join(base, 'Coffee Cart\'s Opening');
  await mkdir(join(root, 'Exports', 'Drafts'), { recursive: true });
  const film = join(root, 'Exports', 'Drafts', 'reel v01.mp4');
  const outside = join(base, 'secret.txt');
  await Promise.all([writeFile(film, 'film'), writeFile(outside, 'not the project')]);
  return { root, film, outside };
};

// The owner, 2026-11-29: the chat ran `open -R` in its jailed shell, read exit 0 and said "Finder is open with the Reel
// selected". Nothing had opened, and no tool of its could open anything.
describe('a file of the project shown in the file manager', () => {
  it('opens it as the person would: nothing started from there, a terminal in an editor, is taken for Briefy’s own', async () => {
    const { root } = await project();
    const bin = await tempDir(), said = join(bin, 'said');
    for (const name of ['open', 'xdg-open']) await writeFile(join(bin, name), `#!/bin/sh\n/usr/bin/env > '${said}'\n`, { mode: 0o755 });
    for (const [name, value] of [['PATH', `${bin}:${process.env['PATH'] ?? ''}`], ['BRIEFY_OPEN_PAGES', undefined], [OWNER, undefined], [BORN, undefined]] as const) vi.stubEnv(name, value);
    ownChildren();
    await showFile(root, 'Exports');
    const names = readFileSync(said, 'utf8').split('\n').map((line) => line.split('=')[0]);
    expect([names.includes('PATH'), names.includes(OWNER), names.includes(BORN)]).toEqual([true, false, false]);
  });

  it('reveals the file in Finder on macOS, never opens it, and says what was asked — not that a window is open', async () => {
    const { root, film } = await project();
    const mac = machine('darwin');
    expect(await showFile(root, 'Exports/Drafts/reel v01.mp4', mac.there)).toBe(`asked Finder to show ${film}; nothing here sees whether its window opened`);
    // Step 5b: said in the answer, where the chat reads it after the ask, and no longer in the act's description.
    expect(SEEN).toBe('nothing here sees whether its window opened');
    expect(act.description).not.toContain('never that a window is open');
    // Quoted as a shell line would hold it, or the whole path: the same file, shown the same way.
    await showFile(root, `"${film}"`, mac.there);
    expect(mac.ran).toEqual([['open', '-R', film], ['open', '-R', film]]);
  });

  it('opens the project folder itself for a bare ask, and on Linux opens the folder a file is in', async () => {
    const { root, film } = await project();
    const [mac, linux] = [machine('darwin'), machine('linux')];
    expect(await showFile(root, '', mac.there)).toBe(`asked Finder to show ${root}; ${SEEN}`);
    expect(await showFile(root, film, linux.there)).toBe(`asked your file manager to show ${film}; ${SEEN}`);
    await showFile(root, 'Exports', linux.there);
    expect([mac.ran, linux.ran]).toEqual([[['open', root]], [['xdg-open', join(root, 'Exports', 'Drafts')], ['xdg-open', join(root, 'Exports')]]]);
  });

  // The owner, 2026-11-30: "open the Exports folder" selected the folder in its parent's window instead of opening it.
  it('opens a plain folder in Finder, and only reveals a file or a bundle `open` would start', async () => {
    const { root, film } = await project();
    await mkdir(join(root, 'Tools', 'Cutter.app'), { recursive: true });
    const mac = machine('darwin');
    for (const asked of ['Exports', 'Exports/Drafts/reel v01.mp4', 'Tools/Cutter.app']) await showFile(root, asked, mac.there);
    expect(mac.ran).toEqual([['open', join(root, 'Exports')], ['open', '-R', film], ['open', '-R', join(root, 'Tools', 'Cutter.app')]]);
  });

  it('shows nothing outside the project folder, by a path, by dots or through a link, and starts no program', async () => {
    const { root, outside } = await project();
    await symlink(outside, join(root, 'link.txt'));
    const mac = machine('darwin');
    const said = await Promise.all([outside, '../secret.txt', 'link.txt', '/etc/hosts'].map((asked) => showFile(root, asked, mac.there)));
    expect(said.filter((s) => s.includes('it is outside this project folder'))).toHaveLength(4);
    expect(await showFile(root, 'Exports/Final/none.mp4', mac.there)).toBe('nothing to show at Exports/Final/none.mp4 in this folder');
    expect(mac.ran).toEqual([]);
  });

  it('says the path and opens nothing on a drive of a throwaway home, and says a failure with where the file is', async () => {
    const { root, film } = await project();
    const [quiet, broken, other] = [machine('darwin', { env: { BRIEFY_OPEN_PAGES: 'never' } }), machine('darwin', { fails: 'LSOpenURLsWithRole() failed with error -10810' }), machine('win32')];
    expect(await showFile(root, film, quiet.there)).toBe(`not shown here: ${film}`);
    expect(await showFile(root, 'Exports/Drafts/reel v01.mp4', broken.there)).toBe(`could not show Exports/Drafts/reel v01.mp4 in Finder: LSOpenURLsWithRole() failed with error -10810 — it is at ${film}`);
    expect(await showFile(root, film, other.there)).toBe(`this machine has no file manager to show it in — it is at ${film}`);
    expect([quiet.ran, other.ran]).toEqual([[], []]);
  });
});
