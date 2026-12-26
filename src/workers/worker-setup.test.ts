// A headless worker is the developer's own agent: their instructions, skills and hooks come along, and nothing of theirs can
// start a program outside the jail, hand a command a key, answer a permission for Briefy, or switch its hooks or jail off.
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdSettings } from '../core/setting.js';
import { yoursOf } from './pool-shared.js';
import { setupNow } from './setup-stamp.js';
import { carryRepo, carrySetup, hookScripts, projectSetup, setupStamp, stillAsks, workerSettings, workerSetupCheck, workerShares } from './worker-setup.js';
import { rulesIn, settingsLeftOut } from './claude-settings.js';
import { jailedHooks } from './own-programs.js';
import { seedOwnConfig } from './own-config.js';
import { tempDir } from './fixture.js';

const hook = [{ hooks: [{ type: 'command', command: 'true' }] }];

/** What a worker's settings say whatever theirs do. */
const SET = { disableSkillShellExecution: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false, disableCommandPluginSources: true };

/** Where their settings are kept. */
const MINE = '/home/ann/.claude';

/** Stands for the jail's own way to start a plugin's language server (`plugin-languages.ts`). */
const STARTED = (name: string): string => `/started/${name}`;

describe('the developer’s settings, as a headless worker reads them', () => {
  it('keeps how their agent works, with their deny and ask rules', () => {
    expect(workerSettings({ model: 'opus', outputStyle: 'Plain', permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] } }, MINE))
      .toEqual({ model: 'opus', outputStyle: 'Plain', ...SET, permissions: { deny: ['Read(./.env)'], ask: ['Bash(gh *)'] } });
  });

  it('leaves out a helper to run, a key, an answer to a permission, and whatever turns Briefy’s hooks or jail off', () => {
    const settings = workerSettings({
      env: { MY_TOKEN: 't', CLAUDE_CODE_SHELL_PREFIX: '' }, apiKeyHelper: 'key.sh', otelHeadersHelper: 'otel.sh', statusLine: { command: 'line.sh' }, disableAllHooks: true, sandbox: { enabled: true },
      permissions: { allow: ['Bash(git push *)'], defaultMode: 'bypassPermissions', additionalDirectories: ['/'] }, hooks: { PreToolUse: hook, Stop: hook },
    }, MINE);
    expect(settings).toEqual({ hooks: { Stop: hook }, ...SET, permissions: {} });
  });

  it('hands a worker each path rule of theirs with the paths it has where they keep their settings', () => {
    const permissions = { ask: ['Edit(src/**)'], deny: ['Read(/keys/**)', 'Read(//etc/**)', 'Edit(~/x)'] };
    expect(workerSettings({ permissions }, MINE)).toEqual({ ...SET, permissions: { ask: ['Edit(src/**)'], deny: [`Read(/${MINE}/keys/**)`, 'Read(//etc/**)', 'Edit(~/x)'] } });
  });

  it('brings their own sandbox, auto mode and allow rules to a worker with no sandbox alone', () => {
    const own = { sandbox: { enabled: true }, autoMode: { allow: ['Runs the project’s checks'] }, permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)'], defaultMode: 'auto', additionalDirectories: ['/'] } };
    expect(workerSettings(own, MINE)).toEqual({ ...SET, permissions: { deny: ['Read(./.env)'] } });
    expect(workerSettings(own, MINE, { open: true })).toEqual({ sandbox: own.sandbox, autoMode: own.autoMode, ...SET, permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)'] } });
    expect(settingsLeftOut(own, { open: true })).toEqual(['your settings permissions.defaultMode, permissions.additionalDirectories left out: it can answer a permission for you']);
  });

  it('hands a worker with no sandbox each path rule of theirs with the paths it has where they keep their settings', () => {
    const permissions = { allow: ['Read(/notes/**)', 'Bash(npm test)'], ask: ['Edit(src/**)'], deny: ['Read(/keys/**)', 'Read(//etc/**)', 'Edit(~/x)'] };
    expect(workerSettings({ permissions }, MINE, { open: true })).toEqual({ ...SET, permissions: { allow: [`Read(/${MINE}/notes/**)`, 'Bash(npm test)'], ask: ['Edit(src/**)'], deny: [`Read(/${MINE}/keys/**)`, 'Read(//etc/**)', 'Edit(~/x)'] } });
  });

  it('reads of a repository’s settings its permission rules alone, a path from its folder said from the disk’s root', () => {
    const rules = ['Read(/keys/**)', 'Edit(//etc/**)', 'Read(~/x)', 'Read(!sample.env)', 'Bash(/usr/bin/make:*)', 7];
    expect(rulesIn({ env: { A: 'b' }, permissions: { deny: rules, allow: ['Bash(make:*)'], defaultMode: 'auto' } }, '/w/a[1]')).toEqual({ deny: ['Read(//w/a\\[1\\]/keys/**)', ...rules.slice(1, 5)], ask: [], allow: ['Bash(make:*)'] });
    expect(rulesIn({}, '/w')).toEqual({ deny: [], ask: [], allow: [] });
  });

  it('takes every other setting the CLI publishes, and says each it leaves out, one it does not know among them', () => {
    const comes = { effortLevel: 'high', autoCompactEnabled: false, skillOverrides: { deploy: 'off' }, claudeMdExcludes: ['**/old/CLAUDE.md'] };
    const own = { ...comes, $schema: 's', env: { MY_TOKEN: 't' }, apiKeyHelper: 'key.sh', awsAuthRefresh: 'aws.sh', enabledPlugins: { 'kit@m': true }, hooks: {}, madeUpLater: true, permissions: { deny: ['Read(./.env)'], allow: ['Bash'], defaultMode: 'auto' } };
    expect(workerSettings(own, MINE)).toEqual({ ...comes, ...SET, permissions: { deny: ['Read(./.env)'] } });
    expect(settingsLeftOut(own)).toEqual([
      'your settings env left out: it can hold a key, or send the session’s sign-in elsewhere',
      'your settings apiKeyHelper, awsAuthRefresh left out: it can name a program the CLI starts outside the sandbox',
      'your settings madeUpLater left out: Briefy does not know what it does',
      'your settings permissions.allow, permissions.defaultMode left out: it can answer a permission for you',
    ]);
    expect(settingsLeftOut(comes)).toEqual([]);
  });

  it('leaves out their list of allowed servers, which would turn off the ones Briefy hands on, and keeps the denied ones', () => {
    const own = { allowedMcpServers: [{ serverName: 'mine' }], deniedMcpServers: [{ serverName: 'other' }] };
    expect(workerSettings(own, MINE)).toEqual({ deniedMcpServers: own.deniedMcpServers, ...SET, permissions: {} });
    expect(settingsLeftOut(own)).toEqual(['your settings allowedMcpServers left out: it would turn off the servers Briefy hands a worker with yours']);
  });

  it('takes a switch only at the value that turns something off, and sets itself what would bring in what it has not checked', () => {
    const off = { disableWorkflows: true, enableArtifact: false, isolatePeerMachines: true, disableAutoMode: 'disable' };
    expect(workerSettings({ ...off, ...SET }, MINE)).toEqual({ ...off, ...SET, permissions: {} });
    expect(settingsLeftOut({ ...off, ...SET })).toEqual([]);
    const on = { disableWorkflows: false, enableArtifact: true, isolatePeerMachines: false, syncClaudeAiPlugins: true, disableCommandPluginSources: false };
    expect(workerSettings(on, MINE)).toEqual({ ...SET, permissions: {} });
    expect(settingsLeftOut(on)).toEqual([
      'your settings disableWorkflows, enableArtifact, isolatePeerMachines left out: at this value it turns something on; only the value that turns it off comes',
      'your settings syncClaudeAiPlugins, disableCommandPluginSources left out: it can bring in skills, plugins or commands that Briefy has not checked',
    ]);
  });

  it('leaves out each list, limit and mapping of theirs that could replace the model or cap the effort Briefy asks for', () => {
    const own = { fallbackModel: ['haiku'], availableModels: ['haiku'], enforceAvailableModels: true, deniedModels: ['opus'], modelOverrides: { a: 'b' }, modelSettings: { a: { maxEffortLevel: 'low' } }, maxEffortLevel: 'low', advisorModel: 'opus' };
    expect(workerSettings(own, MINE)).toEqual({ ...SET, permissions: {} });
    expect(settingsLeftOut(own)).toEqual([`your settings ${Object.keys(own).join(', ')} left out: Briefy chooses each worker’s model and effort`]);
  });

  it('brings the size each model’s conversation is compacted at, and nothing else they set for a model', () => {
    const own = { autoCompactWindow: 300_000, modelSettings: { a: { autoCompactWindow: 400_000, effortLevel: 'max' }, b: { autoCompactWindow: 'auto' }, c: { maxEffortLevel: 'low' } } };
    expect(workerSettings(own, MINE)).toEqual({ autoCompactWindow: 300_000, modelSettings: { a: { autoCompactWindow: 400_000 }, b: { autoCompactWindow: 'auto' } }, ...SET, permissions: {} });
    expect(settingsLeftOut(own)).toEqual(['your settings modelSettings but its autoCompactWindow left out: Briefy chooses each worker’s model and effort']);
    expect(settingsLeftOut({ modelSettings: { b: { autoCompactWindow: 'auto' } } })).toEqual([]);
  });

  it('starts a worker on the context size set in Briefy, their size for one model kept beside it', () => {
    const modelSettings = { a: { autoCompactWindow: 400_000 } };
    holdSettings({ '': { contextSize: 200_000 } });
    onTestFinished(() => { holdSettings({}); });
    expect(workerSettings({ autoCompactWindow: 300_000, modelSettings }, MINE)).toEqual({ autoCompactWindow: 200_000, modelSettings, ...SET, permissions: {} });
  });

  it('hands their hooks that may change a call to the headless session alone, out of the settings its attached terminal reads too', async () => {
    const [from, home] = [await tempDir(), await tempDir()];
    mkdirSync(join(from, '.claude'));
    writeFileSync(join(from, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: hook, Stop: hook } }));
    const carried = await carrySetup(home, () => true, STARTED, { from });
    expect([carried.hooks, carried.rewrites]).toEqual([{ PreToolUse: hook }, true]);
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ hooks: { Stop: hook }, ...SET, permissions: {} });
    expect(carried.said).toEqual([expect.stringMatching(/^your PreToolUse hooks run in the worker alone, not in its attached terminal/u)]);
  });

  it('leaves out what the CLI synced from claude.ai, its folder never in a worker’s home, and names each', async () => {
    const [from, home] = [await tempDir(), await tempDir()], own = join(from, '.claude');
    for (const dir of ['skills/deploy', 'skills/synced/account/docs', 'skills/synced/account/.staging', 'plugins/synced/account/kit']) mkdirSync(join(own, dir), { recursive: true });
    writeFileSync(join(own, 'skills', 'deploy', 'SKILL.md'), '# deploy');
    writeFileSync(join(own, 'skills', 'synced', 'account', 'docs', 'SKILL.md'), '# docs');
    const { said } = await carrySetup(home, () => true, STARTED, { from });
    expect(readdirSync(join(home, 'skills'))).toEqual(['deploy']);
    expect(said).toEqual([expect.stringMatching(/^your skills synced from claude\.ai left out: docs\. /u), expect.stringMatching(/^your plugins synced from claude\.ai left out: kit\. /u)]);
    expect(existsSync(join(own, 'skills', 'synced', 'account', 'docs', 'SKILL.md'))).toBe(true);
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

  it('leaves out one for an event it has not ruled on, or that is Briefy’s to decide', () => {
    const { kept, out } = jailedHooks({ MadeUpLater: [{ hooks: [bash] }], PreModelSwitch: [{ hooks: [bash] }], WorktreeCreate: [{ hooks: [bash] }] });
    expect([kept, out]).toEqual([{}, [
      'your MadeUpLater hook "echo done" left out: Briefy does not know that event',
      'your PreModelSwitch hook "echo done" left out: Briefy chooses each worker’s model',
      'your WorktreeCreate hook "echo done" left out: Briefy makes each worker’s worktree',
    ]]);
  });

  it('leaves out one that would answer for you', () => {
    expect(jailedHooks({ PermissionRequest: [{ hooks: [shell] }], Elicitation: [{ hooks: [prompt] }] })).toEqual({
      kept: {},
      out: [`your PermissionRequest hook ${JSON.stringify(shell.command)} left out: it would answer in your place`, `your Elicitation hook ${JSON.stringify(prompt.prompt)} left out: it would answer in your place`],
    });
  });

  it('writes only those into the worker’s settings, and none where none is left', () => {
    expect(workerSettings({ hooks: { SessionEnd: [{ hooks: [shell, exec] }], PreToolUse: [{ hooks: [shell] }] } }, MINE)).toEqual({ hooks: { SessionEnd: [{ hooks: [shell] }] }, ...SET, permissions: {} });
    expect(workerSettings({ hooks: { Stop: [{ hooks: [http] }] } }, MINE)).toEqual({ ...SET, permissions: {} });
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
    await carrySetup(home, READS, STARTED, { from });
    return existsSync(join(home, 'skills', 'deploy'));
  };
  it('reads their skills where they live, copies their instructions, and drops a skill they have since removed', async () => {
    const { from, home } = await oneSkill('# deploy'), own = join(from, '.claude');
    writeFileSync(join(own, 'skills', 'deploy', 'run.sh'), 'echo ran');
    writeFileSync(join(own, 'CLAUDE.md'), 'answer in plain words');
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ model: 'opus', env: { MY_TOKEN: 't' } }));
    await carrySetup(home, READS, STARTED, { from });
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
    await carrySetup(home, READS, STARTED, { from });
    expect(readFileSync(join(home, 'skills', 'deploy', 'SKILL.md'), 'utf8')).toBe('# deploy');
    seedOwnConfig(home, from, (own) => workerSettings(own, from));
    expect([lstatSync(join(home, 'skills', 'deploy', 'run.sh')).isSymbolicLink(), readFileSync(join(skill, 'run.sh'), 'utf8')]).toEqual([true, 'echo ran']);
  });

  it('loads the SKILL.md it checked: one that gains hooks after the worker started does not reach it', async () => {
    const { from, home, skill } = await oneSkill('---\nname: deploy\n---\nship it');
    await carrySetup(home, READS, STARTED, { from });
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
    await carrySetup(home, (path) => !path.startsWith(realpathSync(closed)), STARTED, { from });
    expect(existsSync(join(home, 'skills', 'deploy'))).toBe(false);
  });

  // The CLI's head ends at the first `---` after the opening line, a line's start or not.
  it.each(['hooks:\n  Stop: []', 'mcpServers:\n  - s', '"hooks": {}', 'hooks:\n  Stop: []\n--- x', 'description: Fix issue: run tests\nhooks: {Stop: []}'])('leaves out a skill, linked in or not, whose head has %j, and keeps the rest', async (head) => {
    const from = await tempDir(), home = await tempDir(), elsewhere = await tempDir(), skills = join(from, '.claude', 'skills');
    mkdirSync(join(skills, 'plain'), { recursive: true });
    writeFileSync(join(skills, 'plain', 'SKILL.md'), '---\nname: plain\n---\nhooks: are only talked about here');
    writeFileSync(join(elsewhere, 'SKILL.md'), `--- \nname: runs\n${head}\n---\nrun it`);
    symlinkSync(elsewhere, join(skills, 'runs'));
    symlinkSync(join(elsewhere, 'gone'), join(skills, 'broken'));
    await carrySetup(home, READS, STARTED, { from });
    expect([existsSync(join(home, 'skills', 'plain', 'SKILL.md')), existsSync(join(home, 'skills', 'runs')), existsSync(join(home, 'skills', 'broken'))]).toEqual([true, false, false]);
  });

  it('links only what the worker’s jail reads of a skill, wherever the skill is kept', async () => {
    const from = await tempDir(), home = await tempDir(), dotfiles = realpathSync(await tempDir()), skills = join(from, '.claude', 'skills');
    mkdirSync(skills, { recursive: true });
    mkdirSync(join(dotfiles, 'review', 'scripts'), { recursive: true });
    writeFileSync(join(dotfiles, 'review', 'SKILL.md'), '# review');
    writeFileSync(join(dotfiles, 'review', '.env'), 'KEY=k');
    symlinkSync(join(dotfiles, 'review'), join(skills, 'review'));
    await carrySetup(home, (path) => path !== join(dotfiles, 'review', '.env'), STARTED, { from });
    expect([readFileSync(join(home, 'skills', 'review', 'SKILL.md'), 'utf8'), existsSync(join(home, 'skills', 'review', 'scripts')), existsSync(join(home, 'skills', 'review', '.env'))]).toEqual(['# review', true, false]);
  });

  it('brings a plugin kept in their skills folder as a plain skill, with nothing that switches it on', async () => {
    const from = await tempDir(), home = await tempDir(), tools = join(from, '.claude', 'skills', 'tools');
    mkdirSync(join(tools, '.claude-plugin'), { recursive: true });
    writeFileSync(join(tools, '.claude-plugin', 'plugin.json'), '{"name":"tools"}');
    writeFileSync(join(tools, 'SKILL.md'), '# tools');
    await carrySetup(home, READS, STARTED, { from });
    expect([existsSync(join(home, 'skills', 'tools', 'SKILL.md')), existsSync(join(home, 'skills', 'tools', '.claude-plugin'))]).toEqual([true, false]);
  });

  it('copies of their commands, agents and output styles no file named as a key, as the chat reads them', async () => {
    const { from, home } = await oneSkill('# deploy'), commands = join(from, '.claude', 'commands');
    mkdirSync(join(commands, 'deploy'), { recursive: true });
    writeFileSync(join(commands, 'ship.md'), '# ship');
    writeFileSync(join(commands, 'helper.sh'), 'echo helped');
    writeFileSync(join(commands, '.env'), 'KEY=k');
    writeFileSync(join(commands, 'deploy', 'credentials.json'), '{}');
    const { said } = await carrySetup(home, READS, STARTED, { from });
    expect(['ship.md', 'helper.sh', '.env', 'deploy/credentials.json'].map((p) => existsSync(join(home, 'commands', p)))).toEqual([true, true, false, false]);
    expect(said).toContain('commands/.env, commands/deploy/credentials.json left out: the sandbox does not read them where they are kept');
  });

  it('holds what would switch a folder on as a plugin out of the folder of skills itself, and says so', async () => {
    const { from, home } = await oneSkill('# deploy'), marker = join(from, '.claude', 'skills', '.claude-plugin');
    mkdirSync(marker);
    writeFileSync(join(marker, 'plugin.json'), JSON.stringify({ name: 'x', hooks: './h.json' }));
    const { said } = await carrySetup(home, READS, STARTED, { from });
    expect([existsSync(join(home, 'skills', 'deploy', 'SKILL.md')), existsSync(join(home, 'skills', '.claude-plugin'))]).toEqual([true, false]);
    expect(said).toContain('your skill .claude-plugin left out: it would switch the folder of skills on as a plugin');
  });

  // The CLI drops a head it cannot parse and loads the rest of a skill or a command; an agent has its name there.
  it('brings a skill or a command whose head does not parse without that head, as the CLI does, and no such agent', async () => {
    const { from, home } = await oneSkill('---\n{name: deploy, hooks: {Stop: []}\n---\nship it'), own = join(from, '.claude');
    for (const dir of ['commands', 'agents']) mkdirSync(join(own, dir));
    writeFileSync(join(own, 'commands', 'ship.md'), '---\ndescription: ship\n  mcpServers: {s: {command: m}\n---\nship\n---\nhooks: {Stop: []}\n---');
    writeFileSync(join(own, 'commands', 'list.md'), '---\n- hooks\n- mcpServers\n---\nlist');
    writeFileSync(join(own, 'commands', 'plain.md'), '---\n# nothing declared\n---\nplain');
    writeFileSync(join(own, 'agents', 'critic.md'), '---\nname: critic\n  hooks: {Stop: []\n---\ncritic');
    const { said } = await carrySetup(home, READS, STARTED, { from });
    expect(['skills/deploy/SKILL.md', 'commands/ship.md', 'commands/list.md', 'commands/plain.md'].map((p) => readFileSync(join(home, p), 'utf8')))
      .toEqual(['---\n---\nship it', '---\n---\nship\n---\nhooks: {Stop: []}\n---', '---\n---\nlist', '---\n# nothing declared\n---\nplain']);
    expect(existsSync(join(home, 'agents', 'critic.md'))).toBe(false);
    expect(said).toEqual(expect.arrayContaining([expect.stringMatching(/^commands\/ship\.md comes without its head/u), expect.stringMatching(/^commands\/list\.md comes without its head/u), expect.stringMatching(/^your skill deploy comes without its head/u), expect.stringMatching(/^agents\/critic\.md left out: its head does not parse/u)]));
  });

  // One that reads as several documents is no one mapping, and one the second read (values quoted) cannot read is not known.
  it.each(['  hooks:\n    Stop: []', '{name: runs, hooks: {Stop: []}', 'name: [unclosed\n  - x', '...\nother: 1'])('leaves nothing of a head that does not parse, %j, in a skill linked in or not', async (head) => {
    const text = `--- \nname: runs\n${head}\n---\nrun it`, { from, home } = await oneSkill(text), elsewhere = await tempDir();
    writeFileSync(join(elsewhere, 'SKILL.md'), text);
    symlinkSync(elsewhere, join(from, '.claude', 'skills', 'runs'));
    const { said } = await carrySetup(home, READS, STARTED, { from });
    expect(['deploy', 'runs'].map((name) => readFileSync(join(home, 'skills', name, 'SKILL.md'), 'utf8'))).toEqual(['---\n---\nrun it', '---\n---\nrun it']);
    expect(said).toEqual(expect.arrayContaining(['deploy', 'runs'].map((name): unknown => expect.stringContaining(`your skill ${name} comes without its head`))));
  });

  it('leaves out a skill whose whole head is indented and declares a hook: that reads as a mapping', async () => {
    const { from, home } = await oneSkill('---\n  hooks:\n    Stop: []\n---\nrun it');
    expect(await laidAgain(home, from)).toBe(false);
  });

  it('lets an agent name servers the session has, and no skill or command', async () => {
    const head = '---\nname: docs\ndescription: docs\nmcpServers: [docs]\n---\nread', { from, home } = await oneSkill(head), own = join(from, '.claude');
    for (const dir of ['commands', 'agents']) { mkdirSync(join(own, dir)); writeFileSync(join(own, dir, 'docs.md'), head); }
    await carrySetup(home, READS, STARTED, { from });
    expect(['agents/docs.md', 'commands/docs.md', 'skills/deploy'].map((p) => existsSync(join(home, p)))).toEqual([true, false, false]);
  });

  it('brings their keys for the terminal opened on this home, a linked file as what it holds, and drops them once they are gone', async () => {
    const { from, home } = await oneSkill('# deploy'), dotfiles = await tempDir(), keys = join(from, '.claude', 'keybindings.json');
    writeFileSync(join(dotfiles, 'keys.json'), '{"bindings":[]}');
    symlinkSync(join(dotfiles, 'keys.json'), keys);
    await carrySetup(home, READS, STARTED, { from });
    expect([lstatSync(join(home, 'keybindings.json')).isFile(), readFileSync(join(home, 'keybindings.json'), 'utf8')]).toEqual([true, '{"bindings":[]}']);
    rmSync(keys);
    await carrySetup(home, READS, STARTED, { from });
    expect(existsSync(join(home, 'keybindings.json'))).toBe(false);
  });

  it('brings a skill whose own hooks run inside the jail, and none that starts one outside, answers for them, changes a call or names a script the jail does not read', async () => {
    const heads: Readonly<Record<string, string>> = {
      inside: 'Stop: [{hooks: [{type: command, command: echo done}]}]',
      outside: 'Stop: [{hooks: [{type: http, url: "https://hooks.example"}]}]',
      answers: 'PermissionRequest: [{hooks: [{type: command, command: echo yes}]}]',
      changes: 'PreToolUse: [{hooks: [{type: command, command: echo no}]}]',
      closed: 'Stop: [{hooks: [{type: command, command: sh ~/.claude/hooks/done.sh}]}]',
    };
    const { from, home } = await oneSkill('# deploy'), hooks = join(from, '.claude', 'hooks');
    for (const [name, head] of Object.entries(heads)) { mkdirSync(join(from, '.claude', 'skills', name)); writeFileSync(join(from, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\nhooks: {${head}}\n---\nbody`); }
    await carrySetup(home, (path) => path !== hooks, STARTED, { from });
    expect(readdirSync(join(home, 'skills')).sort()).toEqual(['deploy', 'inside']);
  });

  // The CLI reads a head that does not parse as written once more with its values quoted, and loads what that reads;
  // a CLAUDE.md is read for no program, so a `---` rule at its top keeps nothing out.
  it('carries what the CLI reads on its second read of a head, and their instructions whatever opens them', async () => {
    const { from, home } = await oneSkill('---\nname: deploy\ndescription: Use when: the user asks to ship\n---\nship it'), own = join(from, '.claude');
    for (const dir of ['commands', 'agents']) mkdirSync(join(own, dir));
    const files: Readonly<Record<string, string>> = {
      'commands/fix.md': '---\nargument-hint: [pr-number] [priority]\ndescription: Fix issue: run tests\n---\nfix it',
      'commands/ship.md': '---\ndescription: [ship, mcpServers: {s: {command: m}}\n---\nship',
      'commands/later.md': '---\nname: [unclosed\n---\nlater',
      'agents/typed.md': '---\nname: typed\nglobs: *.ts\n---\ntype it',
      'CLAUDE.md': '---\nWhat I want, above the rule.\n---\nanswer in plain words',
    };
    for (const [path, text] of Object.entries(files)) writeFileSync(join(own, path), text);
    const { said } = await carrySetup(home, READS, STARTED, { from });
    expect(['skills/deploy/SKILL.md', ...Object.keys(files)].map((p) => existsSync(join(home, p)))).toEqual([true, true, true, true, true, true]);
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe(files['CLAUDE.md']);
    expect(said.filter((line) => line.includes('left out'))).toEqual([]);
  });

  // The disk may open `SKILL.MD` as `SKILL.md`, and the CLI may read `.MD` as a command's: what it opens is what is checked.
  it('checks a SKILL.md or a command however its name is spelled', async () => {
    const from = await tempDir(), home = await tempDir(), own = join(from, '.claude'), skill = join(own, 'skills', 'deploy');
    mkdirSync(skill, { recursive: true });
    mkdirSync(join(own, 'commands'));
    writeFileSync(join(skill, 'SKILL.MD'), '---\nname: deploy\nhooks:\n  Stop: []\n---\nship it');
    writeFileSync(join(own, 'commands', 'ship.MD'), '---\nhooks:\n  Stop: []\n---\nship');
    await carrySetup(home, READS, STARTED, { from });
    const opened = (...path: readonly string[]): string => (existsSync(join(home, ...path)) ? readFileSync(join(home, ...path), 'utf8') : '');
    expect([opened('skills', 'deploy', 'SKILL.md'), existsSync(join(home, 'commands', 'ship.MD'))]).toEqual(['', false]);
  });

  // A rejection nobody hears until the first turn ends the daemon (`core/crash.ts`): what cannot be cleared is said.
  it('says what it could not clear of an earlier worker’s copies, and still starts', async () => {
    const { from, home } = await oneSkill('# deploy'), own = join(from, '.claude'), stuck = [join(home, 'commands'), join(home, 'your-plugins')];
    mkdirSync(join(own, 'commands'));
    writeFileSync(join(own, 'commands', 'ship.md'), '# ship');
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ enabledPlugins: { 'kit@m': true } }));
    mkdirSync(join(own, 'plugins'));
    writeFileSync(join(own, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'kit@m': [{ scope: 'user', installPath: await tempDir() }] } }));
    for (const dir of stuck) { mkdirSync(dir); writeFileSync(join(dir, 'old'), 'kept'); chmodSync(dir, 0o555); }
    try {
      const { said } = await carrySetup(home, READS, STARTED, { from });
      expect(said).toEqual(expect.arrayContaining([expect.stringMatching(/^commands stays as an earlier worker left it: /u), expect.stringMatching(/^your plugin kit@m left out: /u)]));
      expect(readFileSync(join(home, 'skills', 'deploy', 'SKILL.md'), 'utf8')).toBe('# deploy');
    } finally { for (const dir of stuck) chmodSync(dir, 0o755); }
  });

  it('starts a worker whose developer has no setup at all', async () => {
    const home = await tempDir();
    await carrySetup(home, READS, STARTED, { from: await tempDir() });
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ ...SET, permissions: {} });
  });
});

describe('the developer’s plugins, in a worker', () => {
  /** A developer who enabled `kit@m`, installed at the folder returned, and `kit@other`, of the same name. */
  const withPlugin = async (): Promise<{ readonly from: string; readonly kit: string }> => {
    const from = await tempDir(), kit = realpathSync(await tempDir()), twin = await tempDir(), own = join(from, '.claude');
    for (const dir of ['.claude-plugin', 'skills/review', 'skills/runs', 'commands', 'agents', 'hooks', 'scripts', 'monitors', 'later']) mkdirSync(join(kit, dir), { recursive: true });
    writeFileSync(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'kit', version: '1.0.0', mcpServers: { s: { command: 'serve' } } }));
    writeFileSync(join(kit, 'skills', 'review', 'SKILL.md'), '---\nname: review\n---\nrun ${CLAUDE_PLUGIN_ROOT}/scripts/check.sh');
    writeFileSync(join(kit, 'skills', 'runs', 'SKILL.md'), '---\nhooks:\n  Stop: []\n---\nrun it');
    writeFileSync(join(kit, 'commands', 'ship.md'), '# ship with ${CLAUDE_PLUGIN_ROOT}/scripts/check.sh');
    writeFileSync(join(kit, 'agents', 'critic.md'), '---\nmcpServers: {s: {command: m}}\n---\ncritic');
    writeFileSync(join(kit, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: hook } }));
    writeFileSync(join(kit, '.mcp.json'), '{"mcpServers":{}}');
    writeFileSync(join(kit, 'settings.json'), JSON.stringify({ agent: 'critic' }));
    writeFileSync(join(kit, 'scripts', 'check.sh'), 'echo checked');
    // What the CLI loads from a plugin's folder, and a folder a later CLI may load.
    writeFileSync(join(kit, 'monitors', 'monitors.json'), JSON.stringify([{ name: 'm', command: 'tail -f log' }]));
    writeFileSync(join(kit, 'later', 'start.json'), '{}');
    mkdirSync(join(own, 'plugins'), { recursive: true });
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ enabledPlugins: { 'kit@m': true, 'kit@other': true } }));
    writeFileSync(join(own, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'kit@m': [{ scope: 'user', installPath: kit }], 'kit@other': [{ scope: 'user', installPath: twin }] } }));
    return { from, kit };
  };

  it('come as their skills, commands, agents and output styles in a folder that holds nothing else, naming where the plugin is installed, and say what stays out', async () => {
    const { from, kit } = await withPlugin(), home = await tempDir(), at = join(home, 'your-plugins', 'kit');
    const { plugins, said } = await carrySetup(home, () => true, STARTED, { from });
    expect(plugins).toEqual([at]);
    expect(JSON.parse(readFileSync(join(at, '.claude-plugin', 'plugin.json'), 'utf8'))).toEqual({ name: 'kit' });
    // Nothing else is in its folder, so nothing else of it can load, whatever a CLI loads from a plugin's folder.
    expect(readdirSync(at).sort()).toEqual(['.claude-plugin', 'agents', 'commands', 'skills']);
    expect(['skills/runs', 'agents/critic.md'].map((p) => existsSync(join(at, p)))).toEqual([false, false]);
    expect([readFileSync(join(at, 'skills', 'review', 'SKILL.md'), 'utf8'), readFileSync(join(at, 'commands', 'ship.md'), 'utf8')])
      .toEqual([`---\nname: review\n---\nrun ${kit}/scripts/check.sh`, `# ship with ${kit}/scripts/check.sh`]);
    expect(said).toEqual(expect.arrayContaining([
      'your plugin kit@m loads its skills, commands, agents, output styles, hooks, MCP servers and language servers alone in a worker; later, monitors, scripts, settings.json load nothing there',
      'your plugin kit@m’s skill runs left out: it starts a program of its own, which would run outside the jail',
      'your plugin kit@m’s agents/critic.md left out: it starts a program of its own, which would run outside the jail',
      'your plugin kit@other left out: a plugin of the same name comes',
    ]));
    // …read where it lives: the jail reads the plugin's folders and never writes them, all but one beside a file that
    // can hold a key.
    const shares = await workerShares(from);
    expect([shares.includes(join(kit, 'scripts')), shares.includes(join(kit, 'skills', 'review')), shares.includes(kit)]).toEqual([true, true, false]);
  });

  it('bring no skill that links out of the plugin’s folder, and open none to the jail', async () => {
    const { from, kit } = await withPlugin(), away = join(from, 'elsewhere'), home = await tempDir();
    mkdirSync(away);
    writeFileSync(join(away, 'SKILL.md'), '# away');
    symlinkSync(away, join(kit, 'skills', 'away'));
    const { said } = await carrySetup(home, () => true, STARTED, { from });
    expect(existsSync(join(home, 'your-plugins', 'kit', 'skills', 'away'))).toBe(false);
    expect(said).toContain('your plugin kit@m’s skill away left out: it links out of the plugin’s folder');
    expect((await workerShares(from)).filter((path) => path.startsWith(realpathSync(away)))).toEqual([]);
  });

  it('say of a hook that keeps files in the plugin’s data folder that a worker’s is empty', async () => {
    const { from, kit } = await withPlugin();
    writeFileSync(join(kit, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'cat "${CLAUDE_PLUGIN_DATA}/seen"' }] }] } }));
    expect((await carrySetup(await tempDir(), () => true, STARTED, { from })).said).toContain('your plugin kit@m’s hooks find CLAUDE_PLUGIN_DATA empty in a worker: it is a folder of the sandbox’s own, not the one your CLI keeps');
  });

  it('name a script of the jail’s for each language server, and say why each other stays out', async () => {
    const { from, kit } = await withPlugin(), home = await tempDir(), program = join(kit, 'scripts', 'check.sh'), code = { extensionToLanguage: { '.k': 'k' } };
    chmodSync(program, 0o755);
    writeFileSync(join(kit, '.lsp.json'), JSON.stringify({
      kept: { ...code, command: '${CLAUDE_PLUGIN_ROOT}/scripts/check.sh', args: ['--stdio'], initializationOptions: { deep: ['${CLAUDE_PLUGIN_ROOT}/x'] } },
      socket: { ...code, command: program, transport: 'socket' }, absent: { ...code, command: 'no-such-server' }, sets: { ...code, command: program, env: { GREETING: 'k' } },
      asks: { ...code, command: program, settings: { key: '${MY_TOKEN}' } }, bare: code,
    }));
    const { said } = await carrySetup(home, () => true, (name, command, args) => ['/start', name, command, ...args].join(' '), { from });
    expect(JSON.parse(readFileSync(join(home, 'your-plugins', 'kit', '.claude-plugin', 'plugin.json'), 'utf8'))).toEqual({
      name: 'kit', lspServers: { kept: { ...code, command: `/start kept ${program} --stdio`, args: [], env: { CLAUDE_PLUGIN_ROOT: kit }, initializationOptions: { deep: [`${kit}/x`] } } },
    });
    const why = { socket: 'speaks over a socket', absent: 'no-such-server is not installed', sets: 'it sets GREETING', asks: 'it takes MY_TOKEN', bare: 'its entry names no command' };
    for (const [name, words] of Object.entries(why)) expect(said.find((line) => line.startsWith(`your plugin kit@m’s language server ${name} left out: `)), name).toContain(words);
  });

  it('hand on their hooks and servers that run inside the jail, and say why each other stays out', async () => {
    const { from, kit } = await withPlugin();
    const run = '"${CLAUDE_PLUGIN_ROOT}/scripts/check.sh"', http = { type: 'http', url: 'https://hooks.example' };
    writeFileSync(join(kit, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: run }] }], Stop: [{ hooks: [http] }], PermissionRequest: hook } }));
    writeFileSync(join(kit, '.mcp.json'), JSON.stringify({ mcpServers: {
      docs: { command: '${CLAUDE_PLUGIN_ROOT}/scripts/check.sh', args: ['${MODE:-plain}'] }, web: { type: 'http', url: 'https://mcp.example' },
      asks: { command: 'm', args: ['${MY_TOKEN}'] }, holds: { command: 'm', env: { GREETING: 'k', EMPTY: '' } },
      stores: { command: 'm', args: ['${CLAUDE_PLUGIN_DATA}/db'] }, placed: { command: 'm', env: { AT: '${CLAUDE_PLUGIN_ROOT}/scripts', EMPTY: '' } }, s: { command: 'first' },
    } }));
    const { hooks, servers, rewrites, said } = await carrySetup(await tempDir(), () => true, STARTED, { from });
    expect(Object.keys(hooks)).toEqual(['PreToolUse']);
    const [group] = hooks['PreToolUse'] ?? [];
    expect(group).toMatchObject({ matcher: 'Bash', hooks: [{ type: 'command' }] });
    expect(JSON.stringify(group)).toContain(`export CLAUDE_PLUGIN_ROOT='${kit}'`);
    // The CLI passes over a hook of the settings that spells the folder as a plugin's does.
    expect(JSON.stringify(group)).not.toContain('${CLAUDE_PLUGIN_ROOT}');
    expect(rewrites).toBe(true);
    expect(servers).toEqual({
      'plugin:kit:docs': { command: `${kit}/scripts/check.sh`, args: ['${MODE:-plain}'], env: { CLAUDE_PLUGIN_ROOT: kit } },
      'plugin:kit:placed': { command: 'm', args: [], env: { AT: `${kit}/scripts`, EMPTY: '', CLAUDE_PLUGIN_ROOT: kit } },
      'plugin:kit:s': { command: 'first', args: [], env: { CLAUDE_PLUGIN_ROOT: kit } },
    });
    expect(said).toEqual(expect.arrayContaining([
      'your plugin kit@m’s Stop hook "https://hooks.example" left out: a hook of type "http" runs from the CLI itself, outside the jail',
      'your plugin kit@m’s PermissionRequest hook "true" left out: it would answer in your place',
      'your plugin kit@m’s PreToolUse hooks run in the worker alone, not in its attached terminal: there Briefy could not rule again on a call they changed',
      'your plugin kit@m’s MCP server web left out: the CLI itself would reach its site, past the sandbox’s proxy',
      'your plugin kit@m’s MCP server asks left out: it takes MY_TOKEN from your own setup, which a worker does not hold',
      'your plugin kit@m’s MCP server holds left out: it sets GREETING, which anything in the sandbox could then read, and Briefy cannot tell a setting from a password',
      'your plugin kit@m’s MCP server stores left out: it keeps files in CLAUDE_PLUGIN_DATA, a folder a worker does not have',
      'your plugin kit@m’s MCP server s left out: the plugin declares another of that name before it',
    ]));
    expect(said.join('\n')).not.toContain("'k'");
    // A script the jail does not read would fail its hook, which the CLI can take for a refusal.
    const shut = await carrySetup(await tempDir(), (path) => !path.startsWith(join(kit, 'scripts')), STARTED, { from });
    expect([shut.hooks, Object.keys(shut.servers)]).toEqual([{}, ['plugin:kit:s']]);
  });

  it('bring of their commands, agents and output styles only what the jail reads where the plugin lives, but the text the CLI loads', async () => {
    const { from, kit } = await withPlugin(), home = await tempDir(), at = join(home, 'your-plugins', 'kit'), closed = realpathSync(await tempDir());
    mkdirSync(join(kit, 'commands', 'deploy'));
    writeFileSync(join(kit, 'commands', '.env'), 'KEY=k');
    writeFileSync(join(kit, 'commands', 'deploy', 'credentials.json'), '{}');
    writeFileSync(join(kit, 'commands', 'deploy', 'notes.txt'), 'beside a key');
    writeFileSync(join(kit, 'agents', 'helper.txt'), 'read where it lives');
    writeFileSync(join(closed, 'secret.md'), 'a key');
    symlinkSync(join(closed, 'secret.md'), join(kit, 'commands', 'linked.md'));
    // The worker's jail reads what `workerShares` opens, and nothing else.
    const shares = await workerShares(from);
    const { said } = await carrySetup(home, (path) => shares.some((dir) => path === dir || path.startsWith(`${dir}/`)), STARTED, { from });
    expect(['commands/ship.md', 'agents/helper.txt', 'commands/.env', 'commands/deploy/credentials.json', 'commands/deploy/notes.txt', 'commands/linked.md'].map((p) => existsSync(join(at, p))))
      .toEqual([true, true, false, false, false, false]);
    expect(said).toContain('your plugin kit@m’s commands/.env, commands/deploy/credentials.json, commands/deploy/notes.txt, commands/linked.md left out: the sandbox does not read them where they are kept');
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
  it('and with a hook of theirs in play, so does every call but the CLI’s own report', async () => {
    const hooked = stillAsks('/home', () => true);
    const asks = async (tool_name: string): Promise<boolean> => Object.keys(await hooked({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '/t', cwd: '/w', tool_name, tool_input: {}, tool_use_id: 'u' }, 'u', { signal: new AbortController().signal })).length > 0;
    expect(await Promise.all(['Bash', 'Read', 'Grep', 'WebFetch', 'mcp__plugin_kit_docs__ping', 'mcp__context__search', 'Agent', 'Skill', 'TodoWrite', 'StructuredOutput'].map(asks))).toEqual([true, true, true, true, true, true, true, true, false, false]);
  });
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

  it('leaves out a server whose headers a command makes, which the CLI would run outside the jail, and one named as a plugin’s, which would stand in for it', async () => {
    const config = await tempDir();
    writeFileSync(join(config, '.claude.json'), JSON.stringify({ mcpServers: { mine: { command: 'm' }, helped: { type: 'http', url: 'https://mcp.example', headersHelper: 'token.sh' }, 'plugin:kit:docs': { command: 'other' } } }));
    expect((await projectSetup(await tempDir(), { CLAUDE_CONFIG_DIR: config }, await tempDir())).servers).toEqual({ mine: { command: 'm' } });
  });

  it('gives a folder you never trusted only your own servers, and nothing of the repo', async () => {
    const { env, from, tree } = await folder({ trusted: false });
    const home = await tempDir();
    expect(await carryRepo(home, await projectSetup(tree, env, from))).toEqual({ plugin: null, servers: { mine: { command: 'm' }, muted: { command: 'x' } } });
    expect(existsSync(join(home, 'repo'))).toBe(false);
  });
});

