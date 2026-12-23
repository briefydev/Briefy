// The one runner of `gh`: what it is handed reaches the program, a secret in the words it posts hidden.
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, vi } from 'vitest';
import { onHost } from '../workers/jail-fixture.js';
import { gh } from './gh.js';

afterEach(() => { vi.unstubAllEnvs(); });

describe('gh', () => {
  onHost('posts words with a secret in them hidden, and does not hold the post', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-door-')), program = join(dir, 'gh');
    writeFileSync(program, '#!/bin/sh\nprintf \'%s\\n\' "$@"\n');
    chmodSync(program, 0o755);
    vi.stubEnv('PATH', `${dir}${delimiter}${process.env['PATH'] ?? ''}`);
    expect(await gh(dir, ['pr', 'comment', '7', '--body', `it met ghp_${'a'.repeat(36)} once`])).toEqual({ ok: true, value: 'pr\ncomment\n7\n--body\nit met [secret hidden] once\n' });
  });
});
