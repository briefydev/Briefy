import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { helperExplained, helperOf } from './codex-program.js';
import { tempDir } from './fixture.js';

/** Codex as its installer lays it out: the program and its helper in a release's folder, reached by a link. */
const installed = async (): Promise<{ readonly linked: string; readonly bin: string; readonly helper: string }> => {
  const root = realpathSync(await tempDir()), bin = join(root, 'release', 'bin'), helper = join(bin, 'codex-code-mode-host');
  mkdirSync(bin, { recursive: true });
  for (const file of [join(bin, 'codex'), helper]) { writeFileSync(file, '#!/bin/sh\n'); chmodSync(file, 0o755); }
  symlinkSync('release', join(root, 'current'));
  return { linked: join(root, 'current', 'bin', 'codex'), bin, helper };
};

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
});
