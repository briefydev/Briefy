// What a Codex session with no sandbox starts with from the user's own Codex setup.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { codexBeside } from './codex-beside.js';
import { asksFlags, CODEX_READS, codexOwnStart, pushFlags, theirHooks, writeOwnInstructions } from './codex-own.js';
import { NO_RULES } from './claude-settings.js';
import { hooksListed } from './codex-hooks-list.js';
import { codexRoom } from './codex-room.js';
import { codexAdapterFor } from './codex.js';
import { rawSpawn, tempDir, tempRepo } from './fixture.js';
import { pinCheckout } from './daemon-git.js';
import { onHost } from './jail-fixture.js';
import type { OwnStart } from './own-start.js';
import { roomWord } from './room-home.js';
import * as terminal from './room-terminal.js';

const written = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
};
/** Nothing of theirs but their hooks. */
const OWN: OwnStart = { trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: [] };
/** The user's own Codex home, holding `files`. */
const theirs = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const own = realpathSync(await tempDir());
  vi.stubEnv('CODEX_HOME', own);
  written(own, files);
  return own;
};

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('what it takes from the user’s setup', () => {
  it('is whether they trust the repository, and whether hooks run', async () => {
    const repo = realpathSync(await tempRepo());
    await theirs({ 'config.toml': `[projects."${repo}"]\ntrust_level = "trusted"\n` });
    pinCheckout(repo, join(repo, '.git'), join(repo, '.git'), { from: repo });
    expect(await codexOwnStart(repo)).toEqual({ ...OWN, trusts: repo });
    written(repo, { '.codex/config.toml': '[features]\nhooks = false\n' });
    expect((await codexOwnStart(repo)).hooks).toBe(false);
  });

  it('may be kept from the hooks folder by a permission profile in the project’s config, which the user has yet to trust', async () => {
    const repo = realpathSync(await tempRepo());
    await theirs({});
    expect(await codexOwnStart(repo)).toMatchObject({ trusts: null, hooksClosed: null });
    written(repo, { '.codex/config.toml': 'default_permissions = "mine"\n' });
    expect(await codexOwnStart(repo)).toMatchObject({ trusts: null, hooksClosed: `with a permission profile set in ${join(repo, '.codex/config.toml')}` });
  });

  it('says where the trust is still to be asked, and reads no setting of a project they have not trusted', async () => {
    const repo = realpathSync(await tempRepo());
    await theirs({ '.env': 'NAME=value\n' });
    written(repo, { '.codex/config.toml': '[features]\nhooks = false\n' });
    const { trusts, hooks, said } = await codexOwnStart(repo);
    expect([trusts, hooks, said.length]).toEqual([null, true, 2]);
  });
});

