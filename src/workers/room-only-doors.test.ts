// The room-only CLIs' doors (rooms P3, task row 19), each driven through the real hooks channel: the CLI's own payload
// fired through the room's hook command, read by the room's watcher in that CLI's dialect, and the room's answer
// printed back in the CLI's own words. The command lines each CLI is started with are checked here too; that the real
// binaries still take them is E160's.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PTY } from '../core/budgets.js';
import { isObject } from '../core/schema.js';
import { commitFiles, fireHook, keptHooks, tempDir, tempRepo } from './fixture.js';
import { uncommittedFiles } from './worktree.js';
import { ok } from '../core/result.js';
import { answersOf, ASKED, LONGEST_S, roomHookCommand, roomWaitFor, UNTAKEN, type Hook, type HookAnswer, type HookDialect } from './hooks.js';
import { paths } from '../core/paths.js';
import { ROOM_BROWSER_NOTE } from './browser-asks.js';
import { AI_CREDITS, COPILOT_DIALECT, copilotHome, roomArgs as copilotArgs } from './copilot-room.js';
import { refusedIn } from './room-refusal.js';
import { CURSOR_DIALECT, roomArgs as cursorArgs } from './cursor-room.js';
import { GEMINI_DIALECT, linked, roomArgs as geminiArgs, roomSettings } from './gemini-room.js';
import { OPENCODE_READS } from './opencode-own.js';
import { opencodeHome, pluginSource, opencodeArgs, roomArgs as forkArgs } from './opencode-room.js';
import { DECISION_DIALECT, writeAboveWorktree } from './room-home.js';
import { aiderHome, roomArgs as aiderArgs } from './aider-room.js';
import { ampHome } from './amp-room.js';
import { startedSaid } from './as-started.js';
import { unjailed } from './jail.js';
import { OWN } from './own-fixture.js';
import { kiloHome } from './kilo-room.js';
import { extensionSource, roomArgs as piArgs } from './pi-room.js';
import { droidHome, roomArgs as droidArgs } from './droid-room.js';
import { qwenHome, roomSettings as qwenSettings } from './qwen-room.js';
import { roomArgs as kimiArgs, roomConfig as kimiConfig, roomPlugin as kimiPlugin } from './kimi-room.js';
import { GROK_DIALECT, grokHome, roomArgs as grokArgs } from './grok-room.js';
import { crushHome, roomArgs as crushArgs } from './crush-room.js';
import { GOOSE_DIALECT, gooseHome, roomArgs as gooseArgs } from './goose-room.js';
import { roomOnlyAdapters } from './index.js';
import { onHost } from './jail-fixture.js';

const RULE = "briefy's rule: never push to main";

it('accepts personal API keys consistently in every room sharing the same vendor key', () => {
  const doors = roomOnlyAdapters().filter((a) => a.room?.login?.env === 'ANTHROPIC_API_KEY');
  expect(doors.map((a) => a.capability.id)).toEqual(['aider', 'pi', 'crush', 'goose']);
  const personal = 'sk-ant-usr-' + 'synthetic-room-key-0123456789';
  const subscription = 'sk-ant-oat01-' + 'synthetic-subscription-0123456789';
  for (const door of doors) {
    expect(door.room?.login?.shape.test(personal)).toBe(true);
    expect(door.room?.login?.shape.test(subscription)).toBe(false);
  }
});

// Amp's execute-mode docs (read 2026-11-03): an access token from Settings starts with sgamp_, and its CLI rejects the
// session token `amp login` stores — so the card refuses it in those words, with the page that makes the right one.
it('keeps an Amp access token, and refuses the session token `amp login` stores, saying where to make one', () => {
  const login = roomOnlyAdapters().find((a) => a.capability.id === 'amp')?.room?.login;
  expect(login?.shape.test(`sgamp_user_${'a'.repeat(24)}`)).toBe(true);
  expect(login?.shape.test('a'.repeat(40))).toBe(false);
  expect(login?.shape.test('sgamp_')).toBe(false);
  expect(login?.refused).toContain('`amp login`');
  expect(login?.refused).toContain(login?.make ?? 'no page');
});

type PluginHooks = Readonly<Record<string, (...args: readonly unknown[]) => Promise<unknown>>>;
const isHooks = (value: unknown): value is PluginHooks => isObject(value) && Object.values(value).every((f) => typeof f === 'function');

/** A module the room wrote, imported, its export `name` called with `args`. */
const madeBy = async (file: string, name: string, args: readonly unknown[]): Promise<unknown> => {
  const loaded: unknown = await import(pathToFileURL(file).href);
  const make: unknown = isObject(loaded) ? loaded[name] : undefined;
  if (typeof make !== 'function') throw new Error(`the module exports no ${name}`);
  return Reflect.apply(make, undefined, [...args]);
};

/** A module's source written where it can be imported. */
const written = async (source: string): Promise<string> => {
  const file = join(await tempDir(), 'briefy-room.mjs');
  writeFileSync(file, source);
  return file;
};

/** What a plugin's default export makes by `name`. */
const madeByPlugin = async (file: string, name: 'server' | 'setup', args: readonly unknown[]): Promise<unknown> => {
  const loaded: unknown = await import(pathToFileURL(file).href), plugin: unknown = isObject(loaded) ? loaded['default'] : undefined;
  const make: unknown = isObject(plugin) && plugin['id'] === 'briefy-room' ? plugin[name] : undefined;
  if (typeof make !== 'function') throw new Error(`the plugin has no ${name}`);
  return Reflect.apply(make, undefined, [...args]);
};

/** The plugin as OpenCode 1 loads it: its `server` called. */
const pluginOf = async (file: string): Promise<PluginHooks> => {
  const made = await madeByPlugin(file, 'server', []);
  if (!isHooks(made)) throw new Error('the plugin made no hooks');
  return made;
};

/** The extension as Pi loads it: its default export given an API that keeps each handler by its event. */
const extensionOf = async (file: string): Promise<PluginHooks> => {
  const handlers: Record<string, (...args: readonly unknown[]) => Promise<unknown>> = {};
  await madeBy(file, 'default', [{ on: (event: string, handler: (...args: readonly unknown[]) => Promise<unknown>) => (handlers[event] = handler) }]);
  return handlers;
};

/** A room's watcher in `dialect`, keeping what it heard, answering a tool call with `floor` on the rule. */
const room = async (dialect: HookDialect | undefined, floor: HookAnswer['permissionDecision']): Promise<{ readonly dir: string; readonly seen: Hook[]; readonly close: () => void }> => {
  const dir = join(await tempDir(), 'facts');
  const { seen, watch } = keptHooks(dir, (h) => (h.hook_event_name === 'PreToolUse' ? { permissionDecision: floor, permissionDecisionReason: RULE } : null), 'pass', dialect);
  return { dir, seen, close: () => { watch.close(); } };
};

