// Native chat tools stay behind Briefy's existing dispatcher/cards, without a tool-server credential in a jail.
import { z } from 'zod';
import type { Answerer } from './codex-app.js';
import type { Dispatch, ManagedTool } from './types.js';
import { untrusted } from './codex-sealed.js';
import { beside, toolText } from '../core/tool-text.js';

const call = z.object({ tool: z.string(), arguments: z.unknown() });

const codexDynamicTools = (tools: readonly ManagedTool[]): readonly unknown[] => tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.inputSchema }));

export const codexDynamicSettings = (o: { readonly cwd: string; readonly prefix: string; readonly tools: readonly ManagedTool[]; readonly effort: string | undefined; readonly config: Readonly<Record<string, unknown>> }): Readonly<Record<string, unknown>> => ({ cwd: o.cwd, sandbox: 'read-only', approvalPolicy: 'never', allowProviderModelFallback: false, environments: [], dynamicTools: codexDynamicTools(o.tools), developerInstructions: o.tools.length === 0 ? o.prefix : `${o.prefix}\n\nUse only the declared Briefy tools; each runs through Briefy’s existing permissions and cards.`, config: { ...o.config, project_doc_max_bytes: 0, ...(o.effort === undefined ? {} : { model_reasoning_effort: o.effort }), projects: untrusted(o.cwd) } });

export const codexDynamicAnswer = (tools: readonly ManagedTool[], dispatch: Dispatch): Answerer => async (method, params) => {
  if (method !== 'item/tool/call') return null;
  const parsed = call.safeParse(params);
  if (!parsed.success) return null;
  const tool = tools.find((t) => t.name === parsed.data.tool);
  if (tool === undefined) return null;
  const input = z.object(tool.shape).safeParse(parsed.data.arguments);
  if (!input.success) return { success: false, contentItems: [{ type: 'inputText', text: `Invalid ${tool.name} arguments: ${input.error.message}` }] };
  const answered = await dispatch(tool.name, input.data);
  const words = [answered.ok ? toolText(answered.value) : answered.error, ...beside(answered)].map((text) => ({ type: 'inputText', text }));
  return { success: answered.ok, contentItems: [...words, ...(answered.pictures ?? []).map((p) => ({ type: 'inputImage', imageUrl: `data:${p.mediaType};base64,${p.data}` }))] };
};
