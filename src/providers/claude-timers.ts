// The timers the chat's CLI lists on each Stop, heard beside the user's own Stop hooks and never instead of them.
import { z } from 'zod';
import type { ChatTimer } from '../core/chat-timers.js';
import { attempt } from '../core/result.js';
import type { BinaryControls } from './claude-protocol.js';
import { secretsHidden } from './keys.js';

/** Hears a session's id and the timers it has set, each time that list changes. */
export type TimersListener = (session: string, timers: readonly ChatTimer[]) => void;
export type TimersHeard = { readonly hooks: NonNullable<BinaryControls['hooks']>; readonly listen: (listener: TimersListener) => void };

const stopInput = z.object({
  session_id: z.string(),
  session_crons: z.array(z.object({ id: z.string(), schedule: z.string(), recurring: z.boolean(), prompt: z.string() })),
}).loose();
const CALLBACK = 'briefy-timers';

/** **A Stop hook that only reads.** It answers at once with no decision, so the turn ends as the CLI and the user's own
 *  hooks have it; an input it cannot read is passed over without a word. */
export const timersHeard = (): TimersHeard => {
  let listener: TimersListener | null = null;
  let last: string | null = null;
  const heard = (input: unknown): void => {
    const read = stopInput.safeParse(input);
    if (!read.success) return;
    const timers = read.data.session_crons.map((t) => ({ id: t.id, schedule: t.schedule, recurring: t.recurring, prompt: secretsHidden(t.prompt) }));
    const key = `${read.data.session_id}\n${JSON.stringify(timers)}`;
    if (key === last) return;
    last = key;
    listener?.(read.data.session_id, timers);
  };
  return {
    listen: (next) => { listener = next; },
    hooks: { Stop: [{ callbacks: { [CALLBACK]: (input) => { attempt(() => { heard(input); }); return Promise.resolve({}); } } }] },
  };
};

/** The chat's controls with the timers' Stop hook beside its own hooks: one list per event, joined, so neither is lost. */
export const withTimers = (controls: BinaryControls, heard: TimersHeard | undefined): BinaryControls => {
  if (heard === undefined) return controls;
  const hooks = { ...controls.hooks };
  for (const [event, matchers] of Object.entries(heard.hooks)) hooks[event] = [...(hooks[event] ?? []), ...matchers];
  return { ...controls, hooks };
};
