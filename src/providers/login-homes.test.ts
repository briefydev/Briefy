// Each CLI's home read as the CLI reads it, and the guard on the one fault that cost the owner real tokens: a test run
// that signed in with their logins (task row 83).
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { detectAuth } from './auth.js';
import { NATIVE_PROFILES, briefyCodexProfile, claudeHome, codexHome, codexProfile, raiseWalls, sharedLogin, walledHomes } from './login-homes.js';

describe('each CLI’s home, read as the CLI reads it', () => {
  it('keeps the person’s existing briefy profile exactly, with the default home unset or explicit', async () => {
    const home = realpathSync(await tempDir());
    const expected = { ok: true, value: join(home, NATIVE_PROFILES, 'codex', 'briefy') };
    expect(await briefyCodexProfile({ home, env: {}, create: false })).toEqual(expected);
    expect(await readdir(home)).toEqual([]);
    const profile = codexProfile('briefy', { home, env: {} });
    if (!profile.ok) throw new Error(profile.error);
    await writeFile(join(profile.value, 'preferences'), 'existing preferences');
    expect(await briefyCodexProfile({ home, env: {}, create: false })).toEqual(expected);
    expect(await briefyCodexProfile({ home, env: { BRIEFY_HOME: join(home, '.briefy') } })).toEqual(expected);
    expect(await readdir(profile.value)).toEqual(['preferences']);
    expect(await readFile(join(profile.value, 'preferences'), 'utf8')).toBe('existing preferences');
  });

  it('gives other homes stable separate profiles based on their real paths, including aliases', async () => {
    const home = realpathSync(await tempDir()), first = await tempDir(), second = await tempDir();
    const alias = join(home, 'alias');
    await symlink(first, alias);
    const profile = (briefy: string) => briefyCodexProfile({ home, env: { BRIEFY_HOME: briefy } });
    const expected = join(home, NATIVE_PROFILES, 'codex', `home-${createHash('sha256').update(realpathSync(first)).digest('hex').slice(0, 12)}`);
    expect(await briefyCodexProfile({ home, env: { BRIEFY_HOME: alias }, create: false })).toEqual({ ok: true, value: expected });
    expect(await readdir(home)).toEqual(['alias']);
    expect(await profile(first)).toEqual({ ok: true, value: expected });
    expect(await profile(alias)).toEqual(await profile(first));
    const other = await profile(second);
    expect(other.ok).toBe(true);
    if (!other.ok) throw new Error(other.error);
    expect(other.value).toMatch(/\/home-[a-f0-9]{12}$/u);
    expect(other.value).not.toBe(expected);
    expect(other.value).not.toBe(join(home, NATIVE_PROFILES, 'codex', 'briefy'));
    expect(await profile(first)).toEqual({ ok: true, value: expected });
    expect(await readdir(expected)).toEqual([]);
    expect(await readdir(other.value)).toEqual([]);
  });

  it('refuses unusable Briefy homes without creating a native profile', async () => {
    const home = await tempDir(), invalid = join(home, 'file');
    await writeFile(invalid, 'a file is not a home');
    for (const briefy of ['', 'relative', invalid, join(home, 'missing')]) {
      const profile = await briefyCodexProfile({ home, env: { BRIEFY_HOME: briefy } });
      expect(profile.ok).toBe(false);
      if (!profile.ok) expect(profile.error).toContain('BRIEFY_HOME');
    }
    expect(await readdir(home)).toEqual(['file']);
  });

  it('refuses linked profile parents before creating anything under the link', async () => {
    const home = realpathSync(await tempDir());
    const elsewhere = await tempDir();
    await mkdir(join(home, '.local'));
    await symlink(elsewhere, join(home, '.local', 'share'));
    expect(codexProfile('briefy', { home, env: {}, create: false }).ok).toBe(false);
    expect(codexProfile('briefy', { home, env: {} }).ok).toBe(false);
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it('refuses overlap with an ambient Codex home before either home exists', async () => {
    const home = await tempDir();
    const profile = join(home, NATIVE_PROFILES, 'codex', 'briefy');
    expect(codexProfile('briefy', { home, env: { CODEX_HOME: join(profile, 'future-user-login') } }).ok).toBe(false);
    expect(await readdir(home)).toEqual([]);
  });

  it('is the variable where it is set, and the default where it is unset or empty', () => {
    expect([codexHome({ CODEX_HOME: '/x/cx' }, '/h'), codexHome({ CODEX_HOME: '' }, '/h'), codexHome({}, '/h')]).toEqual(['/x/cx', join('/h', '.codex'), join('/h', '.codex')]);
    expect([claudeHome({ CLAUDE_CONFIG_DIR: '/x/cc' }, '/h'), claudeHome({ CLAUDE_CONFIG_DIR: '' }, '/h')]).toEqual(['/x/cc', join('/h', '.claude')]);
  });

  // Task row 106: a CLI Briefy starts in a folder of its own is pointed at the login your own `claude` reads — the default
  // store, or the folder you moved it to — and a walled run's folder stays its only one.
  it('points a CLI in a folder of its own at the login your own claude reads, and never past a walled home', () => {
    expect(sharedLogin({})).toEqual({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '' });
    expect(sharedLogin({ CLAUDE_CONFIG_DIR: '' })).toEqual({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '' });
    expect(sharedLogin({ CLAUDE_CONFIG_DIR: '/x/cc' })).toEqual({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '/x/cc' });
    // Your own switch, set before Briefy started — empty included, which the CLI reads as "not moved" — stands.
    expect(sharedLogin({ CLAUDE_CONFIG_DIR: '/x/cc', CLAUDE_SECURESTORAGE_CONFIG_DIR: '' })).toEqual({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '' });
    expect(sharedLogin({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '/y/kept' })).toEqual({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '/y/kept' });
  });

  it('keeps this test run walled: the switch names the walled home, never the default store', () => {
    expect(sharedLogin()['CLAUDE_SECURESTORAGE_CONFIG_DIR']).toBe(claudeHome());
    expect(sharedLogin()['CLAUDE_SECURESTORAGE_CONFIG_DIR']).not.toBe('');
  });

  // S192: naming the walls made them, so every load of `vitest.config.ts` left a root behind; raising them is its own step.
  it('names a run’s walls without making them, and raises them as folders that exist — Codex refuses a home that does not', async () => {
    const root = await tempDir();
    const homes = walledHomes(join(root, 'no-login'));
    expect(Object.keys(homes)).toEqual(['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']);
    // #581: Claude Code's login switch names the walled folder too, whatever switch the run was started with.
    expect(homes['CLAUDE_SECURESTORAGE_CONFIG_DIR']).toBe(homes['CLAUDE_CONFIG_DIR']);
    expect(sharedLogin({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '', ...homes })).toEqual({ CLAUDE_SECURESTORAGE_CONFIG_DIR: homes['CLAUDE_CONFIG_DIR'] });
    expect(sharedLogin({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '/y/real-login', ...homes })).toEqual({ CLAUDE_SECURESTORAGE_CONFIG_DIR: homes['CLAUDE_CONFIG_DIR'] });
    expect(await readdir(root)).toEqual([]);
    raiseWalls(homes);
    const walls = [homes['CODEX_HOME'] ?? '', homes['CLAUDE_CONFIG_DIR'] ?? ''];
    expect([walls.every((dir) => dir.startsWith(root)), await Promise.all(walls.map((dir) => readdir(dir)))]).toEqual([true, [[], []]]);
    // …and no key of the developer's (task row 106): each set empty, which every reader takes as unset.
    expect([homes['OPENAI_API_KEY'], homes['ANTHROPIC_API_KEY']]).toEqual(['', '']);
  });

  it('raises no wall where a home is unset — that home would be the developer’s', async () => {
    const root = await tempDir();
    expect(() => { raiseWalls({ CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: '' }); }).toThrow(/^CLAUDE_CONFIG_DIR not walled/);
    expect(await readdir(root)).toEqual([]);
  });
});

describe('a test run signs in nowhere', () => {
  it('runs with each CLI’s home walled off from the developer’s (`vitest.config.ts`)', () => {
    expect(codexHome()).not.toBe(join(homedir(), '.codex'));
    expect(claudeHome()).not.toBe(join(homedir(), '.claude'));
  });

  // On a machine signed in to both, this was [true, true]: the daemon a test boots chose its front from these.
  it('finds no login, whatever this machine is signed in to', async () => {
    const auth = await detectAuth();
    expect([auth.codexLogin, auth.sessionLogin]).toEqual([false, false]);
  });
});
