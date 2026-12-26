// What an agent's session says beside its words, its thought and its calls: its plan, a picture or a link in its answer,
// a mode it moved to, and any kind this build does not read. Shown plainly, never dropped (`workers/plainly.ts`).
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import { plainly, type Speaker } from '../workers/plainly.js';
import type { StreamEvent } from './types.js';

/** The session's own bookkeeping, which is nothing the model says: your line said back, the commands and options on offer,
 *  its title, and its token counts. */
const BOOKS = ['user_message_chunk', 'available_commands_update', 'config_option_update', 'session_info_update', 'usage_update'] as const;
const KEPT: ReadonlySet<unknown> = new Set(BOOKS);
/** …or read elsewhere (`acp-own.ts`). */
const READ: ReadonlySet<unknown> = new Set([...BOOKS, 'tool_call', 'tool_call_update']);
/** Whether an update is something the agent said or did: a kind this build does not know counts as one. */
export const acts = (update: Readonly<Record<string, unknown>>): boolean => !KEPT.has(update['sessionUpdate']);
const WORDS: ReadonlySet<unknown> = new Set(['agent_message_chunk', 'agent_thought_chunk']);

const plan = z.object({ entries: z.array(z.object({ content: z.string(), status: z.string() })).min(1) });
const MARKS: Readonly<Record<string, string>> = { completed: '☑', in_progress: '▸' };

/** Whose session it is, by its product and the version it said at its start. */
export const speakerOf = (front: string | undefined, initialized: Readonly<Record<string, unknown>>): Speaker => {
  const info = initialized['agentInfo'];
  return { cli: front ?? 'acp', version: isObject(info) && typeof info['version'] === 'string' ? info['version'] : '' };
};

/** A block of an answer that is not text, a picture's or a sound's bytes said by their size. */
const blockOf = (content: unknown): Readonly<Record<string, unknown>> => {
  if (!isObject(content)) return { content };
  const { data, ...rest } = content;
  return typeof data === 'string' ? { ...rest, bytes: Buffer.byteLength(data, 'base64') } : content;
};

/** An update as the chat shows it where nothing else reads it; null where something does. */
export const plainOf = (from: Speaker, update: Readonly<Record<string, unknown>>): Extract<StreamEvent, { type: 'unmodeled' }> | null => {
  const kind = update['sessionUpdate'];
  if (READ.has(kind)) return null;
  if (WORDS.has(kind)) {
    const block = blockOf(update['content']);
    return block['type'] === 'text' ? null : plainly(from, typeof block['type'] === 'string' ? block['type'] : 'unknown', block);
  }
  const steps = kind === 'plan' ? plan.safeParse(update).data?.entries : undefined;
  if (steps !== undefined) return { type: 'unmodeled', kind: 'plan', text: steps.map((s) => `${MARKS[s.status] ?? '☐'} ${s.content}`).join('\n') };
  return plainly(from, typeof kind === 'string' ? kind : 'unknown', Object.fromEntries(Object.entries(update).filter(([field]) => field !== 'sessionUpdate')));
};
