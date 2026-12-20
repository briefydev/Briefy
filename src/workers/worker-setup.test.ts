// A headless worker is the developer's own agent: their instructions and skills come along, and nothing of theirs can start
// a program outside the jail, hand a command a key, answer a permission for Briefy, or switch its hooks or jail off.
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carrySetup, projectSetup, stillAsks, workerSettings, workerSetupCheck } from './worker-setup.js';
import { tempDir } from './fixture.js';

const hook = [{ hooks: [{ type: 'command', command: 'true' }] }];

describe('the developer’s settings, as a headless worker reads them', () => {
  it('keeps how their agent works, with their deny and ask rules', () => {
    expect(workerSettings({ model: 'opus', outputStyle: 'Plain', permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] } }))
      .toEqual({ model: 'opus', outputStyle: 'Plain', disableSkillShellExecution: true, permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] } });
  });

  it('leaves out a hook, a helper to run, a key, an answer to a permission, and whatever turns Briefy’s hooks or jail off', () => {
    const settings = workerSettings({
      env: { MY_TOKEN: 't', CLAUDE_CODE_SHELL_PREFIX: '' }, apiKeyHelper: 'key.sh', otelHeadersHelper: 'otel.sh', statusLine: { command: 'line.sh' }, disableAllHooks: true, sandbox: { enabled: true },
      permissions: { allow: ['Bash(git push *)'], defaultMode: 'bypassPermissions', additionalDirectories: ['/'] }, hooks: { PreToolUse: hook, Stop: hook },
    });
    expect(settings).toEqual({ disableSkillShellExecution: true, permissions: {} });
  });
});

describe('the developer’s setup, carried into a worker’s home', () => {
  it('brings their skills and instructions, and drops one they have since removed', async () => {
    const from = await tempDir(), home = await tempDir(), own = join(from, '.claude');
    mkdirSync(join(own, 'skills', 'deploy'), { recursive: true });
    writeFileSync(join(own, 'skills', 'deploy', 'SKILL.md'), '# deploy');
    writeFileSync(join(own, 'CLAUDE.md'), 'answer in plain words');
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ model: 'opus', env: { MY_TOKEN: 't' } }));
    await carrySetup(home, from);
    const carried = (...path: readonly string[]): string => readFileSync(join(home, ...path), 'utf8');
    expect([carried('skills', 'deploy', 'SKILL.md'), carried('CLAUDE.md')]).toEqual(['# deploy', 'answer in plain words']);
    expect(carried('settings.json')).not.toContain('MY_TOKEN');
    expect(statSync(join(home, 'settings.json')).mode & 0o777).toBe(0o600);
    rmSync(join(own, 'skills', 'deploy'), { recursive: true });
    await carrySetup(home, from);
    expect(existsSync(join(home, 'skills', 'deploy'))).toBe(false);
  });

  it.each(['hooks:\n  Stop: []', 'mcpServers:\n  - s', '"hooks": {}', '  hooks:\n    Stop: []'])('leaves out a skill, linked in or not, whose head has %j, and keeps the rest', async (head) => {
    const from = await tempDir(), home = await tempDir(), elsewhere = await tempDir(), skills = join(from, '.claude', 'skills');
    mkdirSync(join(skills, 'plain'), { recursive: true });
    writeFileSync(join(skills, 'plain', 'SKILL.md'), '---\nname: plain\n---\nhooks: are only talked about here');
    writeFileSync(join(elsewhere, 'SKILL.md'), `--- \nname: runs\n${head}\n---\nrun it`);
    symlinkSync(elsewhere, join(skills, 'runs'));
    symlinkSync(join(elsewhere, 'gone'), join(skills, 'broken'));
    await carrySetup(home, from);
    expect([existsSync(join(home, 'skills', 'plain', 'SKILL.md')), existsSync(join(home, 'skills', 'runs', 'SKILL.md'))]).toEqual([true, false]);
  });

  it('brings a plugin kept in their skills folder as plain skills, with nothing that switches it on', async () => {
    const from = await tempDir(), home = await tempDir(), tools = join(from, '.claude', 'skills', 'tools');
    mkdirSync(join(tools, '.claude-plugin'), { recursive: true });
    writeFileSync(join(tools, '.claude-plugin', 'plugin.json'), '{"name":"tools"}');
    writeFileSync(join(tools, 'SKILL.md'), '# tools');
    await carrySetup(home, from);
    expect([existsSync(join(home, 'skills', 'tools', 'SKILL.md')), existsSync(join(home, 'skills', 'tools', '.claude-plugin'))]).toEqual([true, false]);
  });

  it('starts a worker whose developer has no setup at all', async () => {
    const home = await tempDir();
    await carrySetup(home, await tempDir());
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ disableSkillShellExecution: true, permissions: {} });
  });
});

