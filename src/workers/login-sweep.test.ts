// Task row 106 (D5): what earlier versions kept of your sign-ins is removed once, the keys you made stay, and it is said.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { doorsMap } from '../providers/openai-fixture.js';
import { tempDir } from './fixture.js';
import { clearOldLogins } from './login-sweep.js';

/** A Briefy home as an earlier version left it: copies in its agents' homes, and Copilot's own config beside one. */
const leftBehind = async (): Promise<string> => {
  const home = await tempDir();
  const files: Readonly<Record<string, string>> = {
    'vendor/claude-code-3/.credentials.json': '{"claudeAiOauth":{"accessToken":"x"}}',
    'vendor/claude-code-3/settings.json': '{}',
    'vendor/codex-7/auth.json': '{"tokens":{}}',
    'vendor/codex-7/briefy-room-ca.pem': 'cert',
    'vendor/codex-7/config.toml': 'model = "m"',
    'vendor/copilot-copy/config.json': '{"copilot_tokens":{"github.com:you":"gho_abcdefghijklmnopqrstuvwxyz123456"}}',
    'vendor/copilot-own/config.json': '{"trustedFolders":["/wt"]}',
    'vendor/cursor-2/cli-config.json': '{"authInfo":{"email":"you@example.com"}}',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(home, path, '..'), { recursive: true });
    writeFileSync(join(home, path), text);
  }
  return home;
};

describe('the sign-ins earlier versions kept', () => {
  it.each(['vendor', 'home'])('preserves a native sign-in reached through a linked %s directory', async (alias) => {
    const home = await tempDir(), profiles = await tempDir();
    const profile = join(profiles, 'briefy');
    mkdirSync(profile);
    writeFileSync(join(profile, 'auth.json'), 'synthetic working sign-in');
    const vendor = join(home, 'vendor');
    if (alias === 'vendor') symlinkSync(profiles, vendor);
    else {
      mkdirSync(vendor);
      symlinkSync(profile, join(vendor, 'codex-7'));
    }
    expect(await clearOldLogins({ home, store: doorsMap() })).toBeNull();
    expect(readFileSync(join(profile, 'auth.json'), 'utf8')).toBe('synthetic working sign-in');
  });

  it('are removed once — every copy, the Claude token, a Copilot token no one made for Briefy — and said', async () => {
    const home = await leftBehind();
    const store = doorsMap({ 'room-login:claude-code': 'sk-ant-oat01-old', 'room-login:copilot': 'gho_fromgh', 'room-login:gemini': 'AIza-kept' });
    const said = await clearOldLogins({ home, store });
    expect(said).toContain('removed 5 copies of your CLIs');
    expect(said).toContain('the Claude token you pasted for its rooms');
    expect(said).toContain('the GitHub token you gave Copilot rooms');
    const at = (p: string): boolean => existsSync(join(home, 'vendor', p));
    expect(['claude-code-3/.credentials.json', 'codex-7/auth.json', 'codex-7/briefy-room-ca.pem', 'copilot-copy/config.json', 'cursor-2/cli-config.json'].map(at)).toEqual([false, false, false, false, false]);
    // What is no login stays: settings, your Codex config, Copilot's own config with no token in it.
    expect(['claude-code-3/settings.json', 'codex-7/config.toml', 'copilot-own/config.json'].map(at)).toEqual([true, true, true]);
    expect([...store.left.keys()]).toEqual(['room-login:gemini']);
    expect(await clearOldLogins({ home, store })).toBeNull();
  });

  it('keeps a fine-grained token made for Briefy, and says nothing where nothing was kept', async () => {
    const store = doorsMap({ 'room-login:copilot': 'github_pat_madeforbriefy' });
    expect(await clearOldLogins({ home: await tempDir(), store })).toBeNull();
    expect(store.left.get('room-login:copilot')).toBe('github_pat_madeforbriefy');
  });
});
