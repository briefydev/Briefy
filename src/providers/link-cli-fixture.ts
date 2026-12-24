// Test-only: the installed Claude CLI on a line in memory, never a process or an account.
import { z } from 'zod';
import { channel } from '../core/channel.js';
import { claudeChatProvider } from './claude-chat.js';
import type { CandidateContext } from './index.js';
import type { Provider } from './types.js';

/** `mcp` is a call it makes over its own link, `ends` its turn's result. */
export const linkCli = (): {
  readonly open: (ctx: CandidateContext) => Provider;
  readonly mcp: (message: unknown) => Promise<Record<string, unknown>>;
  readonly ends: () => void;
} => {
  const lines = channel<string>(), waiting = new Map<string, (reply: unknown) => void>(), ended = Promise.withResolvers<{ code: number | null; error: string }>();
  const emit = (m: unknown): void => { lines.push(JSON.stringify(m)); };
  const frame = z.object({ type: z.string(), request_id: z.string().optional(), response: z.object({ request_id: z.string(), response: z.object({ mcp_response: z.record(z.string(), z.unknown()) }).optional() }).optional() });
  const send = (text: string): void => {
    const m = frame.parse(JSON.parse(text));
    if (m.type === 'control_request') emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    if (m.type === 'control_response' && m.response !== undefined) waiting.get(m.response.request_id)?.(m.response.response?.mcp_response);
  };
  const stop = (): void => { lines.close(); ended.resolve({ code: 0, error: '' }); };
  const transport = { installed: () => Promise.resolve('/installed/claude'), version: () => Promise.resolve('2.1.310'), start: () => ({ lines, ended: ended.promise, send, stop }) };
  let n = 0;
  return {
    open: (ctx: CandidateContext): Provider => claudeChatProvider({ ...ctx, planChat: () => true, model: 'm', effort: 'none', binary: '/installed/claude' }, transport),
    mcp: (message: unknown): Promise<Record<string, unknown>> => new Promise((resolve) => {
      const id = `call-${String(n += 1)}`;
      waiting.set(id, (reply) => { resolve(z.record(z.string(), z.unknown()).parse(reply)); });
      emit({ type: 'control_request', request_id: id, request: { subtype: 'mcp_message', server_name: 'briefy', message } });
    }),
    ends: (): void => { emit({ type: 'result', subtype: 'success', is_error: false, result: 'noted', session_id: '00000000-0000-4000-8000-000000000001', uuid: '00000000-0000-4000-8000-000000000002', duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: {}, permission_denials: [] }); },
  };
};
