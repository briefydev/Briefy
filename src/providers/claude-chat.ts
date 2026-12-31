// The installed CLI takes the existing whole harness and session reader, without loading the SDK runtime.
import { toldAnew } from './claude-billed.js';
import { textResult } from '../core/tool-text.js';
import type { Channel } from '../core/channel.js';
import { err } from '../core/result.js';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { claudeBinaryDriver, claudeUserRefusal, installedWith } from './claude-binary.js';
import { claudeControls } from './claude-controls.js';
import { timersHeard, withTimers, type TimersHeard } from './claude-timers.js';
import { wholeHarness, type Shell } from './claude-own.js';
import { projectsRead } from './claude-trust.js';
import { claudeWorkerQuery, type ClaudeQuery } from './claude-protocol.js';
import { twoSeats, type Seat } from './two-sessions.js';
import { StartRefused } from './claude-start.js';
import { PERMISSION_MODE } from '../workers/claude-code.js';
import { claudeSessionProvider, type SessionOptions } from './claude-session.js';
import type { Candidate, CandidateContext } from './index.js';
import { mcpManifest, mcpSession, type FrontTools, type Served } from './mcp-rpc.js';
import type { CliTurnOptions, Dispatch, Launch, OpenedOn, Provider } from './types.js';
import { PLAN_CHAT_SETUP } from './logins.js';
import { discovered } from './catalog.js';
import { windowGiven } from './context-size.js';
import { shortOf } from './models.js';

/** No `binary`: the installed CLI the driver finds on the PATH. No `frontTools`: the tools go straight to `dispatch`. */
type ChatOptions = SessionOptions & CliTurnOptions & Pick<CandidateContext, 'planChat'> & { readonly binary?: string; readonly frontTools?: FrontTools | undefined; readonly heard?: TimersHeard | undefined };
type Transport = Parameters<typeof claudeBinaryDriver>[1];
type Lease = { readonly owner: string; readonly turn: string };
/** Read by a helper still working in the background: what it puts in its report is all the chat hears of it. */
const ENDED = 'The chat’s turn that this call belongs to is over, so Briefy’s tools are closed to it. Do not call it again: say in your report what you wanted from this tool and with what input, and the chat can do it in its next turn.';

/** Flags mirror the SDK's existing whole-harness options; auth and environment stay with the installed CLI. `said`:
 *  where its commands run, told after Briefy's own words. */
const harnessArguments = ({ harness, prefix }: ChatOptions, said: string): readonly string[] => {
  if (harness === undefined) return ['--system-prompt', prefix, '--strict-mcp-config'];
  const prompt = harness.options.systemPrompt;
  if (typeof prompt !== 'object' || Array.isArray(prompt) || prompt.type !== 'preset') throw new Error('Installed CLI chat requires the whole harness preset.');
  return ['--append-system-prompt', [prompt.append ?? '', said].filter((part) => part !== '').join('\n\n')];
};
const thinkingArguments = ({ thinks, effort }: ChatOptions): readonly string[] => {
  if (thinks === true) return [];
  return effort === 'none' || effort === 'minimal' ? ['--thinking', 'disabled'] : ['--thinking', 'adaptive', '--effort', effort];
};
/** The CLI's default tools for the whole harness, less what is held off; none for an aside. */
const toolArguments = ({ harness }: ChatOptions): readonly string[] => {
  const off = harness?.options.disallowedTools ?? [];
  return ['--tools', harness === undefined ? '' : 'default', ...(off.length === 0 ? [] : ['--disallowedTools', off.join(',')])];
};
/** For a call that waits: no limit of the CLI's own, or of the user's environment, ends it or moves it to the background, and
 *  the conversation is never shortened behind a call that still waits. A conversation past the model's size ends with an error. */