describe('the gemini door', () => {
  it('reads its tool call as the room’s and asks the rule in its words; its answer is the claim, its dialog needs you', async () => {
    const r = await room(GEMINI_DIALECT, 'ask');
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { session_id: 's1', hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'git push origin main' } });
    expect(JSON.parse(out)).toEqual({ decision: 'ask', reason: RULE, systemMessage: RULE });
    await fireHook(roomHookCommand(r.dir, 'Stop'), { session_id: 's1', hook_event_name: 'AfterAgent', prompt: 'p', prompt_response: 'pushed nothing' });
    await fireHook(roomHookCommand(r.dir, 'Notification'), { session_id: 's1', hook_event_name: 'Notification', notification_type: 'ToolPermission', message: 'Allow shell?' });
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', tool_name: 'run_shell_command' }, { hook_event_name: 'Stop', last_assistant_message: 'pushed nothing' }, { hook_event_name: 'Notification', notification_type: 'permission_prompt' }]);
    r.close();
  });

  it('starts on the room’s session or takes it up again, and runs a key you gave on the key', () => {
    expect(geminiArgs({ session: 'u1', resume: false, first: 'again' })).toEqual(['--session-id', 'u1', '--prompt-interactive', 'again']);
    // Words `/tell` gave reach the session taken up again.
    expect(geminiArgs({ session: 'u1', resume: true, first: 'told' })).toEqual(['--resume', 'u1', '--prompt-interactive', 'told']);
    expect(geminiArgs({ session: 'u1', resume: true })).toEqual(['--resume', 'u1']);
    const own = { ui: { theme: 'x' }, security: { auth: { selectedType: 'oauth-personal' } } };
    expect(roomSettings(own, 'yours')).toMatchObject({ ui: { theme: 'x', dynamicWindowTitle: true }, hooksConfig: { enabled: true }, general: { enableAutoUpdate: false }, tools: { sandbox: false }, security: { auth: { selectedType: 'oauth-personal' } } });
    expect(roomSettings(own, 'key')).toMatchObject({ security: { auth: { selectedType: 'gemini-api-key' } } });
  });

  onHost('has Gemini register Briefy’s extension in the room’s home and sandbox at each start, and says what is missing where it does not', async () => {
    const home = realpathSync(await tempDir()), own = join(home, '.gemini'), file = join(home, 'gemini'), wrapped: string[] = [];
    // As Gemini's: a name it has a folder of is refused.
    writeFileSync(file, `#!/bin/sh
case "$1" in --version) echo 0.74.1; exit;; esac
[ -s "$3/gemini-extension.json" ] && [ -s "$3/hooks/hooks.json" ] || { echo 'no manifest' >&2; exit 1; }
[ -e "$GEMINI_CLI_HOME/.gemini/extensions" ] || [ -e "$GEMINI_CLI_HOME/.gemini/extension_integrity.json" ] && { echo 'a directory with that name already exists' >&2; exit 1; }
[ -e "$GEMINI_CLI_HOME/refuses" ] && { printf 'first\\nnot loaded\\n' >&2; exit 1; }
mkdir "$GEMINI_CLI_HOME/.gemini/extensions"; echo "$1 $2 $4" > "$GEMINI_CLI_HOME/.gemini/extension_integrity.json"
`, { mode: 0o755 });
    const start = (limitS?: number): Promise<readonly string[]> => linked({ home, cwd: home, file, reads: () => true, jail: { backend: 'off', wrap: (program, args) => { wrapped.push(program); return { file: program, args }; } } }, limitS);
    expect([await start(), await start(), readFileSync(join(own, 'extension_integrity.json'), 'utf8')]).toEqual([[], [], 'extensions link --consent\n']);
    writeFileSync(join(home, 'refuses'), '');
    expect(await start()).toEqual([expect.stringMatching(/did not load Briefy’s extension.*does not ask.*turns.*instructions.*version 0\.74\.1: not loaded/u)]);
    writeFileSync(file, '#!/bin/sh\ncase "$1" in --version) echo 0.74.1; exit;; esac\nexit 1\n', { mode: 0o755 });
    expect(await start()).toEqual([expect.stringMatching(/\(version 0\.74\.1: it gave no reason\)$/u)]);
    writeFileSync(file, '#!/bin/sh\ncase "$1" in --version) echo 0.74.1; exit;; esac\nexec sleep 60\n', { mode: 0o755 });
    expect(await start(0.1)).toEqual([expect.stringMatching(/\(version 0\.74\.1: it did not answer in 0\.1 seconds\)$/u)]);
    expect(wrapped).toEqual([file, file, file, file, file]);
  });
});

describe('the copilot door', () => {
  it('reads a call in its own shape and answers in both', async () => {
    const r = await room(COPILOT_DIALECT, 'ask');
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { hook_event_name: 'PreToolUse', session_id: 's2', toolName: 'bash', toolArgs: '{"command":"git push"}' });
    expect(JSON.parse(out)).toEqual({ permissionDecision: 'ask', permissionDecisionReason: RULE, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: RULE } });
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', tool_name: 'bash', tool_input: { command: 'git push' } }]);
    r.close();
  });

  it('never updates, never takes remote control, and keeps its token out of what it runs', () => {
    expect(copilotArgs({ session: 'u2', resume: false })).toEqual(['--session-id', 'u2', '--no-auto-update', '--no-remote', '--secret-env-vars=COPILOT_GITHUB_TOKEN']);
    const told = copilotArgs({ session: 'u2', resume: true, first: 'x' });
    expect([told.slice(0, 2), told.slice(-2)]).toEqual([['--resume', 'u2'], ['--interactive', 'x']]);
  });

  // 1.0.89's own payload, as it fired against a stand-in that answered 402 (2026-10-03): the vendor's error as the CLI
  // read it, in the error's message.
  const failed = (said: string, context = 'model_call'): Readonly<Record<string, unknown>> => ({ hook_event_name: 'ErrorOccurred', session_id: 's2', error: { message: said, name: 'Error', stack: `Error: ${said}` }, error_context: context, recoverable: true });

  it('installs its error hook among the room’s, as the turn’s failure', async () => {
    const home = await tempDir();
    copilotHome({ home, facts: join(home, 'briefy'), cwd: await tempDir(), token: null, masked: null });
    const hooks: unknown = JSON.parse(readFileSync(join(home, 'hooks', 'briefy-room.json'), 'utf8'));
    expect(hooks).toMatchObject({ hooks: { ErrorOccurred: [{ hooks: [{ command: roomHookCommand(join(home, 'briefy'), 'StopFailure') }] }] } });
  });

  it('hears a model call its quota refused as its own words, or the vendor’s — and no other failure', async () => {
    const r = await room(COPILOT_DIALECT, 'ask');
    const quota = [failed('{"code":"quota_exceeded"}'), failed('{"message":"Your budget is spent.","code":"additional_spend_limit_reached"}')];
    // A rate limit it retries or offers its auto model for, this session's own cap, a server error, a command that
    // failed printing the code, an error that is no vendor's.
    const not = [failed('{"code":"user_weekly_rate_limited"}'), failed('{"code":"session_quota_exceeded"}'), failed('{"message":"boom","code":"internal"}'), failed('{"code":"quota_exceeded"}', 'tool_execution'), failed('quota_exceeded')];
    for (const payload of [...not, ...quota]) await fireHook(roomHookCommand(r.dir, 'StopFailure'), payload);
    expect(r.seen.map((h) => refusedIn(AI_CREDITS, h))).toEqual(["You've run out of your included AI credits for the month. Manage budget: https://github.com/settings/copilot/features", 'Your budget is spent.']);
    r.close();
  });
});

