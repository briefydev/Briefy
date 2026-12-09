// Task row 7: the terminal you drive carries your own agent's config — your settings, skills and servers — minus
// how the CLI would sign in and the plugins it cannot load inside the jail; and what may hold your secrets is yours alone.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './fixture.js';
import { seedOwnConfig } from './own-config.js';

const developer = async (servers: Record<string, unknown> | null): Promise<string> => {
  const from = await tempDir();
  mkdirSync(join(from, '.claude', 'skills', 'deploy'), { recursive: true });
  writeFileSync(join(from, '.claude', 'skills', 'deploy', 'SKILL.md'), '# deploy');
  writeFileSync(join(from, '.claude', 'CLAUDE.md'), 'answer in plain words');
  writeFileSync(join(from, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark', env: { MY_TOKEN: 't' }, apiKeyHelper: '~/.claude/key.sh', enabledPlugins: { 'lsp@market': true }, hooks: { Stop: [] } }));
  if (servers !== null) writeFileSync(join(from, '.claude.json'), JSON.stringify({ mcpServers: servers, oauthAccount: { emailAddress: 'someone' } }));
  return from;
};

describe("the developer's own config, on the terminal they drive", () => {
  it('carries their settings, skills and memory, leaving out how the CLI signs in and the plugins it cannot load', async () => {
    const from = await developer(null);
    const home = await tempDir();
    expect(seedOwnConfig(home, from)).toBeNull();
    const settings: unknown = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
    expect(settings).toEqual({ theme: 'dark', env: { MY_TOKEN: 't' }, hooks: { Stop: [] } });
    expect(statSync(join(home, 'settings.json')).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(home, 'skills', 'deploy', 'SKILL.md'), 'utf8')).toBe('# deploy');
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('answer in plain words');
  });

  it('hands over their own MCP servers, and nothing else of the file that lists them', async () => {
    const servers = { docs: { command: 'docs-mcp', args: ['--port', '0'] } };
    const mcp = seedOwnConfig(await tempDir(), await developer(servers));
    expect(mcp).not.toBeNull();
    expect(JSON.parse(mcp ?? '')).toEqual({ mcpServers: servers });
    expect(mcp).not.toContain('someone');
  });
});
