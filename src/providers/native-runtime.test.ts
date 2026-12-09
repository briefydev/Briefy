// Exact executable identity is checked again on the next lease; a replacement or alias earns no lease.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { chmod, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { verifyRuntime } from './native-runtime.js';

describe('the pinned native runtime', () => {
  it('accepts exact bytes and refuses a later replacement, nonexecutable file and symlink', async () => {
    const root = await tempDir(), file = join(root, 'codex'), link = join(root, 'alias');
    const bytes = 'synthetic executable', digest = createHash('sha256').update(bytes).digest('hex');
    await writeFile(file, bytes, { mode: 0o500 });
    expect((await verifyRuntime(file, digest)).ok).toBe(true);
    await symlink(file, link); expect((await verifyRuntime(link, digest)).ok).toBe(false);
    await chmod(file, 0o600); expect((await verifyRuntime(file, digest)).ok).toBe(false);
    await writeFile(file, 'replacement'); await chmod(file, 0o500);
    expect((await verifyRuntime(file, digest)).ok).toBe(false);
  });
});
