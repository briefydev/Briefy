// Native Codex calls the same task browser tools it could invoke through the CLI, on its existing thread connection.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { toJsonSchema } from '../core/schema.js';
import { z } from 'zod';
import type { Answerer } from '../providers/codex-app.js';
import type { SpawnOptions } from './adapter.js';
import { workerActRefusal } from './browser-asks.js';
import { BROWSER_TOOL, type BrowserReply } from './browser-tool.js';
import { OUTSIDE_TOOL } from './describe.js';
import { heldRefusal, type CallHolder } from './codex-hooks.js';
import { OWN_SERVER, workerToolsFor } from './context-servers.js';

type Params = Parameters<Answerer>[1];
const request = z.object({ namespace: z.literal(OWN_SERVER), tool: z.string(), turnId: z.string().min(1), callId: z.string().min(1), arguments: z.record(z.string(), z.unknown()) });
export type NativeBrowser = {
  readonly declarations: readonly unknown[];
  readonly bindTurn: (turnId: string, signal: AbortSignal) => void;
  readonly call: (params: Params) => ReturnType<Answerer>;
};
const refused = (text: string) => ({ success: false, contentItems: [{ type: 'inputText', text }] });
const nativeReply = (reply: BrowserReply) => ({
  success: reply.isError !== true,
  contentItems: reply.content.map((part) => part.type === 'text'
    ? { type: 'inputText', text: part.text }
    : { type: 'inputImage', imageUrl: `data:${part.mimeType};base64,${part.data}` }),
});

export const nativeBrowser = (o: CallHolder & Pick<SpawnOptions, 'browser' | 'sessionAuthority'>, alive: () => boolean): NativeBrowser | undefined => {
  const access = o.browser;
  if (access === undefined) return undefined;
  const tools = workerToolsFor(access).filter((t) => t.name === BROWSER_TOOL || t.name === OUTSIDE_TOOL || t.name.startsWith('browser_'));
  const functions = tools.map(({ name, description, schema }) => ({ type: 'function', name, description, inputSchema: toJsonSchema(schema) }));
  let turn: { readonly id: string; readonly signal: AbortSignal; readonly calls: Set<string> } | null = null;
  const authorized = (id: unknown, callId: string): Result<AbortSignal, string> => {
    if (turn === null || turn.id !== id || turn.signal.aborted || !alive()) return err('This native Codex turn is no longer authorized to use the task browser.');
    const policy = o.sessionAuthority?.();
    if (policy === undefined) return err('The native browser cannot read the task’s current authority.');
    if (!policy.ok) return policy;
    if (turn.calls.has(callId)) return err('This browser call was already received. Check its original result or read the page before acting again.');
    turn.calls.add(callId);
    return ok(turn.signal);
  };
  return {
    declarations: [{ type: 'namespace', name: OWN_SERVER, description: 'Use these tools for Briefy browser work. Use the shell only when the matching tool is unavailable. `outside` is only for a command the sandbox refused to run.', tools: functions }],
    bindTurn: (id, signal) => { turn = { id, signal, calls: new Set() }; },
    call: async (p) => {
      const parsed = request.safeParse(p);
      if (!parsed.success) return null;
      const call = parsed.data;
      const tool = tools.find((t) => t.name === call.tool);
      if (tool === undefined) return null;
      const allowed = authorized(call.turnId, call.callId);
      if (!allowed.ok) return refused(allowed.error);
      const input = tool.schema.safeParse(call.arguments);
      if (!input.success) return refused(`Invalid arguments for ${tool.name}; nothing ran.`);
      const scope = tool.name === BROWSER_TOOL ? workerActRefusal(access, call.arguments['action'], allowed.value) : null;
      const why = scope ?? await heldRefusal(o, [[`mcp__${OWN_SERVER}__${tool.name}`, input.data]], call.callId);
      if (why !== null) return refused(why);
      const done = await tryCatch(() => tool.run(input.data, allowed.value));
      return done.ok ? nativeReply(done.value) : refused(done.error.message);
    },
  };
};
