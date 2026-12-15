// The lines said to a chat turn while the CLI answers (`claude-protocol.ts ClaudeProtocol.steer`): which the CLI still
// holds, and what its frames say of each. Measured on 2.1.347 (2026-12-15): a line sent during a tool call is begun at
// the model's next step, and the turn's result names it; one that comes as the last words are written is answered in a
// result of its own, right after.
import { randomUUID } from 'node:crypto';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ClaudeQuery } from './claude-protocol.js';
import type { StreamEvent } from './types.js';

/** The lines the turn took that no result has answered yet, by the id each was sent under. */
export type Steered = Map<string, string>;

const line = z.object({ type: z.literal('command_lifecycle'), state: z.string(), command_uuid: z.string() });

/** A line into the turn that is running; false where the CLI cannot take it, and it waits for the next turn. */
export const steerLine = (steered: Steered, session: Pick<ClaudeQuery, 'steer'>, text: string): boolean => {
  const uuid = randomUUID();
  if (session.steer?.(text, uuid) !== true) return false;
  steered.set(uuid, text);
  return true;
};

/** What a frame says of the lines: one begun is said as taken in, one a stop cancelled is no longer waited for. */
export const steeredIn = (steered: Steered, m: SDKMessage): readonly StreamEvent[] => {
  const said = line.safeParse(m), text = said.success ? steered.get(said.data.command_uuid) : undefined;
  if (!said.success || text === undefined) return [];
  if (said.data.state === 'cancelled') steered.delete(said.data.command_uuid);
  return said.data.state === 'started' ? [{ type: 'steered', text }] : [];
};

/** Whether this is a result with another still to come: one for a line that arrived as the last words were written. */
export const moreToCome = (steered: Steered, m: SDKMessage): boolean => {
  if (m.type !== 'result') return false;
  for (const id of [...(m.user_message_uuids ?? []), m.user_message_uuid ?? '']) steered.delete(id);
  return steered.size > 0;
};
