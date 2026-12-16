// A headless worker is the developer's own agent: their instructions and skills come along, and nothing of theirs can start
// a program outside the jail, hand a command a key, answer a permission for Briefy, or switch its hooks or jail off.
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carrySetup, stillAsks, workerSettings } from './worker-setup.js';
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
