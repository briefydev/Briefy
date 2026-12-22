// Your own plugins in your agent's room (task row 87): the ones you enabled for yourself are copied in and named by
// `--plugin-dir`; one whose hooks would answer a tool call before a never-rule could ask stays out, and says why.
import { describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enabledPlugins, leftOutNote, pluginFlags, vetPlugins, whyOut } from './own-plugins.js';
import { tempDir } from './fixture.js';

/** A CLI home whose settings enable `a`, `c`, `gate` and `lsp` and turn `b` off: `a` and `gate` are installed for you
 *  with their own manifests, `c` only for a project, and `lsp` with none — its marketplace `m` holds it. */
const home = async (): Promise<{ readonly dir: string; readonly a: string; readonly gate: string; readonly lsp: string }> => {
  const dir = join(await tempDir(), '.claude');
  const plugins = join(dir, 'plugins');
  const [a, gate, lsp] = ['a', 'gate', 'lsp'].map((name) => join(plugins, 'cache', 'm', name, '1.0.0'));
  if (a === undefined || gate === undefined || lsp === undefined) throw new Error('three plugins');
  for (const at of [a, gate]) mkdirSync(join(at, '.claude-plugin'), { recursive: true });
  mkdirSync(lsp, { recursive: true });
  writeFileSync(join(a, 'skill.md'), 'a skill');
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'a@m': true, 'b@m': false, 'c@m': true, 'gate@m': true, 'lsp@m': true } }));
  const entry = (scope: string, installPath: string): unknown => [{ scope, installPath, version: '1' }];
  writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'a@m': entry('user', a), 'b@m': entry('user', a), 'c@m': entry('project', a), 'gate@m': entry('user', gate), 'lsp@m': entry('user', lsp) } }));
  const market = join(plugins, 'marketplaces', 'm');
  mkdirSync(join(market, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plugins, 'known_marketplaces.json'), JSON.stringify({ m: { source: { source: 'github', repo: 'o/m' }, installLocation: market } }));
  writeFileSync(join(market, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'm', plugins: [{ name: 'lsp', version: '1.0.0', source: './plugins/lsp', category: 'development', strict: false, lspServers: { x: { command: 'x-lsp' } } }] }));
  return { dir, a, gate, lsp };
};
const LSP_MANIFEST = { name: 'lsp', version: '1.0.0', lspServers: { x: { command: 'x-lsp' } } };

/** A stand-in for the CLI's `plugin validate --json <dir>`: a plugin under `gate` hooks `tool.call`; each run is counted. */
const standIn = async (): Promise<{ readonly cli: string; readonly calls: () => number }> => {
  const dir = await tempDir();
  const cli = join(dir, 'cli');
  writeFileSync(cli, `#!/bin/sh\necho x >> "${dir}/calls"\ncase "$4" in *gate*) echo '{"manifest":{"gatingHooks":[]},"contents":[{"gatingHooks":[{"hook":"tool.call"}]}]}' ;; *) echo '{"manifest":{"gatingHooks":[]},"contents":[]}' ;; esac\n`);
  chmodSync(cli, 0o755);
  return { cli, calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').length : 0) };
};

describe('your plugins', () => {
  it('preserves a native profile behind a linked plugin staging root', async () => {
    const h = await home(), outside = await tempDir(), stage = join(await tempDir(), 'your-plugins');
    const profile = join(outside, 'codex', 'briefy');
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'auth.json'), 'synthetic sign-in');
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ enabledPlugins: { briefy: true } }));
    writeFileSync(join(h.dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { briefy: [{ scope: 'user', installPath: h.a, version: '1' }] } }));
    symlinkSync(join(profile, '..'), stage);
    const vetted = await vetPlugins('unused-cli', { dir: h.dir, root: stage });
    expect(readFileSync(join(profile, 'auth.json'), 'utf8')).toBe('synthetic sign-in');
    expect(vetted.carried).toEqual([]);
    expect(leftOutNote(vetted)).toBe('briefy left out: it could not be copied');
  });

  it('are the ones your settings enable and the registry installs for you, with the manifest a marketplace holds', async () => {
    const h = await home();
    expect(await enabledPlugins(h.dir)).toEqual([{ id: 'a@m', dir: h.a }, { id: 'gate@m', dir: h.gate }, { id: 'lsp@m', dir: h.lsp, manifest: LSP_MANIFEST }]);
    expect(await enabledPlugins(await tempDir())).toEqual([]);
  });

  it('stay out where a hook would answer a tool call — the CLI’s word, or a command hook of their own — and only then', () => {
    const report = (hooks: readonly string[]): unknown => ({ manifest: { gatingHooks: [] }, contents: [{ gatingHooks: hooks.map((hook) => ({ hook })) }] });
    expect(whyOut(report(['prompt.submit', 'command.run', 'session.append']), [])).toBeNull();
    expect(whyOut(report(['tool.check']), [])).toBe('its tool.check hook would answer a tool call before a never-rule could ask');
    expect(whyOut(report(['*']), [])).toBe('its * hook would answer a tool call before a never-rule could ask');
    expect(whyOut(report([]), ['Stop', 'PreToolUse'])).toBe('its PreToolUse hook would answer a tool call before a never-rule could ask');
    expect(whyOut(null, [])).toBe('the CLI could not check it');
  });

  it('are made ready and vetted by the CLI once per install, and what stays out is said', async () => {
    const h = await home();
    const s = await standIn();
    const root = await tempDir();
    const vetted = await vetPlugins(s.cli, { dir: h.dir, root });
    expect(vetted.carried).toEqual([{ id: 'a@m', dir: join(root, 'a_m') }, { id: 'lsp@m', dir: join(root, 'lsp_m') }]);
    expect(JSON.parse(readFileSync(join(root, 'lsp_m', '.claude-plugin', 'plugin.json'), 'utf8'))).toEqual(LSP_MANIFEST);
    expect(leftOutNote(vetted)).toBe('gate@m left out: its tool.call hook would answer a tool call before a never-rule could ask');
    await vetPlugins(s.cli, { dir: h.dir, root });
    expect(s.calls()).toBe(3);
  });

  it('are copied into the room’s home whole, named by --plugin-dir, and a copy no longer carried goes', async () => {
    const h = await home();
    const room = await tempDir();
    const flags = pluginFlags(room, [{ id: 'a@m', dir: h.a }]);
    expect(flags).toEqual(['--plugin-dir', join(room, 'your-plugins', 'a_m')]);
    expect(readFileSync(join(room, 'your-plugins', 'a_m', 'skill.md'), 'utf8')).toBe('a skill');
    expect(pluginFlags(room, [])).toEqual([]);
    expect(existsSync(join(room, 'your-plugins', 'a_m'))).toBe(false);
  });
});
