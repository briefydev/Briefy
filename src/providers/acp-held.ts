// How much an agent's session holds, as far as Briefy hears it: the lines and pictures it was sent, its words, and what its
// calls read or printed. The agent compacts by its own measure and is not asked for it, so this reads high, never low.
import { isObject } from '../core/schema.js';
import { CHARS_PER_TOKEN } from '../core/tokens.js';
import { picturesFull } from './picture.js';
import { restartsAt, sizeOf } from './thread-carry.js';
import type { ChatMessage } from './types.js';

type Update = Readonly<Record<string, unknown>>;
export type Held = { readonly sent: (message: ChatMessage) => void; readonly heard: (update: Update) => void; /** Whether it is at the size a chat with no window said restarts at, or has no room for a line's pictures. */ readonly full: () => boolean };

/** A call's output as text, without a picture's or a sound's bytes. */
const printed = (value: unknown): string => JSON.stringify([value], (key, v: unknown) => (key === 'data' && typeof v === 'string' ? '' : v));
const ENDED: ReadonlySet<unknown> = new Set(['completed', 'failed']);
/** What an update adds: a piece of the answer, or a call's output once it has ended. */
const added = (u: Update): string => {
  const { content } = u;
  if (u['sessionUpdate'] === 'agent_message_chunk') return isObject(content) && typeof content['text'] === 'string' ? content['text'] : '';
  return ENDED.has(u['status']) ? printed(u['rawOutput'] ?? content) : '';
};

export const heldIn = (): Held => {
  const messages: ChatMessage[] = [];
  let heard = 0;
  return {
    sent: (message) => { messages.push(message); },
    heard: (update) => { heard += added(update).length; },
    full: () => sizeOf(messages) + heard / CHARS_PER_TOKEN >= restartsAt(undefined) || picturesFull(messages),
  };
};
