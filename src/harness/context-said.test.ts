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
    expect((await contextSaid(d, [])).split('\n').map((line) => line.split(' · ')[0])).toEqual(['hosted → https://context.example/mcp', 'code → other --stdio']);
  });

  it('records a server added on the user’s own command as theirs, and one added again from elsewhere as not', async () => {
    const d = deps(), added = async (from: ContextDeps): Promise<unknown> => { await contextSaid(from, ['add', 'code', 'index-server']); return d.kept().map((s) => s.here); };
    expect([await added(d), await added({ ...d, here: true }), await added(d)]).toEqual([[undefined], [true], [undefined]]);
  });

  it('says which servers the user’s own work goes without, as one is added and in the list', async () => {
    const d = deps(), without = 'not added by you at this machine';
    const said = [await contextSaid(d, ['add', 'code', 'index-server']), await contextSaid({ ...d, here: true }, ['add', 'mine', 'own-index']), ...(await contextSaid(d, [])).split('\n')];
    expect(said.map((line) => [line.split(' → ')[0], line.includes(without)])).toEqual([['code', true], ['mine', false], ['code', true], ['mine', false]]);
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