describe('its home', () => {
  const FILES = { 'config.toml': 'model_instructions_file = "notes/system.md"\n', 'notes/system.md': 'x', 'auth.json': '{}', '.env': 'NAME=value\n', 'history.jsonl': '', 'rules/default.rules': '', 'agents/a.toml': '', 'skills/mine/SKILL.md': 'x', 'skills/.system/theirs/SKILL.md': 'x', 'memories_v2/a.md': 'kept' };

  it('links to what the user keeps beside their config, to nothing that signs in, and holds a copy of their memory', async () => {
    const own = await theirs(FILES), home = await tempDir();
    expect(await codexBeside(home, { ...OWN, said: ['a note'] })).toEqual(['a note']);
    for (const name of ['notes', 'rules', 'agents', 'skills/mine']) expect(readlinkSync(join(home, name))).toBe(join(own, name));
    for (const name of ['auth.json', '.env', 'history.jsonl', 'config.toml', 'skills/.system']) expect(existsSync(join(home, name))).toBe(false);
    writeFileSync(join(home, 'memories_v2', 'a.md'), 'changed');
    expect(readFileSync(join(own, 'memories_v2', 'a.md'), 'utf8')).toBe('kept');
  });

  it('links to nothing of theirs once it starts in the sandbox, and keeps what is its own', async () => {
    const own = await theirs(FILES), home = await tempDir();
    await codexBeside(home, OWN);
    written(home, { 'skills/.system/x/SKILL.md': 'x' });
    expect(existsSync(join(home, 'memories_v2'))).toBe(true);
    expect(await codexBeside(home, undefined)).toEqual([]);
    for (const name of ['notes', 'rules', 'agents', 'skills/mine', 'memories_v2']) expect(lstatSync(join(home, name), { throwIfNoEntry: false })).toBeUndefined();
    expect([existsSync(join(home, 'skills/.system/x/SKILL.md')), existsSync(join(own, 'rules/default.rules'))]).toEqual([true, true]);
  });

  it('keeps a rule given for good in the user’s own folder, also where they had none', async () => {
    const own = await theirs({}), home = await tempDir();
    await codexBeside(home, OWN);
    written(home, { 'rules/default.rules': 'a rule' });
    expect(readFileSync(join(own, 'rules/default.rules'), 'utf8')).toBe('a rule');
  });

  it('moves what Codex had saved in the tab to the user’s folder, writes over nothing there, and opens either way', async () => {
    const own = await theirs({ 'prompts/both.md': 'theirs' }), home = await tempDir();
    written(home, { 'rules/default.rules': 'a rule', 'prompts/both.md': 'the tab’s', 'prompts/new.md': 'new' });
    const said = await codexBeside(home, OWN), read = (file: string): string => readFileSync(file, 'utf8');
    expect([read(join(own, 'rules/default.rules')), readlinkSync(join(home, 'rules')), read(join(own, 'prompts/new.md'))]).toEqual(['a rule', join(own, 'rules'), 'new']);
    expect([read(join(own, 'prompts/both.md')), read(join(home, 'prompts/both.md'))]).toEqual(['theirs', 'the tab’s']);
    expect([said.length, ...['prompts/both.md', 'under rules'].map((what) => said.filter((line) => line.includes(what)).length)]).toEqual([2, 1, 1]);
  });

  it('starts in the sandbox with no copy of the user’s memory, also where it cannot be set aside', async () => {
    const own = await theirs({ 'memories/a.md': 'theirs' }), home = await tempDir(), now = vi.spyOn(Date, 'now').mockReturnValue(1);
    await codexBeside(home, OWN);
    written(`${home}~memory-1`, { 'in-the-way': '' });
    const said = await codexBeside(home, undefined);
    now.mockRestore();
    expect([existsSync(join(home, 'memories')), readFileSync(join(own, 'memories/a.md'), 'utf8')]).toEqual([false, 'theirs']);
    expect(said).toEqual([expect.stringMatching(/was not kept/u)]);
  });

  it('keeps a link on either side as it is', async () => {
    const own = await theirs({ 'prompts/a.md': 'a' }), home = await tempDir(), away = join(own, 'gone');
    symlinkSync(away, join(own, 'prompts', 'broken.md'));
    written(home, { 'prompts/broken.md': 'the tab’s' });
    symlinkSync(join(own, 'config.toml'), join(home, 'prompts', 'config.md'));
    const said = await codexBeside(home, OWN);
    expect([readlinkSync(join(own, 'prompts', 'broken.md')), readFileSync(join(home, 'prompts', 'broken.md'), 'utf8'), existsSync(join(own, 'prompts', 'config.md'))]).toEqual([away, 'the tab’s', false]);
    expect(said.join('\n')).toMatch(/prompts\/broken\.md, prompts\/config\.md/u);
  });

  it('keeps a memory folder of its own', async () => {
    await theirs({ 'memories/a.md': 'theirs' });
    const home = await tempDir();
    written(home, { 'memories/a.md': 'the tab’s' });
    expect(await codexBeside(home, OWN)).toEqual([]);
    expect(readFileSync(join(home, 'memories/a.md'), 'utf8')).toBe('the tab’s');
  });

  it('has the user’s instructions, their override first, and leaves the repository’s to Codex', async () => {
    const own = await theirs({ 'AGENTS.md': 'mine' }), home = await tempDir(), text = (): string => readFileSync(join(home, 'AGENTS.md'), 'utf8');
    writeOwnInstructions(home);
    expect(text()).toBe(`mine\n\n${roomWord(home)}`);
    writeFileSync(join(own, 'AGENTS.override.md'), 'mine now');
    writeOwnInstructions(home);
    expect(text()).toBe(`mine now\n\n${roomWord(home)}`);
  });
});

