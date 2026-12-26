// **What an agent says and does with no line asked**: a command it left running has ended, and it goes on by itself. The
// protocol marks no end of such words, so they are gathered until the agent is quiet, or the next line comes.
import { z } from 'zod';
import { plainOf } from './acp-said.js';
import type { Speaker } from '../workers/plainly.js';

type Update = Readonly<Record<string, unknown>>;
const words = z.object({ sessionUpdate: z.literal('agent_message_chunk'), messageId: z.string().nullable().optional(), content: z.object({ type: z.literal('text'), text: z.string() }) });
const call = z.object({ sessionUpdate: z.literal('tool_call'), title: z.string() });
const request = z.object({ toolCall: z.object({ title: z.string() }) });
const QUIET_MS = 2_000;

export type Between = {
  readonly heard: (update: Update) => void;
  /** A call it asked leave for, which was refused: the session is not the user's own. */
  readonly refused: (params: Update) => void;
  /** Says what was gathered, if anything was. */
  readonly flush: () => void;
};

export const between = (from: Speaker, say: (said: string) => void): Between => {
  let parts: string[] = [], message: { readonly id: unknown } | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    clearTimeout(timer);
    const said = parts.join('\n\n').trim();
    [parts, message] = [[], null];
    if (said !== '') say(said);
  };
  const stirred = (): void => { clearTimeout(timer); timer = setTimeout(flush, QUIET_MS); timer.unref(); };
  const apart = (part: string): void => { parts.push(part); message = null; };
  const spoken = ({ messageId: id, content }: z.infer<typeof words>): void => {
    const last = message !== null && message.id === id ? parts.pop() ?? '' : '';
    parts.push(`${last}${content.text}`);
    message = { id };
  };
  return {
    flush,
    heard: (update) => {
      stirred();
      const text = words.safeParse(update).data, made = call.safeParse(update).data;
      if (text !== undefined) { spoken(text); return; }
      const part = made === undefined ? plainOf(from, update)?.text : `▸ ${made.title}`;
      if (part !== undefined) apart(part);
    },
    refused: (params) => {
      stirred();
      apart(`It asked to run “${request.safeParse(params).data?.toolCall.title ?? 'a tool'}” with no line of yours open, so Briefy did not allow it.`);
    },
  };
};
