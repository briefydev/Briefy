import { describe, expect, it } from 'vitest';
import { contextSaid, type ContextDeps } from './context-said.js';
import type { ContextServer } from '../workers/context-servers.js';

const deps = (): ContextDeps & { readonly kept: () => readonly ContextServer[] } => {
  let servers: ContextServer[] = [];
  return { servers: () => servers, keep: (next) => ((servers = next), Promise.resolve()), kept: () => servers };
};

describe('/context', () => {
  it('adds a command server and a url server, lists them, and replaces one by name', async () => {
    const d = deps();
    expect(await contextSaid(d, ['add', 'code', 'index-server', '--mcp'])).toContain('code → index-server --mcp');
    await contextSaid(d, ['add', 'hosted', 'https://context.example/mcp']);
    await contextSaid(d, ['add', 'code', 'other', '--stdio']);
    expect(d.kept()).toEqual([{ name: 'hosted', command: [], url: 'https://context.example/mcp' }, { name: 'code', command: ['other', '--stdio'], url: '' }]);
    expect(await contextSaid(d, [])).toBe('hosted → https://context.example/mcp\ncode → other --stdio');
  });

  it('drops by name and says when there is none', async () => {
    const d = deps();
    await contextSaid(d, ['add', 'code', 'index-server']);
    expect(await contextSaid(d, ['drop', 'code'])).toContain('dropped');
    expect(d.kept()).toEqual([]);
    expect(await contextSaid(d, ['drop', 'code'])).toBe('no context server named code');
    expect(await contextSaid(d, [])).toContain('no context servers');
  });

  it('refuses Briefy’s own server name and a name with odd characters, and shows usage for a bare add', async () => {
    const d = deps();
    expect(await contextSaid(d, ['add', 'briefy', 'x'])).toContain('not a server name');
    expect(await contextSaid(d, ['add', 'a:b', 'x'])).toContain('not a server name');
    expect(await contextSaid(d, ['add', 'code'])).toContain('usage:');
    expect(d.kept()).toEqual([]);
  });
});