describe('the user’s hooks in it', () => {
  it('keep what the user said of each, by this home’s files', async () => {
    const own = await theirs({ 'hooks.json': '{"hooks":{"Stop":[{"hooks":[]}]}}' }), home = realpathSync(await tempDir());
    written(home, { 'config.toml': `[hooks.state]\n"${own}/hooks.json:stop:0:0" = { trusted_hash = "sha256:a" }\n"/p/.codex/hooks.json:stop:0:0" = { trusted_hash = "sha256:b", enabled = false }\n` });
    expect(theirHooks(home, OWN)).toEqual({ file: { hooks: { Stop: [{ hooks: [] }] } }, trust: { [`${home}/hooks.json:stop:0:0`]: { trusted_hash: 'sha256:a' }, '/p/.codex/hooks.json:stop:0:0': { trusted_hash: 'sha256:b', enabled: false } } });
  });

  onHost('are each named off as Codex lists them, the project’s too, where the user has hooks off', async () => {
    await theirs({ 'hooks.json': '{"hooks":{"Stop":[{"hooks":[]}]}}' });
    const home = realpathSync(await tempDir()), file = join(home, 'codex');
    writeFileSync(file, `#!/bin/sh
while read -r line; do case "$line" in
*'"initialize"'*) echo '{"id":1,"result":{}}';;
*'"hooks/list"'*) echo '{"id":2,"result":{"data":[{"cwd":"/w","hooks":[{"key":"/p/.codex/hooks.json:stop:0:0","currentHash":"sha256:c","enabled":true,"trustStatus":"untrusted"}]}]}}';;
esac; done
`, { mode: 0o755 });
    expect(await hooksListed({ home, cwd: home, file, trusts: home })).toEqual([]);
    expect(theirHooks(home, { hooks: false })).toEqual({ file: {}, trust: { '/p/.codex/hooks.json:stop:0:0': { trusted_hash: 'sha256:c', enabled: false } } });
    // Before the user trusts the project, its hooks are not in the list.
    expect(await hooksListed({ home, cwd: home, file, trusts: null })).toEqual([expect.stringMatching(/Continue without trusting/u)]);
    expect(await hooksListed({ home, cwd: home, file: '/no/such/codex', trusts: home })).toHaveLength(1);
    expect(theirHooks(home, { hooks: false }).trust).toEqual({});
  });
});

describe('git’s question at a push', () => {
  const PUSHES = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: 'hook.x.event', GIT_CONFIG_VALUE_1: 'pre-push' }, ENV = { GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'their value' };
  const flagsWith = async (config: string, env: Readonly<Record<string, string>> = ENV): Promise<readonly string[]> => {
    const home = await tempDir();
    written(home, { 'config.toml': config });
    return pushFlags({ pushes: PUSHES }, env, { home, cwd: home, own: OWN });
  };
  const setting = (name: string, value: string): string => `shell_environment_policy.set.${name}=${JSON.stringify(value)}`;

  it('reaches the session’s commands after the settings of the user’s terminal, whose values are on no command line', async () => {
    const flags = await flagsWith('');
    expect(flags.filter((flag) => flag !== '-c')).toEqual([setting('GIT_CONFIG_KEY_0', 'user.name'), setting('GIT_CONFIG_KEY_1', 'hook.x.event'), setting('GIT_CONFIG_VALUE_1', 'pre-push'), setting('GIT_CONFIG_COUNT', '2')]);
    expect(flags.join(' ')).not.toContain('their value');
  });

  it.each(['url.https://ann:held@host.example/.insteadOf', 'http.https://held@host.example/.proxy', 'url.https://host.example/?key=held.insteadOf'])('reaches them alone where a setting of the terminal is named %s, which is on no command line', async (key) => {
    const flags = (await flagsWith('', { ...ENV, GIT_CONFIG_KEY_0: key })).filter((flag) => flag !== '-c');
    expect(flags).toEqual([setting('GIT_CONFIG_KEY_0', 'hook.x.event'), setting('GIT_CONFIG_VALUE_0', 'pre-push'), setting('GIT_CONFIG_COUNT', '1')]);
    expect(flags.join(' ')).not.toContain('held');
  });

  it('keeps the terminal’s settings where one is named by an address with no sign-in', async () => {
    expect(await flagsWith('', { ...ENV, GIT_CONFIG_KEY_0: 'url.https://host.example/.insteadOf' })).toContain(setting('GIT_CONFIG_KEY_0', 'url.https://host.example/.insteadOf'));
  });

  it.each([['inherit = "core"', []], ['exclude = ["GIT_*"]', []], ['include_only = ["PATH"]', ['shell_environment_policy.include_only=["PATH","GIT_CONFIG_*"]']]])('reaches them where the config has %s', async (policy, more) => {
    expect((await flagsWith(`[shell_environment_policy]\n${policy}\n`)).filter((flag) => flag !== '-c')).toEqual([setting('GIT_CONFIG_KEY_0', 'hook.x.event'), setting('GIT_CONFIG_VALUE_0', 'pre-push'), setting('GIT_CONFIG_COUNT', '1'), ...more]);
  });

  it('goes by a project’s config only where the user trusts the project', async () => {
    const home = await tempDir(), cwd = await tempDir(), asksIn = realpathSync(await tempDir());
    written(cwd, { '.codex/config.toml': 'sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n[shell_environment_policy]\ninclude_only = ["PATH"]\n' });
    const flags = (trusts: string | null): string => { const at = { home, cwd, own: { trusts } }; return [...asksFlags({ asksIn }, at), ...pushFlags({ pushes: PUSHES }, {}, at)].join(' '); };
    expect([flags(null), flags(cwd)].map((line) => [line.includes('include_only'), line.includes('--add-dir')])).toEqual([[false, false], [true, true]]);
  });

  it('can be written from inside Codex’s own sandbox where the user gave that the network, and nowhere else', async () => {
    const home = await tempDir(), asksIn = realpathSync(await tempDir()), at = { home, cwd: home, own: OWN }, networked = '[sandbox_workspace_write]\nnetwork_access = true\n';
    written(home, { 'config.toml': `sandbox_mode = "workspace-write"\n${networked}` });
    expect(asksFlags({ asksIn }, at)).toEqual(['--add-dir', asksIn]);
    written(home, { 'config.toml': 'default_permissions = "mine"\n[permissions.mine]\nextends = "base"\n[permissions.base.network]\nenabled = true\n' });
    expect(asksFlags({ asksIn }, at)).toEqual(['--add-dir', asksIn]);
    for (const config of ['', 'default_permissions = ":workspace"\n', 'sandbox_mode = "workspace-write"\n', `sandbox_mode = "read-only"\n${networked}`]) {
      written(home, { 'config.toml': config });
      expect(asksFlags({ asksIn }, at)).toEqual([]);
    }
  });
});

