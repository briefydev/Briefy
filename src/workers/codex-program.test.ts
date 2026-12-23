import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as bins from '../providers/cli-bins.js';
import { helperExplained, helperOf } from './codex-program.js';
import { codexAdapterFor } from './codex.js';
import { tempDir } from './fixture.js';
import { hostBackend, onHost } from './jail-fixture.js';
import { jailFor } from './jail.js';

/** Codex as its installer lays it out: the program and its helper in a release's folder, reached by a link. */
const installed = async (): Promise<{ readonly linked: string; readonly bin: string; readonly helper: string }> => {
  const root = realpathSync(await tempDir()), bin = join(root, 'release', 'bin'), helper = join(bin, 'codex-code-mode-host');
  mkdirSync(bin, { recursive: true });
  for (const file of [join(bin, 'codex'), helper]) { writeFileSync(file, '#!/bin/sh\n'); chmodSync(file, 0o755); }
  symlinkSync('release', join(root, 'current'));
  return { linked: join(root, 'current', 'bin', 'codex'), bin, helper };
};

afterEach(() => { vi.restoreAllMocks(); });

describe('the helper program beside Codex', () => {
  it('is found beside the program’s own file, and never through a link', async () => {
    const { linked, helper } = await installed(), other = realpathSync(await tempDir());
    writeFileSync(join(other, 'codex'), '');
    expect([await helperOf(linked), await helperOf(join(other, 'codex'))]).toEqual([helper, null]);
    symlinkSync(helper, join(other, 'codex-code-mode-host'));
    expect(await helperOf(join(other, 'codex'))).toBeNull();
  });

  it('is named with why and what to do on the error of a Codex that cannot reach it, and on no other', async () => {
    const { linked, bin, helper } = await installed(), lost = { type: 'error', message: `failed to spawn ${helper}: not found` } as const, other = { type: 'error', message: 'quota exhausted' } as const;
    const closed = helperExplained(linked, { reads: () => false }), open = helperExplained(linked, { reads: () => true });
    expect(await closed(lost)).toMatchObject({ ...lost, fault: { what: 'Codex cannot reach its helper program', fix: { again: true } } });
    expect(JSON.stringify(await closed(lost))).toContain(`(${bin})`);
    expect([await closed(other), await open(lost)]).toEqual([other, lost]);
  });

  onHost('runs in the worker’s jail, which reads that file and nothing beside it', async () => {
    const { linked, bin, helper } = await installed(), home = realpathSync(await tempDir()), worktree = realpathSync(await tempDir());
    // Where the installer puts it: a folder of your home that every jail closes, your login in it.
    const closed = join(home, '.codex'), at = (path: string): string => join(closed, path.slice(join(bin, '..', '..').length + 1));
    renameSync(join(bin, '..', '..'), closed);
    writeFileSync(join(closed, 'auth.json'), 'planted-login');
    writeFileSync(at(helper), '#!/bin/sh\necho helped\n');
    vi.spyOn(bins, 'codexBinary').mockReturnValue({ ok: true, value: at(linked) });
    const shared = await codexAdapterFor(null).shares?.(home) ?? [];
    expect(shared).toEqual([at(helper)]);
    const jail = jailFor({ backend: hostBackend(), worktree, home, writable: [], net: 'none', denied: [], guarded: [], vendor: [], shared });
    const run = (command: string, ...args: readonly string[]): { readonly status: number | null; readonly out: string } => { const on = jail.wrap(command, args), r = spawnSync(on.file, on.args, { encoding: 'utf8' }); return { status: r.status, out: r.stdout }; };
    expect(run(at(helper))).toEqual({ status: 0, out: 'helped\n' });
    for (const file of [join(closed, 'auth.json'), at(join(bin, 'codex'))]) expect(run('/bin/cat', file), file).toMatchObject({ out: '' });
    expect(jail.rules.reads(join(closed, 'auth.json'))).toBe(false);
  });
});
