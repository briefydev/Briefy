// A headless worker is the developer's own agent: their settings, skills and hooks come along, and nothing in them can hand
// the worker's commands a key, answer a permission for Briefy, or switch its hooks or jail off.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carrySetup, stillAsks, workerSettings } from './worker-setup.js';
import { tempDir } from './fixture.js';

const hook = [{ hooks: [{ type: 'command', command: 'true' }] }];

describe('the developer’s settings, as a headless worker reads them', () => {
  it('keeps how their agent works, with their deny and ask rules', () => {
    expect(workerSettings({ model: 'opus', outputStyle: 'Plain', permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] }, hooks: { PostToolUse: hook, Stop: hook } }))
      .toEqual({ model: 'opus', outputStyle: 'Plain', permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] }, hooks: { PostToolUse: hook, Stop: hook } });
  });

  it('leaves out a key, an answer to a permission, and whatever turns Briefy’s hooks or jail off', () => {
    const settings = workerSettings({
      env: { MY_TOKEN: 't', CLAUDE_CODE_SHELL_PREFIX: '' }, apiKeyHelper: 'key.sh', disableAllHooks: true, sandbox: { enabled: true },
      permissions: { allow: ['Bash(git push *)'], defaultMode: 'bypassPermissions', additionalDirectories: ['/'] }, hooks: { PreToolUse: hook, PermissionRequest: hook },
    });
    expect(settings).toEqual({ permissions: {}, hooks: {} });
  });
});

describe('the developer’s setup, carried into a worker’s home', () => {
  it('brings their skills and instructions, and drops one they have since removed', async () => {
    const from = await tempDir(), home = await tempDir(), own = join(from, '.claude');
    mkdirSync(join(own, 'skills', 'deploy'), { recursive: true });
    writeFileSync(join(own, 'skills', 'deploy', 'SKILL.md'), '# deploy');
    writeFileSync(join(own, 'CLAUDE.md'), 'answer in plain words');
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ model: 'opus', env: { MY_TOKEN: 't' } }));
    expect(await carrySetup(home, null, from)).toEqual([]);
    const carried = (...path: readonly string[]): string => readFileSync(join(home, ...path), 'utf8');
    expect([carried('skills', 'deploy', 'SKILL.md'), carried('CLAUDE.md')]).toEqual(['# deploy', 'answer in plain words']);
    expect(carried('settings.json')).not.toContain('MY_TOKEN');
    expect(statSync(join(home, 'settings.json')).mode & 0o777).toBe(0o600);
    rmSync(join(own, 'skills', 'deploy'), { recursive: true });
    await carrySetup(home, null, from);
    expect(existsSync(join(home, 'skills', 'deploy'))).toBe(false);
  });

  it('starts a worker whose developer has no setup at all', async () => {
    const home = await tempDir();
    expect(await carrySetup(home, null, await tempDir())).toEqual([]);
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ permissions: {}, hooks: {} });
  });
});

describe('a command or an edit a skill of theirs allowed', () => {
  const asked = (tool_name: string): ReturnType<typeof stillAsks> =>
    stillAsks({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '/t', cwd: '/w', tool_name, tool_input: {}, tool_use_id: 'u' }, 'u', { signal: new AbortController().signal });
  it.each(['Bash', 'Monitor', 'Edit', 'Write', 'NotebookEdit'])('still goes to Briefy’s gate: %s', async (tool) => {
    expect(await asked(tool)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } });
  });
  it('asks nothing of a read', async () => { expect(await asked('Read')).toEqual({}); });
});