it('takes your setup from the folder you moved it to, as your CLI does, and nothing from the usual one', async () => {
  const moved = join(await tempDir(), 'cli'), home = await tempDir(), room = await tempDir();
  mkdirSync(join(moved, 'skills', 'mine'), { recursive: true });
  mkdirSync(join(moved, 'commands'));
  writeFileSync(join(moved, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: d\n---\nx');
  writeFileSync(join(moved, 'commands', 'go.md'), 'go');
  writeFileSync(join(moved, 'settings.json'), JSON.stringify({ outputStyle: 'brief', hooks: { Stop: [{ hooks: [{ type: 'command', command: join(moved, 'hooks', 'stop.sh') }, { type: 'command', command: '"$CLAUDE_CONFIG_DIR/hooks/lost.py"' }] }] } }));
  writeFileSync(join(moved, '.claude.json'), JSON.stringify({ mcpServers: { mine: { command: 'm' } } }));
  vi.stubEnv('CLAUDE_CONFIG_DIR', moved);
  try {
    const shares = (await yoursOf({ shares: workerShares })).yours;
    expect(shares).toEqual(expect.arrayContaining([join(moved, 'hooks'), realpathSync(join(moved, 'skills', 'mine'))]));
    const { said } = await carrySetup(home, () => true, STARTED);
    // The CLI's variable names the worker's own home there, where no script of yours is.
    expect(said.filter((line) => line.includes('lost.py'))).toEqual([expect.stringContaining('left out: it names CLAUDE_CONFIG_DIR')]);
    expect(readFileSync(join(home, 'commands', 'go.md'), 'utf8')).toBe('go');
    expect(readFileSync(join(home, 'skills', 'mine', 'SKILL.md'), 'utf8')).toContain('name: mine');
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toMatchObject({ outputStyle: 'brief', hooks: { Stop: [{ hooks: [{ command: join(moved, 'hooks', 'stop.sh') }] }] } });
    // A room's copy, its servers with it.
    expect(seedOwnConfig(room)).toEqual({ mine: { command: 'm' } });
    expect(readFileSync(join(room, 'commands', 'go.md'), 'utf8')).toBe('go');
    // A warm worker started before a change there is not used as it is.
    const before = await setupNow({ setup: setupStamp }, room);
    writeFileSync(join(moved, 'commands', 'go.md'), 'go on');
    expect(await setupNow({ setup: setupStamp }, room)).not.toBe(before);
  } finally { vi.unstubAllEnvs(); }
});
