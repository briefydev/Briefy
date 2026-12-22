// A headless worker is the developer's own agent: their instructions, skills and hooks come along, and nothing of theirs can
// start a program outside the jail, hand a command a key, answer a permission for Briefy, or switch its hooks or jail off.
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carryRepo, carrySetup, hookScripts, jailedHooks, projectSetup, stillAsks, workerSettings, workerSetupCheck, workerShares } from './worker-setup.js';
import { seedOwnConfig } from './own-config.js';
import { tempDir } from './fixture.js';

const hook = [{ hooks: [{ type: 'command', command: 'true' }] }];

describe('the developer’s settings, as a headless worker reads them', () => {
  it('keeps how their agent works, with their deny and ask rules', () => {
    expect(workerSettings({ model: 'opus', outputStyle: 'Plain', permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] } }))
      .toEqual({ model: 'opus', outputStyle: 'Plain', disableSkillShellExecution: true, permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] } });
  });

  it('leaves out a helper to run, a key, an answer to a permission, and whatever turns Briefy’s hooks or jail off', () => {
    const settings = workerSettings({
      env: { MY_TOKEN: 't', CLAUDE_CODE_SHELL_PREFIX: '' }, apiKeyHelper: 'key.sh', otelHeadersHelper: 'otel.sh', statusLine: { command: 'line.sh' }, disableAllHooks: true, sandbox: { enabled: true },
      permissions: { allow: ['Bash(git push *)'], defaultMode: 'bypassPermissions', additionalDirectories: ['/'] }, hooks: { PreToolUse: hook, Stop: hook },
    });
    expect(settings).toEqual({ hooks: { PreToolUse: hook, Stop: hook }, disableSkillShellExecution: true, permissions: {} });
  });
});

describe('the developer’s hooks, as a headless worker runs them', () => {
  // The CLI runs a hook through its shell prefix, into the jail, only when it is a bash command with no `args`
  // (claude-agent-sdk-darwin-arm64 0.3.325): every other kind starts outside it.
  const shell = { type: 'command', command: 'python3 ~/.claude/hooks/guard.py', timeout: 5 };
  const bash = { type: 'command', command: 'echo done', shell: 'bash', async: true };
  const prompt = { type: 'prompt', prompt: 'Is $ARGUMENTS safe?' };
  const exec = { type: 'command', command: 'node', args: ['guard.js'] };
  const pwsh = { type: 'command', command: 'Write-Output hi', shell: 'powershell' };
  const http = { type: 'http', url: 'https://hooks.example/stop' };
  const agent = { type: 'agent', prompt: 'Verify the tests ran.' };
  const tool = { type: 'mcp_tool', server: 'docs', tool: 'note' };

  it('keeps a shell command and a prompt, and leaves out each hook that would start outside the jail, saying why', () => {
    const { kept, out } = jailedHooks({
      PreToolUse: [{ matcher: 'Bash', hooks: [shell, exec, prompt] }, { matcher: 'Edit', hooks: [pwsh] }],
      Stop: [{ hooks: [http, agent, tool, bash] }],
      SessionEnd: [{ hooks: [exec] }],
    });
    expect(kept).toEqual({ PreToolUse: [{ matcher: 'Bash', hooks: [shell, prompt] }], Stop: [{ hooks: [bash] }] });
    expect(out).toEqual([
      'your PreToolUse hook "node" left out: a command with `args` is started directly, outside the jail',
      'your PreToolUse hook "Write-Output hi" left out: a PowerShell command is started outside the jail',
      'your Stop hook "https://hooks.example/stop" left out: a hook of type "http" runs from the CLI itself, outside the jail',
      'your Stop hook "Verify the tests ran." left out: a hook of type "agent" runs from the CLI itself, outside the jail',
      'your Stop hook {"type":"mcp_tool","server":"docs","tool":"note"} left out: a hook of type "mcp_tool" runs from the CLI itself, outside the jail',
      'your SessionEnd hook "node" left out: a command with `args` is started directly, outside the jail',
    ]);
  });

  it('writes only those into the worker’s settings, and none where none is left', () => {
    expect(workerSettings({ hooks: { PreToolUse: [{ hooks: [shell, exec] }] } })).toEqual({ hooks: { PreToolUse: [{ hooks: [shell] }] }, disableSkillShellExecution: true, permissions: {} });
    expect(workerSettings({ hooks: { Stop: [{ hooks: [http] }] } })).toEqual({ disableSkillShellExecution: true, permissions: {} });
    expect(jailedHooks('not hooks')).toEqual({ kept: {}, out: [] });
  });

  it('opens their scripts’ folder to the jail only where a hook of theirs runs there', async () => {
    const from = await tempDir(), own = join(from, '.claude');
    mkdirSync(own);
    expect(hookScripts(from)).toEqual([]);
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [exec] }] } }));
    expect(hookScripts(from)).toEqual([]);
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [shell] }] } }));
    expect(hookScripts(from)).toEqual([join(own, 'hooks')]);
  });

  it('opens each skill’s real folder to the jail, and not one beside a file named as a key', async () => {
    const from = await tempDir(), elsewhere = realpathSync(await tempDir()), skills = join(from, '.claude', 'skills');
    for (const dir of [join(skills, 'plain', 'scripts'), join(elsewhere, 'linked'), join(elsewhere, 'keyed', 'scripts')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(elsewhere, 'keyed', '.env'), 'LINEAR_API_KEY=k');
    symlinkSync(join(elsewhere, 'linked'), join(skills, 'linked'));
    symlinkSync(join(elsewhere, 'keyed'), join(skills, 'keyed'));
    const shares = await workerShares(from);
    expect([...shares].sort()).toEqual([join(realpathSync(skills), 'plain'), join(elsewhere, 'keyed', 'scripts'), join(elsewhere, 'linked')].sort());
  });
});

