// The code-context door: the MCP servers named with `/context add`, handed to headless workers in each vendor's own
// shape. A server is started by the worker's CLI, so it runs as that worker does: inside its jail, with the network
// only through the egress proxy, or with no sandbox where the worker has none, which is given the user's own servers
// alone. Its tools are pre-approved: a context server only reads.
import type { Config } from '../core/config.js';
import { z } from 'zod';
import { err, mapErr, tryCatch } from '../core/result.js';
import { toJsonSchema } from '../core/schema.js';
import type { BinaryControls } from '../providers/claude-protocol.js';
import { mcpManifest, mcpSession, type Served } from '../providers/mcp-rpc.js';
import type { SpawnOptions } from './adapter.js';
import { mcpResult } from './browser-schema.js';
import { browserToolShape, BROWSER_TOOL, BROWSER_TOOL_DESCRIPTION, runBrowserTool, type BrowserAccess, type BrowserReply } from './browser-tool.js';
import { GOAL_SPECS, goalInputOf, runGoalTool } from './goal-tools.js';
import { OUTSIDE_SPEC, runOutside } from './outside.js';

export type ContextServer = Config['context'][number];

/** Briefy's own server name on both vendors; a context server may not take it. */
export const OWN_SERVER = 'briefy';

type ClaudeServer = { type: 'stdio'; command: string; args: string[] } | { type: 'http'; url: string };

/** For the Agent SDK: the servers, and the allow rule that names each whole server (`mcp__<name>`). */
export const contextForClaude = (servers: readonly ContextServer[]): { readonly mcpServers: Record<string, ClaudeServer>; readonly allowedTools: string[] } => ({
  mcpServers: Object.fromEntries(servers.map((s): [string, ClaudeServer] => [s.name, s.url === '' ? { type: 'stdio', command: s.command[0] ?? '', args: s.command.slice(1) } : { type: 'http', url: s.url }])),
  allowedTools: servers.map((s) => `mcp__${s.name}`),
});

/** The CLI's config is plain TOML values: strings and lists of them. */
type CodexServer = Record<string, string | string[]>;

/** For the Codex CLI's `mcp_servers` table, each server's tools approved as Briefy's own are. */
/** `calls`: `auto` leaves each to Codex's own check, as an open worker's are. */
export const contextForCodex = (servers: readonly ContextServer[], calls: 'approve' | 'auto' = 'approve'): Record<string, CodexServer> =>
  Object.fromEntries(servers.map((s): [string, CodexServer] => [s.name, { ...(s.url === '' ? { command: s.command[0] ?? '', args: s.command.slice(1) } : { url: s.url }), default_tools_approval_mode: calls }]));

type Tool = { readonly name: string; readonly description: string; readonly schema: z.ZodType; readonly run: (input: unknown, signal?: AbortSignal) => Promise<BrowserReply> };
export const workerToolsFor = (browser: BrowserAccess): readonly Tool[] => [
  { name: BROWSER_TOOL, description: BROWSER_TOOL_DESCRIPTION, schema: z.object(browserToolShape), run: (input, signal) => runBrowserTool(browser, z.object(browserToolShape).parse(input), signal) },
  ...GOAL_SPECS.map((g): Tool => ({ name: g.name, description: g.description, schema: z.object(g.shape), run: (input, signal) => runGoalTool(g, browser, goalInputOf(z.object(g.shape).parse(input)), signal) })),
  ...(browser.outside === undefined ? [] : [{ name: OUTSIDE_SPEC.name, description: OUTSIDE_SPEC.description, schema: z.object(OUTSIDE_SPEC.shape), run: (input: unknown, signal?: AbortSignal) => runOutside(browser.outside, z.object(OUTSIDE_SPEC.shape).parse(input).command, signal) }]),
];

/** **Briefy's tools reach a worker over its own CLI link** (2026-12-12): the CLI asks for them as an SDK server on the
 *  control channel, answered here, outside the jail. A stdio bridge the CLI started went into the jail with every other
 *  command (`jail-prefix.ts`), where it could read neither its owner file nor the daemon's socket: no Claude Code worker
 *  had Briefy's tools from 2026-11-07. The lease keeps its rule — a call runs only once the pool binds it to its task. */
export const workerMcpBridge = (o: SpawnOptions): { readonly servers: Readonly<Record<string, unknown>>; readonly mcp?: BinaryControls['mcp']; readonly close: () => Promise<void> } => {
  const tools = o.browser === undefined ? [] : workerToolsFor(o.browser);
  if (tools.length > 0 && o.toolBridge === undefined) throw new Error('Worker browser tools need their task-owned MCP bridge.');
  const specs = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: toJsonSchema(t.schema) }));
  const lease = tools.length === 0 ? undefined : o.toolBridge?.register(specs, async (name, input, signal) => {
    const t = tools.find((tool) => tool.name === name);
    return t === undefined ? err(`no worker tool named ${name}`) : mapErr(await tryCatch(() => t.run(input, signal)), (cause) => cause.message);
  });
  const context = contextForClaude(o.context ?? []).mcpServers;
  if (lease === undefined) return { servers: context, close: () => Promise.resolve() };
  const served: Served = { tools: specs, name: OWN_SERVER, eras: 'both', rawArguments: true, result: mcpResult,
    instructions: 'These are your own tools for this task. Cards are the person’s to answer, on their screen.',
    dispatch: (name, input, signal) => lease.call(name, input, signal),
  }, session = mcpSession(served);
  return {
    servers: { ...context, [OWN_SERVER]: { type: 'sdk', name: OWN_SERVER } },
    mcp: { [OWN_SERVER]: { manifest: mcpManifest(served), message: (message, signal) => session.reply(message, signal) } },
    close: () => { lease.close(); return Promise.resolve(); },
  };
};
