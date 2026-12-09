// Validate the installed CLI frames consumed by the existing chat and worker readers, preserving original bytes.
import { z } from 'zod';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

const claudeTokenUsage = z.object({
  input_tokens: z.number().nonnegative(), output_tokens: z.number().nonnegative(),
  cache_read_input_tokens: z.number().nonnegative().nullish(), cache_creation_input_tokens: z.number().nonnegative().nullish(),
}).loose();
const claudeModelTokens = z.object({
  inputTokens: z.number().nonnegative(), outputTokens: z.number().nonnegative(),
  cacheReadInputTokens: z.number().nonnegative(), cacheCreationInputTokens: z.number().nonnegative(),
});
const contentBlock = z.object({ type: z.string() }).loose();
const blockFields: Readonly<Record<string, z.ZodType>> = {
  text: z.object({ text: z.string() }),
  tool_use: z.object({ id: z.string(), name: z.string(), input: z.unknown() }),
  tool_result: z.object({ tool_use_id: z.string(), content: z.union([z.string(), z.array(contentBlock)]).optional(), is_error: z.boolean().optional() }),
};
const block = contentBlock.transform((value) => { blockFields[value.type]?.parse(value); return value; });
const partialFields: Readonly<Record<string, z.ZodType>> = {
  content_block_start: z.object({ index: z.number().int().nonnegative(), content_block: block }),
  content_block_stop: z.object({ index: z.number().int().nonnegative() }),
  content_block_delta: z.object({ index: z.number().int().nonnegative(), delta: z.union([
    z.object({ type: z.literal('text_delta'), text: z.string() }),
    z.object({ type: z.literal('input_json_delta'), partial_json: z.string() }),
    z.object({ type: z.string().refine((type) => type !== 'text_delta' && type !== 'input_json_delta') }).loose(),
  ]) }),
};
const systemFields: Readonly<Record<string, z.ZodType>> = {
  init: z.object({ apiKeySource: z.string() }),
  thinking_tokens: z.object({ estimated_tokens: z.number().nonnegative() }),
  task_started: z.object({ task_id: z.string(), tool_use_id: z.string().optional(), is_backgrounded: z.boolean().optional() }),
  task_updated: z.object({ task_id: z.string(), patch: z.object({ is_backgrounded: z.boolean().optional() }) }),
  task_notification: z.object({ task_id: z.string(), tool_use_id: z.string().optional(), summary: z.string(), status: z.string() }),
};
const sdkFields: Readonly<Record<string, z.ZodType>> = {
  assistant: z.object({ message: z.object({ id: z.string(), model: z.string(), content: z.array(block), usage: claudeTokenUsage }), parent_tool_use_id: z.string().nullable() }),
  user: z.object({ message: z.object({ content: z.union([z.string(), z.array(block)]) }) }),
  stream_event: z.object({ event: contentBlock.transform((event) => { partialFields[event.type]?.parse(event); return event; }), parent_tool_use_id: z.string().nullable() }),
  system: z.object({ subtype: z.string() }).loose().transform((value) => { systemFields[value.subtype]?.parse(value); return value; }),
  result: z.object({
    subtype: z.string(), is_error: z.boolean(), total_cost_usd: z.number().nonnegative(), usage: claudeTokenUsage,
    modelUsage: z.record(z.string(), claudeModelTokens.extend({ contextWindow: z.number().nonnegative() })),
  }).loose().transform((value) => {
    (value.subtype === 'success' ? z.object({ result: z.string() }) : z.object({ errors: z.array(z.string()) })).parse(value);
    return value;
  }),
  rate_limit_event: z.object({ rate_limit_info: z.object({
    status: z.enum(['allowed', 'allowed_warning', 'rejected']), utilization: z.number().optional(),
    resetsAt: z.number().optional(), rateLimitType: z.string().optional(), isUsingOverage: z.boolean().optional(), overageInUse: z.boolean().optional(),
  }) }),
};

/** Validation never reconstructs the frame or drops its vendor extension fields. */
export const claudeSdkMessage = (value: unknown): SDKMessage => {
  const { type } = z.object({ type: z.string() }).parse(value);
  sdkFields[type]?.parse(value);
  return value as SDKMessage;
};