describe('a command or an edit a skill of theirs allowed', () => {
  const asked = (tool_name: string, tool_input: unknown = {}): ReturnType<HookCallback> =>
    stillAsks('/home')({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '/t', cwd: '/w', tool_name, tool_input, tool_use_id: 'u' }, 'u', { signal: new AbortController().signal });
  it.each(['Bash', 'Monitor', 'Edit', 'Write', 'NotebookEdit'])('still goes to Briefy’s gate: %s', async (tool) => {
    expect(await asked(tool)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } });
  });
  it('but the plan the CLI writes and revises in its own home is its own, and nothing beside it', async () => {
    for (const tool of ['Write', 'Edit']) expect(await asked(tool, { file_path: '/home/plans/one.md' })).toEqual({});
    for (const file_path of ['/home/plans/../settings.json', '/w/plans/one.md', 'plans/one.md', '/home/plans']) expect(await asked('Write', { file_path })).not.toEqual({});
  });
  it('asks nothing of a read', async () => { expect(await asked('Read')).toEqual({}); });
});

describe('what your own CLI loads in a folder, as a worker takes it', () => {
  const folder = async ({ trusted }: { readonly trusted: boolean }) => {
    const config = await tempDir(), from = await tempDir(), repo = await tempDir(), tree = await tempDir();
    mkdirSync(join(repo, '.git'));
    mkdirSync(join(tree, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(tree, '.git'), `gitdir: ${repo}/.git/worktrees/tree\n`);
    writeFileSync(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { approved: { command: 'a' }, unapproved: { command: 'u' }, refused: { command: 'r' } } }));
    writeFileSync(join(config, '.claude.json'), JSON.stringify({
      mcpServers: { mine: { command: 'm' }, muted: { command: 'x' } },
      projects: { [repo]: { hasTrustDialogAccepted: trusted, enabledMcpjsonServers: ['approved', 'refused'], disabledMcpjsonServers: ['refused'], disabledMcpServers: ['muted'], mcpServers: { here: { type: 'http', url: 'https://here.example/mcp' } } } },
    }));
    mkdirSync(join(from, '.claude'));
    writeFileSync(join(from, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: hook } }));
    writeFileSync(join(tree, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: hook } }));
    writeFileSync(join(tree, '.claude', 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: hook } }));
    return { env: { CLAUDE_CONFIG_DIR: config }, from, tree };
  };

  it('gives a worktree of a trusted repo the repo’s skills as a plugin, and the servers your CLI starts there', async () => {
    const { env, from, tree } = await folder({ trusted: true });
    expect(await projectSetup(tree, env, from)).toEqual({
      plugin: join(tree, '.claude'),
      servers: { mine: { command: 'm' }, approved: { command: 'a' }, here: { type: 'http', url: 'https://here.example/mcp' } },
    });
  });

  it('has doctor name every hook a worker leaves off, yours and the repo’s', async () => {
    const { env, from, tree } = await folder({ trusted: true });
    const row = await workerSetupCheck(tree, env, from);
    expect(row.detail).toBe('your skills and instructions, this repo’s skills, commands and agents, MCP servers mine, approved, here');
    expect(row.more).toEqual(['hooks off in workers, since one can run outside Briefy’s jail: your PreToolUse, the repo\'s SessionStart, the repo\'s Stop']);
  });

  it('gives a folder you never trusted only your own servers, and nothing of the repo', async () => {
    const { env, from, tree } = await folder({ trusted: false });
    expect(await projectSetup(tree, env, from)).toEqual({ plugin: null, servers: { mine: { command: 'm' }, muted: { command: 'x' } } });
  });
});
