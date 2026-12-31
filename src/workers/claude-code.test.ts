// A worker reads the repo's instructions and none of the repo's settings (security pass, 2026-09-25). A cloned repo's
// `.claude/settings.json` approved calls before Briefy's gate was asked, ran its own hooks, and put its own env — an
// API host among it — into every worker. The SDK is replaced by one that records how it was opened, so what reaches
// the CLI is read back rather than trusted, the way `claude-session.test.ts` reads its session.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onHost } from './jail-fixture.js';
import { closedRules } from './mention-wall.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { SpawnOptions as ProcessOptions } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';
import { WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { useKeyRing } from '../providers/keys.js';
import { textOnlyReach } from './claude-reach.js';
import { attachArgs, claudeCodeAdapter, claudeCodeKeyAdapter } from './claude-code.js';
import { claudeKeyReady } from './claude-key.js';
import { carrySetup, workerShares } from './worker-setup.js';
import { binaryRun, binaryStarts, installedClaude, standInFor, type BinaryRun } from './plan-cli-fixture.js';
import { lazyClaudeQuery } from '../providers/claude-protocol.js';
import type { OwnCall } from '../providers/types.js';
import { callsOf } from './claude-open.js';
import { openGate } from '../tools/open-run-fixture.js';
import { workerLaunch } from '../tools/worker-launch.js';
import { blankScreen, gitIn, rawSpawn, tempDir, tempRepo } from './fixture.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';
import { sharedLogin } from '../providers/login-homes.js';
import { keepLocal, localProject } from './saved-rules-fixture.js';
import { eyeDriveFixture, screenshotFixture } from './browser-fixture.js';
import type { BrowserAccess, BrowserInput } from './browser-tool.js';
import { HEADLESS_TURN, TOOL_USE_ID, RESUMED_TOTAL_USD, RESUMED_TURN, RESUMED_TURN_USD, SESSION_ID } from './transcripts/headless-turn.js';
import { listSessions, type CanUseTool, type ModelUsage, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { GoalInput } from './goal-tools.js';
import { NO_CLOCK } from '../drive/clock.js';
import { ok } from '../core/result.js';
import { channel } from '../core/channel.js';
import { variablesOf } from './pty.js';
import * as binaryLookup from '../providers/cli-bins.js';
import { SHOWN_AS_COMMAND, type SpawnOptions, type Worker, type WorkerEvent } from './adapter.js';
import { createToolBridge, type ToolLease } from '../providers/mcp-rpc.js';
import * as transcripts from './claude-sessions.js';
import * as worktrees from './worktree.js';
import * as pids from '../pid.js';

const opened: Record<string, unknown>[] = [];
/** Settled once the session of the worker spawned next is in `opened`. */
let sessionOpened = Promise.withResolvers<undefined>();
/** What the session's stream holds for the next send to read. */
const streamed: SDKMessage[] = [];
type HostedTool = { readonly name: string; readonly handler: (input: BrowserInput | GoalInput, extra?: unknown) => Promise<unknown> };
/** The tools the browser server of the worker spawned next hosts, once its session has opened. */
let hosted = Promise.withResolvers<readonly HostedTool[]>();
const sdkInputs: unknown[] = [];

// Only what a spawn with no browser reaches: the session it opens, its stream, and nothing it would host.
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  listSessions: vi.fn(() => Promise.resolve([])),
  tool: (name: string, _description: string, _shape: unknown, handler: HostedTool['handler']) => ({ name, handler }),
  createSdkMcpServer: (options: { readonly tools: readonly HostedTool[] }) => {
    hosted.resolve(options.tools);
    return { type: 'sdk', name: 'briefy', instance: {} };
  },
  query: ({ options, prompt }: { readonly options: Record<string, unknown>; readonly prompt: AsyncIterable<unknown> }) => {
    opened.push(options);
    sessionOpened.resolve(undefined);
    void (async () => { for await (const m of prompt) sdkInputs.push(m); })();
    const next = (): Promise<IteratorResult<SDKMessage, void>> => {
      const m = streamed.shift();
      return Promise.resolve(m === undefined ? { done: true, value: undefined } : { done: false, value: m });
    };
    return { close: () => undefined, interrupt: () => Promise.resolve(), next };
  },
}));

/** What each attach terminal was opened with; its program never starts here, and nothing of your own config is read. */
const terminals: { readonly env: Readonly<Record<string, string>> }[] = [];
vi.mock('./pty-worker.js', async (original) => {
  const actual = await original<typeof import('./pty-worker.js')>();
  return { ...actual, ptyWorker: (o: Parameters<typeof actual.ptyWorker>[0]): Worker => {
    terminals.push({ env: variablesOf(o.env) });
    const quiet = channel<WorkerEvent>();
    quiet.close();
    return { id: o.workerId, capability: o.capability, send: () => quiet, interrupt: () => Promise.resolve(), close: () => Promise.resolve(), screen: blankScreen() };
  } };
});
vi.mock('./own-config.js', async (original) => ({ ...(await original<typeof import('./own-config.js')>()), seedOwnConfig: (): null => null }));
/** The setup a worker carries is proved in `worker-setup.test.ts`: here nothing of your own is read. */
vi.mock('./worker-setup.js', async (original) => ({ ...(await original<typeof import('./worker-setup.js')>()), carrySetup: vi.fn(() => Promise.resolve({ plugins: [], said: [], hooks: {}, servers: {} })) }));

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: (file: string, args: readonly string[] = [], options: ProcessOptions = {}) => standInFor(args, options) ?? actual.spawn(file, [...args], options) };
});

/** `adapter`'s worker in a fresh folder and vendor home, every permission allowed: the rest is `overrides`. */
/** The options the last worker was spawned with: its jail's secrets are its CLI's deny rules (`mention-wall.ts closedRules`). */
const spawnedWith: { last?: SpawnOptions } = {};
const spawnedOn = async (adapter: typeof claudeCodeAdapter, overrides: Partial<SpawnOptions>): Promise<Worker> => adapter.spawn((spawnedWith.last = {
  ...rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }),
  vendorHome: await tempDir(), ...overrides,
}));
/** The deny rules a sandboxed worker's CLI is given, those of the last worker's jail. */
const closedOfLast = (): readonly string[] => (spawnedWith.last === undefined ? [] : closedRules(spawnedWith.last.jail));
const onBinary = (overrides: Partial<SpawnOptions> = {}): Promise<Worker> => spawnedOn(claudeCodeAdapter, overrides);
const withBinary = async (options: Partial<SpawnOptions>, run: (worker: Worker, process: BinaryRun) => Promise<void>): Promise<void> => {
  const worker = await onBinary(options);
  try { await run(worker, await binaryRun()); }
  finally { await worker.close(); }
};
const eventsOf = async (worker: Worker): Promise<readonly WorkerEvent[]> => {
  const events: WorkerEvent[] = [];
  for await (const e of worker.send('same prompt bytes\n')) events.push(e);
  return events;
};
const contentOf = (m: unknown): string => z.object({ message: z.object({ content: z.string() }) }).parse(m).message.content;

/** The SDK route is your key's worker: a plan worker runs the installed CLI, own calls on or off (`onBinary`).
 *  Given once its session has opened, which it does after `spawn` returns: until then `opened` lacks it. */
const sdkWorker = async (overrides: Partial<SpawnOptions> = {}, adapter = claudeCodeKeyAdapter) => {
  sessionOpened = Promise.withResolvers();
  const worker = await spawnedOn(adapter, overrides);
  await sessionOpened.promise;
  return worker;
};
/** A worker whose browser is `browser`, and its hosted tool by name. */
const browserWorker = async (browser: BrowserAccess): Promise<{ readonly worker: Worker; readonly tool: (name: string) => Promise<HostedTool | undefined> }> => {
  hosted = Promise.withResolvers();
  const worker = await sdkWorker({ browser });
  return { worker, tool: async (name) => (await hosted.promise).find((t) => t.name === name) };
};
/** What the hosted tool `name` answers `input` with, on a worker whose browser is `access`. */
const viaHosted = async (access: BrowserAccess, name: string, input: Parameters<HostedTool['handler']>[0]): Promise<unknown> => {
  const { worker, tool } = await browserWorker(access);
  try { return await (await tool(name))?.handler(input); } finally { await worker.close(); }
};

it('forwards SDK cancellation to browser actions and goals before they start', async () => {
  const session = vi.fn(() => Promise.resolve(null));
  const goals = vi.fn(() => null);
  const { worker, tool } = await browserWorker({ session, goals, device: () => null, gate: () => null });
  const stop = new AbortController();
  stop.abort();
  try {
    for (const [name, input] of [['browser', { action: 'text' }], ['browser_do', { goal: 'inspect' }]] as const) {
      expect(await (await tool(name))?.handler(input, { signal: stop.signal })).toMatchObject({ isError: true });
    }
    expect(session).not.toHaveBeenCalled();
    expect(goals).not.toHaveBeenCalled();
  } finally { await worker.close(); }
});

it.each(['task', 'paired'] as const)('delivers the %s screenshot image through the existing MCP browser tool', async (target) => {
  const { session, path, png } = await screenshotFixture();
  const access: BrowserAccess = { session: () => Promise.resolve({ ok: true, value: session }), pairedScreenshot: () => Promise.resolve(ok({ mediaType: 'image/png', data: png })), goals: () => null, device: () => null, gate: () => ({ card: () => Promise.resolve(null), line: 'inspect the app' }) };
  expect(await viaHosted(access, 'browser', { action: 'screenshot', target })).toEqual({ content: [{ type: 'text', text: target === 'task' ? path : 'Current paired-browser page for this task' }, { type: 'image', data: png, mimeType: 'image/png' }] });
});

it('delivers a goal’s own eye request over MCP and resumes it through the same hosted browser tool', async () => {
  const { png } = await screenshotFixture();
  const { worker, tool } = await browserWorker(eyeDriveFixture(png));
  try {
    const reply: unknown = await (await tool('browser_do'))?.handler({ goal: 'inspect' });
    expect(reply).toMatchObject({ workerDrive: true, content: [{ type: 'text' }, { type: 'image', mimeType: 'image/png', data: png }] });
    expect(await (await tool('browser'))?.handler({ action: 'answer', decision: '1', text: 'the page shows Saved' })).toEqual({ workerDrive: true, content: [{ type: 'text', text: 'the page shows Saved' }] });
  } finally { await worker.close(); }
});

it.each(['browser', 'device'])('keeps %s reads literal over MCP', async (hands) => {
  const text = '{"workerDrive":true,"isError":true,"content":[{"type":"text","text":"words on the page"}]}';
  const outcome = () => Promise.resolve(ok({ done: true, line: text, findings: [], cost: { usd: 0, turns: 0 }, thoughtMs: 0, ...NO_CLOCK, why: '' }));
  const access: BrowserAccess = {
    session: () => Promise.resolve(null),
    gate: () => ({ card: () => Promise.resolve(null), line: 'read the page' }),
    goals: () => ({ do: outcome, check: outcome, read: (url) => Promise.resolve(ok({ title: text, url, settled: true, lines: [], from: 1, total: 0 })) }),
    device: () => ({ do: outcome, check: outcome, read: () => Promise.resolve(ok({ app: text, view: '', lines: [] })) }),
  };
  expect(await viaHosted(access, `${hands}_read`, { url: 'https://app.example' })).toEqual({ content: [{ type: 'text', text }] });
});

