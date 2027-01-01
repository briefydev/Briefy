import { describe, expect, it } from 'vitest';
import { sends } from './typed-reach.js';

describe('what a line reaches past the project', () => {
  it('reads a line that publishes, by each registry’s own words, and never one that only fetches', () => {
    const sending = ['npm publish', 'pnpm publish', 'yarn publish', 'bun publish', 'cargo publish', 'cargo yank --version 1.0.0', 'gem push x.gem', 'gem yank x', 'twine upload dist/*', 'poetry publish', 'uv publish', 'python3 -m twine upload dist/*', 'npm --tag beta publish', 'npm -w packages/core publish', 'pnpm --filter core publish', 'cargo +nightly publish'];
    expect(sending.filter((line) => sends(line.split(' ')) === undefined)).toEqual([]);
    expect(['npm install', 'go mod tidy', 'go install ./...', 'cargo build', 'pip install x', 'gh pr view 1'].filter((line) => sends(line.split(' ')) !== undefined)).toEqual([]);
  });
});
