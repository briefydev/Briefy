// Native chat tools stay behind Briefy's existing dispatcher/cards, without a tool-server credential in a jail.
import { z } from 'zod';
import type { Answerer } from './codex-app.js';
import type { Dispatch, ManagedTool } from './types.js';
import { untrusted } from './codex-sealed.js';
import { picturesOpened } from './picture.js';
import { toolText } from '../core/tool-text.js';

const call = z.object({ tool: z.string(), arguments: z.unknown() });

const codexDynamicTools = (tools: readonly ManagedTool[]): readonly unknown[] => tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.inputSchema }));

export const codexDynamicSettings = (o: { readonly cwd: string; readonly prefix: string; readonly tools: readonly ManagedTool[]; readonly effort: string; readonly config: Readonly<Record<string, unknown>> }): Readonly<Record<string, unknown>> => ({ cwd: o.cwd, sandbox: 'read-only', approvalPolicy: 'never', allowProviderModelFallback: false, environments: [], dynamicTools: codexDynamicTools(o.tools), developerInstructions: o.tools.length === 0 ? o.prefix : `${o.prefix}\n\nUse only the declared Briefy tools; each runs through Briefy’s existing permissions and cards.`, config: { ...o.config, project_doc_max_bytes: 0, model_reasoning_effort: o.effort, projects: untrusted(o.cwd) } });

export const codexDynamicAnswer = (tools: readonly ManagedTool[], dispatch: Dispatch): Answerer => async (method, params) => {
  if (method !== 'item/tool/call') return null;
  const parsed = call.safeParse(params);
  if (!parsed.success) return null;
  const tool = tools.find((t) => t.name === parsed.data.tool);
  if (tool === undefined) return null;
  const input = z.object(tool.shape).safeParse(parsed.data.arguments);
  if (!input.success) return { success: false, contentItems: [{ type: 'inputText', text: `Invalid ${tool.name} arguments: ${input.error.message}` }] };
  const answered = await dispatch(tool.name, input.data);
  const images = (await picturesOpened([answered.ok ? answered.value : null])).flatMap((m) => ('images' in m ? m.images ?? [] : []));
  return { success: answered.ok, contentItems: [{ type: 'inputText', text: answered.ok ? toolText(answered.value) : answered.error }, ...images.map((i) => ({ type: 'inputImage', imageUrl: `data:${i.mediaType};base64,${i.data}` }))] };
};