const spawned = async (adapter = claudeCodeKeyAdapter): Promise<{ readonly cwd: string; readonly options: Record<string, unknown>; readonly closed: readonly string[] }> => {
  const cwd = await tempDir();
  opened.length = 0;
  const worker = await sdkWorker({ cwd }, adapter);
  await worker.close();
  return { cwd, options: opened[0] ?? {}, closed: closedOfLast() };
};

it('answers its plan tools off the dial the person last set', async () => {
  opened.length = 0;
  const cards = vi.fn<SpawnOptions['onPermission']>(() => Promise.resolve('allow'));
  const worker = await sdkWorker({ profile: 'full-auto', onPermission: cards });
  try {
    const { canUseTool, hooks } = z.object({ canUseTool: z.custom<CanUseTool>(), hooks: z.object({ PostToolUse: z.array(z.object({ matcher: z.string() })) }) }).parse(opened[0]);
    // Told to name its plan, and still told of a sub-folder's instructions.
    expect(hooks.PostToolUse.map((h) => h.matcher)).toEqual(['ExitPlanMode', expect.stringContaining('Edit')]);
    const done = async () => (await canUseTool('ExitPlanMode', {}, { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' }))?.behavior;
    const first = await done();
    worker.dial?.('plan');
    expect([first, await done()]).toEqual(['allow', 'deny']);
    expect(cards).not.toHaveBeenCalled();
  } finally { await worker.close(); }
});

describe('a Claude worker reads the repo’s instructions and none of its settings', () => {
  it('opens the headless session on the developer’s own settings and plugins, the worktree named again for its instruction files alone', async () => {
    const { cwd, options, closed } = await spawned();
    // `project` was the repo's settings.json with the instructions: its allow rules, its hooks, its env.
    expect(options['settingSources']).toEqual(['user']);
    expect(options['plugins']).toBeUndefined();
    // No hook is switched off: those of yours that run inside the jail are all its home's settings hold
    // (`worker-setup.ts jailedHooks`), and their scripts are read there, as their skills are where they live.
    // What Briefy's own flags add: its gate is asked while a session plans, as in every other mode; and its jail's
    // secrets as the CLI's own deny rules.
    expect(closed.length).toBeGreaterThan(0);
    expect(options['settings']).toEqual({ useAutoModeDuringPlan: false, permissions: { deny: closed, ask: [] } });
    expect([claudeCodeAdapter.shares, claudeCodeKeyAdapter.shares]).toEqual([workerShares, workerShares]);
    expect(options['additionalDirectories']).toEqual([cwd]);
    expect(options['env']).toMatchObject({ CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' });
    // …which is why its brief does not send it to read them again (decision 26, `brief.ts RULES_REFERENCE`), either way.
    expect([claudeCodeAdapter.capability.rulesLoaded, claudeCodeKeyAdapter.capability.rulesLoaded]).toEqual([true, true]);
  });

  // Task row 7: the attach terminal is the developer at their own CLI — their user settings and their own MCP
  // servers, and still none of the repo's: no project or local source, and `.mcp.json` shut out by the strict flag.
  it("starts the attach terminal on the developer's own settings and servers and none of the repo's", async () => {
    const cwd = await tempDir();
    const mcp = '/briefy/mcp-servers.json';
    const args = attachArgs(rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), '/facts', { session: 'session-1', mcp });
    expect(args.filter((a) => a.startsWith('--setting-sources'))).toEqual(['--setting-sources=user']);
    expect(args).toContain('--strict-mcp-config');
    expect(args.slice(args.indexOf('--mcp-config'), args.indexOf('--mcp-config') + 2)).toEqual(['--mcp-config', mcp]);
    expect(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2)).toEqual(['--add-dir', cwd]);
    expect(attachArgs(rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), '/facts', { session: 's', mcp: null })).not.toContain('--mcp-config');
  });

  it('gives the attach terminal your plugins and their hooks beside Briefy’s, but one that could change a call after Briefy ruled on it', async () => {
    const mine = { hooks: [{ type: 'command', command: 'mine.sh' }] };
    const args = attachArgs(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }), '/facts', { session: 's', mcp: null, plugins: ['/home/your-plugins/kit'], hooks: { PreToolUse: [mine], Stop: [mine], PostToolUse: [mine] } });
    expect(args.slice(args.indexOf('--plugin-dir'), args.indexOf('--plugin-dir') + 2)).toEqual(['--plugin-dir', '/home/your-plugins/kit']);
    const { hooks } = z.object({ hooks: z.record(z.string(), z.array(z.unknown())) }).parse(JSON.parse(args[args.indexOf('--settings') + 1] ?? ''));
    expect([hooks['PreToolUse']?.length, hooks['Stop']?.at(-1), hooks['PostToolUse']]).toEqual([1, mine, [mine]]);
  });

  it('gives the attach terminal the project’s rules its headless session was given', async () => {
    const o = rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }), rules = { deny: ['Read(*.pem)'], ask: ['Bash(gh:*)'], allow: ['Bash(make tidy:*)'] };
    const settings = (args: readonly string[]): unknown => JSON.parse(args[args.indexOf('--settings') + 1] ?? '');
    expect(settings(attachArgs(o, '/facts', { session: 's', mcp: null, rules }))).toMatchObject({ permissions: rules });
    expect(settings(attachArgs(o, '/facts', { session: 's', mcp: null }))).not.toHaveProperty('permissions');
  });
});

// Task row 62, 2026-10-04: the CLI's own clock for a shell call is 120 s, and past it a test run went to the background
// and the worker polled for its output — 55 of 1,709 shell calls on the bench's big repos, every one a check.
describe('a headless worker’s shell calls', () => {
  /** The CLI 2.1.282's own numbers, read off its binary: a call's default clock, and the most a call may ask for. */
  const CLI_DEFAULT_MS = 120_000;
  const CLI_CEILING_MS = 600_000;

  it('run on Briefy’s clock before the CLI moves one to the background, and inside what a call may ask for', async () => {
    const { options } = await spawned();
    expect(options['env']).toMatchObject({ BASH_DEFAULT_TIMEOUT_MS: String(WORKER.bashTimeoutMs) });
    expect(WORKER.bashTimeoutMs).toBeGreaterThan(CLI_DEFAULT_MS);
    expect(WORKER.bashTimeoutMs).toBeLessThanOrEqual(CLI_CEILING_MS);
  });
});