describe('its calls', () => {
  const calls = (tool: string, command: unknown): unknown => CODEX_READS.callsIn(tool, { command }, '/w');

  it('are a command line as it is, and a patch’s edits with the files it takes away as a removal', () => {
    expect(calls('Bash', 'git push')).toEqual([{ kind: 'shell', command: 'git push', asYou: true }]);
    const patch = ['*** Begin Patch', '*** Add File: a.ts', '+x', '*** Update File: old name.ts', '*** Move to: new.ts', '  *** Delete File: gone.ts', '*** End Patch'].join('\n');
    expect(calls('apply_patch', patch)).toEqual([{ kind: 'edit', path: 'a.ts' }, { kind: 'edit', path: 'new.ts' }, { kind: 'shell', command: `rm -- 'old name.ts' 'gone.ts'`, asYou: true }]);
    expect([calls('mcp__x__y', 'git push'), calls('Bash', undefined)]).toEqual([[], []]);
  });
});

describe('its command line', () => {
  it('sets nothing over the user’s sandbox, permission prompts and trust, and runs Briefy’s hooks after theirs', async () => {
    await theirs({ 'hooks.json': '{"hooks":{"PreToolUse":[{"hooks":[]}]}}' });
    const cwd = await tempDir(), home = await tempDir(), modelCatalog = '{"models":[]}';
    const start = vi.spyOn(terminal, 'roomTerminal').mockImplementation(() => { throw new Error('nothing is started here'); });
    expect(() => codexRoom(codexAdapterFor(null).capability).open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: home }, { cli: { file: '/stand-in/codex', version: '0.166.0', note: '', modelCatalog }, session: '', resume: false, token: null, told: () => undefined, own: OWN })).toThrow('nothing is started here');
    const line = (start.mock.calls[0]?.[0].args ?? []).join(' ');
    expect(line).not.toMatch(/--sandbox|--ask-for-approval|projects=|shell_environment_policy|skills|tui\.auto_recap/u);
    expect(line).toContain('--enable hooks');
    expect(line).toContain('hooks.json:pre_tool_use:1:0');
    expect(start.mock.calls[0]?.[0]).not.toHaveProperty('opening');
  });
});
