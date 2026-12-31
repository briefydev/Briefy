// The lines said to a chat turn while the CLI answers (`claude-protocol.ts ClaudeProtocol.steer`): which the CLI still
// holds, and what its frames say of each. Measured on 2.1.347 (2026-12-15): a line sent during a tool call is begun at
// the model's next step, and the turn's result names it; one that comes as the last words are written is answered in a
// result of its own, right after.
import { randomUUID } from 'node:crypto';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ClaudeQuery } from './claude-protocol.js';
import type { Provider, SaidLine, StreamEvent } from './types.js';

/** The lines the turn took that no result has answered yet, by the id each was sent under. */
export type Steered = Map<string, SaidLine & { readonly begun: boolean }>;

/** The CLI's word on one line it holds: begun by a turn (`started`), or cancelled by a stop (`cancelled`). */
export const lifecycleLine = z.object({ type: z.literal('command_lifecycle'), state: z.string(), command_uuid: z.string() });

/** The CLI's word on the turn's own line: `started`, or `cancelled` by a stop before it began, which is owed no result. */
export const lineIs = (m: SDKMessage, line: string | undefined, state: 'started' | 'cancelled'): boolean => {
  const said = lifecycleLine.safeParse(m);
  return said.success && said.data.state === state && said.data.command_uuid === line;
};

/** A line into the turn that is running; false where the CLI cannot take it, and it waits for the next turn. */
const steerLine = (steered: Steered, session: Pick<ClaudeQuery, 'steer'>, { text, ref }: SaidLine): boolean => {
  const uuid = randomUUID();
  if (session.steer?.(text, uuid) !== true) return false;
  steered.set(uuid, { text, ref, begun: false });
  return true;
};

/** The lines' two ways at the chat's path: into the running turn, and the last of those words back out of it, unread. */
export const steersInto = (turn: { readonly steered: Steered; readonly ended: boolean; readonly stopping: StreamEvent[] | null }, session: Pick<ClaudeQuery, 'steer' | 'unsteer'>): Required<Pick<Provider, 'steer' | 'unsteer'>> => ({
  // One said after the stop would miss the stop's cancel, and run after it.
  steer: (text, ref) => Promise.resolve(turn.stopping === null && steerLine(turn.steered, session, { text, ref })),
  unsteer: async (text) => {
    // Past the turn's own result the line is what its end waits on.
    const id = turn.ended ? undefined : [...turn.steered].findLast(([, held]) => held.text === text && !held.begun)?.[0];
    if (id === undefined || (await session.unsteer?.(id)) !== true) return false;
    turn.steered.delete(id);
    return true;
  },
});

/** What a frame says of the lines: one begun is said as taken in, one a stop cancelled is no longer waited for. */
export const steeredIn = (steered: Steered, m: SDKMessage): readonly StreamEvent[] => {
  const said = lifecycleLine.safeParse(m), held = said.success ? steered.get(said.data.command_uuid) : undefined;
  if (!said.success || held === undefined) return [];
  if (said.data.state === 'cancelled') steered.delete(said.data.command_uuid);
  if (said.data.state !== 'started') return [];
  steered.set(said.data.command_uuid, { ...held, begun: true });
  return [{ type: 'steered', text: held.text, ref: held.ref }];
};

/** Whether this is a result with another still to come: one for a line that arrived as the last words were written. */
export const moreToCome = (steered: Steered, m: SDKMessage): boolean => {
  if (m.type !== 'result') return false;
  for (const id of [...(m.user_message_uuids ?? []), m.user_message_uuid ?? '']) steered.delete(id);
  return steered.size > 0;
};

/** The lines a stopped turn's drain heard begun. */
export const begunIn = (turn: { readonly stopping: readonly StreamEvent[] | null }): readonly StreamEvent[] => turn.stopping ?? [];

/** Whether a stopped turn is over at this frame: its result has come (`ended`), and no line is left that the CLI may still
 *  begin. One begun before a result was part of it; one not begun yet is cancelled, or ends in a result of its own. What
 *  was begun meanwhile goes to `stopping`: the session holds those lines, and nobody is to send them again. */
export const overAt = (steered: Steered, m: SDKMessage, at: { ended: boolean; readonly stopping?: StreamEvent[] | null }): boolean => {
  const begun = steeredIn(steered, m);
  at.stopping?.push(...begun);
  if (m.type === 'result') for (const [id, held] of steered) if (held.begun) steered.delete(id);
  at.ended ||= m.type === 'result';
  return at.ended && steered.size === 0;
};