// Task row 86: the CLI cloned its official plugin marketplace, 6.5 MB, into each worker's home of its own.
describe('a headless worker’s home', () => {
  it('gets no plugin marketplace cloned into it', async () => {
    const { options } = await spawned();
    expect(options['env']).toMatchObject({ CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1' });
  });

  // The daemon's log is read by nobody: what a worker left out of your setup is said in the task's pane, and the
  // plugins it carried are loaded beside the repo's packs.
  it('loads your plugins it carried, their hooks and servers beside them, and heads its first turn, and no later one, with what it left out', async () => {
    const guard = { type: 'command', command: 'guard.sh' };
    vi.mocked(carrySetup).mockResolvedValueOnce({ plugins: ['/home/your-plugins/kit'], said: ['your skill runs left out: it starts a program of its own', 'your plugin kit@m comes without hooks'], hooks: { PreToolUse: [{ hooks: [guard] }] }, servers: { 'plugin:kit:docs': { command: 'docs' } }, rewrites: true });
    // The stand-in CLI, never the one on this machine's PATH: a runner with none would start no process at all.
    installedClaude();
    try {
      await withBinary({ packs: ['/briefy/packs/video'] }, async (worker, run) => {
        const turns = [await eventsOf(worker), await eventsOf(worker)];
        expect(turns[0]?.[0]).toEqual({ type: 'unmodeled', kind: 'setup', text: 'your skill runs left out: it starts a program of its own · your plugin kit@m comes without hooks' });
        expect(turns.map((events) => events.filter((e) => e.type === 'unmodeled' && e.kind === 'setup').length)).toEqual([1, 0]);
        expect(turns.map((events) => events.filter((e) => e.type === 'output').length)).toEqual([1, 1]);
        expect(run.args.flatMap((a, i) => (run.args[i - 1] === '--plugin-dir' ? [a] : []))).toEqual(['/briefy/packs/video', '/home/your-plugins/kit']);
        const after = (flag: string): readonly string[] => run.args.flatMap((a, i) => (run.args[i - 1] === flag ? [a] : []));
        expect(after('--settings').map((text): unknown => JSON.parse(text))).toEqual([{ useAutoModeDuringPlan: false, hooks: { PreToolUse: [{ hooks: [guard] }] }, permissions: { deny: closedOfLast(), ask: [] } }]);
        const files = await Promise.all(after('--mcp-config').filter((path) => path.startsWith('/')).map((path) => readFile(path, 'utf8')));
        expect(files.map((text): unknown => JSON.parse(text))).toEqual([{ mcpServers: { 'plugin:kit:docs': { command: 'docs' } } }]);
      });
    } finally { vi.restoreAllMocks(); }
  });
});

// Decision 26, 2026-11-16, read off a stand-in's capture of CLI 2.1.325's request with a worker's own flags: three tools
// no worker may use (`Workflow`, `ScheduleWakeup`, `ListAgents`) and the CLI's own memory section were in every call.
describe('a worker is offered only what it may use, and keeps no memory of its own', () => {
  const withInstalled = async (check: (run: BinaryRun) => void): Promise<void> => {
    installedClaude();
    try {
      await withBinary({}, (_worker, run) => {
        check(run);
        return Promise.resolve();
      });
    } finally { vi.restoreAllMocks(); }
  };

  it('names the same tools off on your key’s SDK session and on your plan’s installed CLI', async () => {
    const off = ['Workflow', 'ScheduleWakeup', 'ListAgents'];
    expect((await spawned()).options['disallowedTools']).toEqual(off);
    await withInstalled((run) => {
      expect(run.args.filter((_, i) => run.args[i - 1] === '--disallowedTools')).toEqual([off.join(',')]);
    });
  });

  it('turns the CLI’s memory off in a worker’s spawn on both ways, and not in the terminal you open on its session', async () => {
    expect((await spawned()).options['env']).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
    await withInstalled((run) => {
      expect(run.options.env).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
    });
    const worker = await sdkWorker();
    try {
      streamed.splice(0, streamed.length, ...HEADLESS_TURN);
      await eventsOf(worker);
      terminals.length = 0;
      expect(worker.attach?.().ok).toBe(true);
      expect(terminals).toHaveLength(1);
      expect(terminals[0]?.env['CLAUDE_CONFIG_DIR']).toBe(z.object({ CLAUDE_CONFIG_DIR: z.string() }).parse(opened.at(-1)?.['env']).CLAUDE_CONFIG_DIR);
      expect(terminals[0]?.env).not.toHaveProperty('CLAUDE_CODE_DISABLE_AUTO_MEMORY');
    } finally { await worker.close(); }
  });
});

it('leaves the CLI its own compaction and sets no turn cap, on both routes', async () => {
  const options = {};
  const worker = await sdkWorker(options);
  try {
    const env = z.record(z.string(), z.string()).parse(opened.at(-1)?.['env']);
    expect(env).not.toHaveProperty('DISABLE_AUTO_COMPACT');
    expect(env).not.toHaveProperty('DISABLE_COMPACT');
    expect(opened.at(-1)).not.toHaveProperty('maxTurns');
  } finally { await worker.close(); }
  installedClaude();
  try {
    await withBinary(options, (_worker, run) => {
      expect(run.options.env).not.toHaveProperty('DISABLE_AUTO_COMPACT');
      expect(run.args.includes('--max-turns')).toBe(false);
      return Promise.resolve();
    });
  } finally { vi.restoreAllMocks(); }
});

// Task row 126: Claude Code's whole harness on your Claude key — the CLI holding a placeholder pointed at the daemon's
// forwarder, and no sign-in of yours in its reach; on your plan, the CLI's own switch to your sign-in, and no key.
describe('a Claude worker paid for two ways', () => {
  it('on your key holds a placeholder and the forwarder, never your sign-in, and names Briefy', async () => {
    await claudeKeyReady();
    useKeyRing({ sealed: () => 'sk-ant-api03-kept-in-briefy-0123456789', off: () => false, plan: () => false });
    const env = (await spawned(claudeCodeKeyAdapter)).options['env'];
    useKeyRing(null);
    const said = isObject(env) ? env : {};
    expect(String(said['ANTHROPIC_API_KEY'])).toMatch(/^briefy-masked-/u);
    expect(String(said['ANTHROPIC_BASE_URL'])).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect(String(said['CLAUDE_AGENT_SDK_CLIENT_APP'])).toMatch(/^briefy\//u);
    expect(env).not.toHaveProperty('CLAUDE_SECURESTORAGE_CONFIG_DIR');
    expect(JSON.stringify(env)).not.toContain('kept-in-briefy');
  });

  // A plan worker runs the installed CLI, and no SDK session opens: Anthropic's terms forbid the Agent SDK on a plan
  // login unless approved.
  it('on your plan reads your sign-in through the CLI’s own switch, and holds no key', async () => {
    installedClaude();
    const queries = opened.length;
    try {
      await withBinary({}, (_worker, run) => {
        expect(run.options.env).toHaveProperty('CLAUDE_SECURESTORAGE_CONFIG_DIR');
        expect(run.options.env).not.toHaveProperty('ANTHROPIC_BASE_URL');
        return Promise.resolve();
      });
      expect(opened).toHaveLength(queries);
    } finally { vi.restoreAllMocks(); }
  });

  it('keeps the login chosen in Briefy on both ways, and in the terminal opened on one, where the user’s terminal holds a key, a token and a provider of its own', async () => {
    const theirs = { ANTHROPIC_API_KEY: 'terminal-key', ANTHROPIC_AUTH_TOKEN: 'terminal-token', ANTHROPIC_BASE_URL: 'http://terminal', CLAUDE_CODE_OAUTH_TOKEN: 'terminal-oauth', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/terminal' };
    const terminal = terminalWith({ ...theirs, JAVA_HOME: '/opt/jdk', SHELL: '/bin/bash' }), ofTheirs = (env: unknown): readonly string[] => Object.entries(theirs).flatMap(([name, value]) => (isObject(env) && env[name] === value ? [name] : []));
    await claudeKeyReady();
    useKeyRing({ sealed: () => 'sk-ant-api03-kept-in-briefy-0123456789', off: () => false, plan: () => false });
    const keyed = await sdkWorker({ terminal });
    try {
      const env = opened.at(-1)?.['env'];
      expect(env).toMatchObject({ JAVA_HOME: '/opt/jdk' });
      expect(isObject(env) && String(env['ANTHROPIC_API_KEY'])).toMatch(/^briefy-masked-/u);
      expect([ofTheirs(env), isObject(env) && 'CLAUDE_SECURESTORAGE_CONFIG_DIR' in env]).toEqual([[], false]);
      streamed.splice(0, streamed.length, ...HEADLESS_TURN);
      await eventsOf(keyed);
      terminals.length = 0;
      expect(keyed.attach?.().ok).toBe(true);
      expect(terminals[0]?.env).toMatchObject({ JAVA_HOME: '/opt/jdk', ...sharedLogin() });
      expect(ofTheirs(terminals[0]?.env)).toEqual([]);
    } finally { await keyed.close(); useKeyRing(null); }
    installedClaude();
    try {
      await withBinary({ terminal }, async (_worker, run) => {
        expect(run.options.env).toMatchObject({ JAVA_HOME: '/opt/jdk', CLAUDE_CODE_SHELL: '/bin/bash', ...sharedLogin() });
        // The script its commands go through is a file: none of the terminal's variables is in it.
        expect(await readFile(String(run.options.env?.['CLAUDE_CODE_SHELL_PREFIX']), 'utf8')).not.toContain('/opt/jdk');
        expect(run.options.env).not.toHaveProperty('ANTHROPIC_API_KEY');
        expect(ofTheirs(run.options.env)).toEqual([]);
      });
    } finally { vi.restoreAllMocks(); }
  });

  /** What Briefy sets for a worker's commands too: its port, its temporary folder, its marks and where it asks for the browser. */
  const FOR_COMMANDS: readonly string[] = ['BRIEFY_ANSWERS', 'BRIEFY_BORN', 'BRIEFY_FACTS', 'BRIEFY_GOAL_FILES', 'BRIEFY_OWNER', 'PORT', 'PYTHONDONTWRITEBYTECODE', 'TEMP', 'TMP', 'TMPDIR'];
  onHost.each(['your key', 'your plan'])('gives the terminal’s own key and address to a command, and to no command what Briefy sets for the CLI alone, on %s', async (pays) => {
    const typed = { ANTHROPIC_API_KEY: 'terminal-key', CLAUDE_CODE_SIMPLE: '1', MY_API_URL: 'http://mine', DOCKER_HOST: 'tcp://theirs' }, terminal = terminalWith(typed);
    const seenBy = (given: unknown): readonly unknown[] => {
      const env = z.record(z.string(), z.string().optional()).parse(given), prefix = env['CLAUDE_CODE_SHELL_PREFIX'] ?? '';
      expect(readFileSync(prefix, 'utf8')).not.toContain('terminal-key');
      expect([env['ANTHROPIC_API_KEY'] === 'terminal-key', env['CLAUDE_CODE_SIMPLE'], env['MY_API_URL'], env['DOCKER_HOST']]).toEqual([false, undefined, 'http://mine', 'tcp://theirs']);
      const commandEnv = Object.fromEntries(execFileSync(prefix, ['env -0'], { env, encoding: 'utf8' }).split('\0').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
      // Of the names the CLI was started with past the terminal's, a command keeps those that are for it.
      expect(Object.keys(env).filter((name) => env[name] !== undefined && !(name in terminal.variables()) && name in commandEnv).sort()).toEqual(FOR_COMMANDS.filter((name) => name in env));
      return execFileSync(prefix, ['printf "%s\\n" "$ANTHROPIC_API_KEY" "${ANTHROPIC_BASE_URL-none}" "$CLAUDE_CODE_SIMPLE" "$MY_API_URL" "$DOCKER_HOST"'], { env, encoding: 'utf8' }).trim().split('\n');
    };
    const theirs = ['terminal-key', 'none', '1', 'http://mine', 'tcp://theirs'];
    if (pays === 'your plan') {
      installedClaude();
      try { await withBinary({ terminal }, (_worker, run) => { expect(seenBy(run.options.env)).toEqual(theirs); return Promise.resolve(); }); } finally { vi.restoreAllMocks(); }
      return;
    }
    await claudeKeyReady();
    useKeyRing({ sealed: () => 'sk-ant-api03-kept-in-briefy-0123456789', off: () => false, plan: () => false });
    const worker = await sdkWorker({ terminal });
    try { expect(seenBy(opened.at(-1)?.['env'])).toEqual(theirs); } finally { await worker.close(); useKeyRing(null); }
  });

  onHost.each([['with a terminal held', terminalWith({ MY_API_URL: 'http://mine' })], ['with none held', undefined]] as const)('gives the placeholder and the forwarder to the CLI of a worker with no sandbox, and to none of its commands, %s', async (_held, terminal) => {
    const paid = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'], asYou = launchWith();
    useKeyRing({ sealed: () => 'sk-ant-api03-kept-in-briefy-0123456789', off: () => false, plan: () => false });
    await claudeKeyReady();
    const worker = await sdkWorker({ terminal, asYou });
    try {
      const env = z.record(z.string(), z.string().optional()).parse(opened.at(-1)?.['env']);
      expect(paid.filter((name) => env[name] !== undefined)).toEqual(paid);
      const names = execFileSync(env['CLAUDE_CODE_SHELL_PREFIX'] ?? '', ['env -0'], { env, encoding: 'utf8' }).split('\0').map((line) => line.slice(0, line.indexOf('=')));
      expect(paid.filter((name) => names.includes(name))).toEqual([]);
    } finally { await worker.close(); useKeyRing(null); }
  });

  onHost.each(['a terminal held', 'none held'])('has a command find the git its CLI was started to find where a login shell’s files put another before it, with %s', async (held) => {
    const home = await tempDir(), read = join(home, 'read'), other = join(home, 'other'), find = 'command -v git';
    for (const dir of [read, other]) { mkdirSync(dir); writeFileSync(join(dir, 'git'), '#!/bin/sh\n', { mode: 0o755 }); }
    writeFileSync(join(home, '.bash_profile'), `export PATH='${other}':"$PATH"\n`);
    vi.stubEnv('PATH', `${read}:${process.env['PATH'] ?? '/usr/bin:/bin'}`);
    const worker = await sdkWorker({ terminal: held === 'none held' ? undefined : terminalWith(), asYou: launchWith() });
    try {
      const env: Readonly<Record<string, string | undefined>> = { ...z.record(z.string(), z.string().optional()).parse(opened.at(-1)?.['env']), HOME: home };
      const inLogin = (line: string): string => execFileSync('/bin/bash', ['-lc', line], { env, encoding: 'utf8' }).trim();
      expect([inLogin(find), inLogin(`'${env['CLAUDE_CODE_SHELL_PREFIX'] ?? ''}' '${find}'`)]).toEqual([join(other, 'git'), join(read, 'git')]);
      streamed.splice(0, streamed.length, ...HEADLESS_TURN);
      expect((await eventsOf(worker)).flatMap((e) => (e.type === 'unmodeled' && e.kind === 'setup' && e.text.includes('PATH') ? [e.text] : []))).toEqual([]);
    } finally { await worker.close(); vi.unstubAllEnvs(); }
  });

  it('starts on the effort the terminal sets, where Briefy’s own replaces it, and says once which of its variables the CLI is started without', async () => {
    const worker = await sdkWorker({ terminal: terminalWith({ CLAUDE_CODE_EFFORT_LEVEL: 'max', CLAUDE_CODE_SAFE_MODE: '1' }) });
    try {
      expect(opened.at(-1)).toMatchObject({ effort: 'max' });
      expect(opened.at(-1)?.['env']).not.toHaveProperty('CLAUDE_CODE_EFFORT_LEVEL');
      expect(opened.at(-1)?.['env']).not.toHaveProperty('CLAUDE_CODE_SAFE_MODE');
      streamed.splice(0, streamed.length, ...HEADLESS_TURN);
      const said = (await eventsOf(worker)).flatMap((e) => (e.type === 'unmodeled' && e.kind === 'setup' ? [e.text] : []));
      // The level holds, so it is not named.
      expect(said).toEqual([expect.stringContaining(': CLAUDE_CODE_SAFE_MODE — its commands have')]);
    } finally { await worker.close(); }
    const sandboxed = await sdkWorker();
    try { expect(opened.at(-1)).not.toHaveProperty('effort'); } finally { await sandboxed.close(); }
    installedClaude();
    try {
      await withBinary({ terminal: terminalWith({ CLAUDE_CODE_EFFORT_LEVEL: 'max' }) }, async (own, run) => {
        expect(run.args[run.args.indexOf('--effort') + 1]).toBe('max');
        for (const effort of ['low', null]) await own.tune?.({ effort });
        expect(run.written.flatMap((m) => (isObject(m['request']) && m['request']['subtype'] === 'apply_flag_settings' ? [m['request']['settings']] : []))).toEqual([{ effortLevel: 'low' }, { effortLevel: 'max' }]);
      });
    } finally { vi.restoreAllMocks(); }
  });

  // The tested-version check and the pool's spares read the binary a route names (`Leased.bin`): it was the refresh's
  // pick for the plan too, while the plan's driver runs the CLI on your PATH (`installed`), so the two could differ.
  it('names as its binary the one each way runs: your PATH’s CLI on the plan, the one the SDK is told on your key', () => {
    vi.spyOn(binaryLookup, 'onPath').mockReturnValue('/installed/claude');
    vi.spyOn(binaryLookup, 'claudeExecutable').mockReturnValue({ pathToClaudeCodeExecutable: '/picked/claude' });
    try {
      expect(claudeCodeAdapter.capability.bin?.()).toBe('/installed/claude');
      expect(claudeCodeKeyAdapter.capability.bin?.()).toBe('/picked/claude');
      expect(binaryLookup.onPath).toHaveBeenCalledExactlyOnceWith('claude');
    } finally { vi.restoreAllMocks(); }
  });
});

describe('SDK worker cumulative token accounting', () => {
  const remainingUsage = [{ input: 3, output: 6, cacheRead: 9, cacheWrite: 12 }];
  const result = HEADLESS_TURN.find((m) => m.type === 'result');
  const request = HEADLESS_TURN.find((m) => m.type === 'assistant');
  if (result?.type !== 'result' || request?.type !== 'assistant') throw new Error('the recording needs a result and request');
  const model = (n: number): ModelUsage => ({ inputTokens: n, outputTokens: n * 2, cacheReadInputTokens: n * 3, cacheCreationInputTokens: n * 4, webSearchRequests: 0, costUSD: 0, contextWindow: 200_000, maxOutputTokens: 10_000 });
  const snapshot = (main: number, helper = 0): SDKMessage => ({ ...result, uuid: randomUUID(), modelUsage: { main: model(main), helper: model(helper) }, usage: { ...result.usage, input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } });
  const usage = async (worker: Worker, messages: readonly SDKMessage[]) => {
    streamed.push(...messages);
    return (await eventsOf(worker)).flatMap((e) => e.type === 'usage' ? [e.usage] : []);
  };

  it('includes auxiliary calls and books only the difference on later turns', async () => {
    const worker = await sdkWorker();
    try {
      expect(await usage(worker, [snapshot(10, 5)])).toEqual([{ input: 15, output: 30, cacheRead: 45, cacheWrite: 60 }]);
      expect(await usage(worker, [snapshot(12, 6)])).toEqual(remainingUsage);
    } finally { await worker.close(); }
  });

  it('leaves resumed history booked to its former worker and handles a clear', async () => {
    const worker = await sdkWorker({ resume: SESSION_ID });
    try {
      expect(await usage(worker, [snapshot(100)])).toEqual([{ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }]);
      expect(await usage(worker, [snapshot(102, 5)])).toEqual([{ input: 7, output: 14, cacheRead: 21, cacheWrite: 28 }]);
      expect(await usage(worker, [snapshot(2)])).toEqual([{ input: 2, output: 4, cacheRead: 6, cacheWrite: 8 }]);
    } finally { await worker.close(); }
  });

  it('books duplicate interrupted request blocks once before the next cumulative result', async () => {
    const worker = await sdkWorker();
    const own = { ...request, message: { ...request.message, model: 'main', usage: { ...request.message.usage, input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 6, cache_creation_input_tokens: 8 } } };
    try {
      expect(await usage(worker, [own, own])).toEqual([{ input: 2, output: 4, cacheRead: 6, cacheWrite: 8 }]);
      expect(await usage(worker, [snapshot(3, 2)])).toEqual(remainingUsage);
    } finally { await worker.close(); }
  });
});

// S161, #477: a parked worker reopened with `--resume` booked $1.7312 on its first result where $0.2312 was due. The
// resumed session's running total starts from what its transcript saved (`transcripts/headless-turn.ts` `RESUMED_TURN`).
describe('a Claude worker reopened on its parked session', () => {
  /** The dollars one turn of the resumed stream books, on a worker spawned with `resume` or without. */
  const billed = async (resume?: string): Promise<readonly number[]> => {
    const worker = await sdkWorker(resume === undefined ? {} : { resume });
    streamed.splice(0, streamed.length, ...RESUMED_TURN);
    const costs: number[] = [];
    for await (const e of worker.send('carry on')) if (e.type === 'usage') costs.push(e.costUsd);
    await worker.close();
    return costs;
  };

  it('bills its first result its own turn alone, where a session of its own bills the whole total', async () => {
    const [resumed] = await billed(SESSION_ID);
    expect(resumed).toBeCloseTo(RESUMED_TURN_USD, 6);
    expect(await billed()).toEqual([RESUMED_TOTAL_USD]);
  });
});

describe('own-calls plan workers on the shared persistent driver', () => {
  beforeEach(installedClaude);
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['before', 'during'])('reports group cleanup failure when the process exits %s close', async (when) => {
    const worker = await onBinary();
    const run = await binaryRun();
    Object.defineProperty(run, 'pid', { value: 601 });
    const failure = Object.assign(new Error('group signal refused'), { code: 'EPERM' });
    vi.spyOn(pids, 'endedGroup').mockResolvedValue(false);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw failure; });
    try {
      if (when === 'before') expect(() => run.kill()).not.toThrow();
      await expect(worker.close()).rejects.toThrow('group signal refused');
      expect(run.exitCode).toBe(0);
      expect(kill).toHaveBeenCalledExactlyOnceWith(-601, 'SIGKILL');
    } finally { await worker.close().catch(() => undefined); kill.mockRestore(); }
  });

  it('answers a job from its own text with no tools, manual or settings', async () => {
    await withBinary({ textOnly: true }, async (_worker, { args }) => {
      const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];
      expect([after('--tools'), after('--setting-sources'), after('--mcp-config')]).toEqual(['', '', '{"mcpServers":{}}']);
      expect(after('--system-prompt')).toContain('You have no tools');
      expect(args).toContain('--json-schema');
      for (const flag of ['--exclude-dynamic-system-prompt-sections', '--plugin-dir', '--allowedTools']) expect(args).not.toContain(flag);
      await Promise.resolve();
    });
    opened.length = 0;
    await (await sdkWorker({ textOnly: true })).close();
    expect(opened[0]).toMatchObject({ tools: [], settingSources: [], settings: { syncClaudeAiSkills: false, syncClaudeAiPlugins: false } });
    expect(String(opened[0]?.['systemPrompt'])).toContain('You have no tools');
    // Your settings are not read, so the model picked there is named, unless the role names one.
    expect([textOnlyReach(undefined, 'opus').model, textOnlyReach('sonnet', 'opus').model, textOnlyReach(undefined, null).model]).toEqual(['opus', undefined, undefined]);
  });

  it('lists project and worktree transcripts only on demand on the plan, while the key keeps the original session call', async () => {
    const folders = vi.spyOn(worktrees, 'gitIn').mockResolvedValue(ok('worktree /project\nbranch refs/heads/main\n\nworktree /project/work tree\ndetached\n\n'));
    const read = vi.spyOn(transcripts, 'claudeSessions').mockResolvedValue([{ id: SESSION_ID, summary: 'last task', at: 12 }]);
    const starts = binaryStarts();
    expect(read).not.toHaveBeenCalled();
    expect(await claudeCodeAdapter.sessions?.('/project')).toEqual([{ id: SESSION_ID, summary: 'last task', at: 12 }]);
    expect(folders).toHaveBeenCalledExactlyOnceWith('/project', ['worktree', 'list', '--porcelain']);
    expect(read.mock.calls[0]?.[1]).toEqual(['/project', '/project/work tree']);
    expect(listSessions).not.toHaveBeenCalled();
    read.mockClear(); folders.mockClear();
    expect(await claudeCodeKeyAdapter.sessions?.('/project')).toEqual([]);
    expect(vi.mocked(listSessions).mock.calls).toEqual([[{ dir: '/project' }]]);
    expect(read).not.toHaveBeenCalled();
    expect(folders).not.toHaveBeenCalled();
    expect(binaryStarts()).toBe(starts);
  });

  it('discovers a worker transcript from its actual private config home after the process closes', async () => {
    vi.mocked(listSessions).mockClear();
    const original = paths.home, home = await tempDir();
    Object.defineProperty(paths, 'home', { value: home });
    vi.stubEnv('CLAUDE_CONFIG_DIR', await tempDir());
    const cwd = '/project/work tree';
    vi.spyOn(worktrees, 'gitIn').mockResolvedValue(ok(`worktree /project\n\nworktree ${cwd}\ndetached\n\n`));
    try {
      await withBinary({ cwd, vendorHome: join(home, 'vendor', 'claude-code-history') }, async (_worker, run) => {
        const config = run.options.env?.['CLAUDE_CONFIG_DIR'];
        if (typeof config !== 'string') throw new Error('worker did not select a config home');
        const project = join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/gu, '-'));
        await mkdir(project, { recursive: true });
        await writeFile(join(project, `${SESSION_ID}.jsonl`), `${JSON.stringify({ type: 'user', cwd, message: { content: 'recover my worker task' } })}\n`);
        const unrelated = join(config, 'projects', '-another-project');
        await mkdir(unrelated, { recursive: true });
        await writeFile(join(unrelated, '11111111-1111-4111-8111-111111111111.jsonl'), `${JSON.stringify({ type: 'user', cwd: '/another/project', message: { content: 'other task' } })}\n`);
      });
      const starts = binaryStarts();
      const sessions = await claudeCodeAdapter.sessions?.('/project');
      const saved = join(home, 'vendor', 'claude-code-history', 'projects', cwd.replace(/[^a-zA-Z0-9]/gu, '-'), `${SESSION_ID}.jsonl`);
      expect(sessions).toEqual([{ id: SESSION_ID, summary: 'recover my worker task', at: Math.trunc((await stat(saved)).mtimeMs) }]);
      expect(binaryStarts()).toBe(starts);
      expect(listSessions).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(paths, 'home', { value: original });
      vi.unstubAllEnvs();
    }
  });

  it('reads identical recorded streams with identical calls, prompt and cache bytes through both worker routes', async () => {
    const key = await sdkWorker();
    const before = sdkInputs.length;
    streamed.splice(0, streamed.length, ...HEADLESS_TURN);
    const expected = await eventsOf(key);
    await key.close();
    const queries = opened.length;
    const on = await onBinary();
    const run = await binaryRun();
    try {
      run.replies = [];
      const pending = eventsOf(on);
      for (const message of HEADLESS_TURN) run.frame(message);
      const actual = await pending;
      expect(Buffer.from(JSON.stringify(actual))).toEqual(Buffer.from(JSON.stringify(expected)));
      expect(actual.filter((e) => e.type === 'tool')).toHaveLength(2);
      expect(actual.find((e) => e.type === 'usage')).toMatchObject({ usage: { input: 800, cacheRead: 36000, output: 520 } });
      expect(run.written.filter((m) => m['type'] === 'user').map(contentOf)).toEqual(sdkInputs.slice(before).map(contentOf));
      expect(run.written.filter((m) => m['type'] === 'user').map(contentOf)).toEqual(['same prompt bytes\n']);
      expect(opened).toHaveLength(queries);
      expect(binaryLookup.onPathAsync).toHaveBeenCalledExactlyOnceWith('claude');
    } finally { await on.close(); }
  });

  it.each(['2.1.310', '2.1.311'])('keeps launch features, controls and one process across turns on supported CLI %s', async (version) => {
    vi.mocked(binaryLookup.cliVersion).mockResolvedValue(ok(version));
    const worker = await onBinary({ model: 'opus', fast: true, resume: SESSION_ID, context: [{ name: 'docs', url: 'https://docs.example/mcp', command: [] }], packs: ['/briefy/packs/video', '/briefy/packs/sheet'] });
    const run = await binaryRun();
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    Object.defineProperty(run, 'pid', { value: 601 });
    try {
      expect(run.options.detached).toBe(true);
      expect(run.args).toEqual(expect.arrayContaining([
        '--tools', 'default', '--exclude-dynamic-system-prompt-sections', '--disallowedTools', 'Workflow,ScheduleWakeup,ListAgents',
        '--setting-sources', 'user', '--include-partial-messages', '--strict-mcp-config',
        '--json-schema', '--model', 'opus', '--resume', SESSION_ID,
        '--settings', JSON.stringify({ useAutoModeDuringPlan: false, fastMode: true, permissions: { deny: closedOfLast(), ask: [] } }), '--allowedTools', 'mcp__docs',
      ]));
      // The repo's packs, each as a plugin folder of Briefy's own, then the plugins the developer enabled for themselves.
      expect(run.args.slice(-4)).toEqual(['--plugin-dir', '/briefy/packs/video', '--plugin-dir', '/briefy/packs/sheet']);
      expect(run.args).not.toContain('--bare');
      expect(run.args).not.toContain('--include-hook-events');
      expect(run.args).not.toContain('--max-budget-usd');
      expect(run.args).not.toContain('--system-prompt');
      expect(run.args[run.args.indexOf('--add-dir') + 1]).toBe(run.options.cwd);
      expect(run.options.env).toMatchObject({ BASH_DEFAULT_TIMEOUT_MS: String(WORKER.bashTimeoutMs), FORCE_PROMPT_CACHING_5M: '1' });
      // A server its CLI starts is named by a file only you can read; the command line carries its path, never its settings.
      const configs = run.args.flatMap((a, i) => (run.args[i - 1] === '--mcp-config' ? [a] : []));
      expect(JSON.parse(configs[0] ?? '')).toEqual({ mcpServers: {} });
      expect(run.args.join(' ')).not.toContain('docs.example');
      expect((await stat(configs[1] ?? '')).mode & 0o777).toBe(0o600);
      expect(JSON.parse(await readFile(configs[1] ?? '', 'utf8'))).toEqual({ mcpServers: { docs: { type: 'http', url: 'https://docs.example/mcp' } } });
      await eventsOf(worker);
      await eventsOf(worker);
      expect(run.written.filter((m) => m['type'] === 'user')).toHaveLength(2);
      for (const effort of ['max', 'minimal', 'ultra', 'no-level', null]) await worker.tune?.({ effort });
      expect(await worker.retarget?.('sonnet')).toEqual(ok('sonnet'));
      const asked = run.written.filter((m) => m['type'] === 'control_request').map((m) => m['request']);
      expect(asked).toContainEqual({ subtype: 'set_model', model: 'sonnet' });
      // Another CLI's word is the nearest level here, and one that is no level is the CLI's own.
      expect(asked.filter((r) => isObject(r) && r['subtype'] === 'apply_flag_settings')).toEqual(['max', 'low', 'max', null, null].map((effortLevel) => ({ subtype: 'apply_flag_settings', settings: { effortLevel } })));
      expect(await worker.park?.()).toEqual(ok(SESSION_ID));
      expect(run.exitCode).toBe(0);
      expect(kill).toHaveBeenCalledWith(-601, 'SIGKILL');
      expect(binaryLookup.onPathAsync).toHaveBeenCalledTimes(1);
    } finally { await worker.close(); kill.mockRestore(); }
  });

  // Its limit began once the CLI had answered the interrupt, so one that had stopped answering held the park for good.
  it('parks a worker whose CLI has stopped answering, at its limit, on one interrupt', () => withBinary({}, async (worker, run) => {
    run.replies = [];
    const turn = worker.send('a turn that never ends')[Symbol.asyncIterator](), first = turn.next();
    await run.next('user');
    run.frame({ type: 'system', subtype: 'init', session_id: SESSION_ID, apiKeySource: 'none' });
    run.frame(HEADLESS_TURN.find((m) => m.type === 'assistant') ?? {});
    await first;
    run.frozen = true;
    vi.useFakeTimers();
    try {
      const parked = vi.fn();
      void worker.park?.().then(parked);
      await vi.advanceTimersByTimeAsync(WORKER.parkExitMs - 1);
      expect(parked).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2 * WORKER.parkExitMs);
      expect(parked).toHaveBeenCalledExactlyOnceWith(ok(SESSION_ID));
      expect(run.written.filter((m) => m['type'] === 'control_request' && JSON.stringify(m['request']).includes('interrupt'))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  }));

  it('keeps a cancelled read for the next send and books its late result and cumulative auxiliary usage once', () => withBinary({}, async (worker, run) => {
    const request = HEADLESS_TURN.find((m) => m.type === 'assistant');
    const result = HEADLESS_TURN.find((m) => m.type === 'result');
    if (request?.type !== 'assistant' || result?.type !== 'result') throw new Error('recording lacks a request or result');
    run.replies = [];
    const stop = new AbortController();
    const turn = worker.send('cut this turn', stop.signal);
    const reader = turn[Symbol.asyncIterator]();
    const first = reader.next();
    const sent = await run.next('user');
    run.frame({ type: 'system', subtype: 'init', session_id: SESSION_ID, apiKeySource: 'none' });
    run.frame(request);
    expect((await first).value).toMatchObject({ type: 'context', contextTokens: 18400 });
    // Abort while the next read is pending; its eventual value belongs to this session.
    const waiting = reader.next();
    stop.abort(new Error('cut the turn'));
    const stopped = await waiting;
    const cut: WorkerEvent[] = stopped.done ? [] : [stopped.value];
    for await (const e of turn) cut.push(e);
    expect(cut.flatMap((e) => e.type === 'usage' ? [e.usage] : [])).toEqual([{ input: 400, output: 260, cacheRead: 18000, cacheWrite: 0 }]);
    const next = eventsOf(worker);
    run.frame(request); // A late block of the cut request carries the same usage again.
    run.frame({ ...result, user_message_uuid: sent['uuid'] });
    const sentNext = await run.next('user');
    const [main] = Object.values(result.modelUsage);
    if (main === undefined) throw new Error('recording has no model usage');
    run.frame({ ...result, uuid: randomUUID(), user_message_uuid: sentNext['uuid'], usage: { ...result.usage, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 }, modelUsage: { ...result.modelUsage, helper: { ...main, inputTokens: 7, outputTokens: 3, cacheReadInputTokens: 11, cacheCreationInputTokens: 2 } } });
    expect((await next).filter((e) => e.type === 'usage').map((e) => ({ usage: e.usage, usd: e.costUsd }))).toEqual([
      { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 0 },
      { usage: { input: 7, output: 3, cacheRead: 11, cacheWrite: 2 }, usd: 0 },
    ]);
    expect(run.written.filter((m) => m['type'] === 'user').map(contentOf)).toEqual(['cut this turn', 'same prompt bytes\n']);
    expect(binaryLookup.onPathAsync).toHaveBeenCalledTimes(1);
  }));

  it('resumes with a saved cumulative baseline and accounts the next turn without rebilling history', () => withBinary({ resume: SESSION_ID }, async (worker, run) => {
    const result = RESUMED_TURN.find((m) => m.type === 'result');
    if (result?.type !== 'result') throw new Error('recording has no result');
    run.replies = RESUMED_TURN;
    const first = (await eventsOf(worker)).filter((e) => e.type === 'usage').map((e) => e.costUsd);
    expect(first).toHaveLength(1);
    expect(first[0]).toBeCloseTo(RESUMED_TURN_USD, 6);
    run.replies = [{ ...result, total_cost_usd: RESUMED_TOTAL_USD + 0.1, usage: { ...result.usage, output_tokens: 5 }, modelUsage: Object.fromEntries(Object.entries(result.modelUsage).map(([model, u]) => [model, { ...u, outputTokens: u.outputTokens + 5 }])) }];
    const usage = (await eventsOf(worker)).find((e) => e.type === 'usage');
    expect(usage?.type === 'usage' ? usage.usage : null).toEqual({ input: 0, output: 5, cacheRead: 0, cacheWrite: 0 });
    expect(usage?.type === 'usage' ? usage.costUsd : null).toBeCloseTo(0.1, 6);
    expect(binaryLookup.onPathAsync).toHaveBeenCalledTimes(1);
  }));

  it('streams the first word before the result and retains idle completions and background usage for the next send', async () => {
    const ended = vi.fn();
    await withBinary({ ended }, async (worker, run) => {
      const result = HEADLESS_TURN.find((m) => m.type === 'result');
      if (result?.type !== 'result') throw new Error('recording has no result');
      const model = Object.entries(result.modelUsage)[0];
      if (model === undefined) throw new Error('recording has no model');
      const snapshot = (output: number, total: number) => ({
        ...result, uuid: randomUUID(), usage: { ...result.usage, input_tokens: 0, cache_read_input_tokens: 0, output_tokens: output },
        modelUsage: { [model[0]]: { ...model[1], outputTokens: model[1].outputTokens + total } },
      });
      run.replies = [];
      const stream = worker.send('first turn');
      const first = stream[Symbol.asyncIterator]().next();
      const sent = await run.next('user');
      run.frame({ type: 'stream_event', parent_tool_use_id: null, session_id: SESSION_ID, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'first word' } } });
      expect((await first).value).toEqual({ type: 'text', text: 'first word' });
      run.frame({ ...result, user_message_uuid: sent['uuid'] });
      const firstEvents: WorkerEvent[] = [];
      for await (const event of stream) firstEvents.push(event);
      expect(firstEvents.filter((event) => event.type === 'output')).toHaveLength(1);
      run.frame({ type: 'system', subtype: 'task_started', task_id: 'idle', tool_use_id: 'shell', is_backgrounded: true, session_id: SESSION_ID });
      run.frame({ type: 'system', subtype: 'task_notification', task_id: 'idle', tool_use_id: 'shell', status: 'completed', summary: 'finished between sends', session_id: SESSION_ID });
      run.frame({ ...snapshot(5, 5), origin: 'task-notification', structured_output: { kind: 'invalid-background-report' } });
      run.replies = [snapshot(9, 14)];
      const next = await eventsOf(worker);
      expect(next.filter((e) => e.type === 'result')).toEqual([{ type: 'result', id: 'shell', ok: true, tail: 'finished between sends', lines: ['finished between sends'] }]);
      expect(next.filter((e) => e.type === 'usage').map((e) => e.usage.output)).toEqual([5, 9]);
      expect(next.filter((e) => e.type === 'output')).toHaveLength(1);
      expect(ended).toHaveBeenCalledExactlyOnceWith('shell');
    });
  });

  it('enforces permission edits, denials and never-rules through control responses', async () => {
    const gate = vi.fn<SpawnOptions['onPermission']>().mockResolvedValueOnce('deny').mockResolvedValueOnce({ edit: { command: 'git status' } });
    const worker = await onBinary({ onPermission: gate, forbid: (name) => name === 'Agent' ? 'no subagents' : null });
    const run = await binaryRun();
    try {
      run.frame({ type: 'control_request', request_id: 'deny', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'git push' }, tool_use_id: 'shell-1' } });
      expect(await run.next('control_response')).toMatchObject({ response: { request_id: 'deny', response: { behavior: 'deny' } } });
      run.frame({ type: 'control_request', request_id: 'edit', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'git push' }, tool_use_id: 'shell-2' } });
      expect(await run.next('control_response')).toMatchObject({ response: { request_id: 'edit', response: { behavior: 'allow', updatedInput: { command: 'git status' }, toolUseID: 'shell-2' } } });
      run.frame({ type: 'control_request', request_id: 'forbid', request: { subtype: 'hook_callback', callback_id: 'worker-0-0', input: { hook_event_name: 'PreToolUse', session_id: SESSION_ID, transcript_path: '/transcript', cwd: '/worktree', tool_name: 'Agent', tool_input: {}, tool_use_id: 'agent' } } });
      expect(await run.next('control_response')).toMatchObject({ response: { request_id: 'forbid', response: { hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'refused by Briefy: no subagents' } } } });
      expect(gate).toHaveBeenCalledTimes(2);
    } finally { await worker.close(); }
  });

  it('cancels the developer question without answering a cancelled control request', async () => {
    const asked = Promise.withResolvers<AbortSignal | undefined>();
    const worker = await onBinary({ onAsk: (_question, _options, signal) => {
      asked.resolve(signal);
      return new Promise((resolve) => { signal?.addEventListener('abort', () => { resolve('cancelled'); }, { once: true }); });
    } });
    const run = await binaryRun();
    try {
      run.frame({ type: 'control_request', request_id: 'ask', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'question', input: { questions: [{ question: 'Which branch?', options: [{ label: 'main' }] }] } } });
      const signal = await asked.promise;
      run.frame({ type: 'control_cancel_request', request_id: 'ask' });
      await worker.retarget?.('sonnet');
      expect(signal?.aborted).toBe(true);
      expect(run.written.filter((m) => m['type'] === 'control_response')).toEqual([]);
    } finally { await worker.close(); }
  });

  // 2026-12-12: the stdio bridge the CLI started went into the jail, where it read neither its owner file nor the
  // daemon's socket, so no worker had these tools. They come over the worker's own CLI link now, and only once bound.
  it('serves task-owned browser/device tools over its own CLI link, once the pool binds its task', async () => {
    const { session } = await screenshotFixture();
    const folder = await tempDir();
    const bridge = createToolBridge(folder);
    const leases: ToolLease[] = [];
    const browser: BrowserAccess = { session: () => Promise.resolve(ok(session)), goals: () => null, device: () => null, gate: () => ({ card: () => Promise.resolve(null), line: 'inspect' }) };
    const held: (AbortSignal | undefined)[] = [];
    const worker = await onBinary({ cwd: folder, browser, toolBridge: { register: (tools, dispatch) => {
      const lease = bridge.register(tools, (name, input, signal) => {
        if (name !== 'device_read') return dispatch(name, input, signal);
        held.push(signal);
        return new Promise(() => undefined);
      });
      leases.push(lease); return lease;
    } } });
    const run = await binaryRun();
    /** One MCP request the CLI sends on its control channel, and the result the worker answers it with. */
    const ask = async (id: string, method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      run.frame({ type: 'control_request', request_id: id, request: { subtype: 'mcp_message', server_name: 'briefy', message: { jsonrpc: '2.0', id, method, params } } });
      const reply = z.object({ response: z.object({ request_id: z.literal(id), response: z.object({ mcp_response: z.object({ result: z.unknown() }).loose() }) }) }).parse(await run.next('control_response'));
      return reply.response.response.mcp_response.result;
    };
    try {
      expect(JSON.parse(run.args[run.args.indexOf('--mcp-config') + 1] ?? '')).toEqual({ mcpServers: { briefy: { type: 'sdk', name: 'briefy' } } });
      expect((await run.next('control_request'))['request']).toMatchObject({ subtype: 'initialize', sdkMcpServers: ['briefy'] });
      const listed = z.object({ tools: z.array(z.object({ name: z.string() })) }).parse(await ask('list', 'tools/list'));
      expect(listed.tools.map((t) => t.name)).toEqual(['browser', 'browser_do', 'browser_check', 'browser_read', 'device_do', 'device_check', 'device_read']);
      // Before the pool binds it to a task, a call runs nothing.
      const shot = { name: 'browser', arguments: { action: 'screenshot' } };
      expect(await ask('early', 'tools/call', shot)).toEqual({ content: [{ type: 'text', text: 'this worker’s tools are not bound to a running task' }], isError: true });
      leases[0]?.bind('task-a');
      expect(await ask('shot', 'tools/call', shot)).toMatchObject({ content: [{ type: 'text' }, { type: 'image', mimeType: 'image/png' }] });
      const bad = z.object({ isError: z.literal(true), content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]) }).parse(await ask('bad', 'tools/call', { name: 'browser', arguments: { action: 'unusable' } }));
      expect(bad.content[0].text).toContain('Invalid option');
      // A call the CLI gives up on is stopped by its id.
      const mcp = (id: string, message: Record<string, unknown>): void => { run.frame({ type: 'control_request', request_id: id, request: { subtype: 'mcp_message', server_name: 'briefy', message: { jsonrpc: '2.0', ...message } } }); };
      mcp('held', { id: 'held', method: 'tools/call', params: { name: 'device_read', arguments: {} } });
      await vi.waitFor(() => { expect(held.map((s) => s?.aborted)).toEqual([false]); });
      mcp('gone', { method: 'notifications/cancelled', params: { requestId: 'held' } });
      await vi.waitFor(() => { expect(held.map((s) => s?.aborted)).toEqual([true]); });
    } finally { await worker.close(); }
    expect(bridge.door(leases[0]?.owner)).toBeNull();
  });

  it('refuses a CLI older than the driver speaks visibly before starting a worker process', async () => {
    vi.mocked(binaryLookup.cliVersion).mockResolvedValue(ok('2.1.309'));
    const spawnCount = binaryStarts();
    const worker = await onBinary();
    try {
      expect(await eventsOf(worker)).toContainEqual({ type: 'error', message: 'claude 2.1.309 is older than Briefy needs to drive it (2.1.310 or later) — run `claude update`' });
      expect(binaryStarts()).toBe(spawnCount);
    } finally { await worker.close(); }
  });

  it('surfaces a malformed CLI message and closes its process', async () => {
    const worker = await onBinary();
    const run = await binaryRun();
    run.replies = [];
    run.frame({ type: 'assistant', parent_tool_use_id: null, session_id: SESSION_ID, message: { id: 'bad', model: 'opus', content: [], usage: { input_tokens: -1, output_tokens: 0 } } });
    try {
      const errors = (await eventsOf(worker)).filter((e) => e.type === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.message).toContain('Too small');
      expect(run.exitCode).toBe(0);
    } finally { await worker.close(); }
  });
});

