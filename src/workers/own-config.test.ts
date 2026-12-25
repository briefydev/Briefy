// Task row 7: the terminal you drive carries your own agent's config — your settings, skills and servers — minus
// how the CLI would sign in and the plugins it cannot load inside the jail; and what may hold your secrets is yours alone.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './fixture.js';
import { paths, TOKEN_FILES } from '../core/paths.js';
import { mcpConfigFile, mcpFolder, seedOwnConfig, sweepMcpConfigs } from './own-config.js';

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
  it('carries their settings and memory, leaving out how the CLI signs in, the plugins it cannot load, and their skills, read where they live', async () => {
    const from = await developer(null);
    const home = await tempDir();
    expect(seedOwnConfig(home, from)).toBeNull();
    const settings: unknown = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
    expect(settings).toEqual({ theme: 'dark', env: { MY_TOKEN: 't' }, hooks: { Stop: [] } });
    expect(statSync(join(home, 'settings.json')).mode & 0o777).toBe(0o600);
    expect(existsSync(join(home, 'skills'))).toBe(false);
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('answer in plain words');
  });

  it('keeps each path rule with the paths it has where they keep their settings, and their other permissions as they are', async () => {
    const from = await developer(null), home = await tempDir(), kept = { defaultMode: 'plan', additionalDirectories: ['/work'] };
    writeFileSync(join(from, '.claude', 'settings.json'), JSON.stringify({ permissions: { ...kept, allow: ['Read(/notes/**)', 'Bash(ls)'], deny: ['Edit(/keys/**)', 'Read(//etc/**)', 'Read(~/x)'] } }));
    seedOwnConfig(home, from);
    const settings: unknown = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')), folder = join(from, '.claude');
    expect(settings).toEqual({ permissions: { ...kept, allow: [`Read(/${folder}/notes/**)`, 'Bash(ls)'], deny: [`Edit(/${folder}/keys/**)`, 'Read(//etc/**)', 'Read(~/x)'] } });
  });

  it('hands over their own MCP servers, and nothing else of the file that lists them', async () => {
    const servers = { docs: { command: 'docs-mcp', args: ['--port', '0'] } };
    const mcp = seedOwnConfig(await tempDir(), await developer(servers));
    expect(mcp).toEqual(servers);
    expect(JSON.stringify(mcp)).not.toContain('someone');
  });
});

describe('MCP servers handed to a CLI', () => {
  const servers = { docs: { command: 'docs-mcp', env: { DOCS_TOKEN: 'tok-1' } }, web: { type: 'http', url: 'https://web.example/mcp', headers: { Authorization: 'Bearer tok-2' } } };

  it('go in a file and a folder only you can read, in Briefy’s home, named on the command line by its path alone, gone once the session ends', async () => {
    await mcpFolder();
    const file = mcpConfigFile(servers), path = file.path ?? '';
    expect([dirname(path), file.flags]).toEqual([join(paths.home, TOKEN_FILES.servers), ['--mcp-config', path]]);
    expect([path, dirname(path)].map((at) => statSync(at).mode & 0o777)).toEqual([0o600, 0o700]);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ mcpServers: servers });
    await file.remove();
    expect(existsSync(path)).toBe(false);
    expect(mcpConfigFile({})).toMatchObject({ path: null, flags: [] });
  });

  it('are swept at the next start where a daemon that stopped left them, and kept where this one wrote them', async () => {
    await mcpFolder();
    const path = mcpConfigFile(servers).path ?? '';
    await sweepMcpConfigs(0);
    expect(existsSync(path)).toBe(true);
    await sweepMcpConfigs(Date.now() + 1000);
    expect(existsSync(path)).toBe(false);
  });

  it('are kept while the process that wrote them runs, and swept once it is gone, also where an older build put them', async () => {
    await mcpFolder();
    const at = (name: string): string => join(paths.home, TOKEN_FILES.servers, name), NO_PROCESS = 999_999_999;
    const running = at(`${String(process.ppid)}-a.json`), gone = at(`${String(NO_PROCESS)}-b.json`), older = join(paths.home, 'mcp-0a1b.json');
    for (const file of [running, gone, older]) writeFileSync(file, '{}');
    await sweepMcpConfigs(Date.now() + 1000);
    expect([running, gone, older].map((file) => existsSync(file))).toEqual([true, false, false]);
  });
});
