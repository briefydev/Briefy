// What of the CLI's stream the chat reads no part of, said plainly (`workers/plainly.ts`): a message of a kind none of
// the session's steps reads, and a block of the model's answer that is neither its words, its thought nor a call.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { plainly, type Speaker } from '../workers/plainly.js';
import { compactingSaid } from './claude-compacted.js';
import { hookSaid } from './claude-hooks.js';
import type { StreamEvent } from './types.js';

/** The session at work while it says nothing to draw: a tool's heartbeat, a background task starting, moving and ending,
 *  a tool's result, a sub-agent's whole message, a model request going out. Unheard, the round's clock would end a long tool run as silent. */
const WORK: ReadonlySet<string> = new Set(['task_started', 'task_progress', 'task_updated', 'task_notification', 'background_tasks_changed']);
const requesting = (m: SDKMessage): boolean => m.type === 'system' && m.subtype === 'status' && m.status === 'requesting';
/** The CLI naming the permission mode it is now in, as plan mode opens and ends: the plan's own card says it. */
const modeNamed = (m: SDKMessage): boolean => m.type === 'system' && m.subtype === 'status' && m.status === null && m.permissionMode !== undefined && m.compact_result === undefined;
export const working = (m: SDKMessage): boolean =>
  requesting(m) || m.type === 'tool_progress' || m.type === 'user' || (m.type === 'system' && WORK.has(m.subtype)) || (m.type === 'assistant' && typeof m.parent_tool_use_id === 'string');

export type Kind = Exclude<SDKMessage['type'], 'system'> | `system/${Extract<SDKMessage, { type: 'system' }>['subtype']}`;
const SDK_READ: readonly Kind[] = ['stream_event', 'assistant', 'user', 'result', 'rate_limit_event', 'tool_progress', 'prompt_suggestion', 'system/init', 'system/api_retry', 'system/thinking_tokens', 'system/commands_changed', 'system/permission_denied'];
/** The kinds the chat session reads: its words, thought and calls, its end, its plan's limit, the signs of a tool at
 *  work, a call it refused (`claude-own.ts`), the CLI's guess at your next line, its commands as they change (`ClaudeProtocol.commands`), and two
 *  frames the SDK's types omit: a line's progress (`claude-steered.ts`), and the CLI noting that the checkout's git state
 *  moved, which the checkout itself says. */
const READ: ReadonlySet<string> = new Set([...SDK_READ, ...[...WORK].map((subtype) => `system/${subtype}`), 'command_lifecycle', 'system/vcs_state_changed']);
const SAID_BLOCKS: ReadonlySet<string> = new Set(['text', 'thinking', 'redacted_thinking', 'tool_use']);

/** `said` keeps the CLI's version, as its first message says it: what its plain output is counted under. */
type Said = { version?: string };
export const claudeSpeaker = (said: Said): Speaker => ({ cli: 'claude-code', version: said.version ?? '' });

/** A message of a kind its reader leaves out, said plainly; nothing where `read` has its kind. */
export const unreadKind = (m: SDKMessage, read: ReadonlySet<string>, said: Said): readonly ReturnType<typeof plainly>[] => {
  if (m.type === 'system' && m.subtype === 'init') said.version = m.claude_code_version;
  const kind = m.type === 'system' ? `system/${m.subtype}` : m.type;
  return read.has(kind) ? [] : (hookSaid(m) ?? [plainly(claudeSpeaker(said), kind, m)]);
};

export const plainIn = (m: SDKMessage, said: Said): readonly StreamEvent[] => {
  // These statuses are known, by their fields: any other is still said as it came.
  if (requesting(m) || modeNamed(m)) return [];
  const compacting = compactingSaid(m);
  if (compacting !== null) return compacting;
  const unread = unreadKind(m, READ, said);
  if (unread.length > 0 || m.type !== 'assistant' || typeof m.parent_tool_use_id === 'string') return unread;
  return m.message.content.flatMap((b) => (SAID_BLOCKS.has(b.type) ? [] : [plainly(claudeSpeaker(said), `assistant/${b.type}`, b)]));
};