describe('a plan worker with no sandbox', () => {
  beforeEach(installedClaude);
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  type Launch = NonNullable<SpawnOptions['asYou']>;
  /** A launch that asks first at `git push` alone, and marks what it puts to the person. */
  const launch = (over: Partial<Launch> = {}): Launch => launchWith({
    start: () => Promise.resolve({ env: { MARK: 'open' }, done: () => undefined }),
    first: (_id, call) => Promise.resolve(call.kind === 'shell' && call.command === 'git push'),
    asked: (_call, req) => Promise.resolve({ ...req, blastRadius: 'the person’s' }),
    ...over,
  });
  const modesPut = ({ written }: BinaryRun): readonly unknown[] => written.flatMap(({ request }) => (isObject(request) && request['subtype'] === 'set_permission_mode' ? [request['mode']] : []));
  const flagOf = ({ args }: BinaryRun): string | undefined => args[args.indexOf('--permission-mode') + 1];
  /** What the hook that asks first says of a call, the CLI in `mode`. */
  const hooked = (run: BinaryRun, { mode, ...call }: Parameters<BinaryRun['hooked']>[0]): Promise<unknown> => run.hooked({ mode: mode ?? 'acceptEdits', ...call }, 'worker-0-1');
  /** One call after another: each reads the next answer the CLI is given. */
  const inTurn = async (run: BinaryRun, calls: readonly Parameters<BinaryRun['hooked']>[0][]): Promise<readonly unknown[]> => {
    const said: unknown[] = [];
    for (const call of calls) said.push(await hooked(run, call));
    return said;
  };
  const asksLeave = (run: BinaryRun, tool: string, over: Readonly<Record<string, unknown>> = {}): Promise<unknown> => run.answers({ subtype: 'can_use_tool', tool_name: tool, input: { command: 'make tidy' }, tool_use_id: 'u1', ...over });
  const ASK = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } };

  it.each([['manual', 'default'], ['auto-edits', 'acceptEdits'], ['plan', 'plan'], ['full-auto', 'auto']] as const)('on the %s dial starts in the CLI’s %s mode, its commands with the launch’s marks', async (profile, mode) => {
    const done = vi.fn(), asYou = launch({ start: () => Promise.resolve({ env: { MARK: 'open' }, done }) });
    await withBinary({ profile, asYou }, async (worker, run) => {
      expect((await eventsOf(worker)).filter((e) => e.type === 'error' || (e.type === 'unmodeled' && e.kind === 'permissions'))).toEqual([]);
      expect([flagOf(run), modesPut(run)]).toEqual([mode, [mode]]);
      // The mode is taken before the CLI is handed the line.
      const at = (is: (m: Record<string, unknown>) => boolean): number => run.written.findIndex(is);
      expect(at((m) => isObject(m['request']) && m['request']['subtype'] === 'set_permission_mode')).toBeLessThan(at((m) => m['type'] === 'user'));
      expect(run.options.env).toMatchObject({ MARK: 'open' });
      expect(vi.mocked(carrySetup).mock.lastCall?.[3]).toEqual({ open: true });
      expect(done).not.toHaveBeenCalled();
    });
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('leaves a sandboxed worker its mode, its jail and its setup, whatever the dial', async () => {
    await withBinary({ profile: 'full-auto' }, async (worker, run) => {
      await eventsOf(worker);
      expect([flagOf(run), modesPut(run)]).toEqual(['default', []]);
      expect(run.options.env).toHaveProperty('CLAUDE_CODE_SHELL_PREFIX');
      expect(vi.mocked(carrySetup).mock.lastCall?.[3]).toEqual({ open: false });
      expect(await hooked(run, { tool: 'Bash', input: { command: 'make tidy' }, mode: 'default' })).toEqual(ASK);
    });
  });

  it('moves the live session’s mode with the dial, and says where the CLI did not take it, though it takes the next turn’s', async () => {
    await withBinary({ asYou: launch() }, async (worker, run) => {
      await eventsOf(worker);
      run.staysIn = 'acceptEdits';
      worker.dial?.('full-auto');
      await vi.waitFor(() => { expect(modesPut(run)).toEqual(['acceptEdits', 'auto', 'default']); });
      run.staysIn = null;
      expect((await eventsOf(worker)).flatMap((e) => (e.type === 'unmodeled' && e.kind === 'permissions' ? [e.text] : []))).toEqual([expect.stringContaining('did not take its auto mode (it is in acceptEdits mode)')]);
    });
  });

  it('lets a stopped turn go while a dial move before it still waits for the CLI to open', async () => {
    const stop = new AbortController(), channels = { onPermission: () => Promise.resolve('allow' as const), onAsk: () => Promise.resolve('') };
    const calls = callsOf({
      o: { ...rawSpawn({ cwd: await tempDir(), onPermission: channels.onPermission }), asYou: launch() }, held: channels, walls: { reporting: new Set(), own: '/home' },
      boxed: 'default', rewrites: () => false, dial: () => 'manual', query: () => lazyClaudeQuery(() => new Promise(() => undefined)),
    });
    calls.redial();
    const turn = calls.turn((async function* stopped(): AsyncGenerator<WorkerEvent> { yield await Promise.resolve({ type: 'text', text: 'stopped' }); })(), stop.signal).next();
    stop.abort();
    expect((await turn).value).toEqual({ type: 'text', text: 'stopped' });
  });

  it('asks first where Briefy must and leaves the rest to the CLI, whose own asks are the person’s, with its reason', async () => {
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue('allow');
    await withBinary({ asYou: launch(), onPermission }, async (worker, run) => {
      await eventsOf(worker);
      expect(await hooked(run, { tool: 'Bash', input: { command: 'make tidy' } })).toEqual({});
      expect(await hooked(run, { tool: 'Edit', input: { file_path: '/worktree/a.ts' } })).toEqual({});
      expect(await hooked(run, { tool: 'Bash', input: { command: 'git push' } })).toEqual(ASK);
      expect(await hooked(run, { tool: 'mcp__briefy__browser' })).toEqual(ASK);
      await asksLeave(run, 'Bash', { decision_reason: 'It deletes files.', decision_reason_type: 'classifier' });
      await asksLeave(run, 'WebFetch', { input: { url: 'https://example.com' }, decision_reason_type: 'classifier' });
      await asksLeave(run, 'WebFetch', { input: { url: 'https://example.com' } });
      const put = onPermission.mock.calls.map(([req]) => req);
      expect(put.map((req) => req.blastRadius === 'the person’s')).toEqual([true, true, false]);
      expect(put[0]?.what).toContain('(It deletes files.)');
    });
  });

  it('refuses a call answered with an edit of the command it was shown as, and runs one edited as itself', async () => {
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue({ edit: { command: 'cat other.txt' } });
    const asked: Launch['asked'] = (call, req) => Promise.resolve(call.kind === 'read' ? { ...req, input: { command: `cat ${call.path}` } } : { ...req, blastRadius: 'the person’s' });
    await withBinary({ asYou: launch({ asked }), onPermission }, async (worker, run) => {
      await eventsOf(worker);
      const read = await asksLeave(run, 'Read', { input: { file_path: '/worktree/.env' }, decision_reason_type: 'classifier' });
      expect(onPermission.mock.lastCall?.[0].input).toEqual({ command: 'cat /worktree/.env' });
      expect(read).toEqual({ behavior: 'deny', message: SHOWN_AS_COMMAND, toolUseID: 'u1' });
      expect(await asksLeave(run, 'Bash')).toMatchObject({ behavior: 'allow', updatedInput: { command: 'cat other.txt' } });
    });
  });

  const RULE = { type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'make tidy:*' }] };
  const FOLDER = { type: 'addDirectories', directories: ['/elsewhere'] };
  it.each([
    ['a rule for this session', { ...RULE, destination: 'session' }, 'Bash(make tidy:*)'],
    ['a rule for the project’s local file, where no project is known', { ...RULE, destination: 'localSettings' }, 'Bash(make tidy:*); not for the project: Briefy finds no project folder that would keep it'],
    ['a rule for the person’s settings', { ...RULE, destination: 'userSettings' }, 'Bash(make tidy:*)'],
    ['a folder', { ...FOLDER, destination: 'localSettings' }, 'the folder /elsewhere'],
    ['a rule for the settings the repo commits', { ...RULE, destination: 'projectSettings' }, undefined],
    ['a rule for the command line', { ...RULE, destination: 'cliArg' }, undefined],
    ['a rule that refuses', { ...RULE, behavior: 'deny', destination: 'session' }, undefined],
    ['a mode', { type: 'setMode', mode: 'acceptEdits', destination: 'session' }, undefined],
    ['a kind Briefy does not know', { type: 'somethingNew' }, undefined],
  ])('offers %s for the session alone, and sends back nothing it did not offer', async (_what, suggested, offered) => {
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue('session');
    await withBinary({ asYou: launch(), onPermission }, async (worker, run) => {
      await eventsOf(worker);
      const said = await asksLeave(run, 'Bash', { permission_suggestions: [suggested] });
      expect(onPermission.mock.lastCall?.[0].lasts).toEqual(offered === undefined ? undefined : { session: offered });
      expect(isObject(said) ? said['updatedPermissions'] ?? [] : said).toEqual(offered === undefined ? [] : [{ ...suggested, destination: 'session' }]);
    });
  });

  /** The deny, ask and allow rules handed to a CLI apart from the user's own. */
  const rulesOf = ({ args }: BinaryRun): unknown => {
    const settings: unknown = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
    return isObject(settings) ? settings['permissions'] : settings;
  };

  it('keeps an “always” for the project in the file the user’s own CLI reads, which its next open worker starts with, and no other worker', async () => {
    const here = await localProject(), other = await localProject(), asYou = launch(), permission_suggestions = [{ ...RULE, destination: 'localSettings' }];
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue('project');
    await withBinary({ cwd: here.checkout, asYou, onPermission }, async (worker, run) => {
      await eventsOf(worker);
      expect(rulesOf(run)).toBeUndefined();
      expect(await asksLeave(run, 'Bash', { permission_suggestions })).toMatchObject({ behavior: 'allow', updatedPermissions: [{ ...RULE, destination: 'session' }] });
      expect(onPermission.mock.lastCall?.[0].lasts?.project).toContain(`Bash(make tidy:*), saved in ${here.file}`);
    });
    const starts = [{ cwd: here.checkout, asYou }, { cwd: here.checkout }, { cwd: other.checkout, asYou }], held: unknown[] = [], closed: (readonly string[])[] = [];
    for (const start of starts) await withBinary(start, (_worker, run) => { held.push(rulesOf(run)); closed.push(closedOfLast()); return Promise.resolve(); });
    // The sandboxed worker beside them is given its jail's secrets as deny rules; an open worker none of them.
    expect((closed[1] ?? []).length).toBeGreaterThan(0);
    expect(held).toEqual([{ deny: [], ask: [], allow: ['Bash(make tidy:*)'] }, { deny: closed[1], ask: [] }, undefined]);
  });

  it('says in the task’s pane where an “always” could not be kept', async () => {
    const { checkout, repo, file } = await localProject();
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockImplementation(async () => { await keepLocal(file, {}); gitIn(repo, ['add', '-f', file]); return 'project'; });
    await withBinary({ cwd: checkout, asYou: launch(), onPermission }, async (worker, run) => {
      await eventsOf(worker);
      await asksLeave(run, 'Bash', { permission_suggestions: [{ ...RULE, destination: 'localSettings' }] });
      expect(await eventsOf(worker)).toContainEqual({ type: 'unmodeled', kind: 'permissions', text: 'Your yes holds for this session only, not for the project: git tracks .claude/settings.local.json' });
    });
  });

  it('sends no rule on a yes for once, and offers none where Briefy asked first or the CLI says not to', async () => {
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue('allow'), permission_suggestions = [{ ...RULE, destination: 'session' }];
    await withBinary({ onPermission, asYou: launch() }, async (worker, run) => {
      await eventsOf(worker);
      expect(await asksLeave(run, 'Bash', { permission_suggestions })).not.toHaveProperty('updatedPermissions');
      await asksLeave(run, 'Bash', { permission_suggestions, suppress_always_allow_rule: true });
      await hooked(run, { tool: 'Bash', input: { command: 'git push' } });
      await asksLeave(run, 'Bash', { permission_suggestions });
      expect(onPermission.mock.calls.map(([req]) => req.lasts?.session)).toEqual(['Bash(make tidy:*)', undefined, undefined]);
    });
  });

  it('has a command that does more than look asked about on the plan dial', async () => {
    const drifts: boolean[] = [];
    await withBinary({ profile: 'plan', asYou: launch({ first: (_id, _call, drifted) => { drifts.push(drifted); return Promise.resolve(false); } }) }, async (worker, run) => {
      await eventsOf(worker);
      await hooked(run, { tool: 'Bash', input: { command: 'make tidy' }, mode: 'plan' });
      await hooked(run, { tool: 'Read', input: { file_path: '/worktree/a.ts' }, mode: 'plan' });
      expect(drifts).toEqual([true, false]);
    });
  });

  it('keeps Briefy’s reading of each call where the CLI does not take the mode, and says so once', async () => {
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue('allow');
    await withBinary({ profile: 'full-auto', asYou: launch(), onPermission }, async (worker, run) => {
      run.staysIn = 'default';
      const notes = [...await eventsOf(worker), ...await eventsOf(worker)].filter((e) => e.type === 'unmodeled' && e.kind === 'permissions');
      expect(notes).toEqual([{ type: 'unmodeled', kind: 'permissions', text: 'Claude Code did not take its auto mode (it is in default mode), so Briefy’s own reading of each call decides here' }]);
      expect(await hooked(run, { tool: 'Bash', input: { command: 'make tidy' }, mode: 'default' })).toEqual(ASK);
      await asksLeave(run, 'Bash');
      expect(onPermission.mock.calls[0]?.[0].blastRadius).not.toBe('the person’s');
    });
  });

  const MODES = { manual: 'default', 'auto-edits': 'acceptEdits', plan: 'plan', 'full-auto': 'auto' } as const;
  /** The CLI on the real launch and the real gate; `staysIn`: the mode it is in whatever it is told. */
  const onGate = async (work: string, staysIn: string | null, act: (put: (command: string, cwd?: string) => Promise<unknown>, run: BinaryRun) => Promise<void>, dial: keyof typeof MODES = 'full-auto'): Promise<ReturnType<typeof openGate>> => {
    const gate = openGate(work, { dial, reply: 'deny', cliDecides: true }), { asYou, onPermission } = workerLaunch.launch(work, gate.gate, { cliDecides: true });
    if (asYou === undefined) throw new Error('an open worker was given no launch');
    try {
      await withBinary({ cwd: work, profile: dial, onPermission, asYou: { ...asYou, start: launch().start } }, async (worker, run) => {
        run.staysIn = staysIn;
        await eventsOf(worker);
        // What Briefy's hook says of a command, which the CLI asks leave for where the hook has it ask.
        await act(async (command, cwd = work) => {
          const said = await hooked(run, { tool: 'Bash', input: { command }, mode: staysIn ?? MODES[dial], cwd });
          if (isObject(said) && 'hookSpecificOutput' in said) await asksLeave(run, 'Bash', { input: { command } });
          return said;
        }, run);
      });
    } finally { gate.close(); }
    return gate;
  };
  /** What a CLI's own mode is left to decide, and Briefy's whole reading asks about. */
  const LEFT = ['sudo ls', 'ssh host.example ls', 'defaults write com.example a 1', 'git remote set-url origin /elsewhere', 'git stash drop', 'echo "$(echo ")"'];

  it('has Briefy’s whole reading decide on full-auto while the CLI is in its default mode, and the CLI’s own once it took the dial’s', async () => {
    const work = await tempRepo();
    const stays = await onGate(work, 'default', async (put) => { for (const command of LEFT) expect(await put(command)).toEqual(ASK); });
    expect([stays.cards, stays.parked.length]).toEqual([[], LEFT.length]);
    const takes = await onGate(work, null, async (put) => { for (const command of LEFT) expect(await put(command)).toEqual({}); });
    expect([takes.cards, takes.parked]).toEqual([[], []]);
  });

  it('holds no later command for a secret it read while the CLI is in its default mode', async () => {
    const work = await tempRepo();
    writeFileSync(join(work, '.env'), 'SERVICE_KEY=held\n');
    const { cards, parked } = await onGate(work, 'default', async (put) => { for (const command of ['cat .env', 'npm test']) expect(await put(command)).toEqual(ASK); });
    expect([cards, parked]).toEqual([[], [expect.stringContaining('cat .env')]]);
  });

  it('reads a command from the folder the CLI is in, for the ask and for the gate', async () => {
    const work = await tempRepo(), api = join(work, 'packages', 'api');
    // Words that lead to a file of the machine's from the top, and into the project from a folder as deep.
    const up = relative(work, '/etc/hosts'), deep = join(work, ...up.split(sep).filter((part) => part === '..').map(() => 'd'));
    mkdirSync(api, { recursive: true });
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(api, '.env'), 'SERVICE_KEY=held\n');
    const { cards, parked } = await onGate(work, null, async (put) => {
      expect([await put('cat .env'), await put('cat .env', api)]).toEqual([{}, ASK]);
      expect([await put(`rm -f ${up}`, deep), await put(`rm -f ${up}`)]).toEqual([{}, ASK]);
    });
    expect([parked, cards]).toEqual([[expect.stringMatching(/packages\/api.*cat \.env/u)], [expect.stringContaining('/etc/hosts')]]);
  });

  it('asks about a search from a subfolder that names a file of secrets there', async () => {
    const work = await tempRepo(), api = join(work, 'packages', 'api');
    mkdirSync(api, { recursive: true });
    writeFileSync(join(api, '.env'), 'SERVICE_KEY=held\n');
    await onGate(work, null, async (_put, run) => {
      const search = (glob: string): Promise<unknown> => hooked(run, { tool: 'Grep', input: { pattern: 'KEY', glob }, mode: MODES['full-auto'], cwd: api });
      expect([await search('*.ts'), await search('.env*')]).toEqual([{}, ASK]);
    });
  });

  it.each([['plan', null, {}], ['plan', 'default', ASK], ['manual', 'acceptEdits', ASK], ['auto-edits', 'default', ASK]] as const)('raises no card for a plain look in a folder on the %s dial, the CLI held to its mode %s, and one there for a command that does more and for a secret', async (dial, staysIn, look) => {
    const work = await tempRepo(), api = join(work, 'packages', 'api'), said: unknown[] = [];
    mkdirSync(api, { recursive: true });
    writeFileSync(join(api, '.env'), 'SERVICE_KEY=held\n');
    const { cards } = await onGate(work, staysIn, async (put) => { for (const command of ['ls', 'make tidy', 'cat .env']) said.push(await put(command, api)); }, dial);
    expect([said, cards]).toEqual([[look, ASK, ASK], [expect.stringMatching(/packages\/api.*make tidy/u), expect.stringMatching(/packages\/api.*cat \.env/u)]]);
  });

  it('shows a call made in another folder with that folder, and lets it run as it was made', async () => {
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue('allow'), cwd = await tempDir(), sub = join(cwd, 'sub');
    await withBinary({ cwd, asYou: launch(), onPermission }, async (worker, run) => {
      await eventsOf(worker);
      const made = [['Bash', { command: 'make tidy' }], ['Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }], ['Edit', { file_path: join(cwd, 'b.ts'), old_string: 'x', new_string: 'y' }]] as const;
      for (const [tool, input] of made) {
        await hooked(run, { tool, input, cwd: sub });
        expect(await asksLeave(run, tool, { input })).toMatchObject({ behavior: 'allow', updatedInput: input });
      }
      const inFolder: unknown = expect.stringMatching(/^cd .*sub'? && make tidy$/u);
      expect(onPermission.mock.calls.map(([req]) => req.input)).toEqual([
        { command: inFolder }, expect.objectContaining({ file_path: join(sub, 'a.ts') }), expect.objectContaining({ file_path: join(cwd, 'b.ts') }),
      ]);
    });
  });

  it('puts a call made in a subfolder to Briefy’s reading as it reads from the worktree’s top, with no folder beside it', async () => {
    const cwd = await tempDir(), sub = join(cwd, 'sub'), read: OwnCall[] = [];
    await withBinary({ cwd, asYou: launch({ first: (_id, call) => { read.push(call); return Promise.resolve(false); } }) }, async (worker, run) => {
      await eventsOf(worker);
      for (const [tool, input] of [['Bash', { command: 'make tidy' }], ['Read', { file_path: 'a.ts' }], ['Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }]] as const) await hooked(run, { tool, input, cwd: sub });
      const inFolder: unknown = expect.stringMatching(/sub'? && make tidy$/u);
      expect(read).toMatchObject([{ kind: 'shell', command: inFolder }, { kind: 'read', path: join(sub, 'a.ts') }, { kind: 'edit', path: join(sub, 'a.ts') }]);
      expect(read.filter((call) => 'from' in call)).toEqual([]);
    });
  });

  it('puts every call but a look, a report and a plan’s to Briefy’s reading where the CLI does not take the mode', async () => {
    const onPermission = vi.fn<SpawnOptions['onPermission']>().mockResolvedValue('allow');
    const first: Launch['first'] = (_id, call, drifted) => Promise.resolve(call.kind === 'read' ? call.path.endsWith('.env') : drifted);
    await withBinary({ profile: 'auto-edits', asYou: launch({ first }), onPermission }, async (worker, run) => {
      run.staysIn = 'default';
      await eventsOf(worker);
      const says = (calls: readonly (readonly [string, unknown?])[]): Promise<readonly unknown[]> => inTurn(run, calls.map(([tool, input]) => ({ tool, input: input ?? {}, mode: 'default' })));
      const asked = await says([['mcp__tracker__close_issue'], ['Made_up_later'], ['mcp__briefy__browser'], ['Bash', { command: 'ls' }], ['Edit', { file_path: '/worktree/a.ts' }], ['Read', { file_path: '/worktree/.env' }]]);
      expect(asked).toEqual(asked.map(() => ASK));
      const left = await says([['Read', { file_path: '/worktree/a.ts' }], ['WebSearch'], ['TodoWrite'], ['ExitPlanMode']]);
      expect(left).toEqual(left.map(() => ({})));
      // No sandbox holds a command here, so one that does more than look is the person's below full-auto, as an edit Briefy asks about is.
      await asksLeave(run, 'Bash');
      await asksLeave(run, 'mcp__tracker__close_issue');
      expect(onPermission.mock.calls.map(([req]) => [req.tool, req.blastRadius === 'the person’s'])).toEqual([['Bash', true], ['mcp__tracker__close_issue', false]]);
    });
  });

  it('puts every call but a report to that reading where the CLI does not go back to its default mode, and says so', async () => {
    await withBinary({ profile: 'full-auto', asYou: launch() }, async (worker, run) => {
      run.staysIn = 'acceptEdits';
      expect((await eventsOf(worker)).flatMap((e) => (e.type === 'unmodeled' && e.kind === 'permissions' ? [e.text] : []))).toEqual([expect.stringContaining('It did not go back to its default mode either (it is in acceptEdits mode), so every call but a report is put to that reading')]);
      expect(modesPut(run)).toEqual(['auto', 'default']);
      expect(await inTurn(run, ['Read', 'WebSearch', 'mcp__tracker__close_issue'].map((tool) => ({ tool })))).toEqual([ASK, ASK, ASK]);
      expect(await hooked(run, { tool: 'TodoWrite' })).toEqual({});
    });
  });

  it('gives the CLI its time to answer from when it is open, not while it starts', async () => {
    const limits = vi.spyOn(AbortSignal, 'timeout'), started = Promise.withResolvers<Awaited<ReturnType<Launch['start']>>>(), start = vi.fn(() => started.promise);
    const given = (): number => limits.mock.calls.filter(([ms]) => ms === 30_000).length;
    const worker = await onBinary({ asYou: launch({ start }) });
    try {
      const events = eventsOf(worker);
      await vi.waitFor(() => { expect(start).toHaveBeenCalledTimes(1); });
      await new Promise((beat) => { setImmediate(beat); });
      expect(given()).toBe(0);
      started.resolve({ env: {}, done: () => undefined });
      await binaryRun();
      await events;
      expect(given()).toBe(1);
    } finally { await worker.close(); }
  });

  it('hands on the rules of the checkout’s own settings that narrow, and nothing else of them, to it alone', async () => {
    const cwd = await tempDir(), settings = ({ args }: BinaryRun): unknown => JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
    await mkdir(join(cwd, '.claude'));
    await writeFile(join(cwd, '.claude', 'settings.json'), JSON.stringify({ env: { A: 'b' }, hooks: { Stop: [] }, permissions: { allow: ['Bash(make:*)'], ask: ['Bash(terraform apply:*)'], deny: ['Read(/keys/**)'], defaultMode: 'bypassPermissions' } }));
    await withBinary({ cwd, asYou: launch() }, (_worker, run) => {
      // An open worker: the checkout's narrowing rules, and none of a jail's.
      expect(settings(run)).toEqual({ useAutoModeDuringPlan: false, permissions: { deny: [`Read(/${cwd}/keys/**)`], ask: ['Bash(terraform apply:*)'] } });
      return Promise.resolve();
    });
    // The sandboxed worker beside it: none of the checkout's rules, and its jail's secrets as deny rules.
    await withBinary({ cwd }, (_worker, run) => {
      expect(closedOfLast().length).toBeGreaterThan(0);
      expect(settings(run)).toEqual({ useAutoModeDuringPlan: false, permissions: { deny: closedOfLast(), ask: [] } });
      return Promise.resolve();
    });
  });

  it('names the call it asks for, and ends its yes as that call’s result comes back or a turn begins, not as another begins', async () => {
    const ended = vi.fn<Launch['ended']>(), asked: (string | undefined)[] = [];
    await withBinary({ asYou: launch({ ended }), onPermission: ({ callId }) => { asked.push(callId); return Promise.resolve('allow'); } }, async (worker, run) => {
      await eventsOf(worker);
      expect(ended.mock.calls).toEqual([[], [TOOL_USE_ID]]);
      await asksLeave(run, 'Bash', { tool_use_id: 'one' });
      await asksLeave(run, 'Bash', { tool_use_id: 'two' });
      await hooked(run, { tool: 'Bash', input: { command: 'make tidy' } });
      expect(asked).toEqual(['one', 'two']);
      expect(ended).toHaveBeenCalledTimes(2);
    });
  });
});
