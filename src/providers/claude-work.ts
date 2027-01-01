// The background work the chat's CLI lists each time it changes (`background_tasks_changed`), all of it each time.
import { z } from 'zod';
import type { CliTask } from '../core/chat-work.js';
import { secretsHidden } from './keys.js';

const listed = z.object({
  type: z.literal('system'), subtype: z.literal('background_tasks_changed'),
  tasks: z.array(z.object({ task_id: z.string(), task_type: z.string(), description: z.string(), parent_task_id: z.string().optional(), ambient: z.boolean().optional() }).loose()),
}).loose();

type WorkListener = (tasks: readonly CliTask[]) => void;
export type WorkHeard = { readonly heard: (m: unknown) => void; readonly listen: (listener: WorkListener) => void; readonly over: () => void };

/** **What the CLI still runs past a turn.** Ambient work and a task started under another are the CLI's own business
 *  and left out. A shell task's words can be the command itself, so they are masked as stored words are. A task keeps the time it was first heard of; a list the same as the last says nothing. */
export const workHeard = (now: () => number = Date.now): WorkHeard => {
  let listener: WorkListener | null = null, since = new Map<string, number>(), last = '[]';
  const tell = (tasks: readonly CliTask[]): void => {
    const key = JSON.stringify(tasks);
    if (key === last) return;
    last = key;
    listener?.(tasks);
  };
  return {
    listen: (next) => { listener = next; },
    heard: (m) => {
      const read = listed.safeParse(m);
      if (!read.success) return;
      const at = now(), shown = read.data.tasks.filter((t) => t.ambient !== true && t.parent_task_id === undefined);
      since = new Map(shown.map((t) => [t.task_id, since.get(t.task_id) ?? at]));
      tell(shown.map((t) => ({ id: t.task_id, kind: t.task_type, line: secretsHidden(t.description.replace(/[\s\p{Cc}]+/gu, ' ').trim()), since: since.get(t.task_id) ?? at })));
    },
    over: () => { since = new Map(); tell([]); },
  };
};