describe('the cursor door', () => {
  it('names its conversation the session, refuses the rule in its words, and claims its answer', async () => {
    const r = await room(CURSOR_DIALECT, 'deny');
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { hook_event_name: 'preToolUse', conversation_id: 'c3', tool_name: 'Shell', tool_input: { command: 'git push' } });
    expect(JSON.parse(out)).toEqual({ permission: 'deny', user_message: RULE, agent_message: RULE });
    await fireHook(roomHookCommand(r.dir, 'Stop'), { hook_event_name: 'afterAgentResponse', conversation_id: 'c3', text: 'done' });
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', session_id: 'c3' }, { hook_event_name: 'Stop', last_assistant_message: 'done' }]);
    r.close();
  });

  it('takes a session up again only once it has one', () => {
    const base = ['--plugin-dir', '/p', '--sandbox', 'disabled', '--disable-indexing'];
    expect(cursorArgs({ plugin: '/p', endpoint: null, session: '', resume: true })).toEqual(base);
    expect(cursorArgs({ plugin: '/p', endpoint: null, session: 'c3', resume: true })).toEqual([...base, '--resume', 'c3']);
    expect(cursorArgs({ plugin: '/p', endpoint: null, session: '', resume: false, first: 'go' })).toEqual([...base, '--', 'go']);
    // A masked room's agent goes to the forwarder, by the one name a server-sent agent URL gives way to.
    expect(cursorArgs({ plugin: '/p', endpoint: 'http://localhost:4100', session: '', resume: false })).toEqual([...base, '--agent-endpoint', 'http://localhost:4100']);
  });
});

