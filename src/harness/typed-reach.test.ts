// The review of #572: the registries' proxy of a person's line lets that line through alone, to the registries alone,
// and a caller with no password, or a line that has ended, reaches nothing.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as loginMask from '../workers/login-mask.js';
import { connectVia } from '../workers/mask-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { onRegistry, registryWay, toolCaches } from './typed-reach.js';

await vi.hoisted(async () => (await import('../workers/door-fixture.js')).testDoorBlock());

/** The `name:password` a line's programs are told. */
const userOf = (env: Readonly<Record<string, string>>): string => {
  const url = new URL(env['HTTPS_PROXY'] ?? '');
  return `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
};

describe('the registries’ proxy of a typed line', () => {
  it('lets a line’s own password reach a registry alone, and refuses no password and an ended line', async () => {
    // A registry answered at the proxy's edge, in place of the network.
    vi.spyOn(loginMask, 'doorFor').mockImplementation((host) => (onRegistry(host) ? (socket) => { socket.destroy(); } : null));
    try {
      const way = await registryWay();
      if (way === null) throw new Error('the proxy did not listen');
      const user = userOf(way.env);
      const OPEN = 'HTTP/1.1 200 Connection Established', SHUT = 'HTTP/1.1 403 Forbidden';
      expect(await Promise.all(['pypi.org:443', 'api.github.com:443'].map((at) => connectVia(way.port, at, user)))).toEqual([OPEN, SHUT]);
      expect(await Promise.all(['pypi.org:443', 'github.com:443', 'api.openai.example:443'].map((at) => connectVia(way.port, at, '')))).toEqual([SHUT, SHUT, SHUT]);
      expect(await Promise.all(['proxy.golang.org:443', 'sum.golang.org:443'].map((at) => connectVia(way.port, at, user)))).toEqual([SHUT, SHUT]);
      const next = await registryWay();
      expect(next === null ? '' : userOf(next.env)).not.toBe(user);
      way.done();
      expect(await connectVia(way.port, 'pypi.org:443', user)).toBe(SHUT);
      next?.done();
    } finally { vi.restoreAllMocks(); }
  });

  it('opens the package managers’ download caches alone', async () => {
    const home = await tempDir();
    const all = ['Library/Caches/pip', 'Library/Caches/pypoetry/Cache', 'Library/Caches/Yarn', 'Library/Caches/pnpm', '.cache/pip', '.cache/uv', '.npm/_cacache', '.bun/install/cache', '.cargo/registry/cache', '.cargo/registry/index', 'go/pkg/mod/cache/download'];
    const not = ['Library/Caches/go-build', 'Library/Caches/ms-playwright', 'Library/Caches/com.apple.python', '.local/pipx', '.local/share/uv/tools', '.local/share/virtualenvs', '.cargo/git'];
    for (const d of [...all, ...not]) mkdirSync(join(home, d), { recursive: true });
    expect(toolCaches(home)).toEqual(all.map((d) => join(home, d)));
  });
});
