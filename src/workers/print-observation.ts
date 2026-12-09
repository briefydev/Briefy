// Private tool arguments stay in the CLI. The bench retains counts and observed limit intervals only.
import { z } from 'zod';
import { recordOf } from '../core/schema.js';

const SECOND_MS = 1000;
const interval = z.object({ from: z.number(), to: z.number(), seconds: z.number(), open: z.boolean(), kind: z.literal('quota') });
export const cliObservationSchema = z.object({
  permissionMode: z.enum(['auto', 'manual']), guard: z.literal('enforced'), prompts: z.literal('denied without a person'),
  permissionDenials: z.number().nullable(), editRequests: z.number(), commandRequests: z.number(), questionRequests: z.number(),
  normalModePrompts: z.number().nullable(), coverage: z.enum(['complete', 'partial']), waits: z.array(interval),
});
export type CliObservation = z.infer<typeof cliObservationSchema>;
const assistant = z.object({ type: z.literal('assistant'), message: z.object({ content: z.array(z.object({ type: z.string(), id: z.string().optional(), name: z.string().optional() })) }) });
const limit = z.object({ type: z.literal('rate_limit_event'), rate_limit_info: z.object({ status: z.string() }) });
const result = z.object({ type: z.literal('result'), permission_denials: z.array(z.unknown()).optional() });

type Observer = { readonly hear: (line: string, at: number) => void; readonly finish: (at: number) => CliObservation };
const toolCalls = (json: unknown): readonly { readonly id: string; readonly name: string }[] => {
  const call = assistant.safeParse(json);
  if (!call.success) return [];
  return call.data.message.content.flatMap((b) => b.type === 'tool_use' && b.id !== undefined && b.name !== undefined ? [{ id: b.id, name: b.name }] : []);
};
export const cliObserver = (permissionMode: CliObservation['permissionMode'] = 'auto'): Observer => {
  const tools = new Map<string, string>(); const waits: CliObservation['waits'] = [];
  let denied: number | null = null, complete = false, from: number | null = null;
  const close = (to: number): void => {
    if (from !== null) { waits.push({ from, to, seconds: Math.max(0, to - from) / SECOND_MS, open: false, kind: 'quota' }); from = null; }
  };
  return {
    hear: (line: string, at: number): void => {
      const json = recordOf(line);
      for (const call of toolCalls(json)) tools.set(call.id, call.name);
      const quota = limit.safeParse(json);
      if (quota.success) { if (quota.data.rate_limit_info.status === 'rejected') from ??= at; else close(at); }
      const final = result.safeParse(json);
      if (final.success) { complete = true; denied = final.data.permission_denials?.length ?? null; }
    },
    finish: (at: number): CliObservation => {
      const names = [...tools.values()];
      return { permissionMode, guard: 'enforced', prompts: 'denied without a person', permissionDenials: denied,
        editRequests: names.filter((n) => ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(n)).length,
        commandRequests: names.filter((n) => ['Bash', 'command', 'Shell', 'PowerShell'].includes(n)).length,
        questionRequests: names.filter((n) => n === 'AskUserQuestion').length,
        normalModePrompts: permissionMode === 'manual' ? denied : null, coverage: complete ? 'complete' : 'partial',
        waits: [...waits, ...(from === null ? [] : [{ from, to: at, seconds: Math.max(0, at - from) / SECOND_MS, open: true, kind: 'quota' as const }])] };
    },
  };
};