describe('the opencode door', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('its plugin tells the room each event in the room’s words, and a refused call throws', async () => {
    const r = await room(undefined, 'deny');
    const hooks = await pluginOf(await written(pluginSource(r.dir)));
    await hooks['event']?.({ event: { type: 'session.created', properties: { info: { id: 'ses_4' } } } });
    await hooks['chat.message']?.({ sessionID: 'ses_4' }, { parts: [{ type: 'text', text: 'push it' }] });
    await expect(hooks['tool.execute.before']?.({ tool: 'bash', sessionID: 'ses_4', callID: 'k' }, { args: { command: 'git push' } })).rejects.toThrow(RULE);
    await hooks['event']?.({ event: { type: 'session.idle', properties: { sessionID: 'ses_4' } } });
    expect(r.seen).toMatchObject([{ hook_event_name: 'SessionStart', session_id: 'ses_4' }, { hook_event_name: 'UserPromptSubmit', prompt: 'push it' }, { hook_event_name: 'PreToolUse', tool_name: 'bash' }, { hook_event_name: 'Stop' }]);
    r.close();
  });

  it('its plugin tells only the calls of an OpenCode that a command of the tab starts', async () => {
    const r = await room(undefined, 'deny');
    vi.stubEnv('BRIEFY_TAB_CLI', `${r.dir}:1`);
    const hooks = await pluginOf(await written(pluginSource(r.dir)));
    await hooks['event']?.({ event: { type: 'session.created', properties: { info: { id: 'ses_9' } } } });
    await expect(hooks['tool.execute.before']?.({ tool: 'bash', sessionID: 'ses_9', callID: 'k' }, { args: { command: 'git push' } })).rejects.toThrow(RULE);
    await hooks['event']?.({ event: { type: 'session.idle', properties: { sessionID: 'ses_9' } } });
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', nested: true }]);
    r.close();
  });

  it('its plugin tells the same to the room from OpenCode 2, where a refused call throws and a subagent ends no turn', async () => {
    const r = await room(undefined, 'deny'), hooks: Record<string, (event: unknown) => Promise<void>> = {};
    const hook = (name: string, handler: (event: unknown) => Promise<void>): Promise<void> => { hooks[name] = handler; return Promise.resolve(); };
    const events = [
      { type: 'session.created', data: { sessionID: 'ses_4' } },
      { type: 'session.created', data: { sessionID: 'ses_5', parentID: 'ses_4' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_5' } },
      { type: 'permission.asked', data: { sessionID: 'ses_5', action: 'shell' } },
      { type: 'session.execution.failed', data: { sessionID: 'ses_4', error: { type: 'unknown', message: 'overloaded' } } },
      { type: 'session.execution.interrupted', data: { sessionID: 'ses_4' } },
    ];
    const subscribe = async function* (): AsyncGenerator { for (const event of events) yield await Promise.resolve(event); };
    const end = await madeByPlugin(await written(pluginSource(r.dir)), 'setup', [{ tool: { hook }, session: { hook }, event: { subscribe } }]);
    await expect.poll(() => r.seen).toHaveLength(4);
    expect(r.seen).toMatchObject([{ hook_event_name: 'SessionStart', session_id: 'ses_4' }, { hook_event_name: 'Notification', session_id: 'ses_5' }, { hook_event_name: 'StopFailure', error_details: 'overloaded' }, { hook_event_name: 'Stop', session_id: 'ses_4' }]);
    await hooks['prompt']?.({ sessionID: 'ses_4', prompt: { text: 'push it' } });
    await hooks['prompt']?.({ sessionID: 'ses_5', prompt: { text: 'a task' } });
    await expect(hooks['execute.before']?.({ tool: 'shell', sessionID: 'ses_5', input: { command: 'git push' } })).rejects.toThrow(RULE);
    expect(r.seen.slice(4)).toMatchObject([{ hook_event_name: 'UserPromptSubmit', prompt: 'push it' }, { hook_event_name: 'PreToolUse', tool_name: 'bash', tool_input: { command: 'git push' } }]);
    expect(typeof end).toBe('function');
    r.close();
  });

  it('its plugin registers and tells nothing by its setup where the context has no tools, as with OpenCode 1', async () => {
    const r = await room(undefined, 'deny'), used: string[] = [];
    const hook = (name: string): void => { used.push(name); }, subscribe = (): void => { used.push('events'); };
    expect(await madeByPlugin(await written(pluginSource(r.dir)), 'setup', [{ session: { hook }, event: { subscribe } }])).toBeUndefined();
    expect([used, readdirSync(r.dir).filter((name) => name.endsWith('.req'))]).toEqual([[], []]);
    r.close();
  });

  it('its plugin tells a session with no sandbox that it is in place, with either OpenCode, and a sandboxed one nothing', async () => {
    const own = await room(undefined, 'deny'), boxed = await room(undefined, 'deny');
    const hook = (): Promise<void> => Promise.resolve(), subscribe = async function* (): AsyncGenerator { yield await Promise.resolve({ type: 'none' }); };
    for (const source of [pluginSource(boxed.dir), pluginSource(own.dir, { reads: OPENCODE_READS })]) {
      const file = await written(source);
      await (await pluginOf(file))['config']?.({});
      await madeByPlugin(file, 'setup', [{ tool: { hook }, session: { hook }, event: { subscribe } }]);
    }
    await expect.poll(() => own.seen.length).toBe(2);
    expect(own.seen).toMatchObject([{ hook_event_name: 'SessionStart', session_id: '' }, { hook_event_name: 'SessionStart', session_id: '' }]);
    expect(boxed.seen).toEqual([]);
    own.close(); boxed.close();
  });

  /** The plugin's shell calls to a Briefy that answers none. */
  const unanswered = async (asks?: Parameters<typeof pluginSource>[1]) => {
    const r = await room(undefined, 'deny');
    r.close();
    const hooks = await pluginOf(await written(pluginSource(r.dir, asks)));
    return { r, call: (command: string): Promise<unknown> | undefined => hooks['tool.execute.before']?.({ tool: 'bash', sessionID: 'ses_4', callID: 'k' }, { args: { command } }) };
  };
  it('its plugin refuses a call of a session with no sandbox that Briefy gives no sign of having taken', { timeout: 15_000 }, async () => {
    const { call } = await unanswered({ reads: OPENCODE_READS });
    await expect(call('ls')).rejects.toThrow(UNTAKEN.silent);
  });

  it('its plugin refuses a call that is asked about and gets no answer, and says that the user has not answered it yet', async () => {
    const asks = { reads: OPENCODE_READS }, { r, call } = await unanswered(asks);
    const requests = (): readonly string[] => readdirSync(r.dir).filter((name) => name.endsWith('.req'));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const began = Date.now(), refused = expect(call('ls')).rejects.toThrow(UNTAKEN.unanswered), [request = ''] = requests();
      writeFileSync(join(answersOf(r.dir), request.replace('.req', ASKED)), '');
      // It looks once more, and finds its call taken.
      await vi.advanceTimersByTimeAsync(100);
      vi.setSystemTime(began + (roomWaitFor('PreToolUse', asks) - 1) * 1000);
      await vi.advanceTimersByTimeAsync(500);
      expect(requests()).toEqual([request]);
      await vi.advanceTimersByTimeAsync(1000);
      await refused;
      expect(requests()).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it('has a server of its own from OpenCode 2 on', () => {
    const args = (version: string): readonly string[] => opencodeArgs({ session: 'ses_4', resume: true, cli: { file: '/opencode', version, note: '' } });
    expect([args('1.19.6'), args('2.0.0'), args('2.6.7')]).toEqual([['--session', 'ses_4'], ['--standalone', '--session', 'ses_4'], ['--standalone', '--session', 'ses_4']]);
  });

  // Task row 116: its answers come from where the jail cannot write, and a call it cannot stand behind is refused.
  it('its plugin refuses a call whose request is taken, or that no answer comes for', { timeout: 15_000 }, async () => {
    const { r, call } = await unanswered();
    const taken = call('ls');
    const requests = (): readonly string[] => readdirSync(r.dir).filter((name) => name.endsWith('.req'));
    // The plugin writes its request before its first wait (`room-plugin.ts tell`): there as soon as the call is made.
    expect(requests()).toHaveLength(1);
    for (const name of requests()) rmSync(join(r.dir, name));
    await expect(taken).rejects.toThrow('held this call back');
    await expect(call('ls')).rejects.toThrow('held this call back');
  });

  it('takes a session up again, or starts on a first prompt', () => {
    expect(forkArgs({ session: 'ses_4', resume: true })).toEqual(['--session', 'ses_4']);
    // Its session's screen never reads `--prompt`: told words are not put there, and its door says so for `/tell`.
    expect(forkArgs({ session: 'ses_4', resume: true, first: 'told' })).toEqual(['--session', 'ses_4']);
    const told = Object.fromEntries(roomOnlyAdapters().map((a) => [a.capability.id, a.room?.toldOnResume ?? 'same session']));
    expect(told).toMatchObject({ opencode: 'dropped', cursor: 'new session', gemini: 'same session', copilot: 'same session', aider: 'dropped', amp: 'dropped' });
    expect(forkArgs({ session: '', resume: false, first: 'go' })).toEqual(['--prompt', 'go']);
  });
});

/** What the row of a tab taken up again says of its start. */
const startsOf = (cli: string, home: string, cwd = home) => async (session: string, own?: typeof OWN): Promise<unknown> =>
  roomOnlyAdapters().find((a) => a.capability.id === cli)?.room?.prepare?.({ home, cwd, file: `/${cli}`, jail: unjailed(), reads: () => true, own, opening: { session, resume: true, token: null } });

/** The CLIs that a tab with no sandbox starts as the user does. */
const asStarted = () => roomOnlyAdapters().filter((a) => a.room?.asStarted === true);
it('starts no CLI that has a hook of Briefy’s as the user starts it', () => {
  const doors = asStarted();
  expect(doors.length).toBeGreaterThan(0);
  expect(doors.flatMap(({ capability, room }) => (room?.reads === undefined && room?.held === undefined && room?.firstHookMs === undefined ? [] : [capability.id]))).toEqual([]);
});
it('keeps those CLIs with no sandbox where git asks from Briefy’s hooks folder', async () => {
  const closed = await Promise.all(asStarted().map(async ({ room }) => (await room?.own?.('/w', {}))?.hooksClosed));
  expect(closed).toEqual(closed.map(() => null));
});

describe('the aider door', () => {
  it('keeps its histories in the room’s home, out of the change, and takes its chat up again on a reopen', () => {
    const args = aiderArgs({ home: '/h', resume: true });
    expect(args).toEqual(expect.arrayContaining(['--no-check-update', '--no-analytics', '--no-gitignore', '--restore-chat-history']));
    expect(args.slice(args.indexOf('--chat-history-file'), args.indexOf('--chat-history-file') + 2)).toEqual(['--chat-history-file', '/h/chat.history.md']);
    expect(aiderArgs({ home: '/h', resume: false })).not.toContain('--restore-chat-history');
  });

  it('starts with no sandbox as the user starts Aider, with its chat taken up again on a reopen alone, and says so on the row', async () => {
    const home = await tempDir(), masked = { placeholder: 'stand-in', url: 'http://127.0.0.1:1', forget: () => undefined };
    expect([aiderHome({ home, masked, own: OWN }), readdirSync(home)]).toEqual([{}, []]);
    expect([false, true].map((resume) => aiderArgs({ home, resume, own: OWN }))).toEqual([[], ['--restore-chat-history']]);
    expect(await startsOf('aider', home, await tempRepo())('s', OWN)).toEqual([startedSaid('Aider'), expect.stringContaining('left out of this task’s change')]);
  });

  /** An Aider tab started in a repo that already holds these files, and then saved `names`: what its row said of the change, and the change. */
  const savedIn = async (held: Readonly<Record<string, string>>, names: readonly string[]): Promise<readonly [unknown, unknown]> => {
    const repo = await tempRepo();
    if (Object.keys(held).length > 0) await commitFiles(repo, held, 'hold these');
    const said: unknown = await startsOf('aider', await tempDir(), repo)('s', OWN);
    for (const name of names) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), 'said here\n'); }
    return [Array.isArray(said) ? said.at(1) : said, await uncommittedFiles(repo)];
  };
  const CHAT = '.aider.chat.history.md', TYPED = '.aider.input.history';
  const OTHERWISE = 'a chat history that your settings keep in the checkout under another name is part of the change';

  it('leaves its histories and its index in the checkout out of the change, and nothing else of its name', async () => {
    expect(await savedIn({}, [CHAT, TYPED, '.aider.tags.cache.v4/cache.db', '.aider.conf.yml', '.aider.tags.md', 'work.txt']))
      .toEqual([`left out of this task’s change: ${CHAT} and ${TYPED}; ${OTHERWISE}`, ok(['.aider.conf.yml', '.aider.tags.md', 'work.txt'])]);
  });

  it.each([
    { what: 'tracks', held: { [CHAT]: 'tracked\n' } },
    { what: 'takes back in', held: { '.gitignore': `!${CHAT}\n` } },
  ])('names a history that the repo $what as part of the change, where it is', async ({ held }) => {
    expect(await savedIn(held, [CHAT, TYPED])).toEqual([`left out of this task’s change: ${TYPED}; part of this task’s change, since git does not leave it out here: ${CHAT}; ${OTHERWISE}`, ok([CHAT])]);
  });

  it('names both as part of the change where git cannot say', async () => {
    expect(await startsOf('aider', await tempDir())('s', OWN)).toEqual([startedSaid('Aider'), `part of this task’s change, since git does not leave it out here: ${CHAT} and ${TYPED}; ${OTHERWISE}`]);
  });
});