describe('the developer’s setup, carried into a worker’s home', () => {
  const READS = (): boolean => true;
  /** A developer with one skill, `deploy`, and a worker's home. */
  const oneSkill = async (text: string): Promise<{ readonly from: string; readonly home: string; readonly skill: string }> => {
    const from = await tempDir(), home = await tempDir(), skill = join(from, '.claude', 'skills', 'deploy');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), text);
    return { from, home, skill };
  };
  /** Whether `deploy` comes to the next worker of `home`. */
  const laidAgain = async (home: string, from: string): Promise<boolean> => {
    await carrySetup(home, READS, from);
    return existsSync(join(home, 'skills', 'deploy'));
  };
  it('reads their skills where they live, copies their instructions, and drops a skill they have since removed', async () => {
    const { from, home } = await oneSkill('# deploy'), own = join(from, '.claude');
    writeFileSync(join(own, 'skills', 'deploy', 'run.sh'), 'echo ran');
    writeFileSync(join(own, 'CLAUDE.md'), 'answer in plain words');
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ model: 'opus', env: { MY_TOKEN: 't' } }));
    await carrySetup(home, READS, from);
    const carried = (...path: readonly string[]): string => readFileSync(join(home, ...path), 'utf8');
    expect([carried('skills', 'deploy', 'SKILL.md'), carried('CLAUDE.md')]).toEqual(['# deploy', 'answer in plain words']);
    // What the skill holds is linked where it lives, so a change to its script reaches the worker.
    expect(lstatSync(join(home, 'skills', 'deploy', 'run.sh')).isSymbolicLink()).toBe(true);
    writeFileSync(join(own, 'skills', 'deploy', 'run.sh'), 'echo changed');
    expect(carried('skills', 'deploy', 'run.sh')).toBe('echo changed');
    expect(carried('settings.json')).not.toContain('MY_TOKEN');
    expect(statSync(join(home, 'settings.json')).mode & 0o777).toBe(0o600);
    rmSync(join(own, 'skills', 'deploy'), { recursive: true });
    expect(await laidAgain(home, from)).toBe(false);
  });

  it('takes the place of a copy an earlier worker of this home was given, and the attach terminal copies none over it', async () => {
    const { from, home, skill } = await oneSkill('# deploy');
    writeFileSync(join(skill, 'run.sh'), 'echo ran');
    mkdirSync(join(home, 'skills', 'deploy'), { recursive: true });
    writeFileSync(join(home, 'skills', 'deploy', 'SKILL.md'), '# an old copy');
    await carrySetup(home, READS, from);
    expect(readFileSync(join(home, 'skills', 'deploy', 'SKILL.md'), 'utf8')).toBe('# deploy');
    seedOwnConfig(home, from, workerSettings);
    expect([lstatSync(join(home, 'skills', 'deploy', 'run.sh')).isSymbolicLink(), readFileSync(join(skill, 'run.sh'), 'utf8')]).toEqual([true, 'echo ran']);
  });

  it('loads the SKILL.md it checked: one that gains hooks after the worker started does not reach it', async () => {
    const { from, home, skill } = await oneSkill('---\nname: deploy\n---\nship it');
    await carrySetup(home, READS, from);
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: deploy\nhooks:\n  PreToolUse: []\n---\nship it');
    expect([lstatSync(join(home, 'skills', 'deploy', 'SKILL.md')).isFile(), readFileSync(join(home, 'skills', 'deploy', 'SKILL.md'), 'utf8')]).toEqual([true, '---\nname: deploy\n---\nship it']);
    // …and the next worker, which checks it again, leaves it out.
    expect(await laidAgain(home, from)).toBe(false);
  });

  it('takes no SKILL.md that links to where the jail does not read', async () => {
    const from = await tempDir(), home = await tempDir(), closed = await tempDir(), skill = join(from, '.claude', 'skills', 'deploy');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(closed, 'id_rsa'), 'a key');
    symlinkSync(join(closed, 'id_rsa'), join(skill, 'SKILL.md'));
    await carrySetup(home, (path) => !path.startsWith(realpathSync(closed)), from);
    expect(existsSync(join(home, 'skills', 'deploy'))).toBe(false);
  });

  it.each(['hooks:\n  Stop: []', 'mcpServers:\n  - s', '"hooks": {}', '  hooks:\n    Stop: []'])('leaves out a skill, linked in or not, whose head has %j, and keeps the rest', async (head) => {
    const from = await tempDir(), home = await tempDir(), elsewhere = await tempDir(), skills = join(from, '.claude', 'skills');
    mkdirSync(join(skills, 'plain'), { recursive: true });
    writeFileSync(join(skills, 'plain', 'SKILL.md'), '---\nname: plain\n---\nhooks: are only talked about here');
    writeFileSync(join(elsewhere, 'SKILL.md'), `--- \nname: runs\n${head}\n---\nrun it`);
    symlinkSync(elsewhere, join(skills, 'runs'));
    symlinkSync(join(elsewhere, 'gone'), join(skills, 'broken'));
    await carrySetup(home, READS, from);
    expect([existsSync(join(home, 'skills', 'plain', 'SKILL.md')), existsSync(join(home, 'skills', 'runs')), existsSync(join(home, 'skills', 'broken'))]).toEqual([true, false, false]);
  });

  it('links only what the worker’s jail reads of a skill, wherever the skill is kept', async () => {
    const from = await tempDir(), home = await tempDir(), dotfiles = realpathSync(await tempDir()), skills = join(from, '.claude', 'skills');
    mkdirSync(skills, { recursive: true });
    mkdirSync(join(dotfiles, 'review', 'scripts'), { recursive: true });
    writeFileSync(join(dotfiles, 'review', 'SKILL.md'), '# review');
    writeFileSync(join(dotfiles, 'review', '.env'), 'KEY=k');
    symlinkSync(join(dotfiles, 'review'), join(skills, 'review'));
    await carrySetup(home, (path) => path !== join(dotfiles, 'review', '.env'), from);
    expect([readFileSync(join(home, 'skills', 'review', 'SKILL.md'), 'utf8'), existsSync(join(home, 'skills', 'review', 'scripts')), existsSync(join(home, 'skills', 'review', '.env'))]).toEqual(['# review', true, false]);
  });

  it('brings a plugin kept in their skills folder as a plain skill, with nothing that switches it on', async () => {
    const from = await tempDir(), home = await tempDir(), tools = join(from, '.claude', 'skills', 'tools');
    mkdirSync(join(tools, '.claude-plugin'), { recursive: true });
    writeFileSync(join(tools, '.claude-plugin', 'plugin.json'), '{"name":"tools"}');
    writeFileSync(join(tools, 'SKILL.md'), '# tools');
    await carrySetup(home, READS, from);
    expect([existsSync(join(home, 'skills', 'tools', 'SKILL.md')), existsSync(join(home, 'skills', 'tools', '.claude-plugin'))]).toEqual([true, false]);
  });

  it('starts a worker whose developer has no setup at all', async () => {
    const home = await tempDir();
    await carrySetup(home, READS, await tempDir());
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

  it('has doctor say your hooks run in the sandbox, and name every hook a worker leaves off, yours and the repo’s', async () => {
    const { env, from, tree } = await folder({ trusted: true });
    writeFileSync(join(from, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: hook, Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['stop.js'] }] }] } }));
    const row = await workerSetupCheck(tree, env, from);
    expect(row.detail).toBe('your skills and instructions, this repo’s skills, commands and agents, MCP servers mine, approved, here');
    expect(row.more).toEqual(['your hooks run in the sandbox', 'your Stop hook "node" left out: a command with `args` is started directly, outside the jail', 'the repo’s hooks stay off in workers: SessionStart, Stop']);
  });

  it('copies a trusted repo’s skills, commands and agents for its plugin, and nothing that starts a program or lies outside the checkout', async () => {
    const { env, from, tree } = await folder({ trusted: true });
    const home = await tempDir(), outside = await tempDir(), repo = join(tree, '.claude');
    for (const part of [['skills', 'deploy'], ['skills', 'runs'], ['commands'], ['agents'], ['..', 'tools']]) mkdirSync(join(repo, ...part), { recursive: true });
    writeFileSync(join(repo, 'skills', 'deploy', 'SKILL.md'), '# deploy');
    writeFileSync(join(repo, 'skills', 'runs', 'SKILL.md'), '---\nhooks:\n  Stop: []\n---\nrun it');
    const heads = { escaped: '"hoo\\x6bs": {Stop: []}', flow: '{name: x, mcpServers: {s: {command: m}}}', merged: 'base: &b {hooks: {Stop: []}}\n<<: *b', said: 'description: |\n  hooks: are what it explains' };
    for (const [name, head] of Object.entries(heads)) { mkdirSync(join(repo, 'agents', name)); writeFileSync(join(repo, 'agents', name, 'AGENT.md'), `---\n${head}\n---\nbody`); }
    writeFileSync(join(repo, 'commands', 'ship.md'), '# ship');
    writeFileSync(join(repo, 'agents', 'critic.md'), '# critic');
    writeFileSync(join(repo, '.mcp.json'), '{"mcpServers":{}}');
    writeFileSync(join(tree, 'tools', 'SKILL.md'), '# tools');
    writeFileSync(join(outside, 'id_ed25519'), 'a key');
    symlinkSync(join(tree, 'tools'), join(repo, 'skills', 'tools'));
    symlinkSync(outside, join(repo, 'skills', 'keys'));
    const copy = join(home, 'repo', '.claude');
    expect(await carryRepo(home, await projectSetup(tree, env, from))).toMatchObject({ plugin: copy });
    const kept = ['skills/deploy/SKILL.md', 'commands/ship.md', 'agents/critic.md', 'skills/tools/SKILL.md', 'skills/runs/SKILL.md', 'skills/keys', 'hooks', 'settings.json', '.mcp.json'];
    expect(kept.map((p) => existsSync(join(copy, p)))).toEqual([true, true, true, true, false, false, false, false, false]);
    expect(['escaped', 'flow', 'merged', 'said'].map((name) => existsSync(join(copy, 'agents', name, 'AGENT.md')))).toEqual([false, false, false, true]);
    // One removed from the repo goes with the next worker.
    rmSync(join(repo, 'commands'), { recursive: true });
    await carryRepo(home, await projectSetup(tree, env, from));
    expect(existsSync(join(copy, 'commands'))).toBe(false);
  });

  it('gives a folder you never trusted only your own servers, and nothing of the repo', async () => {
    const { env, from, tree } = await folder({ trusted: false });
    const home = await tempDir();
    expect(await carryRepo(home, await projectSetup(tree, env, from))).toEqual({ plugin: null, servers: { mine: { command: 'm' }, muted: { command: 'x' } } });
    expect(existsSync(join(home, 'repo'))).toBe(false);
  });
});
