import { describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sends, toolCaches } from './typed-reach.js';
import { tempDir } from '../workers/fixture.js';

describe('what a line reaches past the project', () => {
  it('reads a line that publishes, by each registry’s own words, and never one that only fetches', () => {
    const sending = ['npm publish', 'pnpm publish', 'yarn publish', 'bun publish', 'cargo publish', 'cargo yank --version 1.0.0', 'gem push x.gem', 'gem yank x', 'twine upload dist/*', 'poetry publish', 'uv publish', 'python3 -m twine upload dist/*', 'npm --tag beta publish', 'npm -w packages/core publish', 'pnpm --filter core publish', 'cargo +nightly publish'];
    expect(sending.filter((line) => sends(line.split(' ')) === undefined)).toEqual([]);
    expect(['npm install', 'go mod tidy', 'go install ./...', 'cargo build', 'pip install x', 'gh pr view 1'].filter((line) => sends(line.split(' ')) !== undefined)).toEqual([]);
  });

  it('opens the package managers’ download caches alone', async () => {
    const home = await tempDir();
    const all = ['Library/Caches/pip', 'Library/Caches/pypoetry/Cache', 'Library/Caches/Yarn', 'Library/Caches/pnpm', '.cache/pip', '.cache/uv', '.npm/_cacache', '.bun/install/cache', '.cargo/registry/cache', '.cargo/registry/index', 'go/pkg/mod/cache/download'];
    const not = ['Library/Caches/go-build', 'Library/Caches/ms-playwright', 'Library/Caches/com.apple.python', '.local/pipx', '.local/share/uv/tools', '.local/share/virtualenvs', '.cargo/git'];
    for (const d of [...all, ...not]) mkdirSync(join(home, d), { recursive: true });
    expect(toolCaches(home)).toEqual(all.map((d) => join(home, d)));
  });
});