describe('the amp door', () => {
  it('starts with no sandbox as the user starts Amp, writes nothing, and says so on the row', async () => {
    const root = await tempDir(), home = join(root, 'home'), cwd = join(root, 'trees', 'one'), masked = { placeholder: 'stand-in', url: 'http://127.0.0.1:1', forget: () => undefined };
    expect([ampHome({ home, cwd, masked, own: OWN }), readdirSync(root)]).toEqual([{}, []]);
    expect(await startsOf('amp', home)('s', OWN)).toEqual([startedSaid('Amp')]);
  });
});

it.each(['aider', 'amp'])('says that a %s tab starts a new conversation where it goes on in the sandbox, and not at the start after', async (cli) => {
  const starts = startsOf(cli, await tempDir());
  await starts('s', OWN);
  expect([await starts('s'), await starts('s')]).toEqual([[expect.stringMatching(/^this is a new conversation/u)], []]);
});

describe('the kilo door', () => {
  it('is OpenCode’s room under its names: the same plugin and flags, no config of yours, the repo’s not read', async () => {
    const r = await tempDir();
    const env = kiloHome({ home: r, facts: join(r, 'briefy'), cwd: await tempDir() });
    expect(env).toMatchObject({ KILO_DISABLE_PROJECT_CONFIG: 'true', KILO_DISABLE_AUTOUPDATE: 'true', KILO_DISABLE_SESSION_INGEST: 'true', KILO_TELEMETRY_LEVEL: 'off', XDG_CONFIG_HOME: join(r, 'xdg') });
    expect(readFileSync(join(r, 'config', 'plugins', 'briefy-room.js'), 'utf8')).toBe(pluginSource(join(r, 'briefy')));
    expect(readFileSync(join(r, 'config', 'AGENTS.md'), 'utf8')).toContain(ROOM_BROWSER_NOTE);
    expect(roomOnlyAdapters().find((a) => a.capability.id === 'kilo')?.room?.toldOnResume).toBe('dropped');
  });

  it('tells each config folder of OpenCode’s and Kilo’s its plugin package is installed, so neither waits on npm to draw', async () => {
    for (const [home, name, plugin] of [[opencodeHome, 'opencode', '@opencode-ai/plugin'], [kiloHome, 'kilo', '@kilocode/plugin']] as const) {
      const r = await tempDir();
      home({ home: r, facts: join(r, 'briefy'), cwd: await tempDir() });
      for (const dir of [join(r, 'config'), join(r, 'xdg', name)]) {
        expect(existsSync(join(dir, 'node_modules'))).toBe(true);
        const lock: unknown = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
        expect(lock).toMatchObject({ packages: { '': { dependencies: { [plugin]: '*' } } } });
      }
      expect(pluginSource(join(r, 'briefy'))).not.toContain(plugin);
    }
  });
});

describe('the pi door', () => {
  it('its extension tells the room each event by its session file’s name, and blocks a refused call', async () => {
    const r = await room(undefined, 'deny');
    const on = await extensionOf(await written(extensionSource(r.dir)));
    const ctx = { sessionManager: { getSessionFile: () => '/h/sessions/u7.jsonl' } };
    await on['session_start']?.({ reason: 'startup' }, ctx);
    await on['input']?.({ text: 'push it' }, ctx);
    expect(await on['tool_call']?.({ toolName: 'bash', input: { command: 'git push' } }, ctx)).toEqual({ block: true, reason: RULE });
    await on['tool_result']?.({ toolName: 'bash', isError: true }, ctx);
    await on['agent_end']?.({}, ctx);
    expect(r.seen).toMatchObject([{ hook_event_name: 'SessionStart', session_id: 'u7' }, { hook_event_name: 'UserPromptSubmit', prompt: 'push it' }, { hook_event_name: 'PreToolUse', tool_name: 'bash' }, { hook_event_name: 'PostToolUseFailure' }, { hook_event_name: 'Stop' }]);
    r.close();
  });

  it('names its session file up front, new or taken up again, and keeps a first prompt from reading as a flag or a file', () => {
    const base = ['--no-extensions', '-e', '/h/briefy-room.js', '--session', '/h/sessions/u7.jsonl'];
    expect(piArgs({ home: '/h', session: 'u7', resume: false })).toEqual(base);
    expect(piArgs({ home: '/h', session: 'u7', resume: true, first: 'told' })).toEqual([...base, 'told']);
    expect(piArgs({ home: '/h', session: 'u7', resume: false, first: '--help me' })).toEqual([...base, ' --help me']);
    expect(piArgs({ home: '/h', session: 'u7', resume: false, first: '@file' })).toEqual([...base, ' @file']);
  });
});

