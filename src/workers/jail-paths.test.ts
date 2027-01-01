import { describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { toolCaches } from './jail-paths.js';
import { tempDir } from './fixture.js';

describe('the scratch past the project a jail opens', () => {
  it('opens the package managers’ download caches alone', async () => {
    const home = await tempDir();
    const all = ['Library/Caches/pip', 'Library/Caches/pypoetry/Cache', 'Library/Caches/Yarn', 'Library/Caches/pnpm', '.cache/pip', '.cache/uv', '.npm/_cacache', '.bun/install/cache', '.cargo/registry/cache', '.cargo/registry/index', 'go/pkg/mod/cache/download'];
    const not = ['Library/Caches/go-build', 'Library/Caches/ms-playwright', 'Library/Caches/com.apple.python', '.local/pipx', '.local/share/uv/tools', '.local/share/virtualenvs', '.cargo/git'];
    for (const d of [...all, ...not]) mkdirSync(join(home, d), { recursive: true });
    expect(toolCaches(home)).toEqual(all.map((d) => join(home, d)));
  });
});