const WAITS_MS = '3600000';
const WAITS: Readonly<Record<string, string>> = { MCP_TOOL_TIMEOUT: WAITS_MS, CLAUDE_CODE_SDK_MCP_TOOL_IDLE_TIMEOUT: WAITS_MS, CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0', DISABLE_AUTO_COMPACT: '1' };
const environment = ({ waits }: ChatOptions, { env }: Shell): Shell['env'] => (waits === true ? { ...env, ...WAITS } : env);
/** The shell its commands run through, given as flag settings as well as in the environment, so both say the same; and the size
 *  the chat is compacted at, which an aside never reaches. */
const flagSettings = (o: ChatOptions, shell: Shell): readonly string[] => {
  const env = environment(o, shell);
  const flags = { ...(Object.keys(env).length === 0 ? {} : { env }), ...(o.harness === undefined ? {} : windowGiven()) };
  return Object.keys(flags).length === 0 ? [] : ['--settings', JSON.stringify(flags)];
};
/** A session whose call waits has nobody to ask: each of its own tools passes the CLI's check by its full name, no other does. */
const waitingTools = ({ waits, tools }: ChatOptions): readonly string[] => (waits === true ? ['--allowedTools', tools.map((t) => `mcp__briefy__${t.name}`).join(',')] : []);
/** The person's own launch: the dial's mode, and Briefy's own tools past the CLI's check, since each asks by itself. */
const modeArguments = ({ mode }: Shell): readonly string[] => (mode === undefined ? [] : ['--permission-mode', mode, '--allowedTools', 'mcp__briefy']);
const chatArguments = (o: ChatOptions, project: { readonly trusted: boolean; readonly shell: Shell; readonly session: string | null }): readonly string[] => [
  '--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
  '--include-partial-messages', '--permission-prompt-tool', 'stdio',
  ...(o.on === undefined ? ['--no-session-persistence'] : []), ...(project.session === null ? [] : ['--resume', project.session]),
  '--setting-sources', [...(o.harness?.options.settingSources ?? []), ...(project.trusted ? ['project', 'local'] : [])].join(','),
  ...toolArguments(o),
  ...modeArguments(project.shell), ...waitingTools(o),
  '--mcp-config', JSON.stringify({ mcpServers: { briefy: { type: 'sdk', name: 'briefy' } } }),
  ...harnessArguments(o, project.shell.said),
  ...flagSettings(o, project.shell),
  ...(o.model === 'default' ? [] : ['--model', o.model]),
  ...thinkingArguments(o),
  ...(o.tools.length === 0 || o.waits === true ? [] : ['--prompt-suggestions']),
];

/** No shell of the harness's to start: an aside, or a door with no sandbox. */
const NO_SHELL: Shell = { env: {}, said: '' };

/** An aside saves nothing; the chat saves its conversation, a new one or the one it takes up. */
const savedOn = ({ on }: ChatOptions): { readonly persist: boolean; readonly resume?: string } => ({ persist: on !== undefined, ...(typeof on?.resume === 'string' ? { resume: on.resume } : {}) });

const chatQuery = (o: ChatOptions, inbox: Channel<SDKUserMessage>, transport: Transport | undefined, opening: (started: Promise<unknown>) => void) => {
  let shell = NO_SHELL;
  const tools = o.harness === undefined ? o.tools : o.tools.filter((t) => o.harness?.hosts(t.name) === true);
  const call = (mine: Lease | null, name: string, input: unknown, signal: AbortSignal | undefined): ReturnType<Dispatch> => {
    // A kept plan chat's row (`index.ts sessionCandidates`): the front's dispatcher, as the SDK session's tools had it.
    if (o.frontTools === undefined) return o.dispatch(name, input, signal);
    if (mine === null) return Promise.resolve(err(ENDED));
    return o.frontTools.tools(mine.owner).turn !== mine.turn ? Promise.resolve(err(ENDED)) : o.frontTools.callTool({ action: 'call', ...mine, name, input }, signal);
  };
  const server = (mine: Lease | null): Served => ({ tools, name: 'briefy', eras: 'both', rawArguments: true, result: textResult, dispatch: async (name, input, signal) => {
    const over = (): boolean => signal?.aborted === true;
    if (over()) return err(ENDED);
    const r = await call(mine, name, input, signal);
    // Once it is cancelled its reply is never sent, so no news may ride on it.
    return over() ? err(ENDED) : r;
  } });
  // One for each turn: a call the CLI gives up on is stopped by its id, whichever way the CLI says so.
  let session = mcpSession(server(null));
  return claudeWorkerQuery(inbox, (observer) => {
    const driver = claudeBinaryDriver({ ...(o.binary === undefined ? {} : { binary: o.binary }), cwd: o.cwd, ...savedOn(o), observer, controls: {
      ...withTimers(claudeControls(o.harness?.options ?? {}), o.heard),
      // The turn's own session at receipt, before asynchronous MCP work; a delayed call cannot borrow a newer turn.
      mcp: { briefy: { manifest: mcpManifest(server(null)), message: (message, signal) => session.reply(message, signal) } },
    } }, transport ?? installedWith(() => environment(o, shell)));
    const start = async (): ReturnType<typeof driver.open> => {
      const projects = o.harness === undefined ? [] : await projectsRead(o.cwd);
      const started = await o.harness?.shell?.(projects) ?? NO_SHELL;
      shell = started;
      return driver.open((session) => chatArguments(o, { trusted: projects.length > 0, shell: started, session }));
    };
    const ready = start();
    opening(ready);
    return {
      // The project's own settings where the user's own CLI already trusts this folder (`claude-trust.ts`); an aside reads none.
      // Where its commands run is read before it starts: its prefix is fixed for the session.
      ...driver, ready, closed: () => Promise.resolve(),
      // Held until the next turn: a line said to this one can be answered after its first result. The front refuses a call of a turn that ended.
      beforeTurn: () => {
        const owner = o.toolOwner?.();
        const turn = o.frontTools?.tools(owner).turn;
        session = mcpSession(server(owner === undefined || turn === undefined || turn === null ? null : { owner, turn }));
      },
    };
  }, { foregroundOnly: true });
};

/** What a CLI told to take up a conversation says where it has it no longer; one that names no reason says it by ending so. */
const NOT_FOUND: ReadonlySet<string | null> = new Set(['resume_target_not_found', null]);
const lostBy = (cause: unknown): 'gone' | 'failed' => (cause instanceof StartRefused && NOT_FOUND.has(cause.reason) ? 'gone' : 'failed');

const claudeChatSeat = (o: ChatOptions, transport?: Transport): Seat => {
  let query: ClaudeQuery | null = null;
  let started: Promise<'held' | 'gone' | 'failed'> = Promise.resolve('failed');
  // Only a chat that keeps its conversation keeps timers: an aside's end with it.
  const heard = o.on === undefined ? undefined : timersHeard();
  const provider = claudeSessionProvider(o, (inbox) => query = chatQuery({ ...o, heard }, inbox, transport, (opened) => { started = opened.then(() => 'held', lostBy); }));
  const spent = async (): Promise<boolean> => (await provider.saved?.kept?.()) === 'failed';
  const kept = async (): Promise<'held' | 'gone' | 'failed' | 'new'> => {
    const was = typeof o.on?.resume === 'string' ? await started : 'new';
    return was !== 'gone' && (await spent()) ? 'failed' : was;
  };
  const saved = provider.saved === undefined ? {} : { saved: { ...provider.saved, kept } };
  const permits: Seat['permits'] = async (mode) => {
    if (query?.permits === undefined) return 'it has not started';
    await query.ready?.();
    // A CLI still up can answer for a session that takes no line: thrown, so the line opens another (`two-sessions.ts took`).
    if (await spent()) throw new Error('its session had ended');
    return query.permits(mode);
  };
  return { permits, provider: { ...provider, ...saved, ...(heard === undefined ? {} : { timers: heard.listen }), async *stream(req, signal) {
    if (o.planChat?.() === false) { yield { type: 'error', message: PLAN_CHAT_SETUP }; return; }
    const refused = claudeUserRefusal(req);
    if (refused !== null) { yield { type: 'error', message: refused }; return; }
    yield* provider.stream(req, signal);
  }, close: async () => {
    try { await provider.close(); } finally { o.harness?.done?.(); }
  } } };
};
export const claudeChatProvider = (o: ChatOptions, transport?: Transport): Provider => claudeChatSeat(o, transport).provider;

/** **The installed CLI's own chat is not behind the plan-chat switch**. The switch is for a chat that runs on the plan
 *  login inside Briefy; this row starts the user's own CLI, which holds its login, as a task already does. Gated, a
 *  machine whose one sign-in is that CLI would list no chat at all and refuse its first typed line. */
const UNSWITCHED = (): boolean => true;

/** Listing reads only the already-resolved installation cache; opening owns one persistent CLI session. */
export const claudeBinaryCandidates = (ctx: CandidateContext, transport?: Transport): Candidate[] => {
  const binary = ctx.planBin?.();
  if (binary === undefined || binary === null) return [];
  // Its sign-in is the CLI's own command, as the plan rows' is (`index.ts`): without one, a signed-out CLI's card
  // could only say "sign in with its CLI" and name no command (2026-11-28).
  const row = { mark: '✳', effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, saves: 'claude', sealed: null, signIn: { command: 'claude', args: ['auth', 'login'] } } as const;
  const seat = (model: string, { on, told }: { readonly on: OpenedOn | undefined; readonly told: Set<string> }, own = ctx.own, launch: Launch = 'sandbox'): Seat => claudeChatSeat({
    ...ctx, told, ...(on === undefined ? {} : { on }), planChat: UNSWITCHED, binary, model, effort: 'none', thinks: true,
    ...(own === undefined ? {} : { harness: wholeHarness(own, ctx.prefixFor?.(launch) ?? ctx.prefix, ctx.cwd, launch) }),
  }, transport);
  // The chat has two sessions of it, the person's own lines' and every other's; an aside is one, in the sandbox.
  const open = (model: string) => (on?: OpenedOn): Provider => {
    const { asYou, apart } = ctx.own ?? {}, told = on === undefined ? new Set<string>() : toldAnew(ctx.cwd);
    if (on === undefined || asYou === undefined || apart === undefined) return seat(model, { on, told }).provider;
    return twoSeats({ mode: () => PERMISSION_MODE[asYou.dial()], turn: asYou.turn, open: (launch, from, mine) => seat(model, { on: from, told }, apart(mine, launch), launch) }, on);
  };
  // **A row for each model its sign-in lists**, as Codex has. The same installed CLI on the same login, told `--model`
  // (`chatArguments`). Only what the sign-in answered (`catalog.ts discovered`): before it has, the one row.
  return [
    { ...row, id: 'claude-binary:cli', model: 'default', short: 'Claude Code · installed CLI', open: open('default') },
    ...discovered('claude-session').map((model) => ({ ...row, id: `claude-binary:${model}`, model, short: shortOf(model), open: open(model) })),
  ];
};