describe('the qwen door', () => {
  it('reads its tool call, the first CLI’s shape, and asks the rule in its words', async () => {
    const r = await room(undefined, 'ask');
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { hook_event_name: 'PreToolUse', session_id: 'q1', tool_name: 'run_shell_command', tool_input: { command: 'git push' }, tool_use_id: 't1' });
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: RULE } });
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', session_id: 'q1', tool_name: 'run_shell_command' }]);
    r.close();
  });

  it('carries your base URL where it is Model Studio’s and your model, never a key, and leaves the worktree untrusted', async () => {
    const yours = { security: { auth: { selectedType: 'qwen-oauth', apiKey: 'sk-yours', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' } }, model: { name: 'qwen3-coder-plus' } };
    const settings = qwenSettings(yours);
    expect(settings).toMatchObject({ security: { auth: { selectedType: 'openai', baseUrl: yours.security.auth.baseUrl }, folderTrust: { enabled: true } }, model: { name: 'qwen3-coder-plus' }, general: { enableAutoUpdate: false }, privacy: { usageStatisticsEnabled: false } });
    expect(JSON.stringify(settings)).not.toContain('sk-yours');
    expect(qwenSettings({ security: { auth: { baseUrl: 'https://elsewhere.example/v1' } } })).toMatchObject({ security: { auth: { selectedType: 'openai' } } });
    expect(JSON.stringify(qwenSettings({ security: { auth: { baseUrl: 'https://elsewhere.example/v1' } } }))).not.toContain('elsewhere');
    // The Coding Plan is for interactive tools alone (Alibaba's terms, read 2026-10-29): neither its host nor its key.
    expect(JSON.stringify(qwenSettings({ security: { auth: { baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/v1' } } }))).not.toContain('coding-intl');
    const shape = roomOnlyAdapters().find((a) => a.capability.id === 'qwen')?.room?.login?.shape;
    expect(shape?.test(`sk-sp-${'a'.repeat(24)}`)).toBe(false);
    expect(shape?.test(`sk-${'a'.repeat(24)}`)).toBe(true);
    const home = await tempDir();
    const cwd = await tempDir();
    const held = join(home, 'qwen-held', 'settings.json');
    expect(qwenHome({ home, facts: join(home, 'briefy'), cwd, masked: null })).toEqual({ QWEN_HOME: join(home, 'qwen'), QWEN_CODE_SYSTEM_SETTINGS_PATH: held });
    expect(JSON.parse(readFileSync(held, 'utf8'))).toMatchObject({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', timeout: 600, onFailure: 'block' }] }], Stop: [{ hooks: [{ timeout: PTY.roomHookS }] }] }, disableAllHooks: false });
    expect(JSON.parse(readFileSync(join(home, 'qwen', 'settings.json'), 'utf8'))).not.toHaveProperty('hooks');
    expect(JSON.parse(readFileSync(join(home, 'qwen', 'trustedFolders.json'), 'utf8'))).toEqual({ [cwd]: 'DO_NOT_TRUST' });
    expect(readFileSync(join(home, 'qwen', 'QWEN.md'), 'utf8').endsWith(ROOM_BROWSER_NOTE)).toBe(true);
  });
});

describe('the kimi door', () => {
  it('writes a config whose provider reads its key from the variable, never the key, and the room’s hooks in its plugin', () => {
    const config = kimiConfig({ id: 'moonshot-ai', api: 'https://api.moonshot.ai/v1' });
    expect(config).toBe('telemetry = false\n\n[providers."moonshot-ai"]\ntype = "kimi"\nbase_url = "https://api.moonshot.ai/v1"\napi_key_env = "KIMI_API_KEY"\n');
    const plugin = kimiPlugin('/f');
    expect(plugin['hooks']).toHaveLength(10);
    expect(plugin['hooks']).toContainEqual({ event: 'PreToolUse', command: roomHookCommand('/f', 'PreToolUse'), timeout: 600 });
    expect(plugin['hooks']).toContainEqual({ event: 'Stop', command: roomHookCommand('/f', 'Stop'), timeout: PTY.roomHookS });
    expect(plugin['hooks']).toContainEqual(expect.objectContaining({ event: 'Interrupt' }));
  });

  it('takes its session up again once it has one, and opens a new one bare', () => {
    expect(kimiArgs({ session: 'k1', resume: true, first: 'told' })).toEqual(['--session', 'k1']);
    expect(kimiArgs({ session: 'k1', resume: false, first: 'go' })).toEqual([]);
  });
});

describe('the grok door', () => {
  it('reads its camelCase payload as the room’s, its interrupt too, and asks the rule in the first CLI’s words', async () => {
    const r = await room(GROK_DIALECT, 'ask');
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 'g1', toolName: 'run_terminal_command', toolInput: { command: 'git push' } });
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: RULE } });
    await fireHook(roomHookCommand(r.dir, 'Stop'), { hook_event_name: 'Stop', sessionId: 'g1', lastAssistantMessage: 'pushed nothing' });
    await fireHook(roomHookCommand(r.dir, 'Interrupt'), { hook_event_name: 'StopCancelled', sessionId: 'g1', reason: 'user_interrupt' });
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', session_id: 'g1', tool_name: 'run_terminal_command', tool_input: { command: 'git push' } }, { hook_event_name: 'Stop', last_assistant_message: 'pushed nothing' }, { hook_event_name: 'Interrupt', session_id: 'g1' }]);
    r.close();
  });

  it('names its session up front, takes it up again, and keeps its update check and telemetry off', async () => {
    expect(grokArgs({ session: 'g1', resume: false, first: '-x' })).toEqual(['--session-id', 'g1', '--', '-x']);
    expect(grokArgs({ session: 'g1', resume: true, first: 'told' })).toEqual(['--resume', 'g1']);
    const home = await tempDir();
    expect(grokHome({ home, facts: join(home, 'briefy'), masked: null })).toEqual({ GROK_HOME: join(home, 'grok'), GROK_DISABLE_AUTOUPDATER: '1' });
    expect(readFileSync(join(home, 'grok', 'config.toml'), 'utf8')).toBe('[cli]\nauto_update = false\n\n[features]\ntelemetry = false\n');
    expect(readFileSync(join(home, 'grok', 'rules', 'briefy-browser.md'), 'utf8')).toBe(ROOM_BROWSER_NOTE);
  });
});

describe('the crush door', () => {
  it('reads its one hook as the room’s and refuses the rule with its decision, never an allow for a question', async () => {
    const r = await room(DECISION_DIALECT, 'deny');
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { event: 'PreToolUse', session_id: 'c1', cwd: '/w', tool_name: 'bash', tool_input: { command: 'git push' } });
    expect(JSON.parse(out)).toEqual({ decision: 'deny', reason: RULE });
    expect(DECISION_DIALECT.answer({ permissionDecision: 'ask', permissionDecisionReason: RULE })).toBe(JSON.stringify({ reason: RULE }));
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', session_id: 'c1', tool_name: 'bash' }]);
    r.close();
  });

  it('keeps its database out of the worktree, its hook and quiet in its config, and takes its latest session up again', async () => {
    expect(crushArgs({ home: '/h', resume: false })).toEqual(['--data-dir', '/h/data/project']);
    expect(crushArgs({ home: '/h', resume: true })).toEqual(['--data-dir', '/h/data/project', '--continue']);
    const home = await tempDir();
    const env = crushHome({ home, facts: join(home, 'briefy'), cwd: await tempDir(), masked: null });
    expect(env).toMatchObject({ XDG_CONFIG_HOME: join(home, 'xdg'), CRUSH_DISABLE_METRICS: '1' });
    const config: unknown = JSON.parse(readFileSync(join(home, 'xdg', 'crush', 'crush.json'), 'utf8'));
    expect(config).toMatchObject({ options: { disable_metrics: true, disable_provider_auto_update: true }, hooks: { PreToolUse: [{ command: roomHookCommand(join(home, 'briefy'), 'PreToolUse'), timeout: LONGEST_S, on_error: 'deny' }] } });
    expect(readFileSync(join(home, 'xdg', 'crush', 'CRUSH.md'), 'utf8').endsWith(ROOM_BROWSER_NOTE)).toBe(true);
  });
});

describe('the goose door', () => {
  it('reads its own payload as the room’s, keeps its own session id out, and blocks the rule', async () => {
    const r = await room(GOOSE_DIALECT, 'deny');
    await fireHook(roomHookCommand(r.dir, 'SessionStart'), { event: 'SessionStart', session_id: '20261003_1' });
    await fireHook(roomHookCommand(r.dir, 'UserPromptSubmit'), { event: 'UserPromptSubmit', session_id: '20261003_1', message: 'push it' });
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { event: 'PreToolUse', session_id: '20261003_1', tool_name: 'shell', tool_input: { command: 'git push' } });
    expect(JSON.parse(out)).toEqual({ decision: 'block', reason: RULE });
    expect(GOOSE_DIALECT.answer({ permissionDecision: 'ask' })).toBe('');
    expect(r.seen).toMatchObject([{ hook_event_name: 'SessionStart', session_id: '' }, { hook_event_name: 'UserPromptSubmit', prompt: 'push it' }, { hook_event_name: 'PreToolUse', tool_name: 'shell' }]);
    r.close();
  });

  it('names its session with the room’s, on its provider’s default model, its hooks in a plugin of the room’s', async () => {
    expect(gooseArgs({ session: 'u9', resume: false })).toEqual(['session', '--provider', 'anthropic', '--name', 'u9']);
    expect(gooseArgs({ session: 'u9', resume: true })).toEqual(['session', '--provider', 'anthropic', '--resume', '--name', 'u9']);
    const home = await tempDir();
    expect(gooseHome({ home, facts: join(home, 'briefy'), masked: null })).toEqual({ GOOSE_PATH_ROOT: join(home, 'goose'), GOOSE_DISABLE_KEYRING: '1', GOOSE_TELEMETRY_OFF: '1' });
    const hooks: unknown = JSON.parse(readFileSync(join(home, 'goose', '.agents', 'plugins', 'briefy-room', 'hooks', 'hooks.json'), 'utf8'));
    expect(hooks).toMatchObject({ hooks: { PreToolUse: [{ hooks: [{ command: roomHookCommand(join(home, 'briefy'), 'PreToolUse'), timeout: LONGEST_S, on_failure: 'block' }] }] } });
    expect(hooks).toHaveProperty('hooks.Stop', [{ hooks: [{ type: 'command', command: roomHookCommand(join(home, 'briefy'), 'Stop'), timeout: PTY.roomHookS }] }]);
    expect(readFileSync(join(home, 'goose', 'config', '.goosehints'), 'utf8').endsWith(ROOM_BROWSER_NOTE)).toBe(true);
  });
});

describe('the droid door', () => {
  it('reads the first CLI’s payload as it comes and asks the rule in its words', async () => {
    const r = await room(undefined, 'ask');
    const out = await fireHook(roomHookCommand(r.dir, 'PreToolUse'), { hook_event_name: 'PreToolUse', session_id: 'd1', tool_name: 'Execute', tool_input: { command: 'git push' } });
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: RULE } });
    expect(r.seen).toMatchObject([{ hook_event_name: 'PreToolUse', session_id: 'd1', tool_name: 'Execute' }]);
    r.close();
  });

  it('keeps its home, hooks and settings in the room, and never lets a first prompt read as one of its commands', async () => {
    const home = await tempDir();
    const env = droidHome({ home, facts: join(home, 'briefy'), cwd: await tempDir(), masked: null });
    const held = join(home, 'droid-held', 'settings.json');
    expect(env).toEqual({ FACTORY_HOME_OVERRIDE: home, FACTORY_RUNTIME_SETTINGS_PATH: held, FACTORY_DISABLE_SETTINGS_PERSISTENCE: '1', FACTORY_DISABLE_KEYRING: '1', FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false' });
    const kept = Object.fromEntries(['settings.json', 'settings.local.json', 'hooks.json', 'mcp.json'].map((name): readonly [string, unknown] => [name, JSON.parse(readFileSync(join(home, '.factory', name), 'utf8'))]));
    expect(kept).toEqual({ 'settings.json': { cloudSessionSync: false }, 'settings.local.json': {}, 'hooks.json': {}, 'mcp.json': { mcpServers: {} } });
    expect(JSON.parse(readFileSync(held, 'utf8'))).toMatchObject({ hooks: { PreToolUse: [{ hooks: [{ type: 'command' }] }], Stop: [{ hooks: [{ type: 'command' }] }] } });
    expect(droidArgs({ session: 'd1', resume: false, first: 'update' })).toEqual(['--', ' update']);
    expect(droidArgs({ session: 'd1', resume: true, first: 'told' })).toEqual(['--resume', 'd1']);
  });
});

describe('Briefy’s browser, told to each room-only CLI', () => {
  const readied = async (): Promise<{ readonly home: string; readonly cwd: string }> => ({ home: await tempDir(), cwd: await tempDir() });

  it('is Copilot’s personal instruction, after yours', async () => {
    const { home, cwd } = await readied();
    copilotHome({ home, facts: join(home, 'briefy'), cwd, token: null, masked: null });
    expect(readFileSync(join(home, 'copilot-instructions.md'), 'utf8').endsWith(ROOM_BROWSER_NOTE)).toBe(true);
  });

  it('is OpenCode’s global instruction, after the repo’s it would not read', async () => {
    const { home, cwd } = await readied();
    writeFileSync(join(cwd, 'AGENTS.md'), 'the repo’s');
    opencodeHome({ home, facts: join(home, 'briefy'), cwd });
    const told = readFileSync(join(home, 'config', 'AGENTS.md'), 'utf8');
    expect(told.endsWith(`the repo’s\n\n${ROOM_BROWSER_NOTE}`)).toBe(true);
  });

  it('is an AGENTS.md above the worktree for Cursor, only where that folder is Briefy’s own', async () => {
    const cwd = join(paths.worktrees, 'repo-x', 'feat', 'room-cursor');
    writeAboveWorktree(cwd);
    expect(readFileSync(join(paths.worktrees, 'repo-x', 'feat', 'AGENTS.md'), 'utf8')).toBe(ROOM_BROWSER_NOTE);
    const yours = await tempDir();
    writeAboveWorktree(join(yours, 'repo'));
    expect(existsSync(join(yours, 'AGENTS.md'))).toBe(false);
    writeAboveWorktree(join(paths.worktrees, 'repo-y'));
    expect(existsSync(join(paths.worktrees, 'AGENTS.md'))).toBe(false);
  });

  it('is a file Aider reads and never edits', () => {
    const args = aiderArgs({ home: '/h', resume: false });
    expect(args.slice(args.indexOf('--read'), args.indexOf('--read') + 2)).toEqual(['--read', join('/h', 'briefy-browser.md')]);
  });
});

describe('the room-only adapters', () => {
  it('are rooms and nothing else, and those whose CLI takes a key of its own ask for one', () => {
    const adapters = roomOnlyAdapters();
    expect(adapters.map((a) => [a.capability.id, a.capability.roomOnly, a.room !== undefined])).toEqual([
      ['gemini', true, true],
      ['copilot', true, true],
      ['cursor', true, true],
      ['opencode', true, true],
      ['amp', true, true],
      ['aider', true, true],
      ['kilo', true, true],
      ['pi', true, true],
      ['droid', true, true],
      ['qwen', true, true],
      ['kimi', true, true],
      ['grok', true, true],
      ['crush', true, true],
      ['goose', true, true],
    ]);
    expect(adapters.map((a) => a.room?.login?.env ?? null)).toEqual(['GEMINI_API_KEY', 'COPILOT_GITHUB_TOKEN', 'CURSOR_API_KEY', 'OPENCODE_API_KEY', 'AMP_API_KEY', 'ANTHROPIC_API_KEY', 'KILO_API_KEY', 'ANTHROPIC_API_KEY', 'FACTORY_API_KEY', 'OPENAI_API_KEY', 'KIMI_API_KEY', 'XAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY']);
    // Where each key is made, under the key card's ask and the `+` form's field (task rows 107, 108, 125): its vendor's own
    // page, linked where it is one.
    expect(Object.fromEntries(adapters.flatMap((a) => (a.room?.login?.make === undefined ? [] : [[a.capability.id, a.room.login.make.split('?')[0]]])))).toEqual({
      aider: 'https://platform.claude.com/settings/keys',
      amp: 'ampcode.com → Settings → Security → Access token',
      copilot: 'https://github.com/settings/personal-access-tokens/new',
      crush: 'https://platform.claude.com/settings/keys',
      cursor: 'https://cursor.com/dashboard/api',
      droid: 'app.factory.ai/settings/api-keys',
      gemini: 'https://aistudio.google.com/apikey',
      goose: 'https://platform.claude.com/settings/keys',
      grok: 'console.x.ai → API keys',
      kilo: 'app.kilo.ai → your account',
      kimi: 'platform.kimi.ai → API keys',
      opencode: 'opencode.ai → Zen → API keys',
      pi: 'https://platform.claude.com/settings/keys',
      qwen: 'Alibaba Cloud Model Studio → API keys',
    });
    // Only a CLI that holds the key itself says that its commands can read it.
    expect(adapters.filter((a) => a.room?.login?.note !== undefined).map((a) => [a.capability.id, a.room?.masks])).toEqual([['cursor', undefined]]);
  });

  // The security floor (task row 26; task row 106): a CLI that runs on a key reads none of yours — it signs in no way of its
  // own here, so it runs on a key you made for its agents, masked, or is refused.
  it('run the key CLIs on a key you made, never a sign-in of their own here', () => {
    for (const a of roomOnlyAdapters().filter((x) => ['kilo', 'pi', 'droid', 'qwen', 'kimi', 'grok', 'crush', 'goose', 'gemini', 'copilot', 'cursor'].includes(x.capability.id))) expect(a.room?.signedIn).toBeUndefined();
  });

  // Task row 124: what each CLI reads as your say from the checkout, read-only in its room — by paths inside the checkout,
  // and held by an empty folder on Linux only where its binary, or its source, took one for nothing there.
  it('guard the repo’s say each CLI reads, inside the checkout; those told untrusted guard none', () => {
    const says = roomOnlyAdapters().map((a) => ({ id: a.capability.id, say: a.room?.guarded }));
    expect(says.filter((s) => s.say === undefined).map((s) => s.id)).toEqual(['gemini', 'opencode', 'kilo', 'qwen', 'goose']);
    const paths = says.flatMap((s) => [...(s.say?.files ?? []), ...(s.say?.folders ?? [])]);
    expect(paths.filter((rel) => rel.startsWith('/') || rel.split('/').includes('..'))).toEqual([]);
    expect(says.filter((s) => s.say?.folderForFile === true).map((s) => s.id)).toEqual(['droid', 'kimi']);
    expect(Object.fromEntries(says.map((s) => [s.id, s.say]))).toMatchObject({ crush: { files: ['.crushrc', 'crushrc', '.crush.json', 'crush.json'] }, copilot: { folders: ['.github/hooks', '.github/extensions'] }, aider: { files: ['.aider.conf.yml'] } });
    expect(paths).toContain('.claude/settings.json');
  });
});

// Task row 64: a folder with no git greys every CLI you have on the `+` form, and the room-only ones are known by your
// PATH alone — nothing is run to find them.
describe('a room-only door, asked whether its CLI is on your PATH', () => {
  it('finds it under its own name, and says no on a PATH that has none of them', async () => {
    const dir = await tempDir();
    writeFileSync(join(dir, 'gemini'), '#!/bin/sh\n', { mode: 0o755 });
    const was = process.env['PATH'];
    try {
      process.env['PATH'] = dir;
      expect(roomOnlyAdapters().filter((a) => a.room?.onPath?.() === true).map((a) => a.capability.id)).toEqual(['gemini']);
    } finally {
      process.env['PATH'] = was;
    }
  });
});
