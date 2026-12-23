// How much the CLI's conversation holds, and what is said when the CLI makes it shorter: by itself, or on `/compact`.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent } from './types.js';

/** A request's context: everything sent, cached or not. The worker's gauge reads the same (`workers/claude-stream.ts`). */
export const contextOf = (u: { readonly input_tokens: number; readonly cache_read_input_tokens?: number | null; readonly cache_creation_input_tokens?: number | null }): number => u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);

export type Last = { readonly context: number; readonly model: string };
/** Each of the front's own messages carries its request's usage; a sub-agent's is a context of its own. A compaction says
 *  the new size, of the model that answered `before` it. */
export const lastOf = (m: SDKMessage, last: Last | null, before = last?.model): Last | null => {
  const now = compactedIn(m)?.compact_metadata.post_tokens;
  if (now !== undefined && before !== undefined) return { context: now, model: before };
  return m.type === 'assistant' && m.parent_tool_use_id === null ? { context: contextOf(m.message.usage) + m.message.usage.output_tokens, model: m.message.model } : last;
};

type Compacted = Extract<SDKMessage, { type: 'system'; subtype: 'compact_boundary' }>;
const compactedIn = (m: SDKMessage): Compacted | null => (m.type === 'system' && m.subtype === 'compact_boundary' ? m : null);
const compactedSaid = ({ compact_metadata: { pre_tokens: before, post_tokens: now } }: Compacted): string =>
  `The conversation was compacted: ${before.toLocaleString('en-US')} tokens before${now === undefined ? '' : `, ${now.toLocaleString('en-US')} now`}.`;

/** One the person asked for is the turn's answer: the CLI's own is empty. */
export const askedCompact = (m: SDKMessage): StreamEvent[] => {
  const compacted = compactedIn(m);
  return compacted?.compact_metadata.trigger === 'manual' ? [{ type: 'delta', text: compactedSaid(compacted) }] : [];
};
/** What a message says of a compaction beside that answer; null for any other message, a compaction that failed among them. */
export const compactingSaid = (m: SDKMessage): readonly StreamEvent[] | null => {
  const compacted = compactedIn(m);
  if (compacted !== null) return compacted.compact_metadata.trigger === 'manual' ? [] : [{ type: 'unmodeled', kind: 'compacted', text: compactedSaid(compacted) }];
  if (m.type !== 'system' || m.subtype !== 'status') return null;
  if (m.status === 'compacting') return [{ type: 'doing', text: 'Making the conversation shorter' }];
  return m.status === null && m.compact_result === 'success' ? [] : null;
};
